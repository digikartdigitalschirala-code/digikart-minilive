import { createClient } from "@supabase/supabase-js";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const WEBAUTHN_RP_ID = (Deno.env.get("WEBAUTHN_RP_ID") || "").toLowerCase();
const ALLOWED_ORIGINS = (Deno.env.get("WEBAUTHN_ALLOWED_ORIGINS") || "")
  .split(",").map((v) => v.trim()).filter(Boolean);
const RP_NAME = "Digi Kart Digitals";

type JsonRecord = Record<string, unknown>;

function base64UrlToBytes(value: string): Uint8Array {
  const input = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = input + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function bytesToBase64Url(value: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < value.length; offset += 0x8000) {
    binary += String.fromCharCode(...value.subarray(offset, Math.min(offset + 0x8000, value.length)));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function jsonResponse(body: JsonRecord, status = 200, origin = "") {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    },
  });
}

function webauthnContext(request: Request) {
  const origin = request.headers.get("origin") || "";
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) {
    throw new Error("ఈ App Origin WEBAUTHN_ALLOWED_ORIGINS‌లో అనుమతించబడలేదు.");
  }
  if (!WEBAUTHN_RP_ID) throw new Error("WEBAUTHN_RP_ID Supabase Secret configure చేయాలి.");
  const parsed = new URL(origin);
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") {
    throw new Error("WebAuthn కోసం HTTPS అవసరం.");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== WEBAUTHN_RP_ID && !hostname.endsWith(`.${WEBAUTHN_RP_ID}`)) {
    throw new Error("App Origin మరియు WEBAUTHN_RP_ID సరిపోలడం లేదు.");
  }
  return { origin, rpID: WEBAUTHN_RP_ID };
}

async function getIdentity(request: Request) {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Supabase Edge Function Secrets configure కాలేదు.");
  }
  const authorization = request.headers.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) throw new Error("Employee Login Session అవసరం.");
  const token = authorization.slice(7);
  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userData.user) throw new Error("Employee Login Session చెల్లదు.");
  const { data: employeeId, error: employeeError } = await userClient.rpc("current_employee_id");
  if (employeeError || !employeeId) throw new Error("Active Employee Profile కనుగొనబడలేదు.");

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: employee, error: profileError } = await admin
    .from("employees").select("id, employee_code, full_name, status").eq("id", employeeId).maybeSingle();
  if (profileError || !employee || employee.status !== "active") throw new Error("Employee Account Active‌లో లేదు.");
  return { admin, employee };
}

async function getActivePasskeys(admin: ReturnType<typeof createClient>, employeeId: string) {
  const { data: sessions, error: sessionError } = await admin
    .from("device_sessions").select("id")
    .eq("employee_id", employeeId).eq("approval_status", "approved").is("revoked_at", null);
  if (sessionError) throw sessionError;
  const sessionIds = (sessions || []).map((row: { id: string }) => row.id);
  if (!sessionIds.length) return [];
  const { data: passkeys, error } = await admin
    .from("employee_device_passkeys")
    .select("id, device_session_id, credential_id, public_key, sign_count, transports, device_type, backed_up")
    .eq("employee_id", employeeId).in("device_session_id", sessionIds).is("revoked_at", null);
  if (error) throw error;
  return passkeys || [];
}

async function saveChallenge(admin: ReturnType<typeof createClient>, employeeId: string, purpose: string, challenge: string, deviceSessionId: string | null) {
  await admin.from("employee_device_webauthn_challenges").delete().lt("expires_at", new Date().toISOString());
  const { error } = await admin.from("employee_device_webauthn_challenges").insert({
    employee_id: employeeId,
    device_session_id: deviceSessionId,
    purpose,
    challenge,
    expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  });
  if (error) throw error;
}

async function consumeChallenge(admin: ReturnType<typeof createClient>, employeeId: string, purpose: string, response: JsonRecord) {
  const responseBody = response.response as JsonRecord | undefined;
  const clientData = String(responseBody?.clientDataJSON || "");
  if (!clientData) throw new Error("WebAuthn clientDataJSON అందలేదు.");
  const clientDataJSON = JSON.parse(new TextDecoder().decode(base64UrlToBytes(clientData)));
  const challenge = String(clientDataJSON.challenge || "");
  if (!challenge) throw new Error("WebAuthn Challenge అందలేదు.");
  const { data, error } = await admin.from("employee_device_webauthn_challenges")
    .update({ consumed_at: new Date().toISOString() })
    .eq("employee_id", employeeId).eq("purpose", purpose).eq("challenge", challenge)
    .is("consumed_at", null).gt("expires_at", new Date().toISOString())
    .select("id, device_session_id, challenge").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("WebAuthn Challenge గడువు ముగిసింది లేదా ఇప్పటికే ఉపయోగించారు. మళ్లీ ప్రయత్నించండి.");
  return data;
}

Deno.serve(async (request: Request) => {
  let origin = request.headers.get("origin") || "";
  try {
    if (request.method === "OPTIONS") {
      if (!ALLOWED_ORIGINS.includes(origin)) return new Response("Forbidden origin", { status: 403 });
      return new Response("ok", { headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Vary": "Origin",
      }});
    }
    if (request.method !== "POST") return jsonResponse({ message: "Method not allowed" }, 405, origin);
    const { origin: verifiedOrigin, rpID } = webauthnContext(request);
    origin = verifiedOrigin;
    const { admin, employee } = await getIdentity(request);
    const body = await request.json() as JsonRecord;
    const action = String(body.action || "");

    if (action === "status") {
      const passkeys = await getActivePasskeys(admin, employee.id);
      return jsonResponse({ available: passkeys.length > 0 }, 200, origin);
    }

    if (action === "registration-options") {
      const deviceSessionId = String(body.device_session_id || "");
      if (!deviceSessionId) throw new Error("Approved Device Session ID అవసరం.");
      const { data: deviceSession, error: deviceError } = await admin.from("device_sessions")
        .select("id").eq("id", deviceSessionId).eq("employee_id", employee.id)
        .eq("approval_status", "approved").is("revoked_at", null).maybeSingle();
      if (deviceError || !deviceSession) throw new Error("ఈ పరికరానికి Admin Approval Active‌లో లేదు.");
      const { data: oldPasskeys, error: passkeyError } = await admin.from("employee_device_passkeys")
        .select("credential_id, transports").eq("employee_id", employee.id).is("revoked_at", null);
      if (passkeyError) throw passkeyError;
      const options = await generateRegistrationOptions({
        rpName: RP_NAME,
        rpID,
        userID: new TextEncoder().encode(employee.id),
        userName: employee.employee_code,
        userDisplayName: employee.full_name,
        attestationType: "none",
        timeout: 60000,
        supportedAlgorithmIDs: [-7, -257],
        excludeCredentials: (oldPasskeys || []).map((item: { credential_id: string; transports: string[] }) => ({
          id: item.credential_id,
          transports: item.transports || [],
        })),
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          residentKey: "discouraged",
          userVerification: "required",
        },
      });
      await saveChallenge(admin, employee.id, "registration", options.challenge, deviceSessionId);
      return jsonResponse({ options }, 200, origin);
    }

    if (action === "registration-verify") {
      const response = body.response as JsonRecord;
      const challengeRow = await consumeChallenge(admin, employee.id, "registration", response);
      const requestedSessionId = String(body.device_session_id || "");
      if (!requestedSessionId || requestedSessionId !== challengeRow.device_session_id) throw new Error("Device Session mismatch.");
      const { data: deviceSession, error: deviceError } = await admin.from("device_sessions")
        .select("id").eq("id", requestedSessionId).eq("employee_id", employee.id)
        .eq("approval_status", "approved").is("revoked_at", null).maybeSingle();
      if (deviceError || !deviceSession) throw new Error("Admin Approved Device ప్రస్తుతం Active‌లో లేదు.");
      const verification = await verifyRegistrationResponse({
        response: response as never,
        expectedChallenge: challengeRow.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
      if (!verification.verified || !verification.registrationInfo) throw new Error("Fingerprint Passkey Registration verify కాలేదు.");
      const info = verification.registrationInfo;
      const credential = info.credential;
      if (info.credentialDeviceType !== "singleDevice") {
        throw new Error("ఈ మొబైల్ Single-device Passkey ఇవ్వలేదు. Android Screen Lock / Fingerprint Platform Authenticator‌ను ఉపయోగించండి; synced Passkey అనుమతించబడదు.");
      }
      const { error: insertError } = await admin.from("employee_device_passkeys").insert({
        employee_id: employee.id,
        device_session_id: requestedSessionId,
        credential_id: credential.id,
        public_key: bytesToBase64Url(credential.publicKey),
        sign_count: credential.counter,
        transports: credential.transports || [],
        device_type: info.credentialDeviceType,
        backed_up: info.credentialBackedUp,
      });
      if (insertError) throw insertError;
      return jsonResponse({ verified: true }, 200, origin);
    }

    if (action === "authentication-options") {
      const passkeys = await getActivePasskeys(admin, employee.id);
      if (!passkeys.length) return jsonResponse({ status: "not_registered", message: "ఈ Employee కోసం Active Fingerprint Passkey లేదు." }, 200, origin);
      const options = await generateAuthenticationOptions({
        rpID,
        timeout: 60000,
        userVerification: "required",
        allowCredentials: passkeys.map((item: { credential_id: string; transports: string[] }) => ({
          id: item.credential_id,
          transports: item.transports || [],
        })),
      });
      await saveChallenge(admin, employee.id, "authentication", options.challenge, null);
      return jsonResponse({ options }, 200, origin);
    }

    if (action === "authentication-verify") {
      const response = body.response as JsonRecord;
      const challengeRow = await consumeChallenge(admin, employee.id, "authentication", response);
      const credentialId = String(response.id || "");
      if (!credentialId) throw new Error("Credential ID అందలేదు.");
      const { data: passkey, error: passkeyError } = await admin.from("employee_device_passkeys")
        .select("id, device_session_id, credential_id, public_key, sign_count, transports")
        .eq("employee_id", employee.id).eq("credential_id", credentialId).is("revoked_at", null).maybeSingle();
      if (passkeyError || !passkey) throw new Error("ఈ Fingerprint Passkey Employee‌కు నమోదు కాలేదు.");
      const { data: deviceSession, error: deviceError } = await admin.from("device_sessions")
        .select("id").eq("id", passkey.device_session_id).eq("employee_id", employee.id)
        .eq("approval_status", "approved").is("revoked_at", null).maybeSingle();
      if (deviceError || !deviceSession) throw new Error("ఈ Passkey‌కు సంబంధించిన Device Approval Revoked అయింది.");
      const verification = await verifyAuthenticationResponse({
        response: response as never,
        expectedChallenge: challengeRow.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: passkey.credential_id,
          publicKey: base64UrlToBytes(passkey.public_key),
          counter: Number(passkey.sign_count || 0),
          transports: passkey.transports || [],
        },
      });
      if (!verification.verified) throw new Error("Fingerprint Signature Verification విఫలమైంది.");
      const { error: updateError } = await admin.from("employee_device_passkeys")
        .update({ sign_count: verification.authenticationInfo.newCounter, last_used_at: new Date().toISOString() })
        .eq("id", passkey.id);
      if (updateError) throw updateError;
      return jsonResponse({ verified: true, device_session_id: passkey.device_session_id }, 200, origin);
    }

    return jsonResponse({ message: "Unknown passkey action" }, 400, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected passkey service error";
    const safeOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : "";
    return jsonResponse({ message }, 400, safeOrigin);
  }
});
