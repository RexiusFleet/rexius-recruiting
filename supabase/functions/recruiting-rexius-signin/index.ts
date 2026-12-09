// Rexius Recruiter: sign-in through the Rexius company app (2026-12-10).
//
// The Rexius app opens the tracker with ?code=<one-time code>. The page posts that code here.
// This function exchanges it with the Rexius auth API server to server, reads the employee number
// from the reply, looks up recruiting.profiles by employee_id, and returns a one-time magic-link
// token for that person's own login (generateLink type "magiclink": no email is sent). The page
// redeems it with verifyOtp({token_hash, type: "magiclink"}) and carries on as after a password
// sign-in, so row-level security sees the person's own login and role.
//
// It replaces the browser flow added in commits bb7d9b7 and c2dd568, where the page fetched the
// Rexius token itself: that token is always for one shared login with an HR profile, and the
// employee number came back beside it unsigned, so everyone who came in that way was HR.
//
// Rules (README "What the Rexius sign-in created"):
//   - Only people with a tracker profile whose employee_id matches get in; anyone else gets
//     "You don't have access to Rexius Recruiter." Nothing here creates a login or a profile.
//   - A profile still holding an admin's temporary password is refused (current_role() gives it
//     nothing until the password is changed); the person signs in with it once on the page.
//   - Password sign-in stays (admins keep it, as decided 2026-12-10).
//   - Nothing from the Rexius reply is stored or logged: the token, the refresh code and the
//     projectKey are dropped once the reply is read; the code is never logged. Only outcomes are.
//
// Request:  POST /functions/v1/recruiting-rexius-signin   {"code": "<one-time code>"}
//   No session needed (it runs before one exists): deploy with --no-verify-jwt.
// Response: JSON.
//   200 {token_hash, type: "magiclink"}
//   400 bad_code, 401 refused (Rexius said no or the code expired), 403 no_access,
//   409 temp_password, 502 unreachable, 500 failed; each {error, reason}. 405 not POST.
//
// Environment:
//   REXIUS_AUTH_ENDPOINT   optional; default https://app.rexius.com/API/authAPI.php (a local stub in tests)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   injected by Supabase

import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import { ENDPOINT, signIn } from "../_shared/rexius-signin.mjs";

const FUNCTION = "recruiting-rexius-signin";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });
}

function env(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v && v.trim() ? v.trim() : undefined;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });

  const url = env("SUPABASE_URL"), serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    console.error(`[${FUNCTION}] not configured`);
    return json(503, { error: "Sign-in through the Rexius app is not set up yet. Sign in below." });
  }
  let body: unknown = null;
  try { body = await req.json(); } catch { /* signIn refuses it */ }

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const r = await signIn(body, {
      endpoint: env("REXIUS_AUTH_ENDPOINT") ?? ENDPOINT,
      findProfile: async (employeeId: string) => {
        const q = await admin.schema("recruiting").from("profiles")
          .select("user_id, role, must_change_password").eq("employee_id", employeeId).maybeSingle();
        if (q.error) throw new Error(`profile lookup: ${q.error.message}`);
        return q.data;
      },
      emailOf: async (userId: string) => {
        const u = await admin.auth.admin.getUserById(userId);
        if (u.error) throw new Error(`login lookup: ${u.error.message}`);
        return u.data?.user?.email ?? null;
      },
      magicLink: async (email: string) => {
        const l = await admin.auth.admin.generateLink({ type: "magiclink", email });
        if (l.error) throw new Error(`magic link: ${l.error.message}`);
        return l.data?.properties?.hashed_token ?? null;
      },
    });
    console.log(`[${FUNCTION}] ${r.outcome}`);
    return json(r.status, r.body);
  } catch (e) {
    console.error(`[${FUNCTION}] ${e instanceof Error ? e.message : "error"}`);
    return json(500, { error: "Could not sign you in. Try again, or sign in below.", reason: "failed" });
  }
});
