// Rexius Recruiter: removing one submission from Jotform (2026-12-09).
//
// Until now the tracker only ever read from Jotform. Staff who delete an application from the
// tracker (spam, a test, a duplicate) may now ask for the submission to leave Jotform as well,
// so it stops sitting in the Jotform inbox and its tables. This module is the one place that
// talks to Jotform for that; the Edge Function recruiting-jotform-delete decides who may ask.
//
// What Jotform does with a submission deleted through its API: it is gone for good, at once.
// It does NOT go to Jotform's Trash; the 30 days there are for a delete made by hand in Jotform's
// Inbox or Tables. Seen on 2026-12-09 after the first real deletes (the API answered 404 for
// each id and listed nothing as trashed), and Jotform support says the same ("Deleting a
// submission via API will permanently delete the entry", jotform.com/answers/2974604). A
// submission someone trashed by hand in Jotform still shows through the API with status
// "DELETED" while it is in the Trash; the importer already skips those.
//
// The call is `DELETE /submission/{id}` with the key in the APIKEY header, as in Jotform's own
// Python client (jotform-api-python, delete_submission). A key with read access only cannot
// delete; Jotform answers 401 or 403 and nothing changes.
//
// Rules this module keeps:
//   * It looks before it deletes: the submission must belong to the form the tracker has it
//     under. A submission of any other form is never touched.
//   * A submission already in the Trash, or no longer in Jotform at all, counts as gone.
//   * It never reads or returns an applicant's answers: only the id, the form id and the status.
//
// Pure of Deno and Supabase: `fetchImpl` is passed in, so scripts/jotform-delete/delete.test.mjs
// runs it under Node against a stand-in.

/** How many applications one request to the function may name. */
export const MAX_PER_REQUEST = 25;

/** Outcomes after which the submission is no longer live in Jotform, so the tracker row may go too. */
export const GONE = ["deleted", "already_trashed", "not_found"];

/** Outcomes after which the next call would fail the same way: the rest of a batch is not tried. */
export const STOPS = ["refused", "limit"];

/** Every outcome removeFromJotform can return. */
export const OUTCOMES = [...GONE, "wrong_form", ...STOPS, "error"];

/** A Jotform submission id as the tracker stores it: digits only. */
export function isSubmissionId(v) {
  return typeof v === "string" && /^\d{6,25}$/.test(v);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One call to /submission/{id}; retried when Jotform is busy. Never throws. */
async function call(fetchImpl, base, key, method, submissionId, opts) {
  const tries = opts.tries ?? 3;
  const wait = opts.wait ?? sleep;
  let last = { http: 0, code: 0, message: "no answer", content: null };
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetchImpl(`${base}/submission/${submissionId}`, {
        method,
        headers: { APIKEY: key, Accept: "application/json" },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
      const text = await res.text();
      let body = null;
      try { body = JSON.parse(text); } catch { body = null; }
      last = {
        http: res.status,
        code: Number(body?.responseCode ?? res.status),
        message: typeof body?.message === "string" ? body.message.slice(0, 160) : "",
        content: body?.content ?? null,
      };
      if (!(res.status === 429 || res.status >= 500)) return last;
    } catch (err) {
      last = { http: 0, code: 0, message: err?.name === "TimeoutError" ? "timed out" : "could not connect", content: null };
    }
    if (attempt < tries) await wait(400 * attempt);
  }
  return last;
}

const isLimit = (a) => /limit/i.test(a.message) && (a.code === 403 || a.code === 429);
const isRefusal = (a) => a.code === 401 || a.code === 403;
const said = (a) => (a.http ? `HTTP ${a.http}` : "no answer") + (a.message ? `: ${a.message}` : "");
const trashed = (a) => a.code === 200 && a.content && typeof a.content === "object" && String(a.content.status ?? "").toUpperCase() === "DELETED";

/**
 * Remove one submission from Jotform.
 *
 * @param fetchImpl  fetch
 * @param base       https://api.jotform.com (no trailing slash)
 * @param key        a Jotform API key with full access
 * @param target     { submissionId, formId }: the ids the tracker holds for the application
 * @param opts       { tries, wait, timeoutMs } for tests
 * @returns { outcome, detail }
 *   deleted          Jotform deleted it now, for good (an API delete skips the Trash)
 *   already_trashed  someone had put it in Jotform's Trash by hand; left there, not deleted again
 *   not_found        Jotform no longer has it
 *   wrong_form       it belongs to another form than the tracker's; nothing was deleted
 *   refused          Jotform rejected the key, or the key can read but not delete
 *   limit            the account's daily number of API calls is used up
 *   error            anything else; `detail` says what Jotform answered
 */
export async function removeFromJotform(fetchImpl, base, key, target, opts = {}) {
  const submissionId = target?.submissionId;
  const formId = target?.formId == null ? "" : String(target.formId);
  if (!isSubmissionId(submissionId)) return { outcome: "error", detail: "the tracker holds no Jotform submission id for it" };
  if (!/^\d{6,25}$/.test(formId)) return { outcome: "error", detail: "the tracker does not know which Jotform form it came from" };

  // 1. Look first: is it there, is it the tracker's, is it in the Trash already?
  const seen = await call(fetchImpl, base, key, "GET", submissionId, opts);
  if (seen.code === 404) return { outcome: "not_found", detail: "" };
  if (isLimit(seen)) return { outcome: "limit", detail: said(seen) };
  if (isRefusal(seen)) return { outcome: "refused", detail: `Jotform rejected the tracker's key (${said(seen)})` };
  if (seen.code !== 200 || !seen.content || typeof seen.content !== "object" || Array.isArray(seen.content)) {
    return { outcome: "error", detail: `Jotform did not show the submission (${said(seen)})` };
  }
  if (String(seen.content.id ?? "") !== submissionId) return { outcome: "error", detail: "Jotform answered with a different submission" };
  if (String(seen.content.form_id ?? "") !== formId) return { outcome: "wrong_form", detail: "in Jotform it belongs to a different form than the tracker has it under" };
  if (trashed(seen)) return { outcome: "already_trashed", detail: "" };

  // 2. Delete it.
  const del = await call(fetchImpl, base, key, "DELETE", submissionId, opts);
  if (del.code === 200) return { outcome: "deleted", detail: "" };
  if (isLimit(del)) return { outcome: "limit", detail: said(del) };
  if (isRefusal(del)) return { outcome: "refused", detail: `the tracker's Jotform key can read but not delete (${said(del)})` };

  // 3. An unclear answer: look again before calling it a failure.
  const again = await call(fetchImpl, base, key, "GET", submissionId, { ...opts, tries: 1 });
  if (again.code === 404 || trashed(again)) return { outcome: "deleted", detail: "" };
  return { outcome: "error", detail: `Jotform did not delete it (${said(del)})` };
}

/**
 * Check the body of a request to the function: { application_ids: [uuid, ...] }, 1 to
 * MAX_PER_REQUEST, no repeats.
 * @returns { ids } or { error }
 */
export function checkRequest(body) {
  const raw = body && typeof body === "object" ? body.application_ids : null;
  if (!Array.isArray(raw) || !raw.length) return { error: "application_ids must be a list with at least one id" };
  if (raw.length > MAX_PER_REQUEST) return { error: `at most ${MAX_PER_REQUEST} applications in one request` };
  const ids = [];
  for (const v of raw) {
    if (typeof v !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return { error: "application_ids must be application ids" };
    const id = v.toLowerCase();
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids };
}
