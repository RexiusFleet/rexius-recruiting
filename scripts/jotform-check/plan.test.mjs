// Unit tests for the hourly Jotform check's rules (supabase/functions/_shared/intake.mjs).
// Run: npm run jotform-check:test. Invented submissions, no network, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copySubmissionFiles, filePath, planCheck } from "../../supabase/functions/_shared/intake.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const reference = JSON.parse(readFileSync(join(repoRoot, "reference", "jotform-forms.json"), "utf8"));
const seedSql = readFileSync(join(repoRoot, "supabase", "migrations", "20261026000400_seed_stages_forms_positions.sql"), "utf8");
const fieldMap = JSON.parse([...seedSql.matchAll(/\$json\$(\{"address".*?\})\$json\$/gs)][0][1]);
const FORM_ID = "260115636145148";
const form = { id: 1, jotform_form_id: FORM_ID, language: "en", default_location: null, questions: reference[FORM_ID].questions, field_map: fieldMap };

const now = new Date("2026-12-04T18:00:00Z");
const windowStart = new Date("2026-11-27T18:00:00Z");
// Jotform's created_at is US Eastern wall-clock time.
function sub(id, createdAt, { resume = true, status = "ACTIVE" } = {}) {
  const answers = { 9: { answer: { first: "Test", last: `Person${id.slice(-2)}` } }, 22: { answer: `t${id.slice(-2)}@example.com` } };
  if (resume) answers[387] = { answer: [`https://www.jotform.com/uploads/rexius/${FORM_ID}/${id}/resume.pdf`] };
  return { id, form_id: FORM_ID, created_at: createdAt, status, answers };
}
const base = { form, positions: [], purged: new Set(), storedPaths: new Set(), now, windowStart };

test("a submission the tracker does not have is imported", () => {
  const plan = planCheck({ ...base, submissions: [sub("7000000000000000001", "2026-12-04 10:00:00")], known: new Map() });
  assert.equal(plan.imports.length, 1);
  assert.equal(plan.imports[0].row.jotform_submission_id, "7000000000000000001");
  assert.equal(plan.imports[0].files.length, 1);
  assert.equal(plan.fileRetries.length, 0);
});

test("trash, deliberate deletions and submissions before the window are left alone", () => {
  const plan = planCheck({
    ...base,
    submissions: [
      sub("7000000000000000002", "2026-12-04 10:00:00", { status: "DELETED" }),
      sub("7000000000000000003", "2026-12-04 10:00:00"),
      sub("7000000000000000004", "2026-11-20 10:00:00"),
    ],
    purged: new Set(["7000000000000000003"]),
    known: new Map(),
  });
  assert.equal(plan.imports.length, 0);
  assert.deepEqual({ d: plan.counts.deleted, p: plan.counts.purged, o: plan.counts.old }, { d: 1, p: 1, o: 1 });
});

test("an application whose resume never arrived gets the file retried", () => {
  const sid = "7000000000000000005";
  const plan = planCheck({ ...base, submissions: [sub(sid, "2026-12-03 10:00:00")], known: new Map([[sid, { id: "app-5", files_purged_at: null, imported_at: "2026-12-03T15:00:01Z" }]]) });
  assert.equal(plan.imports.length, 0);
  assert.equal(plan.fileRetries.length, 1);
  assert.equal(plan.fileRetries[0].applicationId, "app-5");
  assert.equal(plan.fileRetries[0].files[0].original_name, "resume.pdf");
});

test("a file already stored, a purged application and a just-imported one are not retried", () => {
  const a = "7000000000000000006", b = "7000000000000000007", c = "7000000000000000008";
  const plan = planCheck({
    ...base,
    submissions: [sub(a, "2026-12-03 10:00:00"), sub(b, "2026-12-03 10:00:00"), sub(c, "2026-12-04 12:55:00")],
    storedPaths: new Set([filePath(FORM_ID, a, "resume.pdf")]),
    known: new Map([
      [a, { id: "app-a", files_purged_at: null, imported_at: "2026-12-03T15:00:01Z" }],
      [b, { id: "app-b", files_purged_at: "2026-12-04T10:40:00Z", imported_at: "2026-12-03T15:00:01Z" }],
      [c, { id: "app-c", files_purged_at: null, imported_at: "2026-12-04T17:55:00Z" }],
    ]),
  });
  assert.equal(plan.fileRetries.length, 0);
  assert.equal(plan.counts.existing, 3);
  assert.equal(plan.counts.waiting, 1);
});

test("a submission listed twice across a page boundary is planned once", () => {
  const s = sub("7000000000000000009", "2026-12-04 10:00:00");
  const plan = planCheck({ ...base, submissions: [s, s], known: new Map() });
  assert.equal(plan.imports.length, 1);
  assert.equal(plan.counts.seen, 1);
});

test("a submission with no readable time is reported, not imported", () => {
  const plan = planCheck({ ...base, submissions: [sub("7000000000000000010", "not a date")], known: new Map() });
  assert.equal(plan.imports.length, 0);
  assert.equal(plan.problems.length, 1);
  assert.equal(plan.problems[0].kind, "import");
});

test("copySubmissionFiles reports a failed download and records a good one", async () => {
  const uploads = [], rows = [];
  const fake = {
    storage: { from: () => ({ upload: async (path) => { uploads.push(path); return { error: null }; } }) },
    schema: () => ({ from: () => ({ upsert: async (row) => { rows.push(row); return { error: null }; } }) }),
  };
  const files = [
    { url: "https://www.jotform.com/uploads/x/good.pdf", kind: "resume", original_name: "good.pdf", storage_name: "good.pdf" },
    { url: "https://www.jotform.com/uploads/x/gone.pdf", kind: "portfolio", original_name: "gone.pdf", storage_name: "gone.pdf" },
  ];
  const download = async (url) => url.endsWith("good.pdf")
    ? { ok: true, bytes: new Uint8Array([37, 80, 68, 70]), contentType: "application/pdf" }
    : { ok: false, reason: "HTTP 404" };
  const r = await copySubmissionFiles(fake, "KEY", { jotformFormId: FORM_ID, submissionId: "7000000000000000011", applicationId: "app-11", files }, { download });
  assert.equal(r.copied, 1);
  assert.deepEqual(r.failed, [{ name: "gone.pdf", reason: "HTTP 404" }]);
  assert.deepEqual(uploads, [filePath(FORM_ID, "7000000000000000011", "good.pdf")]);
  assert.equal(rows[0].application_id, "app-11");
});
