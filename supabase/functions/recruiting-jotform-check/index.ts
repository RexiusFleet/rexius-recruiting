// recruiting-jotform-check: the hourly safety net behind the Jotform webhook.
//
// The webhook (recruiting-jotform-webhook) imports a submission when Jotform calls it. If that
// call never comes, fails, or the resume copy after it fails, nothing else would notice. Once an
// hour (pg_cron -> recruiting.request_jotform_check() -> pg_net -> this function) this function:
//
//   1. lists the last WINDOW_DAYS days of submissions on every active form from Jotform's REST
//      API (newest first, 100 at a time, stopping at the first page that reaches past the window);
//   2. imports any the tracker does not have, with the same cleaning as the webhook and the
//      backfill (../_shared/clean.mjs), skipping Jotform's trash and submissions deleted from the
//      tracker on purpose (recruiting.purged_submissions);
//   3. copies resumes and portfolios that never arrived for applications it already has
//      (not for one whose files the six-month retention removed, and not for one imported in
//      the last 15 minutes, whose files may still be on their way from the webhook);
//   4. writes one row to recruiting.jotform_check_runs: what it imported, how many files it
//      copied, and what it could not do. The tracker shows admins and HR a notice from these
//      rows (web/app.js checkIntake). Runs older than 60 days are deleted.
//
// Since 2026-12-30 it also keeps each active form's question list (recruiting.forms.questions)
// current, between steps 1 and 2: the newest submission listed carries the form's whole current
// question list beside its answers, and what is new, reworded or moved is merged into the stored
// copy, so an answer to a question Rexius added to a form later shows under its wording and not
// as "Question 396". Question details only, no extra call to Jotform, nothing ever dropped, no
// field map touched; a failure here is logged and never stops the import.
//
// The rules for 2 and 3 are pure functions in ../_shared/intake.mjs, and the question list's in
// ../_shared/form-questions.mjs (npm run jotform-check:test).
//
// Request:  POST, JSON body {} (or {"days": n} for a longer look back, at most 31), header
//           x-market-check-secret with the value of MARKET_CHECK_SECRET (the shared secret the
//           market-check and retention jobs already use). No browser route.
// Response: 200 {run_id, ok, imported, files_copied, problems, questions_updated}; 401 bad secret;
//           503 not configured. questions_updated lists, per form whose question list changed,
//           the question ids added, reworded, removed and restored (ids only).
//
// Environment (Edge Function secrets, all already set for the other functions):
//   MARKET_CHECK_SECRET, JOTFORM_API_KEY; optional JOTFORM_API_BASE, JOTFORM_TIMEZONE
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   injected by Supabase
//
// Logs and run rows carry form, submission and application IDs and file names only, never
// answers, applicant names or secrets.

import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import { JOTFORM_CLOCK } from "../_shared/clean.mjs";
import { copySubmissionFiles, planCheck } from "../_shared/intake.mjs";
import { mergeQuestions, questionsSeen } from "../_shared/form-questions.mjs";

const FUNCTION = "recruiting-jotform-check";
const WINDOW_DAYS = 7;
const PAGE = 100;
const MAX_PAGES = 20;          // 2,000 submissions a form a run: far above a week of applications
const MAX_FILE_COPIES = 40;    // per run, so a run stays well inside the function's time limit
const TIME_BUDGET_MS = 110_000;
const KEEP_RUNS_DAYS = 60;

type Json = Record<string, unknown>;
type Problem = { kind: "form" | "import" | "file"; form?: string; submission_id?: string; application_id?: string; name?: string; reason: string };

function json(status: number, body: Json): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function env(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v && v.trim() ? v.trim() : undefined;
}
/** Compare two strings without leaking their length or where they differ through timing. */
function secretsMatch(given: string | null, expected: string): boolean {
  if (!given) return false;
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

// Same conventions as the webhook: APIKEY header, JSON envelope { responseCode, message,
// content, resultSet, "limit-left" }, 15-second timeout per attempt, retry on 429 and 5xx.
async function jotformGet(base: string, apiKey: string, path: string, params: Record<string, string | number>): Promise<Json> {
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  let delay = 800;
  for (let attempt = 1; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetch(url, { headers: { APIKEY: apiKey, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      if (attempt >= 3) throw new Error(`${path}: ${(err as Error).message}`);
    }
    if (res && (res.ok || attempt >= 3 || !(res.status === 429 || res.status >= 500))) {
      const text = await res.text();
      let body: Json;
      try { body = JSON.parse(text); } catch { throw new Error(`${path}: HTTP ${res.status}, non-JSON body`); }
      const code = Number(body.responseCode ?? res.status);
      if (!res.ok || code !== 200) throw new Error(`${path}: HTTP ${res.status} responseCode ${code}: ${String(body.message ?? "").slice(0, 200)}`);
      return body;
    }
    await res?.body?.cancel();
    await new Promise((r) => setTimeout(r, delay)); delay *= 2;
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const log = (msg: string) => console.log(`[${FUNCTION}] ${msg}`);
  const warn = (msg: string) => console.warn(`[${FUNCTION}] ${msg}`);

  const supabaseUrl = env("SUPABASE_URL"), serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const expected = env("MARKET_CHECK_SECRET"), apiKey = env("JOTFORM_API_KEY");
  if (!supabaseUrl || !serviceKey || !expected || !apiKey) {
    const missing = [["SUPABASE_URL", supabaseUrl], ["SUPABASE_SERVICE_ROLE_KEY", serviceKey], ["MARKET_CHECK_SECRET", expected], ["JOTFORM_API_KEY", apiKey]]
      .filter(([, v]) => !v).map(([k]) => k);
    warn(`not configured: missing ${missing.join(", ")}`);
    return json(503, { error: "function not configured", missing });
  }
  if (!secretsMatch(req.headers.get("x-market-check-secret"), expected)) {
    warn("rejected: bad or missing secret");
    return json(401, { error: "unauthorised" });
  }
  let days = WINDOW_DAYS;
  try {
    const body = await req.json();
    if (Number.isInteger(body?.days) && body.days >= 1 && body.days <= 31) days = body.days;
  } catch { /* empty body: defaults */ }

  const started = Date.now();
  const now = new Date();
  const windowStart = new Date(now.getTime() - days * 86_400_000);
  const base = (env("JOTFORM_API_BASE") ?? "https://api.jotform.com").replace(/\/$/, "");
  const timeZone = env("JOTFORM_TIMEZONE") ?? JOTFORM_CLOCK;

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    db: { schema: "recruiting" },
  });
  const db = supabase.schema("recruiting");

  const runIns = await db.from("jotform_check_runs").insert({ window_days: days }).select("id").single();
  if (runIns.error) { warn(`could not start a run row: ${runIns.error.message}`); return json(500, { error: "could not record the run" }); }
  const runId = runIns.data.id as number;

  const problems: Problem[] = [];
  const imported: { application_id: string; submission_id: string; form: string }[] = [];
  let formsChecked = 0, seen = 0, filesCopied = 0, fileBudget = MAX_FILE_COPIES, limitLeft: number | null = null;
  let error: string | null = null, outOfTime = false;
  const questionsUpdated: { form: string; added: string[]; reworded: string[]; moved: number; removed: string[]; restored: string[] }[] = [];

  try {
    const forms = await db.from("forms").select("id, jotform_form_id, label, language, default_location, questions, field_map, is_active").eq("is_active", true);
    if (forms.error) throw new Error(`select forms: ${forms.error.message}`);
    const positions = await db.from("positions").select("id, title, location, jotform_option_label");
    if (positions.error) throw new Error(`select positions: ${positions.error.message}`);

    for (const form of forms.data ?? []) {
      if (Date.now() - started > TIME_BUDGET_MS) { outOfTime = true; break; }
      const formId = String(form.jotform_form_id);

      // 1. Recent submissions, newest first.
      const submissions: Json[] = [];
      try {
        for (let page = 0; page < MAX_PAGES; page++) {
          const body = await jotformGet(base, apiKey, `/form/${formId}/submissions`, { limit: PAGE, offset: page * PAGE, orderby: "created_at" });
          if (body["limit-left"] != null) limitLeft = Number(body["limit-left"]);
          const rows = Array.isArray(body.content) ? body.content as Json[] : [];
          submissions.push(...rows);
          if (rows.length < PAGE) break;
          // Jotform lists newest first: once a page ends before the window, the rest are older.
          const last = rows[rows.length - 1];
          const plan = planCheck({ submissions: [last], form, positions: [], known: new Map(), purged: new Set(), storedPaths: new Set(), now, windowStart, timeZone });
          if (plan.counts.old) break;
        }
      } catch (err) {
        problems.push({ kind: "form", form: formId, reason: (err as Error).message.slice(0, 300) });
        warn(`form ${formId}: ${(err as Error).message}`);
        continue;
      }
      formsChecked++;
      const ids = [...new Set(submissions.map((s) => String(s.id ?? "")).filter((id) => /^\d+$/.test(id)))];

      // 1b. The form's question list as the newest submission carries it (the form as it stands
      // now): new questions, new wording, new places. Question details only, never an answer.
      // Whatever goes wrong here is logged and the check carries on with the list it had.
      try {
        const newest = submissions.find((s) => s && typeof s.answers === "object" && s.answers);
        const merged = mergeQuestions(form.questions, questionsSeen(newest));
        if (merged.changed) {
          const up = await db.from("forms").update({ questions: merged.questions }).eq("id", form.id);
          if (up.error) throw new Error(up.error.message);
          form.questions = merged.questions;
          questionsUpdated.push({ form: formId, added: merged.added, reworded: merged.reworded, moved: merged.moved, removed: merged.removed, restored: merged.restored });
          log(`form ${formId}: question list updated: added [${merged.added.join(",")}], reworded [${merged.reworded.join(",")}], moved ${merged.moved}, removed [${merged.removed.join(",")}], restored [${merged.restored.join(",")}]`);
        }
      } catch (err) {
        warn(`form ${formId}: question list not updated: ${(err as Error).message}`);
      }

      // 2. What the tracker already holds for them.
      const known = new Map<string, { id: string; files_purged_at: string | null; imported_at: string | null }>();
      const purged = new Set<string>();
      const storedPaths = new Set<string>();
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const apps = await db.from("applications").select("id, jotform_submission_id, files_purged_at, imported_at").in("jotform_submission_id", chunk);
        if (apps.error) throw new Error(`select applications: ${apps.error.message}`);
        for (const a of apps.data ?? []) known.set(a.jotform_submission_id, a);
        const gone = await db.from("purged_submissions").select("jotform_submission_id").in("jotform_submission_id", chunk);
        if (gone.error) throw new Error(`select purged_submissions: ${gone.error.message}`);
        for (const p of gone.data ?? []) purged.add(p.jotform_submission_id);
      }
      const appIds = [...known.values()].map((a) => a.id);
      for (let i = 0; i < appIds.length; i += 200) {
        const files = await db.from("application_files").select("storage_path").in("application_id", appIds.slice(i, i + 200));
        if (files.error) throw new Error(`select application_files: ${files.error.message}`);
        for (const f of files.data ?? []) storedPaths.add(f.storage_path);
      }

      const plan = planCheck({ submissions, form, positions: positions.data ?? [], known, purged, storedPaths, now, windowStart, timeZone });
      seen += plan.counts.seen;
      problems.push(...plan.problems.map((p) => ({ ...p, form: formId }) as Problem));

      // 3. Submissions the webhook never brought in.
      for (const { row, files } of plan.imports) {
        const sid = row.jotform_submission_id as string;
        const ins = await db.from("applications").insert(row).select("id").single();
        let applicationId: string | null = null;
        if (ins.error) {
          if (ins.error.code === "23505") { log(`form ${formId} submission ${sid}: arrived through the webhook meanwhile`); continue; }
          problems.push({ kind: "import", form: formId, submission_id: sid, reason: ins.error.message.slice(0, 300) });
          warn(`form ${formId} submission ${sid}: insert: ${ins.error.message}`);
          continue;
        }
        applicationId = ins.data.id as string;
        imported.push({ application_id: applicationId, submission_id: sid, form: formId });
        log(`form ${formId} submission ${sid}: imported as application ${applicationId} (the webhook had not)`);
        if (files.length) plan.fileRetries.push({ applicationId, submissionId: sid, files });
      }

      // 4. Files that never arrived.
      for (const job of plan.fileRetries) {
        if (fileBudget <= 0 || Date.now() - started > TIME_BUDGET_MS) { outOfTime = true; break; }
        const todo = job.files.slice(0, fileBudget);
        fileBudget -= todo.length;
        const r = await copySubmissionFiles(supabase, apiKey, { jotformFormId: formId, submissionId: job.submissionId, applicationId: job.applicationId, files: todo });
        filesCopied += r.copied;
        for (const f of r.failed) {
          problems.push({ kind: "file", form: formId, submission_id: job.submissionId, application_id: job.applicationId, name: f.name, reason: f.reason.slice(0, 300) });
          warn(`form ${formId} submission ${job.submissionId}: file ${f.name}: ${f.reason}`);
        }
      }
    }
  } catch (err) {
    error = (err as Error).message.slice(0, 500);
    warn(error);
  }
  if (outOfTime) problems.push({ kind: "form", reason: "ran out of time; the next run carries on" });

  const ok = !error && !problems.some((p) => p.kind === "form");
  const done = await db.from("jotform_check_runs").update({
    finished_at: new Date().toISOString(), ok, forms_checked: formsChecked, submissions_seen: seen,
    imported, files_copied: filesCopied, problems, jotform_calls_left: limitLeft, error,
  }).eq("id", runId);
  if (done.error) warn(`could not finish run ${runId}: ${done.error.message}`);
  await db.from("jotform_check_runs").delete().lt("ran_at", new Date(now.getTime() - KEEP_RUNS_DAYS * 86_400_000).toISOString());

  log(`run ${runId}: ${formsChecked} form(s), ${seen} submission(s) seen, ${imported.length} imported, ${filesCopied} file(s) copied, ${problems.length} problem(s)${error ? `, error: ${error}` : ""}`);
  return json(200, { run_id: runId, ok, imported: imported.length, files_copied: filesCopied, problems: problems.length, questions_updated: questionsUpdated });
});
