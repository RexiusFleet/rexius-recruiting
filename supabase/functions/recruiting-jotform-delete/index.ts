// Rexius Recruiter: delete applications from the tracker and from Jotform too (2026-12-09).
//
// Staff delete an application from the tracker in the browser (spam, a test, a duplicate); the
// submission then stays in Jotform and is never imported again. When they tick "Also delete from
// Jotform", the page calls this function instead, which removes the submission from Jotform and
// then the application from the tracker. It is the only code in the project that changes
// anything in Jotform.
//
// Request:  POST /functions/v1/recruiting-jotform-delete   { "application_ids": ["<uuid>", ...] }
//   1 to 25 applications (MAX_PER_REQUEST); the page sends larger selections in parts.
//   `Authorization: Bearer <the user's Supabase JWT>`. An admin with a two-factor session,
//   checked through recruiting.current_role() like every table policy. Admins only since
//   2026-12-09 (HR too for the first few hours): a delete through Jotform's API is permanent,
//   so it is kept to admins. HR still delete an application from the tracker alone, in the
//   browser, which leaves the submission in Jotform. The gateway's JWT check is off (`verify_jwt =
//   false`), as for the other tracker functions; the function checks itself.
//
// For each application, in the order given:
//   1. it must be one that came through Jotform, with its submission id and form on the row;
//   2. Jotform: look at the submission, then delete it (../_shared/jotform-delete.mjs). A
//      submission of another form than the tracker's is never touched;
//   3. once the submission is gone from Jotform (deleted now, already in its Trash, or no longer
//      there), the application is deleted from the tracker AS THE CALLER, so row-level security
//      decides and the before-delete trigger records who did it and queues the files for the
//      daily purge; then recruiting.deleted_applications is stamped with what happened in Jotform.
//   Jotform comes first: when Jotform refuses, the application stays in the tracker and the
//   caller can still delete it there alone.
//
// Response: JSON, always.
//   200 {results: [{id, jotform, tracker, reason?}], stopped?}
//       jotform: deleted | already_trashed | not_found | wrong_form | refused | limit | error |
//                not_jotform (typed in from paper) | skipped (after a stop, or not found here)
//       tracker: deleted | kept | missing (no such application: someone else deleted it first)
//       stopped: "refused" (Jotform rejected the key, or the key cannot delete) or "limit" (the
//                account's daily API calls are used up); the applications after it were not tried.
//   400 bad body, 401 no or bad session, 403 not an admin, 405 not POST, 503 not configured.
//
// Deleting through Jotform's API is permanent: the submission does not go to Jotform's Trash and
// cannot be restored (../_shared/jotform-delete.mjs has what was seen). The window that calls
// this says so before staff confirm. Nothing about an applicant is read, returned or logged
// here: ids and outcomes only.
//
// Environment (Edge Function secrets, never in code or config):
//   JOTFORM_API_KEY_FULL  optional; a Jotform key with full access, used only by this function.
//                         Without it the function uses JOTFORM_API_KEY, which works only if
//                         that key has full access (a read-only key is refused by Jotform, and
//                         then nothing is deleted anywhere).
//   JOTFORM_API_KEY       the webhook's key; the fallback above
//   JOTFORM_API_BASE      optional; default https://api.jotform.com (EU: https://eu-api.jotform.com;
//                         the local stub in scripts/webhook-test/stub-jotform.mjs for tests)
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY   injected by Supabase

import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import { checkRequest, GONE, removeFromJotform, STOPS } from "../_shared/jotform-delete.mjs";

const FUNCTION = "recruiting-jotform-delete";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

type Json = Record<string, unknown>;

function json(status: number, body: Json): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}

function env(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v && v.trim() ? v.trim() : undefined;
}

interface Result { id: string; jotform: string; tracker: "deleted" | "kept" | "missing"; reason?: string }

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });

  const supabaseUrl = env("SUPABASE_URL");
  const anonKey = env("SUPABASE_ANON_KEY");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const apiKey = env("JOTFORM_API_KEY_FULL") ?? env("JOTFORM_API_KEY");
  const base = (env("JOTFORM_API_BASE") ?? "https://api.jotform.com").replace(/\/$/, "");
  if (!supabaseUrl || !anonKey || !serviceKey) return json(503, { error: "function not configured (Supabase environment)" });
  if (!apiKey) return json(503, { error: "function not configured (JOTFORM_API_KEY_FULL or JOTFORM_API_KEY)" });

  // 1. Who is calling: admin or hr with a two-factor session, nobody else.
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json(401, { error: "sign in first" });
  const asUser = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const who = await asUser.auth.getUser(token);
  if (who.error || !who.data.user) return json(401, { error: "invalid session" });
  const role = await asUser.schema("recruiting").rpc("current_role");
  if (role.error) { console.error(`[${FUNCTION}] current_role: ${role.error.message}`); return json(500, { error: "could not check your role" }); }
  if (role.data !== "admin") return json(403, { error: "only an admin can delete an application from Jotform" });
  const userId = who.data.user.id;

  // 2. Which applications.
  let body: unknown;
  try { body = await req.json(); } catch { return json(400, { error: "body must be JSON" }); }
  const checked = checkRequest(body);
  if ("error" in checked) return json(400, { error: checked.error as string });
  const ids = checked.ids as string[];

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } }).schema("recruiting");
  const apps = await db.from("applications").select("id, origin, jotform_submission_id, form_id").in("id", ids);
  if (apps.error) { console.error(`[${FUNCTION}] applications: ${apps.error.message}`); return json(500, { error: "could not read the applications" }); }
  const forms = await db.from("forms").select("id, jotform_form_id");
  if (forms.error) { console.error(`[${FUNCTION}] forms: ${forms.error.message}`); return json(500, { error: "could not read the forms" }); }
  const appById = new Map((apps.data ?? []).map((a) => [String(a.id), a]));
  const formIdOf = new Map((forms.data ?? []).map((f) => [String(f.id), String(f.jotform_form_id ?? "")]));

  // 3. One at a time: Jotform first, then the tracker.
  const results: Result[] = [];
  let stopped: string | undefined;
  for (const id of ids) {
    const app = appById.get(id);
    if (!app) { results.push({ id, jotform: "skipped", tracker: "missing" }); continue; }
    if (stopped) { results.push({ id, jotform: "skipped", tracker: "kept" }); continue; }
    if (app.origin !== "jotform" || !app.jotform_submission_id) { results.push({ id, jotform: "not_jotform", tracker: "kept" }); continue; }

    const removal = await removeFromJotform(fetch, base, apiKey, {
      submissionId: String(app.jotform_submission_id),
      formId: formIdOf.get(String(app.form_id)) ?? "",
    });
    if (!GONE.includes(removal.outcome)) {
      if (STOPS.includes(removal.outcome)) stopped = removal.outcome;
      results.push({ id, jotform: removal.outcome, tracker: "kept", reason: removal.detail });
      continue;
    }

    // Gone from Jotform: now the tracker, as the caller.
    const del = await asUser.schema("recruiting").from("applications").delete().eq("id", id).select("id");
    if (del.error || !del.data?.length) {
      if (del.error) console.error(`[${FUNCTION}] delete ${id}: ${del.error.message}`);
      results.push({ id, jotform: removal.outcome, tracker: "kept", reason: "it left Jotform, but the tracker did not delete it; delete it here again" });
      continue;
    }
    const stamp = await db.from("deleted_applications")
      .update({ jotform_removed_at: new Date().toISOString(), jotform_removed_by: userId, jotform_removal: removal.outcome })
      .eq("application_id", id);
    if (stamp.error) console.error(`[${FUNCTION}] stamp ${id}: ${stamp.error.message}`);
    results.push({ id, jotform: removal.outcome, tracker: "deleted" });
  }

  const gone = results.filter((r) => r.tracker === "deleted").length;
  console.log(`[${FUNCTION}] ${gone} of ${ids.length} deleted${stopped ? `; stopped: ${stopped}` : ""}`);
  return json(200, stopped ? { results, stopped } : { results });
});
