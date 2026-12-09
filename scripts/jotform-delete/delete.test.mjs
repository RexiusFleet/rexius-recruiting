// Unit tests for removing a submission from Jotform (supabase/functions/_shared/jotform-delete.mjs).
// Run: npm run jotform-delete:test. A stand-in for fetch, invented ids, no network, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRequest, GONE, isSubmissionId, MAX_PER_REQUEST, OUTCOMES, removeFromJotform, STOPS } from "../../supabase/functions/_shared/jotform-delete.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE = "https://jotform.invalid";
const KEY = "not-a-real-key";
const FORM = "260115636145148";
const SID = "7000000000000000001";
const target = { submissionId: SID, formId: FORM };
const quick = { wait: async () => {} };

const answer = (http, body) => ({ status: http, text: async () => JSON.stringify(body) });
const found = (over = {}) => answer(200, { responseCode: 200, message: "success", content: { id: SID, form_id: FORM, status: "ACTIVE", answers: { 9: { answer: { first: "Test", last: "Person" } } }, ...over } });
const ok = () => answer(200, { responseCode: 200, message: "success", content: `Submission #${SID} deleted successfully.` });
const says = (http, message) => answer(http, { responseCode: http, message });

/** A fetch that answers from a script, one entry per call, and records what it was asked. */
function scripted(steps) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, key: init.headers.APIKEY });
    const step = steps[calls.length - 1];
    if (!step) throw new Error(`unexpected call ${calls.length}: ${init.method} ${url}`);
    if (step instanceof Error) throw step;
    return step;
  };
  return { fetchImpl, calls };
}

test("a live submission of the tracker's form is looked at, then deleted", async () => {
  const { fetchImpl, calls } = scripted([found(), ok()]);
  const r = await removeFromJotform(fetchImpl, BASE, KEY, target, quick);
  assert.deepEqual(r, { outcome: "deleted", detail: "" });
  assert.deepEqual(calls.map((c) => c.method), ["GET", "DELETE"]);
  assert.ok(calls.every((c) => c.url === `${BASE}/submission/${SID}`), "both calls name the one submission");
  assert.ok(calls.every((c) => c.key === KEY), "the key goes in the APIKEY header, never in the address");
});

test("a submission already in Jotform's Trash counts as gone, and is not deleted again", async () => {
  const { fetchImpl, calls } = scripted([found({ status: "DELETED" })]);
  assert.deepEqual(await removeFromJotform(fetchImpl, BASE, KEY, target, quick), { outcome: "already_trashed", detail: "" });
  assert.equal(calls.length, 1);
});

test("a submission Jotform no longer has counts as gone", async () => {
  const { fetchImpl, calls } = scripted([says(404, `Submission(${SID}) not found`)]);
  assert.deepEqual(await removeFromJotform(fetchImpl, BASE, KEY, target, quick), { outcome: "not_found", detail: "" });
  assert.equal(calls.length, 1);
});

test("a submission of another form is never deleted", async () => {
  const { fetchImpl, calls } = scripted([found({ form_id: "232764918957171" })]);
  const r = await removeFromJotform(fetchImpl, BASE, KEY, target, quick);
  assert.equal(r.outcome, "wrong_form");
  assert.deepEqual(calls.map((c) => c.method), ["GET"]);
});

test("an answer about a different submission is not trusted", async () => {
  const { fetchImpl, calls } = scripted([found({ id: "7000000000000000002" })]);
  assert.equal((await removeFromJotform(fetchImpl, BASE, KEY, target, quick)).outcome, "error");
  assert.equal(calls.length, 1);
});

test("a key that can read but not delete is a refusal, and says so", async () => {
  const { fetchImpl, calls } = scripted([found(), says(401, "You're not authorized to use (/submission-id) call!")]);
  const r = await removeFromJotform(fetchImpl, BASE, KEY, target, quick);
  assert.equal(r.outcome, "refused");
  assert.match(r.detail, /can read but not delete/);
  assert.deepEqual(calls.map((c) => c.method), ["GET", "DELETE"], "no second look after a refusal");
});

test("a key Jotform rejects outright is a refusal before anything is deleted", async () => {
  const { fetchImpl, calls } = scripted([says(401, "Invalid API key")]);
  const r = await removeFromJotform(fetchImpl, BASE, KEY, target, quick);
  assert.equal(r.outcome, "refused");
  assert.match(r.detail, /rejected the tracker's key/);
  assert.equal(calls.length, 1);
});

test("the daily API limit is its own outcome, on either call", async () => {
  const first = scripted([says(403, "API-Limit exceeded")]);
  assert.equal((await removeFromJotform(first.fetchImpl, BASE, KEY, target, quick)).outcome, "limit");
  const second = scripted([found(), says(403, "API-Limit exceeded")]);
  assert.equal((await removeFromJotform(second.fetchImpl, BASE, KEY, target, quick)).outcome, "limit");
});

test("a busy Jotform is tried again, and an unclear delete is checked before it is called a failure", async () => {
  // DELETE fails three times with 503, but the submission turns out to be in the Trash.
  const landed = scripted([found(), says(503, "busy"), says(503, "busy"), says(503, "busy"), found({ status: "DELETED" })]);
  assert.equal((await removeFromJotform(landed.fetchImpl, BASE, KEY, target, quick)).outcome, "deleted");
  assert.deepEqual(landed.calls.map((c) => c.method), ["GET", "DELETE", "DELETE", "DELETE", "GET"]);
  // The same, but it is still live: an error, with Jotform's words.
  const not = scripted([found(), says(503, "busy"), says(503, "busy"), says(503, "busy"), found()]);
  const r = await removeFromJotform(not.fetchImpl, BASE, KEY, target, quick);
  assert.equal(r.outcome, "error");
  assert.match(r.detail, /HTTP 503: busy/);
  // A first look that fails once is simply repeated.
  const retried = scripted([says(502, "bad gateway"), found(), ok()]);
  assert.equal((await removeFromJotform(retried.fetchImpl, BASE, KEY, target, quick)).outcome, "deleted");
});

test("no connection is an error, not a deletion", async () => {
  const down = scripted([new Error("connect ECONNREFUSED"), new Error("connect ECONNREFUSED"), new Error("connect ECONNREFUSED")]);
  const r = await removeFromJotform(down.fetchImpl, BASE, KEY, target, quick);
  assert.equal(r.outcome, "error");
  assert.match(r.detail, /could not connect/);
});

test("without a submission id or a form id nothing is asked of Jotform", async () => {
  for (const bad of [{ submissionId: null, formId: FORM }, { submissionId: "abc", formId: FORM }, { submissionId: SID, formId: "" }, { submissionId: SID, formId: null }, null]) {
    const { fetchImpl, calls } = scripted([]);
    assert.equal((await removeFromJotform(fetchImpl, BASE, KEY, bad, quick)).outcome, "error");
    assert.equal(calls.length, 0);
  }
  assert.equal(isSubmissionId(SID), true);
  assert.equal(isSubmissionId("12345"), false);
  assert.equal(isSubmissionId(7000000000000000001), false);
});

test("what comes back is an outcome and a short reason, never the applicant's answers", async () => {
  const runs = [
    [found(), ok()], [found({ status: "DELETED" })], [found({ form_id: "1234567" })],
    [found(), says(401, "no")], [found(), says(400, "could not be deleted"), found()],
  ];
  for (const steps of runs) {
    const r = await removeFromJotform(scripted(steps).fetchImpl, BASE, KEY, target, { ...quick, tries: 1 });
    assert.deepEqual(Object.keys(r).sort(), ["detail", "outcome"]);
    assert.ok(OUTCOMES.includes(r.outcome), r.outcome);
    assert.ok(r.detail.length <= 260);
    assert.doesNotMatch(JSON.stringify(r), /Test|Person/, "nothing from the submission's answers");
  }
  assert.deepEqual(GONE, ["deleted", "already_trashed", "not_found"]);
  assert.deepEqual(STOPS, ["refused", "limit"]);
});

test("the request names 1 to 25 applications by id", () => {
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  assert.deepEqual(checkRequest({ application_ids: [id(1), id(2)] }), { ids: [id(1), id(2)] });
  assert.deepEqual(checkRequest({ application_ids: [id(1), id(1).toUpperCase()] }), { ids: [id(1)] }, "a repeat is asked once");
  assert.equal(MAX_PER_REQUEST, 25);
  assert.ok(checkRequest({ application_ids: Array.from({ length: 25 }, (_, i) => id(i)) }).ids);
  for (const bad of [null, {}, { application_ids: [] }, { application_ids: "x" }, { application_ids: [7] }, { application_ids: ["7000000000000000001"] }, { application_ids: Array.from({ length: 26 }, (_, i) => id(i)) }]) {
    assert.ok(checkRequest(bad).error, JSON.stringify(bad));
  }
});

// The rules around the module, read from the source.
function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules") sources(p, out); }
    else if (/\.(mjs|ts|js)$/.test(name)) out.push(p);
  }
  return out;
}

test("only recruiting-jotform-delete changes anything in Jotform", () => {
  const files = [...sources(join(repoRoot, "supabase", "functions")), ...sources(join(repoRoot, "web"))];
  const users = files.filter((f) => /jotform-delete\.mjs["']/.test(readFileSync(f, "utf8"))).map((f) => f.slice(repoRoot.length + 1));
  assert.deepEqual(users, ["supabase/functions/recruiting-jotform-delete/index.ts"]);
  // No other function sends Jotform anything but a GET.
  for (const f of sources(join(repoRoot, "supabase", "functions"))) {
    if (f.endsWith("jotform-delete.mjs")) continue;
    const text = readFileSync(f, "utf8");
    if (!/jotform/i.test(text)) continue;
    assert.doesNotMatch(text, /method:\s*["'](DELETE|POST|PUT)["'][^\n]*\n?[^\n]*jotform/i, f);
  }
});

test("the function deletes in Jotform first, then in the tracker as the caller", () => {
  const src = readFileSync(join(repoRoot, "supabase", "functions", "recruiting-jotform-delete", "index.ts"), "utf8");
  const jot = src.indexOf("await removeFromJotform("), tracker = src.indexOf('.from("applications").delete()'), stamp = src.indexOf('.from("deleted_applications")');
  assert.ok(jot > 0 && tracker > jot && stamp > tracker, "order: Jotform, tracker, stamp");
  assert.match(src, /asUser\.schema\("recruiting"\)\.from\("applications"\)\.delete\(\)/, "the row is deleted with the caller's session, so row-level security decides");
  assert.doesNotMatch(src, /db\.from\("applications"\)\.delete/, "never with the service role");
  assert.match(src, /if \(role\.data !== "admin"\) return json\(403,/, "admins only: a delete through Jotform's API is permanent");
  assert.doesNotMatch(src, /role\.data !== "hr"|role\.data === "hr"/, "HR delete from the tracker alone");
  assert.match(src, /if \(!GONE\.includes\(removal\.outcome\)\)/, "the tracker row stays unless the submission is gone from Jotform");
  const selects = [...src.matchAll(/\.select\("([^"]*)"\)/g)].map((m) => m[1]);
  assert.deepEqual(selects, ["id, origin, jotform_submission_id, form_id", "id, jotform_form_id", "id"], "it reads ids only: no applicant detail");
});

test("the delete window says a Jotform delete is permanent, and never promises the Trash", () => {
  // Seen on 2026-12-09: a delete through Jotform's API skips its Trash. Staff must read that
  // before they confirm, wherever the tracker describes what the box does.
  const page = readFileSync(join(repoRoot, "web", "index.html"), "utf8");
  const hint = page.match(/<p class="hint" id="delJotformHint"[^>]*>([^<]*)<\/p>/);
  assert.ok(hint, "the hint under the Jotform box");
  assert.match(hint[1], /deleted from Jotform for good/);
  assert.match(hint[1], /cannot be restored/);
  assert.match(hint[1], /does not go to Jotform's Trash/);
  for (const f of ["web/index.html", "web/app.js", "supabase/functions/_shared/jotform-delete.mjs", "supabase/functions/recruiting-jotform-delete/index.ts"]) {
    const text = readFileSync(join(repoRoot, f), "utf8");
    assert.doesNotMatch(text, /(goes|lands|moves|moved)[^.\n]{0,40}Trash[^.\n]{0,40}30 days|kept up to 30 days|keeps it for up to\s+(\/\/\s*)?30 days/i, f + " still promises the Trash");
  }
  const app = readFileSync(join(repoRoot, "web", "app.js"), "utf8");
  assert.match(app, /\$\("delJotformHint"\)\.classList\.toggle\("warn", \$\("delJotform"\)\.checked\)/, "the hint is a warning while the box is ticked");
  // The box is offered to admins only, and the page never asks the function for anyone else.
  assert.match(app, /var box = jot > 0 && role === "admin";\s*\$\("delJotformBox"\)\.hidden = !box;/);
  assert.match(app, /withJotform = role === "admin" && !\$\("delJotformBox"\)\.hidden && \$\("delJotform"\)\.checked/);
  assert.match(page, /id="delJotformStays"[^>]*>[^<]*Only an admin can also delete it from Jotform\./);
});
