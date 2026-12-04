// Intake helpers shared by the Jotform webhook (recruiting-jotform-webhook) and the hourly
// Jotform check (recruiting-jotform-check). Plain JavaScript so the Node tests in
// scripts/jotform-check/ can import it as well as the Deno functions.
//
// Copying files: a submission's resumes and portfolios go to
// recruiting-files/applications/<form id>/<submission id>/<storage name>, with one
// application_files row per file (upsert on storage_path, so a second copy of the same file is
// harmless).
//
// Planning the check: planCheck() decides, from what Jotform lists and what the database holds,
// which submissions the webhook missed and which files never arrived. It is pure, so the rules
// are unit-tested without Jotform or a database.

import { buildApplication, JOTFORM_CLOCK } from "./clean.mjs";
import { downloadJotformUpload } from "./download.mjs";

export const BUCKET = "recruiting-files";

/** The bucket path of one copied file. */
export function filePath(jotformFormId, submissionId, storageName) {
  return `applications/${jotformFormId}/${submissionId}/${storageName}`;
}

export function guessContentType(name) {
  const ext = (String(name).split(".").pop() || "").toLowerCase();
  return {
    pdf: "application/pdf", doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    rtf: "application/rtf", txt: "text/plain", odt: "application/vnd.oasis.opendocument.text",
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", heic: "image/heic", gif: "image/gif", webp: "image/webp",
    pages: "application/vnd.apple.pages", zip: "application/zip",
  }[ext] ?? "application/octet-stream";
}

/**
 * Copy one submission's files into the bucket and record them. Never throws for one file: each
 * failure comes back in `failed` with a reason that holds no applicant data beyond the file name.
 *
 * @param supabase  service-role client (storage + schema recruiting)
 * @returns { copied, failed: [{ name, reason }] }
 */
export async function copySubmissionFiles(supabase, apiKey, { jotformFormId, submissionId, applicationId, files }, { download = downloadJotformUpload } = {}) {
  const db = supabase.schema("recruiting");
  let copied = 0;
  const failed = [];
  for (const f of files) {
    const storagePath = filePath(jotformFormId, submissionId, f.storage_name);
    try {
      const dl = await download(f.url, apiKey);
      if (!dl.ok) { failed.push({ name: f.original_name, reason: dl.reason ?? "download failed" }); continue; }
      const contentType = dl.contentType && dl.contentType !== "application/octet-stream" ? dl.contentType : guessContentType(f.original_name);
      const up = await supabase.storage.from(BUCKET).upload(storagePath, dl.bytes, { contentType, upsert: true });
      if (up.error) { failed.push({ name: f.original_name, reason: `upload: ${up.error.message}` }); continue; }
      const meta = await db.from("application_files").upsert({
        application_id: applicationId, storage_path: storagePath, original_name: f.original_name,
        kind: f.kind, content_type: contentType, size_bytes: dl.bytes.length, jotform_url: f.url,
      }, { onConflict: "storage_path" });
      if (meta.error) { failed.push({ name: f.original_name, reason: `application_files: ${meta.error.message}` }); continue; }
      copied++;
    } catch (err) {
      failed.push({ name: f.original_name, reason: err?.message ?? String(err) });
    }
  }
  return { copied, failed };
}

/**
 * Decide what the hourly check has to do for one form.
 *
 * @param submissions  Jotform submissions for the form, any order (the caller stops listing once
 *                     they are older than the window)
 * @param form         recruiting.forms row
 * @param positions    [{ id, title, location, jotform_option_label }]
 * @param known        Map jotform_submission_id -> { id, files_purged_at, imported_at } for
 *                     the submissions above that the tracker already has
 * @param purged       Set of jotform_submission_id deleted from the tracker on purpose
 * @param storedPaths  Set of application_files.storage_path for those applications
 * @param now          Date of the run
 * @param windowStart  Date: submissions made before it are left alone
 * @param graceMinutes an application imported this recently may still have its files on the
 *                     way from the webhook, so its files are not retried yet
 *
 * @returns {
 *   imports: [{ row, files }],                          missed by the webhook
 *   fileRetries: [{ applicationId, submissionId, files }],  files that never arrived
 *   problems: [{ kind: "import", submission_id, reason }],  could not even be built
 *   counts: { seen, deleted, purged, old, existing, waiting }
 * }
 */
export function planCheck({ submissions, form, positions, known, purged, storedPaths, now, windowStart, graceMinutes = 15, timeZone = JOTFORM_CLOCK }) {
  const imports = [], fileRetries = [], problems = [];
  const counts = { seen: 0, deleted: 0, purged: 0, old: 0, existing: 0, waiting: 0 };
  const graceMs = graceMinutes * 60_000;
  const seenIds = new Set();
  for (const sub of submissions) {
    const sid = String(sub.id ?? "");
    if (!/^\d+$/.test(sid) || seenIds.has(sid)) continue; // a page boundary can repeat one
    seenIds.add(sid);
    counts.seen++;
    if (String(sub.status ?? "").toUpperCase() === "DELETED") { counts.deleted++; continue; }
    if (purged.has(sid)) { counts.purged++; continue; }

    const { row, files } = buildApplication(sub, form, positions, { timeZone });
    if (!row.submitted_at) { problems.push({ kind: "import", submission_id: sid, reason: "no readable submission time" }); continue; }
    if (new Date(row.submitted_at) < windowStart) { counts.old++; continue; }

    const have = known.get(sid);
    if (!have) { imports.push({ row, files }); continue; }
    counts.existing++;
    if (!files.length || have.files_purged_at) continue;
    const missing = files.filter((f) => !storedPaths.has(filePath(form.jotform_form_id, sid, f.storage_name)));
    if (!missing.length) continue;
    if (have.imported_at && now.getTime() - new Date(have.imported_at).getTime() < graceMs) { counts.waiting++; continue; }
    fileRetries.push({ applicationId: have.id, submissionId: sid, files: missing });
  }
  return { imports, fileRetries, problems, counts };
}
