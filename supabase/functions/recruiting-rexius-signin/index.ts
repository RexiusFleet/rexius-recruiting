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
//   - A login without an email is refused, and the login must carry the same employee number in
//     app_metadata.rexius_emp_id (stamped by recruiting-users when an admin sets the number; no
//     stamp is refused too), so a number typed straight into profiles never lets anyone in.
//   - The log may name the employee number (not secret); never the code or the token.
//   - Password sign-in stays (admins keep it, as decided 2026-12-10).
//   - Nothing from the Rexius reply is stored or logged: the token, the refresh code and the
//     projectKey are dropped once the reply is read; the code is never logged. Only outcomes are.
//
// Request:  POST /functions/v1/recruiting-rexius-signin   {"code": "<one-time code>"}
//   No session needed (it runs before one exists): deploy with --no-verify-jwt.
// Response: JSON.
//   200 {token_hash, type}   type: generateLink's verification_type (normally "magiclink")
//   403 {error: "You don't have access to Rexius Recruiter."} for EVERY failure (no profile, no
//       role, bad employee number, temporary password, no email, a login tagged with another
//       employee number, Rexius refused or unreachable, bad code, an error here), so the answer
//       never shows which employee numbers exist; the log names the reason. 405 not POST.
// CORS: only https://rexiusfleet.github.io and http://localhost / 127.0.0.1 (any port).
// Session: a normal Supabase session, kept until sign-out; there is no re-check with Rexius.
//   Removing someone's role or profile ends their access at once through current_role().
//
// Environment:
//   REXIUS_AUTH_ENDPOINT   optional; default https://app.rexius.com/API/authAPI.php (a local stub in tests)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   injected by Supabase

import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import { corsOrigin, ENDPOINT, REFUSAL, signIn } from "../_shared/rexius-signin.mjs";

const FUNCTION = "recruiting-rexius-signin";

// Only the tracker's site (and localhost while developing) may call this from a browser.
function cors(req: Request): Record<string, string> {
  const h: Record<string, string> = {
    "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
    "access-control-allow-methods": "POST, OPTIONS",
    vary: "origin",
  };
  const o = corsOrigin(req.headers.get("origin"));
  if (o) h["access-control-allow-origin"] = o;
  return h;
}

function env(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v && v.trim() ? v.trim() : undefined;
}

Deno.serve(async (req: Request): Promise<Response> => {
  const CORS = cors(req);
  const json = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });

  const url = env("SUPABASE_URL"), serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    console.error(`[${FUNCTION}] not configured`);
    return json(REFUSAL.status, REFUSAL.body);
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
      loginOf: async (userId: string) => {
        const u = await admin.auth.admin.getUserById(userId);
        if (u.error) throw new Error(`login lookup: ${u.error.message}`);
        const user = u.data?.user;
        return user ? { email: user.email ?? null, app_metadata: user.app_metadata ?? {} } : null;
      },
      magicLink: async (email: string) => {
        const l = await admin.auth.admin.generateLink({ type: "magiclink", email });
        if (l.error) throw new Error(`magic link: ${l.error.message}`);
        const props = l.data?.properties;
        return props?.hashed_token ? { hash: props.hashed_token, type: props.verification_type ?? "magiclink" } : null;
      },
    });
    console.log(`[${FUNCTION}] ${r.outcome}`);
    return json(r.status, r.body);
  } catch (e) {
    console.error(`[${FUNCTION}] ${e instanceof Error ? e.message : "error"}`);
    return json(REFUSAL.status, REFUSAL.body);
  }
});
