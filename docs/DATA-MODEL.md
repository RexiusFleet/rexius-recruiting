# Data model

The database as it stands after every migration in `supabase/migrations/` (the last is
`20261123000100`), and what enforces each rule. Read from the migration files on 2026-11-28, not
from the live database. `docs/database-conventions.md` has the rules for writing migrations; who
can read and write each table is in `docs/SECURITY-PRIVACY.md`.

Everything is in schema `recruiting`. Every table has row-level security on.

## 1. Tables

### People and access

| Table | Purpose | Key columns and constraints |
| --- | --- | --- |
| `profiles` | One row per app user; no row means no access | `user_id` (PK, FK `auth.users`, cascade), `role` (admin, hr, manager), `name`, `location` (unused so far), `mfa_required` (default true), `must_change_password`, `temp_password_expires_at`, `login_made_by_tracker` |

### Applications

| Table | Purpose | Key columns and constraints |
| --- | --- | --- |
| `forms` | The Jotform forms and their question maps | `jotform_form_id` (unique), `label`, `language` (en, es), `default_location`, `questions` jsonb, `field_map` jsonb, `is_active` |
| `applications` | One row per application: a Jotform submission or a paper application typed in | `id` uuid; `origin` (jotform, manual); `jotform_submission_id` (partial unique index where not null); `form_id`; `submitted_at`; `name`, `first_name`, `last_name`; `email`, `email_norm`, `phone`, `phone_norm`; `city`, `state`; `location`; `position_text`; `position_id` (FK, set null); `source`, `source_detail`, `referred_by`; `available_start`; `language`; `has_resume`; `answers` jsonb; `jotform_url`; `entered_by`, `entered_at` (manual rows); `imported_at`, `updated_at`; `contact_purged_at`, `files_purged_at`. Check constraints: a jotform row has a submission ID and form; a manual row has neither and no `jotform_url` |
| `application_files` | Resumes, portfolios, scans | `application_id` (cascade), `storage_path` (unique), `original_name`, `kind` (resume, portfolio, scan, other), `content_type`, `size_bytes`, `jotform_url` |
| `application_status` | Current review state, one per application | `application_id` (PK, cascade), `stage_id`, `stage_since`, `assigned_to` (text), `notes`, `tags` text[], `updated_by`, `updated_at`; good lead: `is_lead`, `lead_reason`, `lead_revisit_on`, `lead_keep_until`, `lead_flagged_by`, `lead_flagged_at` |
| `status_history` | Every stage change, append-only | `application_id` (cascade), `from_stage_id`, `to_stage_id`, `changed_by` (null = the system), `changed_at` |
| `stages` | The pipeline; a table, not an enum, so admins can edit it | `name` (unique), `sort_order` (unique), `is_terminal`, `is_hired`, `is_archive` (at most one). Hired implies terminal; archive implies terminal and not hired |
| `contacts` | Candidate communication log | `application_id` (cascade), `kind` (email, call, text, in_person), `direction` (outbound, inbound), `template_key`, `summary`, `by_user_id`, `by_name`, `at` (when it happened), `logged_at` (when written) |
| `manager_feedback` | A manager's response on an application | `application_id` (cascade), `manager_user_id` (cascade), `verdict` (interested, pass, undecided), `note`, `at` |
| `offers` | Offer history. No wage column exists | `application_id` (cascade), `position_id`, `offered_at`, `outcome` (pending, accepted, declined, withdrawn), `responded_at`, `notes`. A non-pending outcome needs `responded_at` |
| `referrals` | Referral bonus tracking | `application_id` (unique, cascade), `referrer_name`, `referrer_employee` (text), `hired`, `bonus_paid_at`. Bonus paid implies hired |
| `purged_submissions` | Jotform submissions deleted on purpose, so imports skip them | `jotform_submission_id` (PK), `reason`, `purged_at` |

### Positions and advertising

| Table | Purpose | Key columns and constraints |
| --- | --- | --- |
| `positions` | The roles Rexius hires for, kept for good; a role that opens and closes stays one row | `title`, `location`, `department`, `hiring_manager`, `pay_min`, `pay_max`, `pay_unit` (the advertised range), `status` (draft, open, closed), `description_doc_id`, `jotform_option_label`, `benefits`, market-check settings. No uniqueness on title and location |
| `position_openings` | One row per period a position was open | `position_id` (cascade), `opened_at`, `closed_at` (null = current), `opened_by`, `closed_by`, `note`. One current opening per position; no overlaps |
| `position_pay_history` | Append-only log of the advertised range | `position_id` (cascade), `pay_min`, `pay_max`, `pay_unit`, `note`, `changed_by`, `changed_at` |
| `position_aliases` | Other texts that mean a position at a location | `position_id` (cascade), `alias`, `location`; unique on lower(alias) and location |
| `postings` | Where a position was advertised | `position_id` (cascade), `channel` (rexius_com, indeed, craigslist, google_ads, referral, other), `url` (http or https only), `utm_source`, `utm_campaign`, `posted_at`, `ended_at` |
| `channel_spend` | Hand-entered figures per period | `posting_id` (cascade), `period_start`, `period_end`, `spend`, `views`, `applies`, `notes` |
| `careers_pages` | One row per job page on rexius.com the sync has seen | `url` (unique, rexius.com careers pages only), title, pay line fields, `body_text`, `first_seen_at`, `last_seen_at`, `gone_at`, `position_id`, `link_source` (posting, title, staff), `ignored` |
| `careers_sync_runs` | One row per run of the careers sync | `ran_at`, `trigger`, `ok`, `pages_listed`, `changes`, `flags`, `error` |

### Documents and Claude-written records

| Table | Purpose | Key columns and constraints |
| --- | --- | --- |
| `documents` | Descriptions, interview guides, templates | `title`, `kind`, `position_id`, `storage_path` or `body`, `version`, `min_role` (default hr) |
| `market_checks`, `national_checks` | One row per market or national check run | `position_id` (cascade), `ran_at`, summary, pay ranges, postings, sources, benefits, token counts, searches, model, `error` |
| `applicant_summaries` | One row per summary of an application | `application_id` (cascade), `position_id`, `requested_by`, `created_at`, `finished_at`, `answer_language`, `summary`, `translations`, `other_positions`, `catalog_size`, `had_description`, model, token counts, `cost_usd`, `error` |
| `message_translations` | Usage of the reply translator, never the text | `application_id` (set null), `requested_by`, `direction`, character and token counts, `cost_usd`, `error` |

`recruiting.schema_migrations` is created by `scripts/db-migrate.mjs`, not by a migration.

Views: `applications_for_managers` (the manager's only path to applications), `profile_names`
(user, name, role), `position_suggestions` (staff only), and eight `report_*` views (staff only).
All run with the owner's rights and carry their access check in the `where` clause.

Storage: one private bucket, `recruiting-files`, with three prefixes: `applications/<form>/<submission>/`
(imported files), `manual/<application id>/` (paper applications), `documents/<id>/` (library).

Scheduled jobs (pg_cron, UTC): `recruiting-purge-contact-details` 10:20, `recruiting-purge-files`
10:40, `recruiting-market-checks` 13:00, `recruiting-careers-sync` 14:15.

## 2. How a record lives

| Event | What happens | Enforced by |
| --- | --- | --- |
| Application arrives from Jotform | Insert by the webhook or backfill | Unique index on the submission ID |
| Application typed in from paper | Insert by admin or hr with `origin = 'manual'` | RLS allows only manual inserts from the browser; trigger stamps `entered_by` |
| Any application inserted | Position matched; `application_status` row created in the first stage; first `status_history` row written | Triggers `applications_link_position`, `applications_init_status` |
| Stage changed | `stage_since` and `updated_by` stamped; a `status_history` row appended | Trigger `application_status_log_stage_change`; browsers have no insert, update or delete on `status_history` |
| Position opened or closed | An opening row started or ended | Trigger `positions_track_openings` |
| Advertised pay changed | A pay-history row appended | Trigger `positions_log_pay` |
| Set aside in bulk | `archive_before(date)` moves first-stage applications to Archived | Function, staff only |
| Six months pass | Email and phones nulled, files deleted, stamps set; the row, stage and history stay | Daily jobs; triggers keep a purged row purged and refuse new files |
| Application deleted | Status, history, files rows, contacts, offers, referral, feedback and summaries go with it | Foreign keys with cascade. Only an admin may delete, and the page offers no delete button: it is done in the dashboard |

## 3. What enforces what

| Rule | Database | Page | Importer | People |
| --- | --- | --- | --- | --- |
| One row per Jotform submission | Unique index | | Checks first | |
| Never-stored fields are not kept | No column exists; policy test asserts keys absent | | `never_import` list, signature and licence guards | Black out scans before upload; do not type them into notes |
| Stage history cannot be rewritten | No write grant; trigger writes it | | | |
| Jotform rows keep their identity | Trigger restores origin, IDs, purge stamps, `submitted_at` on browser updates | | | |
| At least one admin | Trigger `profiles_keep_one_admin` | | | |
| Good lead needs a reason and at most twelve months | Trigger `application_status_keep_lead_fields` | Form | | |
| A contact is not dated in the future | Trigger `contacts_stamp` | Form | | |
| Openings do not overlap | Trigger and partial unique index | | | |
| Runs of summaries are never overwritten | Browsers have no write access | | | |
| Duplicate applicants are flagged | Normalised columns and indexes only | Groups by email or phone | Normalises | Staff decide what a duplicate means |
| Stage order | **Nothing.** Any stage may move to any other, including out of a terminal stage | Dropdown lists all stages | | Staff judgment |
| Two people editing one record | Nothing | Notes only: a save checks `updated_at`, and reports a conflict rather than overwrite | | |

## 4. Times

- Columns ending `_at` are `timestamptz`.
- `submitted_at` for a Jotform row is Jotform's `created_at`, which is US Eastern wall-clock time
  whatever the account's zone; it is read with `JOTFORM_CLOCK` (`America/New_York`). For a manual
  row it is the date the paper was received, and staff can change it.
- Business dates (the records-start cutoff, `archive_before`, the seasonality report, date
  filters on the page) are Oregon dates, `America/Los_Angeles`.
- The six-month retention clock runs from `submitted_at`.

## 5. Known limits

Read from the migrations and `web/app.js`. Each is listed in `ROADMAP.md`; none is changed here.

1. **Last write wins** on stage, assignee, tags and the good-lead flag when two people edit the
   same application. Only notes are protected.
2. **No transition rules.** A terminal stage can be left; nothing requires a stage to be passed
   through. Whether any rule should exist is a business question.
3. **Several "who did it" columns are supplied by the page**, not stamped by the database:
   `contacts.by_user_id` and `by_name`, `offers.created_by`, `documents.created_by`,
   `position_aliases.created_by`, and `application_status.updated_by` outside a stage change. A
   staff user writing through the API directly could set them to anyone. Stage history
   (`changed_by`) and manual-entry `entered_by` are stamped by the database.
4. **Staff can edit the imported content of a Jotform row** (name, email, phone, `answers`). Only
   its identity columns are guarded. There is no record of such an edit.
5. **Market and national check rows can be edited or deleted by staff from the API**, although
   they are described as dated runs that are never overwritten. Summaries are properly read-only.
6. **`application_files` rows are loosely tied.** Staff can insert a row with any `storage_path`;
   the `manual/` upload rule checks the prefix only.
7. **Two definitions of "reached Hired".** The manager view's `furthest_stage_id` counts any past
   Hired row; the funnel and time-to-fill reports count only applications hired now. A corrected
   mis-click shows differently in the two.
8. **The entry stage is "lowest sort order".** Reordering stages changes where new applications
   start.
9. **An admin's delete is not recorded in `purged_submissions`** and does not remove the files in
   Storage; the next backfill can re-import the application.
10. `postings_url_is_web` was added `NOT VALID`: rows that existed before it are unchecked.

Worth automated tests that do not exist yet: two deliveries of one submission; a refresh of a
purged row; concurrent stage changes; deleting an application and re-running the import.
