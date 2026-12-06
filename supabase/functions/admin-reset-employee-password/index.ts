// supabase/functions/admin-reset-employee-password/index.ts
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ success: false, error: "Missing login token" }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const token = authHeader.slice("Bearer ".length);

    // Verify the caller's JWT and permission using the caller-scoped client.
    const caller = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await caller.auth.getUser(token);
    if (userError || !userData.user) return json({ success: false, error: "Invalid login session" }, 401);

    const { data: allowed, error: permissionError } = await caller.rpc("has_permission", {
      required_permission: "employees.manage",
    });
    if (permissionError || allowed !== true) return json({ success: false, error: "employees.manage permission required" }, 403);

    const { employeeId, newPassword } = await req.json();
    if (typeof employeeId !== "string" || !employeeId || typeof newPassword !== "string" || newPassword.length < 8) {
      return json({ success: false, error: "Employee and password (minimum 8 characters) are required" }, 400);
    }

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: link, error: linkError } = await admin
      .from("employee_auth")
      .select("auth_user_id")
      .eq("employee_id", employeeId)
      .maybeSingle();
    if (linkError) throw linkError;
    if (!link?.auth_user_id) return json({ success: false, error: "Employee login account not found" }, 404);

    const { error: updateError } = await admin.auth.admin.updateUserById(link.auth_user_id, {
      password: newPassword,
    });
    if (updateError) throw updateError;

    return json({ success: true });
  } catch (error) {
    return json({ success: false, error: error instanceof Error ? error.message : "Password reset failed" }, 500);
  }
});
