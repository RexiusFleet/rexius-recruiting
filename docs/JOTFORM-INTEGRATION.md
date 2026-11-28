# Jotform integration

How applications get from Jotform into the tracker, what is kept, and what to check before a
form changes. Written from the code on 2026-11-28; file references are the evidence. Nothing here
was checked against the live Jotform account or the hosted project.

Code: `supabase/functions/recruiting-jotform-webhook/` (webhook),
`supabase/functions/_shared/clean.mjs` (every cleanup rule, shared), `_shared/download.mjs` (file
copy), `scripts/backfill/` (catch-up import), `supabase/functions/recruiting-form-dropdowns/`
(reads dropdown options), `scripts/jotform/` (the one-off Spanish form clone).

## 1. How it works

```
applicant submits a form
        │
     Jotform ── POST formID + submissionID ──▶ Edge Function recruiting-jotform-webhook
        ▲                                         │ checks the shared secret
        │◀── GET /submission/{id} (API key) ──────┤ fetches the submission itself
        │                                         │ cleans it (clean.mjs)
        │                                         ▼
        │                              insert into recruiting.applications
        │                              (triggers: match position, create status + history)
        │◀── GET resume / portfolio ──────────────┤ after responding
                                                  ▼
                                   Storage: recruiting-files/applications/<form>/<submission>/
```

- **Direction:** one way, Jotform to tracker. The app never writes to Jotform. The only code that
  ever did is `scripts/jotform/clone-spanish-form.mjs`, a one-off run on 2026-10-31 that created
  the Spanish 2026 form; it is not idempotent and must not be run again.
- **Trigger:** a webhook per form, on each new submission. There is no polling and no scheduled
  reconciliation. `npm run backfill` is the manual catch-up after an outage.
- **Where it runs:** the webhook is a Supabase Edge Function using the service-role key that
  Supabase injects. The backfill runs on a developer's machine with keys from a gitignored `.env`.
- **Authentication of the webhook:** a shared secret (`JOTFORM_WEBHOOK_SECRET`) sent as `?secret=`
  on the URL or an `x-webhook-secret` header, compared in constant time; 401 before the body is
  read. Supabase's JWT check is off for this function because Jotform cannot send one. There is no
  signature, timestamp or nonce.
- **The posted body is not trusted.** Only `formID` and `submissionID` are read from it (digits
  only). The function then fetches that submission from Jotform's API with the API key, checks it
  belongs to that form, and imports what Jotform returns.
- **Form check:** the form must have a row in `recruiting.forms` with `is_active`; otherwise 400.

## 2. Source of truth

| Information | Authoritative system | Notes |
| --- | --- | --- |
| What the applicant submitted, including fields the tracker never imports | Jotform | Reached from the tracker through the stored `jotform_url` |
| The tracker's cleaned copy (name, contact, position text, answers) | Tracker, as imported | Not updated when a submission is edited in Jotform, unless someone runs `backfill --refresh`. Staff can edit these columns on a row (`docs/DATA-MODEL.md`) |
| Stage, history, notes, tags, assignee, contacts, offers, referrals, good-lead flag, position link | Tracker only | Never written by any import, including `--refresh` |
| Paper applications | Tracker only | `origin = 'manual'`; never entered into Jotform |
| Position dropdown options | Jotform, read live | `forms.questions` in the database is a copy from October 2026 that nothing refreshes |

Not decided anywhere: whether an edit or deletion made in Jotform should reach the tracker.
Today neither does. See section 6.

## 3. Forms, submission shape and field map

Four forms feed the app; three are active. Submission counts are as of 2026-10-23.

| Form | Jotform form ID | Submissions | Notes |
| --- | --- | --- | --- |
| Employment Application 2026 (English) | `260115636145148` | 1,319 | Primary form; three position dropdowns, one per location |
| Employment Application-ESP 2025 (Spanish) | `232824275836160` | 228 | Bilingual labels and values ("Yes/Si", "Indeed.com/"); no resume upload field. Retired 2026-10-31 (disabled in Jotform, `is_active = false`) in favour of the ESP 2026 form below; stays as the archive |
| CAS Employment Application 2026 | `232764918957171` | 55 | Free-text position; no location question (store location as "CAS") |
| Employment Application-ESP 2026 (Spanish) | `263035461572051` | 0 | Clone of the English 2026 form made 2026-10-31 by `scripts/jotform/clone-spanish-form.mjs`: same question IDs, conditions and field map; bilingual labels from `scripts/jotform/spanish-2026.translations.mjs`; location stored as "Eugene-Springfield". Live since 2026-10-31: migration applied, rexius.com careers pages link to it, ESP 2025 retired (README "What the Spanish 2026 form created") |

Other forms exist in the account (Internal Employment Application 2026, Employment Application: QR Card, Employment Application 2025, Referral Application) and are out of scope unless the product lead says otherwise.

### Observed submission shape

`reference/submission-shape.json` shows one submission with values blanked. Key points:

- `id` (string, 19 digits), `title` (applicant name), `url` (link into the Jotform inbox), `subtitle` (submitted time as `"Oct 23, 2026 12:56 AM"`).
- `submission_answers` is an object keyed by question ID; each value is `{ "answer": ... }`. Answer shapes by question type: full name `{first, middle, last}`; phone `{full}`; address `{addr_line1, addr_line2, city, state, postal}`; date `{month, day, year, datetime}`; checkbox/multi-select = array of strings; file upload = array of URLs (or a string); signature = a PNG URL containing `_signature_`; everything else a string.
- Question definitions (label, type, order, dropdown options) for each form are in `reference/jotform-forms.json`. Store the current question map per form in the database rather than hardcoding labels; IDs are stable for a form but differ between forms.
- The Jotform REST API returns the same answers under `GET /form/{formID}/submissions` with `apiKey`, `limit` (max 1000), and `offset`; the webhook POST is multipart with `formID`, `submissionID`, and a `rawRequest` JSON field whose keys are `q{ID}_{name}`. Confirm both against current Jotform docs before writing the backfill and webhook.

### Field map (question IDs)

| Field | English | Spanish | CAS |
| --- | --- | --- | --- |
| Name | 9 | 9 | 9 |
| Email | 22 | 22 | 22 |
| Phone / alternate phone | 264 / 265 | 264 / 265 | 264 / 265 |
| Phone type | 266 | 266 | 266 |
| Address — only city and state are kept (NEVER IMPORT the street, apartment line or postal code) | 263 | 263 | 263 |
| Preferred contact method | 21 | 21 | 21 |
| Location | 342 | 342 | — (use "CAS") |
| Position | 340 Eugene/Springfield, 341 Central Oregon, 343 Lake Oswego | 340, 341, 343 | 375 (free text) |
| How did you learn about the job | 268 (+ 384 free text "other") | 268 | 376 |
| Referred by | 355 | 355 | 377 |
| Available start date | 261 | 261 | 261 |
| Highest education | 344 | 344 | 344 |
| Resume upload | 387 | — | 381 |
| Portfolio upload / link | 393 / 394 | — | — |
| Worked at Rexius before / applied before | 272 / 274 | 272 / 274 | 272 / 274 |
| Currently a student (checkbox) | 385 | — | — |
| Forklift experience / herbicide licence | 386 / 395 | — | — |
| Relevant skills | 372 | 372 | 372 |
| Employer 1: name / location / title / start / end / reason | 72 / 280 / 76 / 348 / 377 / 352 | 72 / 280 / 76 / 348 / 375 / 352 | 72 / 280 / 76 / 348 / 378 / 352 |
| Employer 2 | 83 / 85 / 87 / 349 / 378 / 94 | 83 / 85 / 87 / 349 / 376 / 94 | 83 / 85 / 87 / 349 / 379 / 94 |
| Employer 3 | 95 / 287 / 99 / 350 / 379 / 107 | 95 / 287 / 99 / 350 / 377 / 107 | 95 / 287 / 99 / 350 / 380 / 107 |
| Driver licence class or type (free text; dropped if it looks like a number) | 35 | 35 | 35 |
| Driver licence number / expiry — NEVER IMPORT | 30 / 31 | 30 / 31 | 30 / 31 |
| Signatures — NEVER IMPORT | 238, 333, 369 | 238, 333, 369 | 238, 333, 369 |
| Initials — NEVER IMPORT | 324–332 | 324–332 | 324–332 |

Treat the employer-column IDs as "verify against `reference/jotform-forms.json`" — the contact, position, source, resume, and never-import rows were confirmed against real submissions; the employer rows were read from question order.

### Value cleanup

- Spanish form: for location, source, contact method, yes/no, and education answers take the text before the first "/" (so "Yes/Si" → "Yes", "Indeed.com/" → "Indeed.com", "Email/ Correo electrónico" → "Email"). For position names strip only a trailing "/" because some real titles contain a slash ("Retail Yard Associate / Delivery Driver"). Map "Eugene-Springfield" → "Eugene/Springfield".
- English and CAS forms: strip only a trailing "/".
- Normalize email to lower case and phone to digits (compare on the last 10) for duplicate detection; keep the originals too.
- Parse `subtitle` with the pattern `Mon D, YYYY H:MM AM/PM`; do not rely on `Date.parse`.
- Jotform's REST `created_at` (and, as far as known, the inbox `subtitle`) is US Eastern wall-clock time whatever the account's own zone setting says (the Rexius account is set to Pacific). Read it with `JOTFORM_CLOCK` (`America/New_York`, in `supabase/functions/_shared/clean.mjs`; `JOTFORM_TIMEZONE` overrides it), and keep Oregon business dates such as the backfill's `--since` on `America/Los_Angeles`. Until 2026-11-11 it was read as Pacific and every submission was stored three hours late (README "What the Jotform time fix did").
- Copy files only from mapped resume/portfolio questions whose stored Jotform question type is `control_fileupload`. Accept only approved HTTPS Jotform upload URLs and validate redirects before sending the API key.

The English form's three position dropdowns are what applicants choose from, and the Spanish 2026 form has its own copy of them. The Positions feature compares open positions against both forms' dropdowns, read live from Jotform by the Edge Function `recruiting-form-dropdowns` (the copy in `forms.questions` is never refreshed and is only the fallback), and flags drift in both directions ("dropdown still lists a closed role", "open role not on the form"), naming the form.


How the rules are applied in code (`clean.mjs`):

- Typed columns (`name`, `email`, `position_text` and so on) are an allowlist: only questions named
  in the form's `field_map` fill them.
- The `answers` JSON is a denylist: every answered question is kept unless its ID is in
  `field_map.never_import` or its type carries no answer. Two extra guards: any value that is a
  signature image URL is dropped, and the licence class is dropped when it has five or more digits
  in a row or is over 60 characters. **Consequence: a question added to a form later is stored in
  `answers` (HR and Admin can read it) with no code change.** See section 7.
- Blank answers are left out, which is how unanswered conditional questions disappear. A missing
  name becomes "(no name)". Unknown question types are stored as given. Nothing throws on a
  missing or unexpected field.
- Location is taken from the location question, inferred from which position dropdown was
  answered when blank, or the form's `default_location` (CAS).
- Position: the importer matches the dropdown label and location; then the database trigger
  `applications_link_position` runs `match_position` (label, then title, then alias; open before
  closed). CAS positions stay as typed with `position_id` null.
- Duplicate applicants are not decided at import. The importer stores `email_norm` and
  `phone_norm`; the page groups applications that share either (`docs/BUSINESS-RULES.md`).

Per-form differences live in the `forms` row (`field_map`, `language`, `default_location`,
`is_active`), not in code. Retiring the Spanish 2025 form was a hand-run SQL statement, not a
migration, so a fresh local stack has it active.

## 4. Files

- Copied only from the questions mapped as `resume` and `portfolio_file`, and only when the stored
  question type is `control_fileupload`.
- Only `https://www.jotform.com/uploads/…` addresses are fetched. The API key is sent only to that
  host. At most three redirects, and the only allowed target is Jotform's signed
  `https://files.jotform.com/jufs/…`, fetched without credentials.
- 25 MB limit; HTML and empty responses are rejected. There is no file-type allowlist at copy
  time; the in-app viewer checks a file's first bytes before displaying it.
- Stored at `applications/<form id>/<submission id>/<safe name>` in bucket `recruiting-files`.
- A file is refused for an application whose files were purged for retention (database trigger).

## 5. What happens when things go wrong

| Case | Behaviour | Evidence |
| --- | --- | --- |
| Same submission delivered twice | Second delivery answers `exists` and changes nothing. Uniqueness is the partial unique index on `applications.jotform_submission_id`; a race between two deliveries is caught by the index and answered the same way | webhook, migration `20261030000200` |
| Backfill re-run | Loads existing submission IDs first and skips them. No checkpoint is needed | `backfill.mjs` |
| Submission the tracker deleted on purpose | Listed in `purged_submissions`; webhook and backfill both skip it | migration `20261104000100` |
| Submission deleted in Jotform before import | Skipped | webhook, backfill |
| Jotform API slow or failing during a webhook | Three tries, 15 s timeout each, short backoff, retrying 404, 429 and 5xx; then 502 | webhook |
| Row inserted but a file copy fails | The response is already 200. The failure is a log line only; nothing marks the row. Repair is `backfill --refresh`; a plain re-run skips the row before the file step | webhook, backfill |
| Out-of-order deliveries | No effect: each submission is independent and insert-only | |
| Rate limits in the backfill | Five tries with backoff on 429, 5xx and network errors; pages of 1000 by offset | `lib/jotform.mjs` |
| Webhook never arrives (function down, project paused, Jotform fails) | Nothing notices. Found only when someone runs the backfill or misses an applicant | |
| Contact details already purged for retention | A `--refresh` cannot restore them (trigger) | migration `20261109000100` |

Webhook responses: 401 bad secret, 405 wrong method, 400 bad IDs or unknown, inactive or
mismatched form, 502 Jotform fetch failed or no readable time, 503 secrets not set, 500 database
error. A GET with the right secret answers 200 as a deploy check.

Logs go to the Edge Function console only: form and submission IDs, the application's ID, file
counts. One exception to "no applicant content": a file-copy warning includes the stored file
name, which can contain an applicant's name.

## 6. Known gaps

Verified in the code. None is fixed by this document; each is in `ROADMAP.md`.

1. **No reconciliation or alert.** A missed webhook is silent until a manual backfill.
2. **Edits and deletions in Jotform do not reach the tracker**, and no rule says whether they
   should.
3. **File-copy failures are silent** and a plain backfill does not repair them.
4. **New form questions flow into `answers`** without review (the denylist above).
5. **`forms.questions` is never refreshed.** The file-copy gate depends on it, so a new upload
   question needs a migration before its files are copied. A comment in migration
   `20261026000200` saying the importers refresh it is out of date.
6. **The webhook secret is in the URL**, so it is visible to anyone who can open the form's
   integration settings in Jotform and is likely recorded in request logs. Holding it lets a
   caller trigger the import of a real submission ID on an active form, nothing more: the data
   still comes from Jotform and the insert is idempotent.
7. **Admin deletion in the tracker is not recorded in `purged_submissions`.** Only
   `scripts/purge-unmatched.mjs` writes that table, so a Jotform application deleted by an admin
   can come back on the next backfill.
8. **Jotform's own retry behaviour is unknown.** The code assumes deliveries may repeat, which is
   safe; whether Jotform retries a failed delivery was never checked against its documentation.
9. **The backfill writes to the hosted project without asking**, whenever `.env` points there. It
   prints a notice only.
10. `scripts/backfill/README.md` is out of date in three places: it says the licence class is
    never stored, that any upload URL in any answer is copied, and that times follow the account's
    zone. The code and this document are right.

## 7. Before and after a form change

A form can change with no code change and still break or widen the import. For any change to the
four forms (a question added, removed, retyped, renamed; options changed; conditions changed):

Before:

1. Never delete a question from a form that holds past submissions: Jotform deletes that
   question's answers from every past submission. Hide it, or clone the form
   (`docs/change-history.md`, Spanish 2026 form).
2. For a **new question**, decide whether its answer may be stored. If it asks for anything on the
   never-stored list in `docs/DATA-GOVERNANCE.md`, its ID goes into `never_import` in the form's
   `field_map`, by migration, **before** the question goes live. If it should fill a column or be
   sent to Claude for summaries, it also needs a `field_map` key; summaries send only mapped keys.
3. For a **new upload question**, add it to `forms.questions` and `field_map` by migration, or its
   files will not be copied.
4. For a **changed position dropdown**, nothing in code changes; check the drift box on the
   Positions page afterwards and add an alias where a label changed.
5. The English 2026 and Spanish 2026 forms share question IDs and a field map by design. Change
   them together.
6. Add or adjust a case in `scripts/backfill/clean.test.mjs` with invented answers, and run
   `npm run backfill:test`.

After:

7. Submit one test application with invented details and confirm it arrives, in the right
   location and position, with its file. Delete or archive it.
8. Update the field map table in this file and `reference/jotform-forms.json`.

Changing a form is a change to a Rexius business record and is not a developer's or an agent's to
make alone.

## 8. Testing without Jotform

- `npm run backfill:test`: 22 cases over the cleanup rules and the download guard, using the real
  question maps with invented answers. Runs in CI.
- `npm run webhook:stub` serves one invented submission and file in place of api.jotform.com, so
  the webhook can be run end to end on the local stack with dummy keys (README step 14, "Test it
  locally").
- The webhook handler itself has no automated test. Nothing tests a missed delivery, a failed file
  copy or a changed form. `docs/TESTING.md` lists these as gaps.
- `reference/submission-shape.json` has every value blanked, and `reference/jotform-forms.json`
  holds question definitions only. Keep it that way: no fixture may be derived from a real
  submission.
