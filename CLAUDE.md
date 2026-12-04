# Rexius Recruiter — Claude Code handoff

This file is the brief for building the Rexius Recruiter app. Commit it as `CLAUDE.md` in the root of the `rexius-recruiting` repository so Claude Code reads it at the start of every session. The `reference/` folder beside it holds the question maps for the three Jotform forms, the shape of a Jotform submission, and the working prototype of the tracker frontend.

Last updated: 2026-12-04 (typing kept across redraws; Applications review fixes; day counter switched off; bulk tags; interview dates; no-answer count; reason with a bulk move; Called, no answer; earlier applications in the drawer; report date filters; honest report figures; outcome reasons report; outcome reasons; remembered filters; drawer previous / next; follow-up dates; notes as a log; roles: Advertiser added, costs for admins, HR may delete applications; earlier: position suggestions; project renamed AM Projects; change history moved to `docs/change-history.md`; review follow-ups). Planning history lives in the claude.ai Project "Job Application Tracker" (spec document: https://claude.ai/artifact/JHd1gSvT6ULe6QDPKNtSM1).

## 1. What we are building

A standalone web app for Rexius' recruiting lead, HR team, and hiring managers that:

1. Logs every job application from three Jotform forms automatically, with status tracking, notes, hand-off to managers, resume access, duplicate detection, candidate contact logging, and CSV export.
2. Tracks open positions, where each was posted (rexius.com, Indeed, Craigslist, Google Ads), what each channel cost, and which applicants each channel produced.
3. Keeps a library of job descriptions, interview guides, and templates.
4. Reports on recruiting: time to fill, time in stage, applicants per posting, cost per applicant and per hire by channel, source quality (what share of each source reached interview, offer, hire), offer acceptance, seasonality.

Later releases add Claude-generated role overviews, a per-position market check (pay references and who else is hiring locally, from public job postings), and applicant summaries. Claude summarizes and surfaces; it never scores or ranks applicants. Section 8 records the Phase 9 decisions.

Rexius context: landscape and forest-products company in Oregon; locations Eugene/Springfield, Central Oregon (Bend), and Lake Oswego; seasonal hiring with spring as the peak; many Spanish-speaking applicants; recruiting runs mainly through Indeed, plus Craigslist, Google Ads, referrals (there is a referral bonus), and a careers page at https://rexius.com/blogs/careers. Posting tone is plain and concrete, never grandiose.

## 2. Decisions already made

| Decision | Why |
| --- | --- |
| Standalone app on Supabase + GitHub, not a Claude artifact | Managers and HR need their own logins and roles |
| Four roles since 2026-12-04: Admin (everything, including every cost figure), HR (everything except costs), Advertiser (job ads, ad spend and the cost reports; applications read-only like a manager), Manager (view only; parked, nobody holds it until Rexius decides who needs it and what they see). Managers see all locations for now | Cost figures belong to admins and whoever runs the ads; location scoping and department managers are a later column + policy, decided internally first |
| Email + password sign-in via Supabase Auth, plus a required authenticator-app code (TOTP) on every sign-in since 2026-10-28; `recruiting.current_role()` is null unless the JWT is `aal2` | A password alone must never reach applicant data. **Testing window since 2026-11-19:** an admin can switch the authenticator off per person (`profiles.mfa_required`) and hand out a temporary password that must be changed at first sign-in; the tracker sends no email. Sign-in is to move into the Rexius company app, which will supply users and roles by employee number; as of 2026-12-04 that is expected within weeks, so no more work goes into passwords, sign-in links or per-person two-factor, and most people get access only after it |
| One Supabase project is shared with a second, unrelated app (apparel inventory tracker and department invoicer). It is named `AM Projects` in the dashboard (ref `hibjqcgitqtgmkurghlw`, Rexius organization; it was `Apparel` until November 2026); the name is only a dashboard label and nothing in either repo depends on it | Separate by schema (`recruiting`, `apparel`), bucket, and function name; shared `auth.users`, one `profiles` table per app |
| Jotform intake by webhook (Edge Function) plus a one-time backfill via Jotform's REST API | Live data, no refresh button |
| Driver licence numbers and expiry dates, signature images, initials fields and street addresses (city and state only) are never imported; the licence class is (many roles need a CDL) | Personal-information rules, section 5 |
| Resumes are copied into Supabase Storage with signed URLs | Managers must not need Jotform logins |
| Static HTML/JS frontend; run locally during development; GitHub Pages when others need it | No build server required |
| Status, notes, offers, positions etc. live only in Supabase; Jotform stays the source of record for the raw submission | One place to change things |
| Paper applications that arrive outside Jotform are typed into the tracker by admin or hr (`applications.origin = 'manual'`) with a scan attached under `manual/<application id>/` in the bucket; they are not re-entered into Jotform | The occasional walk-in or mailed form should sit in the same pipeline, duplicate check and reports as everything else; a Jotform re-entry would forge a submission |

## 3. Working conventions

- Repo `rexius-recruiting` in Rexius' GitHub organization (not the user's personal GitHub account). Supabase project ref `hibjqcgitqtgmkurghlw`, named `AM Projects` in the dashboard (`Apparel` until November 2026). The Supabase CLI asks which project to use in a folder that was never linked, such as a worktree: pass `--project-ref hibjqcgitqtgmkurghlw`. The user has been an Administrator in the Rexius Supabase organization since 2026-10-28 (a Developer before then), so they can change project settings (exposed schemas, auth URLs, secrets, database password) themselves; spell out every dashboard step. Layout: `supabase/migrations/`, `supabase/functions/recruiting-jotform-webhook/`, `scripts/backfill/`, `web/` (frontend), `docs/`, `reference/`.
- One pull request per phase (section 8). Each PR description says what the user must do manually afterwards (paste a secret, add a webhook URL, run a script).
- Everything in the database lives in schema `recruiting`. Never create tables in `public`. The schema must be added to the exposed schemas in Supabase API settings; include that in the Phase 2 instructions.
- The inventory app shares the Supabase project from a completely separate repository and never needs to know this one exists. Migrations are applied to the hosted project with `npm run db:migrate` (own history table `recruiting.schema_migrations`), never with `supabase db push` or `supabase config push`; the README explains why.
- Row-level security on every table, enabled in the same migration that creates it. Policies use a helper `recruiting.current_role()` that reads `recruiting.profiles` for `auth.uid()`.
- Secrets: never ask the user to paste an API key, service-role key, or password into the chat, a file, or a commit. The user sets them with `supabase secrets set` or in the dashboard. The frontend uses only the project URL and anon key, which are public.
- Frontend: plain HTML, CSS, and JavaScript, loading `@supabase/supabase-js` from a pinned CDN URL. No framework unless a later phase decides otherwise. Keep the prototype's behaviour (see `reference/prototype-tracker.html`): pipeline strip with clickable stage chips, left filter rail, dense table, right-hand detail drawer, status change inline, "Show more" paging at 100 rows (250 in the prototype, lowered 2026-10-30).
- Local dev: `npx serve web` (or `python -m http.server` in `web/`). Register `http://localhost:3000` (or whatever port) as an allowed redirect URL in Supabase Auth.
- Verify third-party API details (Jotform REST and webhook payloads, supabase-js version) against current documentation before relying on them; the notes in section 4 come from observed data and memory, not from a doc check.

## 4. Jotform sources

Three forms feed the app. Counts are as of 2026-10-23.

| Form | Jotform form ID | Submissions | Notes |
| --- | --- | --- | --- |
| Employment Application 2026 (English) | `260115636145148` | 1,319 | Primary form; three position dropdowns, one per location |
| Employment Application-ESP 2025 (Spanish) | `232824275836160` | 228 | Bilingual labels and values ("Yes/Si", "Indeed.com/"); no resume upload field. Retired 2026-10-31 (disabled in Jotform, `is_active = false`) in favour of the ESP 2026 form below; stays as the archive |
| CAS Employment Application 2026 | `232764918957171` | 55 | Free-text position; no location question (store location as "CAS") |
| Employment Application-ESP 2026 (Spanish) | `263035461572051` | 0 | Clone of the English 2026 form made 2026-10-31 by `scripts/jotform/clone-spanish-form.mjs`: same question IDs, conditions and field map; bilingual labels from `scripts/jotform/spanish-2026.translations.mjs`; location stored as "Eugene-Springfield". Live since 2026-10-31: migration applied, rexius.com careers pages link to it, ESP 2025 retired (README "What the Spanish 2026 form created") |

Other forms exist in the account (Internal Employment Application 2026, Employment Application: QR Card, Employment Application 2025, Referral Application) and are out of scope unless the user says otherwise.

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

## 5. Personal-information rules

These apply to the webhook, the backfill, and every later import.

- **Never stored anywhere:** Social Security numbers, bank details, dates of birth, government ID numbers, offered or agreed wages, signed offer letters.
- **Dropped at import:** driver licence number and expiry (30, 31), signature images (238, 333, 369), initials (324–332), and since 2026-10-28 the street address (263: street, apartment line and postal code; only city and state are kept, in their own columns, and the rows imported before then were purged by migration `20261103000100`). Anyone who needs them opens the submission in Jotform via the stored `jotform_url`. The licence class or type (35) is kept since 2026-10-28 because many roles need a CDL; it is a free-text box under the licence number, so the importer drops an answer with five or more digits in a row or over 60 characters.
- **Role-restricted:** offers and offer history, notes, and the raw cleaned `answers` JSON are HR and Admin only. Managers see a curated summary (contact, position, availability, experience, resume).
- **Resumes:** copied into the `recruiting-files` bucket; served to signed-in users through short-lived signed URLs; never public.
- **Scans of paper applications:** stored under `manual/<application id>/` in the same bucket as images only (nothing is read out of them into a column), with the same read rule as resumes (any user with a profile, via signed URL); only admin and hr can upload, and nothing under `manual/` can be replaced or deleted from the browser. A paper form may show an SSN, licence number, date of birth or signature, so staff black those out before uploading; the form and the README say so. The typed fields are the same ones the import keeps, plus one free-text `answers.manual_notes` that managers see.
- **Retention:** the tracker's records start on 2026-10-01 (Oregon time). Everything before 2026-01-01 was deleted on 2026-10-28, and on 2026-10-30 the 1,232 archived applications from January to September went too, because bulk-archived imports with no notes or outcome skewed totals and gave people false context; the backfill's default `--since` cutoff (`2026-10-01`) keeps them out, the tracker and Reports page say where records start, and Jotform and the previous log remain the archive. Candidates re-apply after a year anyway. **Contact details are kept for six months** (decided 2026-10-30): a daily pg_cron job calls `recruiting.purge_contact_details()`, which removes email, phone and the alternate phone from applications submitted more than six months ago that are in a terminal stage or have not changed stage in six months, and stamps `contact_purged_at`; name, city, state, position, source, stage and history stay so reports are unchanged, a before-update trigger keeps a purged row purged, and a re-applicant arrives as a new row with fresh details. The same day the Edge Function `recruiting-retention` (pg_cron → `recruiting.request_file_purge()` → pg_net, using the market-check vault secret) deletes the application's resumes, portfolios and scans from Storage and their `application_files` rows, stamps `files_purged_at`, and a trigger refuses new files for it; hires included. Jotform keeps the original. **Good leads are the one exception** (decided 2026-11-09): an application staff flag as a good lead (`application_status.is_lead`, with a required reason) is skipped by the purge until `lead_keep_until`, which defaults to twelve months after the application and cannot be later; then the same daily job clears the flag with its reason and dates and the six-month rule applies again. The reason and dates are HR and Admin only; managers see the flag.
- **Claude (Anthropic API):** applicant summaries (Phase 9b) send one application's allowlisted answers and the position's job description; the reply translator sends the message being translated (for a contact-log template, the template text with its placeholders unfilled, never the applicant's name). Never sent: name, email, phones, address, contact preference, source, referrer, employers' phones, supervisors, files, and the age, identity and work-authorisation, fitness-for-duties, drug-policy and contact-employer answers. The same run sends the title, department and description text of the other open and closed positions at the location applied to, and lists up to three the application relates to, each with the stated facts behind it (position suggestions, 2026-11-27); resumes are still not read. Summaries are HR and Admin only and never score, rank or recommend; managers see only the English translation of answers they can already read. Translated messages are not stored. `docs/applicant-summary-rules.md` is the HR-facing list, kept in step with `SYSTEM_PROMPT` in the function. Requests go through Rexius' Claude Console organization; Anthropic's commercial terms delete API inputs and outputs within 30 days (longer only if flagged or required by law) and do not train on them. The market and national checks send position details only; since 2026-12-03 the market check also sends the position's public rexius.com job page text.

## 6. Data model (schema `recruiting`)

| Table | Purpose | Key columns |
| --- | --- | --- |
| `profiles` | One row per app user (admins read all rows, everyone else their own; names and roles for everyone are in the view `profile_names`) | `user_id` (FK auth.users), `role` enum (admin, hr, advertiser, manager), `name`, `location` (nullable), `created_at`, `mfa_required` (default true), `must_change_password`, `temp_password_expires_at`, `login_made_by_tracker` (set only by `recruiting-users` or the SQL Editor) |
| `forms` | The Jotform forms and their question maps | `id`, `jotform_form_id`, `label`, `language`, `questions` jsonb, `field_map` jsonb, `updated_at` |
| `applications` | One row per application: a Jotform submission, or a paper application typed in by staff | `id`, `origin` (jotform, manual; default jotform), `jotform_submission_id` (nullable, unique where not null; required for jotform rows, forbidden for manual), `form_id` (nullable; same rule), `submitted_at` (for manual rows: the date the paper was received), `name`, `email`, `email_norm`, `phone`, `phone_norm`, `location`, `position_text`, `position_id` (nullable FK), `source`, `source_detail`, `referred_by`, `available_start`, `answers` jsonb (cleaned; manual rows hold only `manual_notes`), `jotform_url` (null for manual), `entered_by`, `entered_at` (manual rows; stamped by trigger from the session), `imported_at` |
| `application_files` | Resumes, portfolios and scans of paper applications | `id`, `application_id`, `storage_path`, `original_name`, `kind` (resume, portfolio, scan, other), `jotform_url` |
| `application_status` | Current review state, one per application | `application_id` (PK), `stage_id`, `assigned_to` (text), `tags` text[], `updated_by`, `updated_at`; good lead: `is_lead`, `lead_reason`, `lead_revisit_on`, `lead_keep_until`, `lead_flagged_by`, `lead_flagged_at` (a flag beside the stage, never a stage); follow-up (since 2026-12-04): `follow_up_on`, `follow_up_note`, `follow_up_set_by`, `follow_up_set_at`, stamped by trigger; interview (since 2026-12-04): `interview_at`, `interview_where`, `interview_set_by`, `interview_set_at`, stamped by trigger; outcome reason (since 2026-12-04, only in Not selected / Withdrawn): `outcome_reason_id`, `outcome_reason_set_by`, `outcome_reason_set_at` |
| `application_notes` | HR and admin notes, one row per note (since 2026-12-04); the writer may correct or delete their own for 24 hours | `id`, `application_id`, `body`, `created_by`, `author_name`, `created_at`, `edited_at`, `carried_over` (text from the old single box), all but `body` set by trigger |
| `outcome_reasons` | Why an application ended without a hire (since 2026-12-04); admin and hr read, changed with SQL | `id`, `side` (rexius, applicant), `label`, `sort_order`, `is_active` |
| `status_history` | Every stage change | `id`, `application_id`, `from_stage_id`, `to_stage_id`, `changed_by`, `changed_at` |
| `stages` | Pipeline, admin-editable | `id`, `name`, `sort_order`, `is_terminal`, `is_hired`, `is_archive` (the one "set aside without an outcome" stage; `archive_before(date)` fills it) |
| `contacts` | Candidate communication log | `id`, `application_id`, `kind` (email, call, text, in_person), `direction`, `template_key` (nullable), `summary`, `by`, `at` (when it happened, never in the future), `logged_at` (when it was written; trigger-set) |
| `manager_feedback` | Manager response on a hand-off | `id`, `application_id`, `manager_user_id`, `verdict` (interested, pass, undecided), `note`, `at` |
| `position_aliases` | Other texts that mean a position at a location (Spanish labels, old labels, CAS free text); `match_position()` and the insert trigger use them | `id`, `position_id`, `alias`, `location`, `note`, `created_by`, `created_at`; unique on lower(alias)+location |
| `positions` | The roles Rexius hires for, kept for good: a seasonal or crew role that opens and closes stays one row (since 2026-11-01; before then each opening was a new row) | `id`, `title`, `location`, `department`, `hiring_manager`, `pay_min`, `pay_max`, `pay_unit` (the advertised range), `status` (draft, open, closed), `description_doc_id` (nullable), `jotform_option_label`, market-check settings |
| `position_openings` | One row per period a position was open; a trigger on `positions.status` starts and ends them, staff correct dates and notes only; applications count towards the opening they were submitted in, up to the next opening | `id`, `position_id`, `opened_at`, `closed_at` (null = current; only while the position is open), `opened_by`, `closed_by`, `note` |
| `position_pay_history` | Append-only log of the advertised range, one row per change, written by trigger; only the note is editable | `id`, `position_id`, `pay_min`, `pay_max`, `pay_unit`, `note`, `changed_by`, `changed_at` |
| `careers_pages` | One row per job page on rexius.com/blogs/careers the daily sync has seen; ties a page to a position by address | `id`, `url` (unique, rexius.com job pages only), `title`, `location`, `tags`, `pay_text`, `pay_min`, `pay_max`, `pay_unit`, `pay_problem`, `pay_applied_text`, `body_text` (the posting's text; the summary's fallback job description), `published_at`, `first_seen_at`, `last_seen_at`, `gone_at` (null = live), `position_id` (nullable), `link_source` (posting, title, staff), `ignored`; staff change only `position_id` and `ignored` |
| `careers_sync_runs` | One row per run of the careers sync, written only by the Edge Function | `id`, `ran_at`, `trigger` (schedule, manual), `requested_by`, `ok`, `pages_listed`, `changes` jsonb, `flags` jsonb, `error` |
| `postings` | Where a position was advertised (admin, hr and advertiser write) | `id`, `position_id`, `channel` (rexius_com, indeed, craigslist, google_ads, referral, other), `url`, `utm_source`, `utm_campaign`, `posted_at`, `ended_at` |
| `channel_spend` | Hand-entered figures per period (admin and advertiser only since 2026-12-04) | `id`, `posting_id`, `period_start`, `period_end`, `spend`, `views`, `applies`, `notes` |
| `offers` | Offer history, no wages | `id`, `application_id`, `position_id`, `offered_at`, `outcome` (pending, accepted, declined, withdrawn), `responded_at`, `notes` |
| `referrals` | Referral bonus tracking | `id`, `application_id`, `referrer_name`, `referrer_employee` (text), `hired`, `bonus_paid_at` |
| `documents` | Descriptions, guides, application forms, templates | `id`, `title`, `kind`, `position_id` (nullable), `storage_path`, `body`, `version` (set by trigger), `min_role`, `updated_at`, `retired_at`, `retired_by` (retired = hidden from the library and pickers, history kept), `language` (en, es, both) |
| `document_versions` | Earlier versions of a document's file or text, one row per replaced version, written only by the trigger `documents_keep_version`; readable by whoever may read the document, and an earlier file is readable through it | `id`, `document_id`, `version`, `title`, `storage_path`, `body`, `in_use_from`, `replaced_at`, `replaced_by` |
| `applicant_summaries` | One row per Claude summary of an application (Phase 9b), never overwritten; written only by the Edge Function | `id`, `application_id`, `position_id`, `requested_by`, `created_at`, `finished_at` (null with `error` null = running), `answer_language` (en, es, mixed, other), `summary` jsonb (`overview`, `experience`, `licences`, `availability`, `location`, `not_stated`, `check_in_application`), `translations` jsonb (`[{key, label, original, english, manager}]`), `other_positions` jsonb (`[{position_id, title, location, status, had_description, matches[], not_stated[]}]`, at most three, ordered by the function: open first, then title), `catalog_size` (other positions compared; null before 2026-11-27), `had_description`, `model`, token counts, `cost_usd`, `error` |
| `jotform_check_runs` | One row per run of the hourly Jotform check, written only by the Edge Function `recruiting-jotform-check`; admin and hr read | `id`, `ran_at`, `finished_at`, `ok`, `window_days`, `forms_checked`, `submissions_seen`, `imported` jsonb (`[{application_id, submission_id, form}]`), `files_copied`, `problems` jsonb (`[{kind, form, submission_id, application_id, name, reason}]`), `jotform_calls_left`, `error` |
| `message_translations` | Usage of the reply translator, never the text (admin only since 2026-12-04) | `id`, `application_id` (set null on delete), `requested_by`, `created_at`, `direction` (en-es, es-en), `chars_in`, `chars_out`, `model`, token counts, `cost_usd`, `error` |
| `deleted_applications` | One row per deleted application, written by a before-delete trigger so the daily file purge removes its files (no name or contact detail); admins read it | `id`, `application_id`, `origin`, `jotform_submission_id`, `folder`, `file_paths`, `deleted_by`, `deleted_at`, `files_purged_at` |

Reporting views (create in Phase 7, but design the columns above so they are possible): applications by source and stage; time in stage; spend by channel by month; position funnel (applied → reviewed → sent → interview → offer → hired) by position and by source; time to fill per position.

## 7. Roles and policies

| Role | Applications and status | Notes, offers, raw answers | Positions, postings | Ad spend and cost reports | Claude costs | Documents | Users |
| --- | --- | --- | --- | --- | --- | --- | --- |
| admin | read, write, delete | read, write | read, write | read, write | see | read, write (all kinds) | invite, remove, change roles |
| hr | read, write, delete (since 2026-12-04) | read, write | read, write | no | no | read, write | — |
| advertiser | read (curated columns) | no | positions read; postings read, write | read, write | no | read where `min_role` allows (manager level) | — |
| manager (parked) | read (curated columns) | no | read | no | no | read where `min_role` allows | — |

No profile row = no access. Implement the curated manager view as a database view that omits restricted columns, and grant managers select only on that view; advertisers read the same view.

Helpers: `is_staff()` (admin, hr), `sees_spend()` (admin, advertiser: `channel_spend`, `report_spend_by_channel_month`, `report_cost_by_channel`), `works_on_ads()` (admin, hr, advertiser: `postings` writes, `report_applications_by_source_stage`, `report_position_funnel`). Every other report view is admin and hr. In `web/`, `RR.state()` carries `staff`, `seesSpend`, `adsWork` and `seesAiCost` (admin), and CSS hides `.staff-only`, `.spend-only` and `.ads-staff-only` by `body[data-role]`; anything new that shows a money figure checks `seesSpend` (ad spend) or `seesAiCost` (Claude), never `staff`.

Applicant summaries: admin and hr read them; nobody writes them from the browser (the Edge Function `recruiting-applicant-summary` writes with the service role). Translation usage (`message_translations`) is admin only. What Claude costs (summary usage line, translation price, bulk estimate, market and national check tokens and prices, the spending box) is shown to admins only; for HR that is a display rule, since the cost columns sit on rows HR reads. Managers get only `applications_for_managers.translation`: the English translation of answers the view already shows, from the newest finished summary. The view `position_suggestions` (which applications' newest summaries named a position) is admin and hr only.

Deleting an application (admin and hr): a before-delete trigger records it in `deleted_applications` and puts a Jotform submission into `purged_submissions`; the daily `recruiting-retention` run removes its files from Storage.

## 8. Phases

Each phase is one session and one pull request.

| Phase | Delivers | User must do first | Status |
| --- | --- | --- | --- |
| 0 Prototype | Artifact tracker proving data and mappings (`reference/prototype-tracker.html`) | — | done |
| 1 Spec | Planning document in the claude.ai Project | — | done |
| 2 Repo and Supabase setup | Repo layout, `supabase/config.toml`, migration creating schema `recruiting`, README with the manual steps (expose schema, link CLI) | Create empty repo; have project URL and anon key; confirm the Supabase plan is paid (free projects pause after 7 idle days and drop webhooks) | done (the `recruiting` schema is exposed on the hosted project; the user became an org Administrator on 2026-10-28) |
| 3 Schema and roles | Migrations for every table, enums, RLS, helper functions, stages seeded, positions seeded from `docs/positions-seed.csv`, SQL to make the first admin | Fill `docs/positions-seed.csv` (title, location, department, hiring manager, pay range, posting URLs) | done |
| 4 Backfill | `scripts/backfill/` importing all existing submissions with cleanup rules and resume copy to storage; idempotent on `jotform_submission_id`; migration for the private `recruiting-files` bucket | Put `JOTFORM_API_KEY`, `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the gitignored `.env` (README step 10); never paste them in chat | done |
| 5 Webhook | Edge Function `recruiting-jotform-webhook` with a shared-secret check (`?secret=` on the URL), submission fetched from Jotform's API, same cleaning as the backfill through the shared module `supabase/functions/_shared/clean.mjs`; local test with `scripts/webhook-test/stub-jotform.mjs` | An org Administrator sets `JOTFORM_API_KEY` and `JOTFORM_WEBHOOK_SECRET` as Edge Function secrets; deploy with `--no-verify-jwt`; add the function URL with the secret to each of the three forms (Jotform settings → Integrations → Webhooks); README step 14 | done (PR 11, merged 2026-10-27; hosted secrets and the Jotform webhook URLs are README step 14) |
| 6 Frontend and login | `web/` tracker with login, roles, pipeline, filters, drawer, contact log, CSV export; migration adding `files` to the manager view | — | done (hosted cutover in Phase 8) |
| 7 Positions, channels, documents, reports | Positions UI, postings and spend entry, dropdown-drift check, position aliases and re-link, offers, referrals, document library, Reports page over the `report_*` views | Channel spend figures; documents to upload | done (PR 7, merged 2026-10-26; hosted cutover in Phase 8) |
| 8 Hosting and invites | GitHub Pages workflow, invite and password-reset flow in `web/`, `scripts/make-profile.sql`, README step 13 (Pages source, repo variables, auth URLs, SMTP, invites) | Decide who gets which role; set Pages source and the two repo variables | done (site live 2026-10-27; the three `20261030` migrations and the hosted backfill are done, checked 2026-11-19; the only profile then was the admin's, so adding people is what remains, from the Users page; the Supabase auth URLs were not re-checked) |
| 9a Market check | Edge Function `recruiting-market-check` calling the Anthropic API with web search: pay references and local demand per position, opt-in, stored as dated runs with sources and cost (decisions below) | Rexius-owned Claude Console account with a monthly spending cap; the key is the Edge Function secret `ANTHROPIC_API_KEY_RECRUITING` (set 2026-10-30; the suffix marks which app on the shared project owns it, and the function reads that name, not `ANTHROPIC_API_KEY`) | done (PR 25, merged 2026-10-30; migration `20261106000100`, README step 15; first hosted run: 6 searches, about $0.56; tracking is off for every position until HR turns it on. Follow-ups PR 26 to 28: search depth, PDF report, national check) |
| 9b Applicant summaries | Edge Function `recruiting-applicant-summary`: a Claude-written summary of one application against its position (facts only: no score, rank or recommendation) with an English translation of answers not in English, run on demand from the drawer by HR or Admin; a reply translator (English to Spanish and back); managers see translations of answers they can already read; `docs/applicant-summary-rules.md` for HR | HR agrees to `docs/applicant-summary-rules.md` (what the summary may and may not say) | done (PR 40, merged 2026-11-03; branch `claude/applicant-summaries`: migration `20261112000100`, the function, `web/summary.js`, README step 16; verified on the local stack with the stub Claude API, 225 policy checks pass; on 2026-11-03 the migration was applied to the hosted project and the function deployed, and it answers 401 without a session; first hosted run 2026-11-09 on a Jotform application: 12 s, about $0.03) |

Outside the phase table there have been many smaller changes. **`docs/change-history.md` has one entry for each** (what it is, the rules it set, which README section has the detail); read the entry before touching that feature, and add an entry and a name here when a change lands. In order: manual application entry (paper applications with scans); application download as PDF; the Archived stage and `archive_before`; the pre-2026 cleanup and the October cutoff; the CSV formula guard; two-factor sign-in and the Security page; street addresses dropped; six-month retention of contact details and files; the unmatched purge; the CAS free-text position rule; market check search depth, PDF report and the PDF kit; the national market check; the Spanish 2026 form; reopenable positions; bulk status and live dropdowns; good leads; the careers page sync; the Users page and sign-in links without email; Jotform times read as US Eastern; benefits in the market check; the update prompt; the contact date; testing sign-in (temporary passwords, two-factor per person); the file viewer; the market link check; the review fixes, review hardening and review follow-ups of 2026-11-26 and 27; position suggestions; the Pages deploy retry; application forms in Documents; readable job descriptions; spend entry; the Jotform to-do list; per-opening counts; market check spending; benefits comparison by employer; new benefit categories; market check comparison; templates in the contact log; document version history; document language; Documents guards; market history reports; roles (Advertiser, costs for admins, HR deletes); the hourly Jotform check; application filters and bulk stage change; the live list; Needs attention; Sent to suggestions; notes as a log; follow-up dates; previous / next in the drawer; remembered filters; outcome reasons; the outcome reasons report; honest report figures; report date filters; old notes column dropped; earlier applications in the drawer; Called, no answer; reason with a bulk move; no-answer count; interview dates; bulk tags; day counter switched off; Applications review fixes; typing kept across redraws.

Rules from those changes that apply to almost any session:

- A migration that the frontend depends on is applied to the hosted project before the `web/` change is merged, because merging publishes the site. Edge Functions the change touches are deployed in between.
- `web/index.html` carries a Content-Security-Policy and integrity hashes on its CDN scripts. After changing a library version or the Word-preview frame script, run `npm run csp:check`; a new Supabase address must be added to `connect-src`.
- From the browser staff add only `origin = 'manual'` applications and cannot change a row's origin, Jotform ids, purge stamps or a Jotform row's `submitted_at`. `profiles` is readable by admins and by each user for their own row; names and roles for everyone are in the view `profile_names`.
- The Users page changes passwords, makes sign-in links and deletes unused logins only for logins the tracker itself created (`profiles.login_made_by_tracker`); `auth.users` is shared with the other app.
- The careers sync never creates positions and never edits Jotform. Applicant summaries never score, rank or recommend; the other positions a summary lists are ordered by the function (open first, then title), never by Claude, and nothing moves an application on its own.
- Tests: `npm run backfill:test`, `careers:test`, `market:test`, `jotform-check:test`, `csp:check`, and `scripts/test-policies.sql` against a freshly reset local stack. `.github/workflows/tests.yml` runs all of them on every pull request.

The **Market history** reports under Reports (run to run, and by season) were the last planned item, done 2026-12-03; nothing else is planned.

### Phase 9 decisions (2026-10-29)

Agreed in planning before any Phase 9 code exists. The session that builds 9a or 9b starts from these.

- **Market check, not salary research alone.** One run per position answers two questions from public job postings: what others are paying for this role in this location, and who else is hiring for it right now. The result is a short summary, the pay ranges found, a list of competing postings (employer, title, pay if shown, posting date, URL), and the sources. It is a sample from search results, never presented as a complete count; the useful signal is the change from run to run.
- **Opt-in per position.** A position has market tracking off by default. HR turns it on for roles that are urgent and picks a cadence (weekly or monthly). A "Check now" button on the position page runs one check for any position, tracked or not. A position switching to `open` with tracking on runs a check at once; closed and draft positions are skipped. The schedule is a daily pg_cron job that picks positions whose last run is older than their interval, so no position needs its own job.
- **Dated runs, never overwritten.** Table `market_checks` (one row per run: `position_id`, `ran_at`, `summary`, `pay_ranges` jsonb, `postings` jsonb, `sources` jsonb, `input_tokens`, `output_tokens`, `searches`, `model`, `error`) so the position page shows the latest run and a history across seasons. The run also compares the postings it found against the position's own `pay_min`/`pay_max` and flags a range below what others advertise.
- **Mechanism.** Supabase Edge Function (Deno, official Anthropic TypeScript SDK) using the server-side web search tool with a small `max_uses`; no scraping code of our own. Indeed and LinkedIn block page fetches, so the function works from search results and employers' own careers pages; that is enough. Model: Claude Opus 5.5 unless measured cost says otherwise. Store the response's usage figures on the row so real cost replaces estimates.
- **Cost expectation.** About $0.50 per run at 2026-10 list prices (a few searches at $0.01 each plus tokens). A few urgently tracked roles checked weekly is under $10 a month; all 17 open positions weekly would be about $35. Set a monthly spending cap in the Claude Console that matches the approved figure.
- **Applicant summaries (9b).** A summary of one application against the posted role's requirements (relevant experience, licences, availability, location match, language), visible to HR and Admin only, run on demand from the drawer. No scores, no ranking, no recommendation to hire or reject; the summary states facts from the application and nothing from outside it. Application text sent to the API is the cleaned `answers` the tracker already holds, which never contains the never-store fields; the request is logged with usage like a market check.
- **Applicant summaries as built (2026-11-03).** What Claude reads is an allowlist built in the function from `forms.field_map` (four keys added for questions 66, 273, 275 and 276), not the whole `answers` JSON, so a question added to a form later is never sent until someone maps it; the applicant's name and contact details are never sent. The answer is structured output (JSON schema) checked again by the function, and translation originals are copied from the application by the function rather than written by Claude. Each written answer carries a `manager` flag, and the manager view shows translations of manager-visible answers only. Reply translation is part of 9b because the Spanish-speaking applicants it serves are the same ones the translations are for; it stores usage only. Resumes are not read: a resume can hold the never-store fields (address, date of birth), so adding them is a decision for HR, not a default. Refusal fallbacks (`fallbacks: "default"`) are on for both actions. Role overviews and posting drafts, which the row once said could ride along, are not built; they remain candidates for a later change.
- **Account ownership.** The Claude Console organization, the API key and the bill belong to Rexius, not to a personal account, for the same reason the GitHub organization does. Done 2026-10-30: the Console organization is linked to the Rexius Claude Team account (it came with credits), the key lives in a `recruiting` workspace with its own monthly spend cap and is linked to a service account, and it is stored on the hosted project as `ANTHROPIC_API_KEY_RECRUITING`. Workload Identity Federation was considered and skipped: Supabase Edge Functions issue no identity token Anthropic can verify.

## 9. Open questions (ask only when a phase needs the answer)

- Whether managers should eventually leave feedback (table exists; UI can wait).
- Department and hiring manager per location, for the positions seed.
- Whether the inventory app needs anything beyond the shared user convention.

## 10. Kickoff prompt for the first Claude Code session

Paste this to start Phase 2:

> Read CLAUDE.md and the reference folder. We are starting Phase 2 of the Rexius Recruiter build. Set up the repo layout described in section 3, initialise the Supabase project config for schema `recruiting`, write the first migration that creates the schema and the `profiles` table with RLS, and write a README that lists exactly what I need to do by hand in the Supabase dashboard (expose the schema, link the CLI, set redirect URLs). Do not ask me for any secrets; tell me where to set them. Open a pull request when done.
