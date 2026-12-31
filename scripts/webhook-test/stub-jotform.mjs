#!/usr/bin/env node
// A stand-in for api.jotform.com so the webhook Edge Function can be tested on the local stack
// with no Jotform key and no real applicant data. Serves one made-up English-form submission
// built from reference/submission-shape.json (every value invented, including a driver licence,
// signature and initials that the import must drop) and one small PDF as its "resume".
//
//   node scripts/webhook-test/stub-jotform.mjs            # listens on 8787
//   PORT=9000 node scripts/webhook-test/stub-jotform.mjs
//
// Routes (any APIKEY is accepted, the way a dummy key would be):
//   GET /submission/<id>     -> { responseCode: 200, content: { id, form_id, created_at, status, answers } }
//                               <id> 6990000000000000001 is the sample and …0002 the second
//                               invented one; anything else is 404
//   GET /form/<id>/submissions -> for the English form, the sample plus a second invented
//                               submission (6990000000000000002, "Test Missed"), both dated
//                               an hour ago in US Eastern time, newest first; other forms list
//                               none. For the hourly Jotform check (recruiting-jotform-check).
//   DELETE /submission/<id>  -> for the two invented submissions: 200, and from then on the
//                               submission is gone (404, and off the form's list) until the
//                               stub restarts, as on the real API, where a delete skips the
//                               Trash. For recruiting-jotform-delete. STUB_READONLY=1 answers
//                               401 instead, the way a read-only key is refused.
//   GET /uploads/resume.pdf  -> a one-page PDF
//                               Like the real API, each submission carries the form's whole
//                               question list beside its answers (name, order, text, type), which
//                               is what recruiting-jotform-check keeps forms.questions current
//                               from. STUB_NEW_QUESTION=1 adds question 396, which the stored
//                               October list does not have (its wording is the live form's; the
//                               answer is invented), to stand for a question added to the form.
//   GET /form/<id>/questions -> the form's questions from reference/jotform-forms.json in the
//                               API's shape (options as "A|B|C"), for recruiting-form-dropdowns.
//                               STUB_DROP_OPTIONS="Label 1|<formID>:Label 2" leaves those options
//                               out (on every form, or on that form only), to stand for a role
//                               taken off the dropdowns in Jotform.
// See README.md step 14 "Test it locally" for the full sequence.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const port = Number(process.env.PORT || 8787);
export const FORM_ID = "260115636145148";
export const SUBMISSION_ID = "6990000000000000001";
export const MISSED_ID = "6990000000000000002";

/** An hour ago as Jotform's API writes created_at: US Eastern wall-clock "YYYY-MM-DD HH:MM:SS". */
function easternHourAgo(minutes = 60) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(Date.now() - minutes * 60_000)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** A question the English form gained after the October snapshot in reference/ (STUB_NEW_QUESTION). */
const NEW_QUESTION = { qid: "396", name: "ifYou396", order: "78", type: "control_textarea",
  text: "If you have any other Professional References not listed above, please list them here with any relevant contact information:" };

const shape = JSON.parse(readFileSync(join(repoRoot, "reference", "submission-shape.json"), "utf8"));
const allForms = JSON.parse(readFileSync(join(repoRoot, "reference", "jotform-forms.json"), "utf8"));
const questions = allForms[FORM_ID].questions;

/** Invented answers, keyed by question ID; everything else in the shape gets a harmless string. */
function sampleAnswers(base) {
  const fill = {
    9: { first: "Test", middle: "", last: "Webhook" },
    21: ["Email"],
    22: "Test.Webhook@Example.com",
    72: "Example Nursery",
    238: `${base}/uploads/_signature_238.png`, // never imported
    261: { month: "11", day: "03", year: "2026", datetime: "2026-11-03 00:00:00" },
    263: { addr_line1: "1 Test St", addr_line2: "", city: "Eugene", state: "OR", postal: "97401" },
    264: { full: "(541) 555-0100" },
    266: "Cell",
    268: ["Indeed.com"],
    272: "No",
    274: "No",
    30: "DL-NEVER-IMPORT", // driver licence number: never imported
    31: { month: "01", day: "01", year: "2030" },
    324: "TW", // initials: never imported
    333: `${base}/uploads/_signature_333.png`,
    340: "Landscape Maintenance Crew Member",
    342: "Eugene/Springfield",
    344: "High School Diploma",
    348: "03/2023",
    352: "Seasonal end",
    369: `${base}/uploads/_signature_369.png`,
    372: "Mowing, edging, irrigation repair.",
    377: "10/2026",
    385: [],
    386: "Yes",
    387: [`${base}/uploads/resume.pdf`],
  };
  const answers = {};
  for (const qid of Object.keys(shape.submission_answers)) {
    const q = questions[qid] ?? {};
    const answer = qid in fill ? fill[qid] : "sample";
    answers[qid] = { name: q.name ?? `q${qid}`, text: q.text ?? "", type: q.type ?? "control_textbox", answer };
  }
  for (const [qid, answer] of Object.entries(fill)) {
    if (!answers[qid]) answers[qid] = { name: questions[qid]?.name ?? `q${qid}`, text: questions[qid]?.text ?? "", type: questions[qid]?.type ?? "control_textbox", answer };
  }
  // As the real API does: every question of the form is there, answered or not, with its place.
  for (const [qid, q] of Object.entries(questions)) {
    if (!answers[qid]) answers[qid] = { name: q.name ?? `q${qid}`, text: q.text ?? "", type: q.type ?? "control_textbox" };
    if (q.order != null) answers[qid].order = String(q.order);
  }
  if (process.env.STUB_NEW_QUESTION) {
    answers[NEW_QUESTION.qid] = { name: NEW_QUESTION.name, order: NEW_QUESTION.order, text: NEW_QUESTION.text, type: NEW_QUESTION.type, answer: "Invented Reference, former crew lead at Invented Yard Co, 541-555-0100" };
  }
  return answers;
}

/** The same submission with other answers; each question keeps its name, place, wording and type. */
function withAnswers(answers, changed) {
  const out = { ...answers };
  for (const [qid, answer] of Object.entries(changed)) out[qid] = { ...out[qid], answer };
  return out;
}

const PDF = Buffer.from(
  "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\nxref\n0 4\n0000000000 65535 f \n" +
  "0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n160\n%%EOF\n",
);

// Submissions deleted through the stub. The real API deletes for good (no Trash): afterwards the
// submission answers 404 and is not listed.
const deleted = new Set();

const server = createServer((req, res) => {
  const base = `http://${req.headers.host}`;
  const path = new URL(req.url, base).pathname;
  console.log(`${req.method} ${path}`);
  const send = (status, body, type = "application/json") => { res.writeHead(status, { "content-type": type }); res.end(body); };

  const one = path.match(/^\/submission\/(\d+)$/);
  if (one && req.method === "DELETE") {
    if (process.env.STUB_READONLY) return send(401, JSON.stringify({ responseCode: 401, message: "You're not authorized to use (/submission-id) call!" }));
    if ((one[1] !== SUBMISSION_ID && one[1] !== MISSED_ID) || deleted.has(one[1])) return send(404, JSON.stringify({ responseCode: 404, message: `Submission(${one[1]}) not found` }));
    deleted.add(one[1]);
    return send(200, JSON.stringify({ responseCode: 200, message: "success", content: `Submission #${one[1]} deleted successfully.` }));
  }
  if (one && (one[1] === SUBMISSION_ID || one[1] === MISSED_ID) && !deleted.has(one[1])) {
    return send(200, JSON.stringify({
      responseCode: 200, message: "success",
      content: { id: one[1], form_id: FORM_ID, created_at: "2026-10-27 09:15:00", status: "ACTIVE", answers: sampleAnswers(base) },
    }));
  }
  if (path.startsWith("/submission/")) {
    return send(404, JSON.stringify({ responseCode: 404, message: "Submission not found" }));
  }
  const formSubs = path.match(/^\/form\/(\d+)\/submissions$/);
  if (formSubs) {
    const content = formSubs[1] !== FORM_ID ? [] : [
      { id: MISSED_ID, form_id: FORM_ID, created_at: easternHourAgo(50), status: "ACTIVE",
        answers: withAnswers(sampleAnswers(base), { 9: { first: "Test", middle: "", last: "Missed" }, 22: "test.missed@example.com" }) },
      { id: SUBMISSION_ID, form_id: FORM_ID, created_at: easternHourAgo(60), status: "ACTIVE", answers: sampleAnswers(base) },
    ].filter((sub) => !deleted.has(sub.id));
    return send(200, JSON.stringify({ responseCode: 200, message: "success", content, resultSet: { offset: 0, limit: 100, count: content.length }, "limit-left": 9990 }));
  }
  const formQuestions = path.match(/^\/form\/(\d+)\/questions$/);
  if (formQuestions) {
    const form = allForms[formQuestions[1]];
    if (!form) return send(404, JSON.stringify({ responseCode: 404, message: "Form not found" }));
    const drop = new Set((process.env.STUB_DROP_OPTIONS || "").split("|").map((s) => s.trim()).filter(Boolean)
      .map((s) => s.match(/^(\d+):(.+)$/) ?? [s, formQuestions[1], s]).filter((m) => m[1] === formQuestions[1]).map((m) => m[2].trim()));
    const content = {};
    for (const [qid, q] of Object.entries(form.questions)) {
      const row = { qid, name: q.name, order: String(q.order ?? ""), text: q.text, type: q.type };
      if (q.options) row.options = Object.keys(q.options).filter((o) => !drop.has(o)).join("|");
      content[qid] = row;
    }
    return send(200, JSON.stringify({ responseCode: 200, message: "success", content }));
  }
  if (path === "/uploads/resume.pdf") return send(200, PDF, "application/pdf");
  if (path.startsWith("/uploads/_signature_")) return send(200, Buffer.alloc(0), "image/png");
  return send(404, JSON.stringify({ responseCode: 404, message: "Not Found" }));
});

server.listen(port, () => {
  console.log(`Jotform stub listening on http://127.0.0.1:${port} (from Docker: http://host.docker.internal:${port})`);
  console.log(`Sample: form ${FORM_ID}, submission ${SUBMISSION_ID}`);
});
