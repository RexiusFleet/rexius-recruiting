// Tests for supabase/functions/_shared/form-questions.mjs: how the hourly Jotform check keeps a
// form's stored question list current from the question details a submission carries.
// Run: npm run jotform-check:test
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mergeQuestions, questionsSeen, MAX_TEXT } from "../../supabase/functions/_shared/form-questions.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const reference = JSON.parse(readFileSync(path.join(here, "../../reference/jotform-forms.json"), "utf8"));
const STORED = reference["260115636145148"].questions;      // the October snapshot of the English form

/** A submission as Jotform's REST API lists it: every question of the form, some with an answer. */
function submission(questions, answers = {}) {
  const out = {};
  for (const [qid, q] of Object.entries(questions)) {
    out[qid] = { name: q.name, order: String(q.order), text: q.text, type: q.type };
    if (qid in answers) out[qid].answer = answers[qid];
  }
  return { id: "6400000000000000001", status: "ACTIVE", answers: out };
}
const clone = (x) => JSON.parse(JSON.stringify(x));

test("a submission of the unchanged form changes nothing", () => {
  const merged = mergeQuestions(STORED, questionsSeen(submission(STORED, { 72: "Invented Employer" })));
  assert.equal(merged.changed, false);
  assert.equal(merged.questions, STORED, "the stored object itself comes back, so nothing is written");
});

test("a question added to the form gets its wording, type and place", () => {
  const live = clone(STORED);
  live["396"] = { name: "ifYou396", order: "78", type: "control_textarea", text: "If you have any other Professional References not listed above, please list them here with any relevant contact information:" };
  const merged = mergeQuestions(STORED, questionsSeen(submission(live, { 396: "an answer that must not be kept" })));
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.added, ["396"]);
  assert.deepEqual(merged.questions["396"], live["396"]);
  assert.equal(JSON.stringify(merged.questions).includes("must not be kept"), false, "no answer reaches the stored list");
  assert.equal("396" in STORED, false, "the list handed in is not altered");
});

test("a reworded or moved question is brought up to date; its type and options stay as stored", () => {
  const live = clone(STORED);
  live["323"].text = "May we contact your current employer?";
  live["323"].order = "44";
  live["323"].type = "control_textbox";          // a changed type is not taken over
  live["387"].type = "control_textbox";          // the mapped resume upload: the file copy trusts the stored type
  const merged = mergeQuestions(STORED, questionsSeen(submission(live)));
  assert.deepEqual(merged.reworded, ["323"]);
  assert.equal(merged.moved, 1);
  assert.equal(merged.questions["323"].text, "May we contact your current employer?");
  assert.equal(merged.questions["323"].order, "44");
  assert.equal(merged.questions["323"].type, "control_radio");
  assert.deepEqual(merged.questions["323"].options, STORED["323"].options);
  assert.equal(merged.questions["387"].type, "control_fileupload");
});

test("a question that left the form keeps its wording and is marked removed; it comes back unmarked", () => {
  const live = clone(STORED);
  delete live["30"]; delete live["31"];
  const merged = mergeQuestions(STORED, questionsSeen(submission(live)));
  assert.deepEqual(merged.removed, ["30", "31"]);
  assert.equal(merged.questions["30"].removed, true);
  assert.equal(merged.questions["30"].text, STORED["30"].text);
  assert.equal(Object.keys(merged.questions).length, Object.keys(STORED).length, "nothing is dropped");

  const again = mergeQuestions(merged.questions, questionsSeen(submission(live)));
  assert.equal(again.changed, false, "a second look at the same form writes nothing");

  const back = mergeQuestions(merged.questions, questionsSeen(submission(STORED)));
  assert.deepEqual(back.restored, ["30", "31"]);
  assert.equal("removed" in back.questions["30"], false);
});

test("a partial or broken list never marks questions removed and never empties the stored list", () => {
  const some = Object.fromEntries(Object.entries(STORED).slice(0, 30));
  const merged = mergeQuestions(STORED, questionsSeen(submission(some)));
  assert.deepEqual(merged.removed, [], "30 of 89 questions is not the whole form");
  assert.equal(merged.changed, false);

  for (const bad of [null, {}, { answers: null }, { answers: "x" }, { answers: { 1: { text: "only one", type: "control_textbox", order: "1" } } }]) {
    const m = mergeQuestions(STORED, questionsSeen(bad));
    assert.equal(m.changed, false);
    assert.equal(m.questions, STORED);
  }
  assert.equal(mergeQuestions(null, questionsSeen(submission(STORED))).added.length, Object.keys(STORED).length, "an empty stored list is filled");
});

test("only question details are read from a submission", () => {
  const seen = questionsSeen({ answers: {
    9: { name: "name", order: "2", text: "Full Name", type: "control_fullname", answer: { first: "Invented", last: "Person" }, prettyFormat: "Invented Person" },
    22: { name: "email", order: "3", text: "E-mail", type: "control_email", answer: "invented@example.com" },
    created_at: { answer: "2026-12-30" },                                   // the inbox shape's pseudo-answer
    50: { name: "noType", order: "4", text: "No type", answer: "x" },
    51: { name: "noOrder", text: "No order", type: "control_textbox" },
    52: { name: "odd", order: "5", text: "Odd type", type: "<script>" },
    53: { name: "long", order: "6", text: "x".repeat(MAX_TEXT + 50), type: "control_text" },
  } });
  assert.deepEqual(Object.keys(seen.questions), ["9", "22", "53"]);
  assert.deepEqual(seen.present, ["9", "22", "50", "51", "52", "53"], "every question id with an entry, readable or not");
  assert.deepEqual(seen.questions["9"], { text: "Full Name", type: "control_fullname", order: "2", name: "name" });
  assert.equal(JSON.stringify(seen).includes("Invented"), false);
  assert.equal(JSON.stringify(seen).includes("invented@example.com"), false);
  assert.equal(seen.questions["53"].text.length, MAX_TEXT);
});

test("a question whose entry is there but unreadable is not marked removed", () => {
  const sub = submission(STORED);
  delete sub.answers["9"].order;                  // an entry without its place on the form
  sub.answers["22"] = "not an object";
  const merged = mergeQuestions(STORED, questionsSeen(sub));
  assert.deepEqual(merged.removed, []);
  assert.equal(merged.changed, false);
});
