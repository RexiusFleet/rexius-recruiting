// Rexius Recruiter: keeping a form's stored question list (recruiting.forms.questions) current.
//
// The tracker shows every answer under the form's own wording, which it takes from
// forms.questions. That copy was written once, when the form was added, and nothing refreshed
// it, so a question Rexius added to a form afterwards arrived with an answer and no wording: the
// drawer and the application PDF could only call it "Question 396" (found 2026-12-30).
//
// Every submission Jotform's REST API returns carries the form's whole current question list
// beside the answers (id, name, order, type, text; checked 2026-12-30 on three forms, and it is
// the form as it stands now even on an old submission). The hourly check
// (recruiting-jotform-check) already lists each form's newest submissions, so it reads the list
// from the newest one and merges it in here. No extra call to Jotform.
//
// Rules:
//   * Only question details are read. No answer is looked at, kept or logged.
//   * Nothing is ever dropped. A question that has left the form keeps its wording, so older
//     answers still show their question; it is marked `removed: true`. That takes a question id
//     that is not in the submission at all (an entry that is there but unreadable marks
//     nothing) and a list that is a whole form (a partial list marks nothing).
//   * A question the tracker already has keeps its stored `type` and `options`. The file copy
//     trusts the stored type of the mapped resume and portfolio questions (clean.mjs), and the
//     Positions page falls back on the stored dropdown options.
//   * No field map changes. A new question is labelled, not mapped: it is not sent to Claude and
//     not shown to managers until someone maps it on purpose.

/** Longest wording kept for one question (the forms' agreement texts run to a few thousand). */
export const MAX_TEXT = 20000;
/** A list with fewer questions than this is not a form: the stored list is left alone. */
export const MIN_QUESTIONS = 10;
/** A question is marked removed only when the list seen holds this share of the stored live ones. */
export const WHOLE_FORM_SHARE = 0.9;

const numeric = (a, b) => Number(a) - Number(b);

/**
 * The form's questions as one submission from Jotform's REST API carries them:
 * `{ questions: { "<question id>": { text, type, order, name } }, present: ["<question id>", ...] }`.
 * `questions` leaves out an entry without a Jotform type or a whole-number order; `present` is
 * every question id the submission has an entry for, readable or not. The `answer` beside them
 * is never read.
 */
export function questionsSeen(submission) {
  const raw = submission && typeof submission.answers === "object" && submission.answers ? submission.answers : {};
  const questions = {}, present = [];
  for (const [qid, item] of Object.entries(raw)) {
    if (!/^\d+$/.test(qid)) continue;
    present.push(qid);
    if (!item || typeof item !== "object") continue;
    const type = typeof item.type === "string" && /^control_[a-z0-9_]+$/i.test(item.type) ? item.type : null;
    const order = /^\d+$/.test(String(item.order ?? "")) ? String(item.order) : null;
    if (!type || !order) continue;
    questions[qid] = {
      text: typeof item.text === "string" ? item.text.slice(0, MAX_TEXT) : "",
      type, order,
      name: typeof item.name === "string" ? item.name.slice(0, 200) : "",
    };
  }
  return { questions, present };
}

/**
 * Merge what a submission says about the form's questions into the stored list.
 * Returns `{ questions, changed, added, reworded, moved, removed, restored }`: `questions` is
 * the list to store (the same object as `stored` when nothing changed), the id lists say what
 * happened, and `moved` counts questions whose place on the form changed.
 */
export function mergeQuestions(stored, seenOnSubmission) {
  const before = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  const result = { questions: before, changed: false, added: [], reworded: [], moved: 0, removed: [], restored: [] };
  const seen = seenOnSubmission && typeof seenOnSubmission.questions === "object" && seenOnSubmission.questions ? seenOnSubmission.questions : {};
  const present = new Set(Array.isArray(seenOnSubmission?.present) ? seenOnSubmission.present : Object.keys(seen));
  const seenIds = Object.keys(seen);
  if (seenIds.length < MIN_QUESTIONS) return result;

  const next = {};
  for (const [qid, q] of Object.entries(before)) next[qid] = q && typeof q === "object" ? { ...q } : {};
  for (const qid of seenIds) {
    const s = seen[qid], cur = next[qid];
    if (!cur) { next[qid] = { text: s.text, type: s.type, order: s.order, name: s.name }; result.added.push(qid); continue; }
    if (String(cur.text ?? "") !== s.text) { cur.text = s.text; result.reworded.push(qid); }
    if (String(cur.order ?? "") !== s.order) { cur.order = s.order; result.moved++; }
    if (!cur.type) { cur.type = s.type; result.changed = true; }
    if (cur.removed) { delete cur.removed; result.restored.push(qid); }
  }
  const live = Object.keys(before).filter((qid) => !(before[qid] && before[qid].removed));
  const stillThere = live.filter((qid) => qid in seen).length;
  if (live.length && stillThere >= live.length * WHOLE_FORM_SHARE) {
    for (const qid of live) if (!present.has(qid)) { next[qid].removed = true; result.removed.push(qid); }
  }
  for (const k of ["added", "reworded", "removed", "restored"]) result[k].sort(numeric);
  result.changed = result.changed || result.moved > 0 || ["added", "reworded", "removed", "restored"].some((k) => result[k].length > 0);
  if (result.changed) result.questions = next;
  return result;
}
