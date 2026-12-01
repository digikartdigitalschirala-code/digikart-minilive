
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return response({ success: false, error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !anonKey || !serviceKey) {
    return response({ success: false, error: "Server configuration missing" }, 500);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return response({ success: false, error: "Authentication required" }, 401);
  }

  const token = authHeader.slice(7);

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // Verify the caller's JWT.
    const { data: authData, error: authError } =
      await authClient.auth.getUser(token);

    if (authError || !authData.user) {
      return response({ success: false, error: "Invalid login session" }, 401);
    }

    const callerAuthId = authData.user.id;

    // Resolve the caller's employee profile.
    const { data: callerMapping, error: mappingError } = await adminClient
      .from("employee_auth")
      .select("employee_id")
      .eq("auth_user_id", callerAuthId)
      .maybeSingle();

    if (mappingError || !callerMapping) {
      return response({ success: false, error: "Admin account not found" }, 403);
    }

    const { data: callerEmployee, error: employeeError } = await adminClient
      .from("employees")
      .select("id, status")
      .eq("id", callerMapping.employee_id)
      .maybeSingle();

    if (employeeError || !callerEmployee || callerEmployee.status !== "active") {
      return response({ success: false, error: "Active Admin required" }, 403);
    }

    // Check the actual database role, not a browser-supplied role.
    const { data: roleAssignments, error: roleError } = await adminClient
      .from("employee_roles")
      .select("role_id")
      .eq("employee_id", callerEmployee.id);

    if (roleError || !roleAssignments?.length) {
      return response({ success: false, error: "Admin role not found" }, 403);
    }

    const roleIds = roleAssignments.map((item) => item.role_id);

    const { data: roles, error: rolesError } = await adminClient
      .from("roles")
      .select("role_code")
      .in("id", roleIds);

    if (rolesError || !roles?.some((role) => role.role_code === "admin")) {
      return response({ success: false, error: "Admin permission required" }, 403);
    }

    const payload = await req.json();

    const employeeId = String(payload.employeeId ?? "").trim().toUpperCase();
    const name = String(payload.name ?? "").trim();
    const mobileNumber = String(payload.mobileNumber ?? "").trim();
    const designation = String(payload.designation ?? "").trim();
    const roles = Array.isArray(payload.roles)
  ? [...new Set(payload.roles.map((r: unknown) => String(r).trim().toLowerCase()))]
  : [];
    const password = String(payload.password ?? "");
    const status = String(payload.status ?? "active").trim().toLowerCase();
    const salary = Number(payload.monthlySalary);

    if (!/^[A-Z0-9_-]{3,32}$/.test(employeeId)) {
      return response({ success: false, error: "Invalid Employee ID" }, 400);
    }

    if (!name || name.length > 120) {
      return response({ success: false, error: "Enter a valid employee name" }, 400);
    }

    if (!/^[0-9]{10}$/.test(mobileNumber)) {
      return response({ success: false, error: "Enter a valid 10-digit mobile number" }, 400);
    }

    if (!designation || designation.length > 100) {
      return response({ success: false, error: "Enter a valid designation" }, 400);
    }

    const allowedRoles = ["manager", "sales", "service", "accounts"];

if (
  roles.length === 0 ||
  roles.some((role) => !allowedRoles.includes(role))
) {
  return response({ success: false, error: "Select at least one valid employee role" }, 400);
}

    if (password.length < 8 || password.length > 72) {
      return response({ success: false, error: "Password must be 8 to 72 characters" }, 400);
    }

    if (!Number.isFinite(salary) || salary < 0 || salary > 10000000) {
      return response({ success: false, error: "Invalid monthly salary" }, 400);
    }

    if (!["active", "inactive"].includes(status)) {
      return response({ success: false, error: "Invalid employee status" }, 400);
    }

    const email = `${employeeId.toLowerCase()}@digikart.local`;

    // Create the Auth account on the server only.
    const { data: createdAuth, error: createAuthError } =
      await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });

    if (createAuthError || !createdAuth.user) {
      return response({
        success: false,
        error: createAuthError?.message || "Unable to create login account",
      }, 400);
    }

    // Create employee profile, auth mapping, role and audit log atomically.
    const { data: profile, error: profileError } = await adminClient.rpc(
      "provision_employee_profile",
      {
        p_employee_code: employeeId,
        p_full_name: name,
        p_designation: designation,
        p_mobile_number: mobileNumber,
        p_monthly_salary: salary,
        p_status: status,
        p_auth_user_id: createdAuth.user.id,
        p_role_codes: roles,
        p_provisioned_by: callerEmployee.id,
      },
    );

    if (profileError || !profile) {
      // Roll back the Auth account if database provisioning fails.
      await adminClient.auth.admin.deleteUser(createdAuth.user.id);

      return response({
        success: false,
        error: profileError?.message || "Employee profile creation failed",
      }, 400);
    }

    return response({
      success: true,
      message: "Employee account created successfully",
      employeeId,
      data: profile,
    });
  } catch (error) {
    return response({
      success: false,
      error: error instanceof Error ? error.message : "Unexpected server error",
    }, 500);
  }
});
