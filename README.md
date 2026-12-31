# Rexius Recruiter

A standalone web app for Rexius' recruiting lead, HR team, and hiring managers. It logs every
job application from three Jotform forms, tracks each one through the pipeline, keeps positions,
postings, and channel spend in one place, and reports on recruiting. `CLAUDE.md` is the full
brief; this file is the operator's guide.

Backend: one Supabase project shared with the inventory app, named **AM Projects** in the
dashboard (ref `hibjqcgitqtgmkurghlw`; it was named Apparel until November 2026). The name is
only a label: every tool here connects by ref, not by name. This app owns the
Postgres schema `recruiting`). Frontend: static HTML/JS in `web/`, run locally during development and
published to GitHub Pages at https://rexiusfleet.github.io/rexius-recruiting/ (step 13).

## Repo layout

| Path | What it holds | Phase |
| --- | --- | --- |
| `supabase/config.toml` | Supabase CLI config. `recruiting` is in the exposed schemas; auth defaults match the dashboard steps below | 2 |
| `supabase/migrations/` | Database migrations. Applied to the hosted project with `npm run db:migrate`, never with `supabase db push` (see "Two repos, one project"). One file per change, never edited after it has been applied | 2+ |
| `supabase/seed.sql` | Local-only seed: four test sign-ins and sample applications for `db reset` | 3 |
| `supabase/functions/recruiting-jotform-webhook/` | Edge Function that receives Jotform's webhook for each new submission, fetches the submission from Jotform's API and inserts it with the backfill's rules (step 14; its README has the request and response shapes) | 5 |
| `supabase/functions/_shared/clean.mjs` | The cleanup, field-map and never-import rules, one submission in and one `applications` row plus its files out. Canonical copy, used by the webhook and re-exported by `scripts/backfill/lib/clean.mjs` | 4, 5 |
| `supabase/functions/recruiting-retention/` | Edge Function the daily job calls to delete the files of applications past the six-month retention ("What the contact-retention change created") | retention |
| `supabase/functions/recruiting-careers-sync/` | Edge Function the daily job (and "Check now") calls to keep positions in step with the job pages on rexius.com ("What the careers sync created") | careers sync |
| `supabase/functions/_shared/careers.mjs` | The careers sync rules: feed parsing, the pay line reader and `planSync()`; shared by the function and `scripts/careers-sync/` | careers sync |
| `scripts/careers-sync/` | Tests for the sync rules (`npm run careers:test`), a read-only dry run against the live site (`npm run careers:dry-run`) and a stand-in careers site for the local stack (`npm run careers:stub`) | careers sync |
| `supabase/functions/.env.example` | Names of the webhook's local variables; copy to the gitignored `supabase/functions/.env` for `functions serve` | 5 |
| `supabase/functions/recruiting-applicant-summary/` | Edge Function for applicant summaries and the reply translator (Phase 9b, step 16) | 9b |
| `scripts/summary-test/stub-anthropic.mjs` | Stand-in for the Claude API so summaries and scan reads can be tested on the local stack with no key, no cost and no data leaving the machine (`npm run summary:stub`) | 9b |
| `supabase/functions/recruiting-scan-read/` | Edge Function behind "Read the scan" in the Add application form: Claude reads a paper application's scan and the answer fills the form (step 17, "What reading the scan created") | scan read |
| `supabase/functions/_shared/scan-read.mjs`, `scripts/scan-read/` | What a scan read may send and return (file checks, the prompt, the checks on Claude's answer) and its tests (`npm run scan-read:test`) | scan read |
| `supabase/functions/recruiting-jotform-delete/` | Edge Function behind "Also delete from Jotform" in the delete window: deletes the submission in Jotform, then the application in the tracker (step 18, "What deleting from Jotform created"). The only code that changes anything in Jotform | delete from Jotform |
| `supabase/functions/_shared/jotform-delete.mjs`, `scripts/jotform-delete/` | The rules for removing one submission from Jotform (look first, never another form's, what counts as gone) and their tests (`npm run jotform-delete:test`) | delete from Jotform |
| `scripts/webhook-test/stub-jotform.mjs` | Stand-in for api.jotform.com (made-up submissions and a resume, each carrying the form's question list as the real API's do; it also accepts a delete, and `STUB_NEW_QUESTION=1` adds a question the stored list does not know) so the webhook, the hourly check and the Jotform delete can be tested on the local stack with no key and no real data (`npm run webhook:stub`) | 5 |
| `scripts/backfill/` | One-time import of existing Jotform submissions and their files (`npm run backfill`, `npm run backfill:test`); its own README explains options and rules | 4 |
| `scripts/db-migrate.mjs` | The migration runner behind `npm run db:migrate`, `npm run db:status` and `npm run db:print` | 2 |
| `scripts/make-admin.mjs`, `scripts/make-admin.sql` | Give an auth user the admin role (`npm run db:make-admin`, or paste the SQL) | 3 |
| `scripts/test-policies.sql` | Policy checks as every role against the local stack (271 checks after the contact date) | 3+ |
| `supabase/functions/recruiting-users/` | Edge Function behind the admin Users page: invite, change role or name, re-send, temporary passwords, employee numbers, remove ("What the Users page created", "What the testing sign-in change created", "What removing two-factor did") | users |
| `package.json` | The runner's `pg` dependency, `@supabase/supabase-js` for the backfill, and the npm scripts. The frontend has no build step | 2+ |
| `web/file-viewer.js` | The in-app viewer for resumes, portfolios, scans and the application PDF (PDFs and images shown in the tracker, with Download). See "What the file viewer created" | later |
| `web/pdf-kit.js`, `web/assets/fonts/` | The shared page frame, type and page-break rules for every PDF the tracker builds (application hand-off, market check, national check), and the four Public Sans weights it embeds (SIL Open Font License, `OFL.txt` beside them). See "What the PDF restyle created" | 9a+ |
| `scripts/pdf-samples/` | `npm run pdf:samples` renders the three PDFs from invented data into the gitignored `out/` folder, so a layout change can be checked without signing in; `npm run pdf:test` tests how text is cleaned for the PDF font (`safeText`) | 9a+ |
| `web/` | The frontend: `index.html`, `styles.css`, `app.js` (sign-in, Applications, drawer, the Add application form for paper applications), `positions.js`, `documents.js`, `reports.js`, `summary.js` (applicant summaries and translation in the drawer), `users.js` (admin Users page), `config.js` (project URL and publishable key only). No build step | 6, 7, 9b |
| `.claude/launch.json` | Lets the Claude desktop app start `npx serve web` on port 3000 for the in-app browser | 6 |
| `.github/workflows/pages.yml` | Publishes `web/` to GitHub Pages on every push to `main`, writing `config.js` from two repository variables on the way (step 13) | 8 |
| `scripts/make-profile.sql` | Give an invited user a role by pasting into SQL Editor. The Users page does this now; the script is the fallback when no admin can sign in | 8 |
| `docs/` | `database-conventions.md`, `positions-seed.csv` (seeded in Phase 3; department, manager and pay still to fill), `applicant-summary-rules.md` (what applicant summaries send, return and never say; for HR) | 2+ |
| `reference/` | Jotform question maps, submission shape, the Phase 0 prototype | 0 |

## What Phase 2 created in the database

Migration `20261025000000_create_recruiting_schema_and_profiles.sql`:

- Schema `recruiting`, with `usage` granted to `authenticated` and `service_role` only. The
  `anon` role gets nothing, so an unsigned-in request fails before it reaches a table.
- Enum `recruiting.user_role`: `admin`, `hr`, `manager`.
- Table `recruiting.profiles`: `user_id` (FK to `auth.users`), `role`, `name`, `location`,
  `created_at`. Row-level security is on. Anyone with a profile can read all profiles. Only
  admins can insert, update, or delete. A signed-in user with no profile row sees nothing.
- Function `recruiting.current_role()`: returns the calling user's role or null. Every later
  policy uses it.

The migration was run through the Supabase CLI against a local Postgres 16 with the policies
exercised as admin, HR, a user with no profile, `anon`, and `service_role`. It has not yet been
applied to the hosted project; that is step 4 below.

## What Phase 3 created in the database

Migrations `20261026000100` to `20261026000400`, all in schema `recruiting`:

- Helpers `is_staff()` (admin or hr), `set_updated_at()` (trigger), `first_stage_id()`,
  `role_rank()`; enums for position status, posting channel, file kind, contact kind and
  direction, offer outcome, feedback verdict and document kind.
- Tables: `stages`, `positions`, `postings`, `channel_spend`, `forms`, `applications`,
  `application_files`, `application_status`, `status_history`, `contacts`, `offers`,
  `referrals`, `manager_feedback`, `documents`. Every one has RLS on and explicit grants.
- Triggers: inserting an application creates its `application_status` row in the first stage
  and the opening `status_history` row; changing `stage_id` stamps `stage_since` and appends to
  `status_history`. The app never writes `status_history` directly (no insert grant).
- View `applications_for_managers`: the only path managers have to applications. It omits the
  raw `answers`, notes, tags, offers, referrals and the contact log, and surfaces education,
  skills and employment history from `answers` through each form's `field_map`.
- Seed data: eight stages (Applied → Hired, plus Not selected and Withdrawn), the three Jotform
  forms with their full question lists and field maps, and 17 positions from
  `docs/positions-seed.csv` (department, manager and pay still blank).

Role summary: admin and hr read and write everything (profiles and application deletes are
admin-only); managers read stages, positions, postings, forms, profiles, documents their
`min_role` allows, and the curated view, and may write their own `manager_feedback`; no profile
or `anon` sees nothing. Checked locally with `scripts/test-policies.sql` and through the local
Data API as each user.

## What Phase 4 created

Migration `20261027000100_storage_bucket_recruiting_files.sql`: the private Storage bucket
`recruiting-files` (25 MiB per file) and one policy on `storage.objects` letting any signed-in
user with a profile read its objects, which is what lets the frontend request short-lived signed
URLs for managers as well as staff. There is no write policy for browser sessions; only
`service_role` (the backfill script and, later, the webhook) writes to the bucket.

`scripts/backfill/`: the import described in `scripts/backfill/README.md`. On the local stack it
imported every submission from the three forms (about 1,600) with their resumes and portfolios,
skipped nothing it had already imported on a second run, and stored none of the driver-licence,
signature or initials answers. Running it against the hosted project is step 10 below.

## What Phase 6 created

Migration `20261028000100_manager_view_files.sql`: the curated view `applications_for_managers`
gains a `files` column (storage path, original name and kind of each resume or portfolio). Managers
have no select on `application_files`, so without it they could see that an applicant has a resume
but not open it. Nothing else in the view changed.

`web/`: the tracker. Plain HTML, CSS and JavaScript loading `@supabase/supabase-js` 2.118.0 from a
pinned jsDelivr URL, with the client created on schema `recruiting`. Email and password sign-in
through Supabase Auth, session persisted in the browser. After sign-in the app reads the user's
`profiles` row and:

- **admin / hr** get the full tracker over `applications` (joined to `application_status`,
  `application_files`, `forms`, `positions`): pipeline strip with clickable stage counts, filters
  (stage, form, location, position, source, date range, has resume, applied more than once, free
  text over name/email/phone/position), dense table sorted by submitted date with "Show more"
  paging at 100 rows, detail drawer with contact, application, education, skills and employment
  history read from `answers` through the form's `field_map`, resumes and portfolios opened through
  5-minute signed URLs from bucket `recruiting-files`, link to the Jotform submission, status change
  inline (the trigger writes `status_history`, shown in the drawer), assignee, tags and notes
  editing, duplicate badge and links when another application shares the email or phone, contact
  log (list and add), manager feedback (read), every answer with its question label, CSV export
  of the current filtered set with every column.
- **manager** gets the same screen fed from `applications_for_managers`: status as a read-only
  pill, no notes, tags, contact log, offers or raw answers, resumes through signed URLs, and a
  "Your feedback" form writing their own `manager_feedback` row. CSV export has the curated
  columns only.
- **no profile** sees a "No access, ask an admin" page with a sign-out button; the only request the
  app makes for them is the profile lookup, which returns nothing.

Verified in the browser against the local stack with all four `*@local.test` users, including
phone width (the filter rail collapses behind a Filters button; the table scrolls sideways).

## What Phase 7 created

Four migrations, all in schema `recruiting` (plus policies on `storage.objects` for this app's
bucket only):

- `20261029000100_position_aliases_and_matching.sql`: table `position_aliases` (text + location
  → position; unique per location ignoring case; anyone with a profile reads, staff write);
  `match_position(text, location)` (exact dropdown label, then title, then alias, all
  case-insensitive, open positions first); `relink_applications(p_all)` (sets `position_id` on
  applications that have none; staff only, returns the number changed); a `before insert`
  trigger on `applications` that runs the same matching so the webhook and backfill get aliases
  for free; an `after insert` trigger on `position_aliases` that links waiting applications the
  moment an alias is added. It also seeds ten **closed** positions for roles that appeared ten or
  more times in the backfilled data with no positions row (Retail Yard Associate, Marketing and
  Content Creator, CDL B Truck Driver, …; they were on the dropdowns before
  `docs/positions-seed.csv` was written) and nine aliases for Spanish-form labels that clearly
  name an existing position. On the local data that took the match rate from 543 to 1,221 of
  1,609 applications; most of the rest answered "Any".
- `20261029000200_manager_view_furthest_stage.sql`: `applications_for_managers` gains
  `furthest_stage_id` (the furthest non-terminal stage, or Hired, the application ever reached),
  so managers see the same funnel as staff without reading `status_history`.
- `20261029000300_documents_storage_policies.sql`: Storage rules for the document library.
  Objects under `documents/` in bucket `recruiting-files` are readable only when a
  `recruiting.documents` row points at them *and* the caller may read that row (so `min_role`
  applies to the file as well as the metadata); staff may upload, replace and delete under
  `documents/`; the resume prefix stays `service_role`-only. The Phase 4 read policy is
  re-created with the extra condition.
- `20261029000400_report_views.sql`: `source_channel(text)` (form answer → posting channel) and
  eight views, `report_applications_by_source_stage`, `report_time_in_stage`,
  `report_spend_by_channel_month`, `report_position_funnel`, `report_cost_by_channel`,
  `report_offer_acceptance`, `report_time_to_fill`, `report_seasonality`. Every one filters on
  `recruiting.is_staff()` inside the view, so managers and users without a profile get no rows.
  None carries notes, raw answers, pay or contact details; they are counts, sums and dates.

`web/`: four pages behind the header tabs (Applications, Positions, Documents, Reports; Reports
is hidden from managers and `#/reports` falls back to Applications for them):

- **Positions** (`positions.js`): list with status and location filters, applicants per position
  and a funnel (Applied → Reviewed → Sent → Interview → Offer → Hired, counting the furthest stage
  reached); a drift box comparing open positions with the English form's three position dropdowns
  in both directions ("dropdown still lists a closed role", "open role not on the form", plus
  "dropdown lists a role with no position" with an Add button); match rate and a list of
  still-unmatched position texts with a "Link" control that saves an alias and links the
  applications immediately, or "New position"; a "Re-link applications" button. The drawer edits
  every column (title, location, department, hiring manager, advertised pay range and unit,
  status, opened and closed dates, form label, filled-by application, description document),
  lists aliases (add/remove), postings (channel, URL, UTM source and campaign, posted and ended
  dates, notes) with spend rows per period (spend, views, applies) under each, and the linked
  applicants. Managers get the same page read-only without spend.
- **Documents** (`documents.js`): the library. Each document is an uploaded file (stored at
  `documents/<id>/<file name>` in the private bucket, opened through a 5-minute signed URL) or
  inline text (templates, shown with a Copy button). Staff add, edit, replace the file (version
  goes up, the old object is removed) and delete; everyone sees the documents their role allows.
- **Reports** (`reports.js`): one table per view with a bar on the column that matters and a CSV
  export of what is shown. Pivots (source × stage, month × channel, position × stage, source ×
  stage with percentages, month × location) are built in the browser from the long-format views.
  Reports re-read the view every time they are opened.
- **Applications drawer** (staff): an Offers section (offered on, position, outcome, responded on,
  notes; outcome and date editable inline; never a wage, there is no field for one) and a
  Referral section (referrer as written, matched employee, hired, bonus paid on, notes), on top of
  the Phase 6 contents.

Verified in the browser against the local stack as admin, hr and manager, and with
`scripts/test-policies.sql` (105 checks, all PASS after `db reset`). The four migrations were
applied to the hosted project on 2026-10-26 through the Management API SQL route (the database
password being unavailable to a Developer) and are recorded in `recruiting.schema_migrations`
there; the hosted project still holds no applicant data.

## What the manual-entry change created

Paper applications that arrive outside Jotform (handed in at a yard, mailed in) can now be typed
into the tracker by admin and hr, with a scan of the paper attached. Three migrations:

- `20261030000100_file_kind_scan.sql`: adds `scan` to the `file_kind` enum, in its own file because
  a new enum value cannot be used in the transaction that adds it.
- `20261030000200_manual_applications.sql`: `applications.origin` (enum `application_origin`:
  `jotform`, the default every existing row keeps, or `manual`), `entered_by` and `entered_at`
  (stamped by a before-insert trigger from the session, null for Jotform rows),
  `jotform_submission_id` and `form_id` nullable with check constraints (a Jotform row must have
  both, a manual row neither and no `jotform_url`), the submission-id uniqueness moved to a partial
  unique index, and one storage policy letting admin and hr upload objects under the `manual/`
  prefix of bucket `recruiting-files`. No update or delete policy, so a scan cannot be replaced or
  removed from the browser; the backfill and webhook are unaffected (they insert and update by row
  id, never with an `on conflict`).
- `20261030000300_manager_view_manual.sql`: `applications_for_managers` left-joins `forms` so manual
  rows appear, and appends `origin`, `entered_by`, `entered_at` and `manual_notes` (the one key of
  `answers` a manual entry writes). It keeps the `furthest_stage_id` column Phase 7's
  `20261029000200` appends, so apply Phase 7's migrations first; on a database without Phase 7
  the view simply gains that column here.

Apply with `npm run db:migrate` (or `npm run db:print` and the SQL editor, step 4). Nothing else
changes on the hosted project: the policy is on `storage.objects`, the bucket already exists.

`web/`: an **Add application** button for admin and hr opens a form with name (required), email,
phone, city and state, location (the three locations plus CAS), position (the open positions for
that location, or typed), source (the English form's options), referred by, available start,
language, notes and skills (stored in `answers.manual_notes`; managers see it; since 2026-12-07
the paper form's own answers have boxes of their own, "What paper-form fields created"), received date
(defaults to today, becomes `submitted_at`), one or more scans (PDF or image) and an optional
resume. Files go to `manual/<application id>/<file>` with `application_files` rows of kind `scan`
or `resume`; `has_resume` is set when a resume was attached. Email and phone are normalised the
same way as in the backfill (`scripts/backfill/lib/clean.mjs`), so the duplicate badge and the
"Also applied" list group a paper application with the same person's Jotform submissions, and the
form warns while typing when the email or phone is already on file. Manual rows carry a **Manual**
tag in the table and drawer (in place of the form tag), the drawer says who typed them in and
when, the scan opens through the same 5-minute signed URLs as resumes for staff and managers, the
Form filter and the header count have a "Manual" entry, and the CSV export gains `Origin` and
`Entered by` columns. The Phase 7 positions, reports and report views read `applications` without
joining `forms`, so manual rows count there like any other application; a source breakdown shows
them under whatever source was chosen.

Verified in the browser against the local stack as hr (created an application with a scan and a
resume, both opened), as manager (saw the row, the Manual tag, the notes and the scan; could not
upload or insert) and as admin (typed position, no files, duplicate warning on a known phone).
`scripts/test-policies.sql` has 21 new checks for the column defaults, the check constraints, a
manager being unable to insert an application, hr inserting a manual row with the trigger creating
its status and history rows, the view carrying the row, and `authenticated` writing under `manual/`
only; 126 PASS in all with Phase 7's checks.

**Before uploading a scan, black out any signature on the paper copy, and any Social Security
number, driver licence number or date of birth it still shows.** Rexius' application forms no
longer ask for those three (only the licence class or type; the number is collected near an
offer, outside the tracker; CLAUDE.md section 5, recorded 2026-12-07), but an older paper form
can still show them and applicants sometimes write one in. The scan is stored as a PDF or image
file and nothing is read out of the stored file (staff may have Claude read it before saving:
"What reading the scan created"), but it is still a file anyone with a profile can open, and
CLAUDE.md section 5 says those values are never stored anywhere in this app.

## What Phase 8 created

Hosting and invites. Nothing changes in the database.

- `.github/workflows/pages.yml`: on every push to `main` that touches `web/`, uploads `web/` to
  GitHub Pages as-is (no build), except that it overwrites `web/config.js` with the hosted
  project's URL and publishable key, read from the repository variables `SUPABASE_URL` (optional,
  defaults to the AM Projects URL) and `SUPABASE_PUBLISHABLE_KEY`. The committed `config.js` keeps
  the local Docker stack's values, so `npx serve web` still works unchanged. The workflow refuses
  a key that looks like a secret key. Both deployed values are public by design: the key only
  identifies the project, and `anon` has no access to schema `recruiting` (step 5's curl check).
- `web/`: an invite or password-reset email now works end to end. Supabase sends the person a
  link that opens the site with a session in the URL; the page notices the link type before
  supabase-js clears it and shows **Choose a password** (10 characters or more, typed twice)
  before anything else. An expired or already-used link shows a plain message on the sign-in
  card instead of a blank page. The sign-in card gained **Forgot your password?**, which asks
  Supabase to email a reset link back to the page's own address (it must be on the redirect
  allow list, step 6). Verified against the local stack: invite link → choose password →
  no-access screen for a user without a profile; expired link → message; forgot-password → a
  "Reset your password" email in the local mail catcher.
- `scripts/make-profile.sql`: `make-admin.sql` generalised to any role, for step 13.

## What the archive change created

The hosted backfill ran on 2026-10-27 (1,608 applications, 1,071 files, nothing failed). The team
decided to review only applications submitted on or after 2026-10-01 and keep the rest for
reference. Migration `20261031000100_archived_stage.sql`:

- `stages.is_archive` and one new terminal stage, **Archived** (id 9, after Withdrawn): neither a
  hire nor a rejection. The funnel, source-quality and position reports already ignore terminal
  stages that are not hires, so archived rows never count as progress or as "not selected";
  applicants per source and per month still count them.
- `recruiting.archive_before(cutoff date)`: moves every application still in the first stage and
  submitted before the cutoff to Archived and returns the count; the status_history trigger logs
  each move with `changed_by` null (the system). Rows anyone has already moved stay put, and a
  second run moves nothing. Staff only. Run on the hosted project with `'2026-10-01'`: 1,480
  archived, 128 left in Applied.
- `report_time_in_stage` redefined so a stay that ended by archiving is not counted as time in
  Applied (it would otherwise average in months of pre-tracker waiting).
- `web/`: a colour for the ninth stage chip. An archived application can be moved back into the
  pipeline from the drawer like any other.

Applied to the hosted project through the CLI's Management API route (`npx supabase db query
--linked -f <file>`, then the `schema_migrations` row by hand), since the `.env` database
connection does not work for a Developer.

## What the archived-view change created

Archived applications no longer sit in the default list (2026-10-31). Frontend only: no
migration, nothing to run on the hosted project.

- The **Applicants list, the pipeline bar and Export CSV** leave out the stage flagged
  `is_archive` until someone asks for it. Two ways to ask: tick **Include archived** (under
  "Other" in the filter rail, with the archived count beside it), or click the **Archived** chip,
  which ticks it. Unticking the box while the Archived chip is selected drops the chip too, and
  **Clear filters** hides archived again.
- The Archived chip stays in the strip with its count (dashed while hidden) so there is always a
  visible way in. The header line reads "128 applications (…) · 3 archived"; the line above the
  table says "· 3 archived hidden Show" and counts the archived rows the *current* filters would
  match, so a search for someone who only exists in Archived says so instead of coming back empty.
- What is **not** changed: duplicate detection ("Applied more than once") still looks at archived
  applications, so a re-applicant's earlier row is still found; the Positions and Reports pages
  count archived applications exactly as before (applicants per position, source and month; their
  funnels already ignore the archive stage).
- Moving an application to Archived from the status dropdown takes it out of the list at once (use
  Include archived to find it again); moving it back out of Archived works from the drawer as before.
- Checked in a scratch copy of `web/` with a stubbed Supabase client (8 applications, 3 archived):
  the default list, the search hint, the Show link, the chip, the checkbox, Clear filters, and
  CSV row counts (5 hidden, 8 shown).

## What the pre-2026 cleanup did

Decided 2026-10-28: the tracker keeps only applications from 2026 on. Candidates have to re-apply
after a year, nothing before the tracker existed carried status or notes, and Jotform keeps every
original submission. The 207 applications submitted before 2026-01-01 (Oregon time) were deleted
from the hosted project and the local stack with one statement:

```sql
delete from recruiting.applications
 where submitted_at < timestamptz '2026-01-01 00:00 America/Los_Angeles';
```

The cascades removed their status, history and file rows (there were none of the last). None of
them had files in the bucket, notes, contacts, offers or referrals, and none had filled a
position. Hosted now holds 1,405 applications, the oldest from 2026-01-04. The backfill gained a
`--since` option whose default is `2026-01-01`, so a re-run or `--refresh` leaves them out; see
`scripts/backfill/README.md`. The Phase 5 webhook only ever sees new submissions and needs no
change.

## What the October cutoff did

Decided 2026-10-30. The 1,232 applications from January to September 2026 had all been imported
by the backfill and bulk-archived by `archive_before`, with no notes, contacts, offers, referrals,
manager feedback or filled position among them. Half-logged rows at that volume confused the
people the tracker was shown to: totals and source counts were mostly archived imports, and
opening an old record gave a picture with no history behind it. Nearly every question anyone asks
is about recent applicants, Jotform keeps every original submission and the previous log covers
the earlier months, so the tracker now starts clean on **October 1, 2026** (Oregon time) and
builds complete records from there.

What was done, once, on the hosted project (`scripts/` holds no copy; the statements are here so
the local stack can be brought in line the same way):

1. The 943 resume files belonging to those applications were removed from the `recruiting-files`
   bucket through the Storage API with the service-role key, in batches of 100, and the
   `storage.objects` rows were checked gone before anything else ran. The row cascade would not
   have touched the bucket, and orphaned resumes are a privacy problem as much as a tidy-up one.
2. Then one statement deleted the rows; status, history and file rows cascaded:

   ```sql
   delete from recruiting.applications a
    where a.submitted_at < timestamptz '2026-10-01 00:00 America/Los_Angeles'
      and exists (select 1 from recruiting.application_status st
                    join recruiting.stages s on s.id = st.stage_id
                   where st.application_id = a.id and s.is_archive);
   ```

   The `is_archive` condition is deliberate: one application submitted at 9:47 PM on September 30
   had been moved to Sent to manager on 2026-10-28, so it is in use and was kept. Hosted now holds
   142 applications (that one plus 141 from October) and 109 bucket objects, with no orphaned file
   rows.
3. `scripts/backfill/backfill.mjs`: `DEFAULT_SINCE` is `2026-10-01` (it was `2026-01-01`), so a
   re-run or `--refresh` leaves the deleted months out. Passing an earlier `--since` would bring
   them back on purpose. The webhook only ever sees new submissions and needs no change, and
   `purged_submissions` is not involved: that table is for individual submissions removed by hand.
4. `web/index.html`: a line under the pipeline strip, "Records start October 1, 2026. Earlier
   applications are in Jotform and the previous log.", and one under each report title saying the
   figures cover applications received from that date. `web/styles.css` places the first.

Consequences to know about: the "Applied more than once" filter and the duplicate flag in the
drawer only see repeat applicants from October on (Jotform still shows earlier ones), and the
seasonality reports will show the spring peak for the first time in 2027. The Archived stage
stays for its original purpose, setting an application aside without an outcome.

## What the application-download change created

HR hands a candidate to a hiring manager by email, and until now that meant opening the Jotform
inbox, downloading Jotform's "New Document 1" PDF of the submission and attaching it with the
resume. The drawer now has a **Download application (PDF)** button under *Files and links* that
builds the same kind of document in the browser from what the tracker already holds, named
`<Last>-<First>-application.pdf` (last word of the name, then the first word). Nothing new is
stored anywhere and no new migration is needed.

**Why not Jotform's own PDF.** Two options were weighed:

1. Copy Jotform's generated PDF into the `recruiting-files` bucket during the backfill and the
   webhook, and list it next to the resume. Rejected. Jotform's PDF renders every answer,
   including the driver licence number, expiry and class, the three signatures and the initials
   fields that CLAUDE.md section 5 says are never stored (the example file was even named with
   what looks like a date of birth). Storing those PDFs would put never-store data in Supabase,
   and there is no supported way to redact them on the way in. Fetching them is also
   undocumented: Jotform's API reference lists no PDF endpoint; the only routes are support-forum
   answers (`api.jotform.com/generatePDF?formid=…&submissionid=…&apiKey=…&download=1`, and an
   older `server.php?action=getSubmissionPDF`) that render whichever PDF document is the form's
   default, with reports of hangs. Not something to build an import on.
2. Generate the PDF client-side from the cleaned data. Built. The importer already dropped the
   never-store questions, so the source data cannot contain them, and `answerItems` in
   `web/app.js` applies the form's `never_import` list again before anything is laid out.

**What is in it.** Exactly what the signed-in role's drawer shows, and nothing from the
staff-only review sections (status, assignee, tags, notes, offers, referral, contact log and
manager feedback are left out: it is a hand-off document, not an HR record):

- Header: name, applied date and form (or "paper application received" for a manual entry),
  location, and the Rexius mark.
- Contact: email, phone, alternate phone, phone type, preferred contact method, city and state
  (the street address is not stored; see "What the street-address change created").
- Application: position (and the matched opening when it differs), location, form, source,
  referred by, available start, education, worked at Rexius before, applied before, student,
  forklift experience, herbicide licence, driver licence class, skills, portfolio link, and the
  notes typed from a paper form. (Student and skills moved to Work History on 2026-12-18.)
- Employment history: each employer with title, location, dates, responsibilities and reason
  for leaving. (Since 2026-12-18 this is **Work History**, with every question of the form's
  job part; see "What the Work History section in the application PDF created".)
- Files: the names of the resume, portfolio and scan on file, so the reader knows what was sent
  alongside (the files themselves are opened or attached separately, as before).
- Other answers (admin and hr only, Jotform rows only): every remaining cleaned answer in form
  order with its question text, as the "Full application" section of the drawer shows it.
  Dates always carry the year, since the file outlives the screen.
- A footer on every page with who prepared it and when, the page count, and a note that
  licence details, signatures and initials are not stored in the tracker.

**Roles.** Admin and hr get the full document above. Managers get the button too, built from
the curated view (`applications_for_managers`), which is everything they can read: contact,
position, availability, education, skills, employment history and file names, with no "Other
answers" section because the raw `answers` are staff-only. Giving managers the button exposes
nothing they do not already see in the drawer and lets them print or forward an applicant to a
foreman without asking HR for the file.

**Driver licence class.** Many roles need a CDL, so question 35 ("Class or Type of License") is
now imported and shown as "Driver licence class" in the drawer, the PDF and the manager view. The
licence number (30) and expiry (31) stay dropped. Because 35 is a free-text box right under the
number, the importer refuses an answer with five or more digits in a row or over 60 characters
(a warning is logged instead), and the backfill tests cover both sides. Migration
`20261101000100_licence_class.sql` moves 35 out of each form's `never_import`, adds the
`licence_class` key to `field_map`, and appends `licence_class` to `applications_for_managers`.
Rows imported before the migration have no answer 35, so after applying it run the backfill once
with `--refresh --skip-files` (step 10) to re-clean every row from Jotform; new rows get it as
they arrive.

**How it works.** `web/application-pdf.js` lays the document out with jsPDF (3.0.3 then; 4.2.1 since the review hardening), loaded from a
pinned jsDelivr URL in `index.html` the same way as supabase-js, through the shared kit in
`web/pdf-kit.js` (since 2026-10-30; see "What the PDF restyle created"). `applicationModel(id)` in
`web/app.js` assembles the sections (for staff it reads the row's `answers` on click; managers
use the curated columns already loaded). The PDF is produced in the browser and handed to the
download; nothing is written to Supabase or fetched from Jotform. The embedded Public Sans covers
Latin text including Spanish accents; a character outside that range is replaced with "?".

Verified against the local stack with 1,404 applications: as hr, an English applicant with
three employers and a resume (3 pages), a Spanish applicant (2 pages, Spanish answers intact)
and the seeded paper application (1 page, scan and resume listed), each extracted back to text
and checked for licence, signature, initials, Social Security and birth-date terms (none outside
the footer note); the drawer button downloads without errors. As manager, the same button
produces the curated document only and no notes or tags reach the model.

## What the two-factor change created

**Removed on 2026-12-09** (see "What removing two-factor did"). This section is kept as the
record of how it worked.

Two-factor sign-in for every tracker user (2026-10-28). Each account needs an authenticator app
(TOTP: Google Authenticator, Microsoft Authenticator, 1Password, Authy and the like); a password
alone no longer reaches any data.

- Migration `20261102000100_require_mfa.sql`: `recruiting.current_role()` now returns null
  unless the session's JWT carries `aal = 'aal2'`, which Supabase Auth sets only after a code
  from an enrolled factor has been verified. Every policy, view and storage rule already goes
  through that function, so a password-only session behaves like a login with no profile: no
  rows, no files, no reports. One new policy lets a user read their own `profiles` row before
  the second factor, so the page can say "No access" to an account without a role instead of
  making it set up an app for nothing. `service_role` is unaffected (no `sub`, so no role, as
  before).
- `web/`: two gate screens. On the first sign-in (and after an invite's "choose a password")
  the page calls `auth.mfa.enroll`, shows the QR code and the key for manual entry, and
  verifies the first code. On every later sign-in it asks for the six-digit code
  (`listFactors` + `challengeAndVerify`) before loading the profile. A password-reset link for a
  user who already has a factor asks for the code first, because changing the password needs an
  aal2 session. Sessions stay in the browser as before, so a code is needed once per sign-in,
  not once per page load.
- `scripts/test-policies.sql`: the impersonation helper takes an `aal` argument (default
  `aal2`), and a new block checks that the admin at `aal1` sees no applications, view rows,
  stages, documents, reports or storage objects, only their own profile row, and cannot change
  it; a JWT with no `aal` claim counts as `aal1`.
- `supabase/config.toml`: TOTP enrol and verify switched on for the local stack. The hosted
  project has them on by default (Dashboard → **Authentication** → **Multi-Factor**; check
  that TOTP shows "Enabled", and that **Verification** is not disabled).

**Resetting a user's second factor.** Someone who loses their phone cannot sign in. An
Administrator opens Dashboard → **Authentication** → **Users** → the user, and removes their
factor; or runs this in the SQL Editor:

```sql
delete from auth.mfa_factors where user_id = '<the user id from the Users page>';
```

The user signs in with their password and is taken through enrolment again. Nothing else about
the account changes. There are no recovery codes; a second device on the Security page (below)
or the admin reset is the recovery path.

**Security page: more than one device (2026-10-29).** The **Security** tab lists the signed-in
user's own authenticators and lets them add another (a work phone with Duo Mobile, a personal
phone, a password manager) or remove one, so a lost or replaced phone does not lock them out.
`web/security.js` uses `auth.mfa.listFactors`, `enroll` (the device name is fixed at enrolment;
Supabase has no rename) and `unenroll`; a cancelled enrolment is unenrolled at once, and the
last remaining device cannot be removed. Each device has its own secret, so when more than one
is enrolled the sign-in screen asks which device the code is from (the choice is remembered in
the browser). Duo Mobile holds these codes as a "third-party account"; its push approvals only
work for services connected to Duo, which Supabase Auth is not. Supabase only lets a session
manage its own factors, so nothing here reaches another user.

**Deploying it.** Merge (Pages redeploys `web/`), then apply the migration. Any session that is
signed in at that moment keeps its `aal1` token and loses access until the person signs out
and in again, which takes them through enrolment. Apply the migration after the Pages deploy
has finished, not before, or the page cannot show the enrolment screen.

## What the street-address change created

Street addresses leave the tracker (2026-10-28). The address question on each form (263) carries
the street, apartment line, postal code, city and state. Nothing in the tracker needs more than
city and state, so the rest is now never stored; anyone who needs the full address opens the
submission in Jotform via the drawer's link.

- Migration `20261103000100_drop_street_address.sql`: adds `"263"` to `never_import` in every
  form's `field_map` (the `address` key stays, so the importer still reads city and state from
  it into `applications.city` and `applications.state`), and removes key 263 from `answers` on
  every application already imported. Jotform keeps the original submission, so nothing is lost.
- `supabase/functions/_shared/clean.mjs` needed no logic change: city and state were already read
  from the raw answer before the never-import filter. The backfill tests assert that 263 is
  absent from `answers` and that city and state still arrive.
- The drawer's Contact section and the application PDF drop the "Address" line; both keep "City".
  Managers never saw the street address (the curated view has only city and state).

Deploy order: merge, then apply the migration to the hosted project (`npm run db:migrate`). The
purge runs inside the migration; there is nothing to run afterwards.

## What the unmatched-purge change created

Applications whose position answer matched no position leave the tracker (2026-10-28). The
Positions page listed 55 of them (old dropdown labels such as "Specialty Production Worker
Level One" and free-text CAS titles); all were Archived or Not selected with no notes, contacts
or offers. Rather than link each old label to a current position, HR chose to delete them.
Jotform keeps every submission.

- Migration `20261104000100_purged_submissions.sql`: table `recruiting.purged_submissions`
  (`jotform_submission_id`, `reason`, `purged_at`), RLS on with no policies, so only the
  service role reads or writes it. It holds IDs, never applicant data.
- `scripts/backfill/backfill.mjs` and the webhook skip any submission listed there (the backfill
  report gains a `purged` column; the webhook answers `{status: "skipped", reason: "purged"}`).
  Without this, a backfill re-run or a Jotform redelivery would bring deleted rows back.
- `scripts/purge-unmatched.mjs` (`npm run purge:unmatched`): dry run by default; `--yes`
  removes the files from the bucket through the Storage API, records the submission IDs, and
  deletes the applications in one transaction. Safe to re-run.

Deploy order: merge, `npm run db:migrate`, then `npm run purge:unmatched` to see the list and
`npm run purge:unmatched -- --yes` to delete. Redeploy the webhook so it reads the new table
(`supabase functions deploy recruiting-jotform-webhook --no-verify-jwt`).

## What the CAS free-text change created

The CAS form has a free-text position box and no location question, and the few CAS roles are
not tracked on the Positions page, so the unmatched-position purge of 2026-10-28 deleted every
2026 CAS application (13) along with the old dropdown labels it was meant to remove. CAS is now
the one location where the position stays as the applicant typed it (2026-10-29): `position_id`
stays null, the tracker's position filter and drawer show the text, and nothing counts it as
unmatched.

- `web/positions.js`: the "Applications with no matched position" list skips location CAS and
  the match-rate sentence says how many CAS applications keep the position as typed. The funnel
  and time-to-fill reports still group CAS under "(no matched position) · CAS", since there is
  no position row to group by.
- `scripts/purge-unmatched.mjs`: its definition of unmatched excludes location CAS, so a later
  clean-up cannot delete CAS applications again.
- Migration `20261105000100_cas_freeform_positions.sql`: takes the 13 CAS submission IDs off
  `purged_submissions` (IDs only, no applicant data) and documents `position_text`.
- Migration `20261105000200_purged_submissions_grant.sql`: `20261104000100` created the purge
  list with no grant, so the backfill and the webhook (both on the service-role key) got
  "permission denied" instead of a list. The purge script worked because it connects to
  Postgres directly. With the grant the webhook works again without a redeploy.
- `scripts/backfill/backfill.mjs`: the purge list was read in `main()` but used in
  `importForm()`, which crashed every run with "purged is not defined"; it is now passed in.
- `supabase/functions/_shared/download.mjs` and `clean.mjs`: the approved-URL guard of
  2026-10-28 refused every resume, because Jotform answers a keyed request for an upload with a
  302 to a signed, short-lived URL on `files.jotform.com/jufs/...`. That one destination is now
  followed with no credentials (no header, no `apiKey` query); the key still goes only to
  `www.jotform.com/uploads/`, and any other redirect still ends the download. Three tests cover
  it (`npm run backfill:test`).

Done on the hosted project on 2026-10-29: both migrations applied, `npm run backfill -- --form
232764918957171 --refresh` restored the 13 CAS applications and copied their 9 resumes. Still to
do by hand: redeploy the webhook so new submissions get their resumes again
(`supabase functions deploy recruiting-jotform-webhook --no-verify-jwt`); until then it imports
the application and logs the file as failed. No submission arrived between the guard's deploy
and this fix, so nothing is missing; a plain `npm run backfill` (no `--refresh`) would pick up
stragglers if any appear, and `--refresh --form <id>` re-copies files for a form.

## What the contact-retention change created

Email and phone are kept for six months (decided 2026-10-30). After that the tracker has no use
for them: the applicant was hired, passed over, withdrew or was archived, and Jotform keeps the
original submission for the rare case someone needs it. A candidate who applies again arrives as
a new row with fresh contact details.

One exception since 2026-11-09: an application staff have flagged as a good lead keeps its contact
details and files until the flag's keep-until date, at most twelve months after it was submitted
("What the good-leads change created").

- Migration `20261109000100_contact_retention.sql`: `applications.contact_purged_at`;
  `recruiting.purge_contact_details(retention interval default '6 months')`, security definer,
  executable by `service_role` only (never by a browser session), which nulls `email`,
  `email_norm`, `phone` and `phone_norm`, drops the email, phone and alternate-phone keys from
  `answers`, and stamps `contact_purged_at` on every application submitted more than six months
  ago whose stage is terminal or has not changed in six months; a before-update trigger
  (`keep_contact_purged`) so a `--refresh` backfill, a webhook redelivery or an edit cannot bring
  the details back; a daily pg_cron job `recruiting-purge-contact-details` at 10:20 UTC; and
  `applications_for_managers` gains `contact_purged_at` (appended, as views require).
- `web/app.js`: the table's contact line reads "contact details removed", the drawer's Contact
  section explains the retention, and the PDF prints "removed after six months" for email and
  phone. Nothing else changes: name, city, state, position, source, stage, history, files and
  the rest of the application stay, so Reports are unaffected. A purged row no longer takes part
  in the duplicate check (its normalised email and phone are null).
- `scripts/test-policies.sql`: nine checks across both migrations (neither helper callable by
  `authenticated`, both cron jobs exist, a purged row cannot be un-purged, a purged application
  takes no new file and keeps `has_resume` false, the manager view carries both flags).

**Files follow, the same day** (migration `20261109000200_file_retention.sql` and the Edge
Function `supabase/functions/recruiting-retention/`). A resume carries the address, phone and
email the tracker no longer keeps, and a scan of a paper application shows the whole form, so
once an application's contact details are gone its files go too: every `application_files` row
and the objects behind them in `recruiting-files`, for every applicant including hires (the
personnel record lives in HR's own system). Deleting a `storage.objects` row from SQL leaves the
bytes behind, so the deletion runs through the Storage API in the function:

- `recruiting.request_file_purge()` (security definer, not callable by app users) posts to the
  function through pg_net with the vault entries the market-check jobs already use
  (`recruiting_market_check_url` with the function name swapped, and
  `recruiting_market_check_secret`); it returns at once when nothing is due. The daily pg_cron
  job `recruiting-purge-files` runs it at 10:40 UTC, twenty minutes after the contact purge.
  Until the vault entries exist (step 15) the job logs a warning and does nothing.
- The function checks `x-market-check-secret` against `MARKET_CHECK_SECRET` (the same Edge
  Function secret as the market checks; nothing new to set), removes each due application's
  files from Storage, confirms they are gone, deletes the rows, sets `has_resume` false and
  stamps `applications.files_purged_at`. It has no browser route.
- A before-insert trigger on `application_files` refuses a file for a purged application
  (a `--refresh` backfill would otherwise re-copy it; the backfill skips those too), and the
  update guard keeps `files_purged_at` and `has_resume` as they are.
- The drawer says "Files were removed after six months (retention)" where the file links were,
  the PDF's Files section says the same, and `applications_for_managers` gains `files_purged_at`.
- Deploy: `npx supabase functions deploy recruiting-retention --no-verify-jwt`, then the
  migration. Tested locally with `functions serve`: a seeded file on a purged application was
  removed from Storage, its row deleted, the stamp set, a wrong secret got 401, and a later
  insert of a file for that application was refused.

To run the contact purge by hand, or with a different window, as the database owner in the SQL
Editor (the files follow at the next 10:40 UTC run, or at once with
`select recruiting.request_file_purge();`):

```sql
select recruiting.purge_contact_details();                 -- six months
select recruiting.purge_contact_details(interval '1 year'); -- a longer window, one off
```

The Jotform submission (drawer link) still has the contact details for anyone who truly needs
them after six months. As of the hosted apply on 2026-10-30 the oldest application was submitted
on 2026-10-01, so the first purge happens around 2027-04-01.

## What Phase 5 created

`supabase/functions/recruiting-jotform-webhook/index.ts`: the Edge Function that keeps
`applications` current without anyone re-running the backfill. Jotform calls it once per new
submission on each of the three forms (step 14 adds the URL to the forms). The function:

- checks a shared secret on the URL (`?secret=…`, the `JOTFORM_WEBHOOK_SECRET` function
  secret) in constant time before reading anything else. The API gateway's JWT check is off
  for this function (`verify_jwt = false` in `config.toml`, `--no-verify-jwt` on deploy)
  because Jotform cannot send a Supabase JWT; the secret is the authentication;
- reads only `formID` and `submissionID` from Jotform's multipart POST and rejects a form ID
  that is not an active row in `recruiting.forms` (logged, HTTP 400);
- answers `{"status":"exists"}` when `applications` already holds the submission, so a retried
  or duplicated delivery never creates a second row (a race between two deliveries is caught by
  the unique index and answered the same way);
- fetches the submission from Jotform's REST API (`GET /submission/{id}`) with the
  `JOTFORM_API_KEY` secret rather than trusting the posted body, checks it belongs to the
  posted form, and skips submissions in Jotform's trash;
- builds the row with `supabase/functions/_shared/clean.mjs`, the same module the backfill
  uses, so the field map, the Spanish value cleanup, email and phone normalisation and the
  never-import list (driver licence 30/31/35, signatures 238/333/369, initials 324–332) are one
  piece of code. The insert trigger puts the application in the first stage, writes the first
  `status_history` row and matches the position; the function never writes those tables;
- responds to Jotform, then copies resumes and portfolios into `recruiting-files` and records
  them in `application_files` in the background (Jotform waits at most five seconds for a
  reply). A file that fails to copy is logged; `npm run backfill -- --refresh` re-copies it.

Logs (Dashboard → **Edge Functions** → the function → **Logs**) carry form and submission IDs
and outcomes only, never answers, names or secrets. The backfill stays useful for re-syncing
after an outage (it skips what the webhook already imported) and for `--refresh`.

`scripts/backfill/lib/clean.mjs` is now a one-line re-export of the shared module; the backfill,
its tests and its README are otherwise unchanged. `scripts/webhook-test/stub-jotform.mjs` and
`supabase/functions/.env.example` support the local test in step 14.

## What Phase 9a created

The per-position market check (CLAUDE.md section 8, "Phase 9 decisions"). One run asks Claude,
with its server-side web search tool, what others in the position's area are advertising for
the same role and who else is hiring for it right now. Claude summarises; it never scores or
ranks anything, and nothing about an applicant is sent. The result is a sample from search
results, never a complete count; the useful signal is the change from run to run.

- `supabase/migrations/20261106000100_market_checks.sql`: `positions.market_tracking` (off by
  default) and `positions.market_interval_days` (7 or 30); table `market_checks`, one row per
  run (`position_id`, `ran_at`, `trigger` manual/schedule/opened, `requested_by`, `summary`,
  `pay_ranges`, `postings`, `sources`, `comparison`, `below_market`, `input_tokens`,
  `output_tokens`, `searches`, `model`, `error`, `finished_at`), never overwritten; RLS: admin
  and hr read and write, managers read, no profile nothing. It also enables `pg_net` and
  `pg_cron`, adds `request_market_check(position_id, trigger)` (posts to the function through
  pg_net with the URL and shared secret read from Supabase Vault), `run_due_market_checks()`
  (open, tracked positions whose last successful run is older than their interval, skipping any
  position with a run in the last day), a trigger that checks a position the moment it becomes
  open with tracking on (or tracking is turned on while open), and the daily pg_cron job
  `recruiting-market-checks` at 13:00 UTC (6 am Pacific). Until the two vault secrets exist
  (step 15) the schedule and the trigger do nothing but write a warning to the Postgres logs.
- `supabase/functions/recruiting-market-check/index.ts`: the Edge Function. Two callers: the
  tracker's **Check now** button sends the user's JWT, and the function checks admin or hr with
  a two-factor session through `recruiting.current_role()`, exactly like the table policies;
  Postgres (the cron job and the trigger) sends the header `x-market-check-secret` matching the
  function secret `MARKET_CHECK_SECRET` and is refused for positions that are not open. The
  gateway's JWT check is off (`verify_jwt = false`, `--no-verify-jwt`) because pg_net cannot
  send a Supabase JWT. The function inserts the `market_checks` row, answers at once
  (`202 {check_id}`) and does the work in the background: it reads the position (title,
  location, department, pay range, the linked job description's text if it has one), calls
  `claude-opus-5-5` with `web_search_20260209` (at most `MARKET_CHECK_MAX_SEARCHES` searches,
  default 6, with the search area set to Eugene/Springfield, Bend or Lake Oswego), resumes a
  `pause_turn`, parses the JSON answer, collects the sources from the tool results (not from
  the model's text), converts the ranges found to the position's pay unit and compares them:
  `below_market` is true when the top of the position's advertised range is below the median
  low end others advertise. Usage from the response (`input_tokens`, `output_tokens`,
  `searches`) is stored on the row so real cost replaces estimates. Every failure after the row
  exists is stored in `market_checks.error`, never swallowed; the page shows it.
- `web/positions.js`: a **Market check** section in the position drawer: the latest run
  (summary, below-market flag, the medians against Rexius' range, the pay ranges found with
  links, who else is hiring, sources, usage), earlier runs under **Earlier runs**, and for staff
  the **Track on a schedule while open** toggle with Weekly/Monthly and **Check now**, which
  calls the function and refreshes the section every few seconds until the run finishes.
  Managers see the results read-only.
- `scripts/test-policies.sql`: 22 more checks (hr and manager access, the 7/30 constraint, the
  cron job, the helpers refusing to post without vault secrets and being uncallable by app
  users). `supabase/seed.sql` adds one made-up finished run for the local stack.

Search depth per position (migration `20261107000100_market_search_depth.sql`, 2026-10-30):
`positions.market_max_searches` (null = the standard limit, at most 20) overrides the secret for
one position; the drawer offers Standard (6), Deeper (10) and Deepest (15) next to the cadence.
Rare titles (Blower Truck Operator at Lake Oswego found one pay range in six searches) are the
reason; common crew roles find fifteen postings at Standard. The function logs the limit it used
and the row's `searches` shows what the run actually spent.

Sharing a run (`web/market-report.js`, 2026-10-30): every finished run has **Download report
(PDF)** and **Copy as text**. The PDF (one to three pages, built in the browser with jsPDF like
the application PDF, named `<title>-<location>-market-check-<date>.pdf`) has an at-a-glance block
(Rexius' range as it was at the run, the medians others advertise, the below-market verdict,
counts), the summary, the pay table, who else is hiring with links, the sources, and the same
caveat as the page: a sample from search results, no Rexius wage in it, which model and how
many searches. The text version is the same report for an email. Managers can use both too,
since they can read the runs. Nothing is written to Supabase; the file exists only as the
download.

Cost: about fifty cents a run at 2026-10 list prices (six searches at a cent each plus
tokens; the first hosted run was $0.56), about $0.85 at Deeper and $1.30 at Deepest. The `recruiting` workspace in the Claude Console carries the monthly spend cap; when
it is reached the run ends with "rate limit or spend cap reached" on the row.

## What the benefits check created

The market check also compares benefits (2026-11-18). Pay is one half of what a posting
offers; the other half is health insurance, retirement, paid time off, year-round work and
the like, and a role can match on pay and still lose applicants on those.

- `supabase/migrations/20261117000100_market_benefits.sql`: `positions.benefits` (the
  categories Rexius offers for the role, from a fixed list of twelve: health, dental, vision,
  retirement, retirement_match, pto, holidays, bonus, year_round, training, gear,
  life_disability), `positions.benefits_note` (free text, 500 characters) and
  `market_checks.benefits` (what a run found and the comparison). No new table or policy.
- `recruiting-market-check`: the prompt asks for the benefits each posting lists, by those
  category keys, with the posting's own words; a category is recorded only when the posting or
  the employer's page states it. The function keeps only known keys and does the counting:
  shares are of the postings that listed any benefit, since search results often leave benefits
  out and a posting that shows none is never counted as offering none. A benefit is **common**
  when at least half of those postings (and at least two) list it; a **gap** is a common
  benefit Rexius has not ticked for the position. Nothing is compared until staff tick
  something. It is a count, not a score. No extra searches and no change to the schedule; the
  national check is unchanged.
- `web/positions.js`: in the Market check section, **Rexius offers for this role** (a
  checklist that saves on change, a note, and "Copy from another position"; managers read it),
  and on each run **Benefits others list**: a table of category, postings listing it and
  whether Rexius offers it, a "Benefits gap" notice naming the gaps, and each posting's
  benefits under "Who else is hiring". The run's one-line outcome adds "2 benefit gaps".
- `web/market-report.js`: the PDF and the text report gain the same table and sentence.
- 5 policy checks; the seed and `npm run pdf:samples` fixture carry a benefits block.

**Deploy order matters**: the page reads the new columns, so apply the migration before the
PR merges: `npm run db:migrate`, then
`npx supabase functions deploy recruiting-market-check --no-verify-jwt`, then merge. Runs
from before the change simply show no benefits block.

## What the market link check created

Links in a market check open what they say they open (2026-11-26). Claude writes each
posting's address into its answer as text, and a click often landed on a job board's search
page where the posting named was nowhere to be seen, or on an address the model had put
together itself. The function cannot open the pages to check (Indeed and LinkedIn refuse), but
it does hold the exact addresses the web search returned, so it settles every link against
those. No migration: `link` is one more key inside the `postings`, `pay_ranges` and
`pay_samples` JSON.

- `supabase/functions/_shared/market-links.mjs` (pure functions, `npm run market:test`): each
  address gets `link` = **posting** (returned by the search and the page of one job),
  **list** (returned by the search, but a search, list or careers page with several jobs) or
  **unverified** (not among the search results, so the model wrote it). A matching address is
  replaced by the search's own spelling. The big job boards have their own rules (an Indeed
  address is a posting only with a `jk` job ID, LinkedIn only under `/jobs/view/`, and so on);
  other sites are judged by the shape of the address, and the model's own "this is a list
  page" is believed while its "this is the posting" is not.
- `recruiting-market-check` and `recruiting-national-check`: the prompt asks for the page of
  the single posting, copied character for character from a search result, and for one more
  search by employer and title when a list page is all that turned up; an address is null
  rather than guessed. Every search result is used for the check; the stored sources stay at
  30 and 40. The log line counts the links by kind.
- `web/positions.js`: an employer or posting name is a link only when it opens that posting.
  Otherwise the name is plain text followed by **list page** or **unconfirmed link**, which
  still opens the address and says on hover what it is.
- `web/market-report.js`: the text report tags those links, and the PDF marks the employer
  with * and explains it above the sources.

It never opens a page, so a posting the employer has since taken down still shows as a
posting; and a job seen only on a board's search page has no page of its own to link to,
which is what "list page" now says. Runs from before the change have no `link` and look as
they did.

**Deploy**: `npx supabase functions deploy recruiting-market-check --no-verify-jwt` and
`npx supabase functions deploy recruiting-national-check --no-verify-jwt`, in either order
with the merge; the page and the functions each work with the other's old version.

## What the national check created

A second kind of market check for specialised roles, where the local one finds little
(2026-10-30, after Phase 9a). One national run asks Claude, with web search, what the same role
pays across the United States and what each place costs to live in compared with the Rexius
location, then scales every figure to the Rexius location and compares the adjusted median with
the position's advertised range. On demand only, from the drawer; there is no schedule, since a
run costs a few dollars.

- `supabase/migrations/20261108000100_national_checks.sql`: `positions.national_max_searches`
  (null = the standard limit, 4 to 20) and table `national_checks`, one row per run (`pass` 0, 1
  or 2, `summary`, `pay_samples`, `bls`, `cost_of_living`, `adjusted`, `comparison`,
  `below_market`, `sources`, usage, `error`), RLS as for `market_checks`.
- `supabase/functions/recruiting-national-check/index.ts`: the tracker's JWT only (admin or hr
  at aal2), same 202-then-background pattern as the local check, deployed with
  `--no-verify-jwt`. Two passes saved separately, so a run cut off in the second keeps the first
  (`pass` 1 with an error): pass 1 finds postings by larger employers across several metros plus
  the Bureau of Labor Statistics occupational wage page for the matching occupation (SOC code,
  national median and 25th/75th percentiles, the Oregon metro figure if shown); pass 2 finds one
  published cost-of-living index (100 = US average) for the Rexius metro and every metro from
  pass 1, same source and year throughout; it also has the web fetch tool (up to four pages)
  because search results only carry snippets and the index table has to be read from the page
  itself (the first two hosted runs stalled on exactly that). The adjustment is arithmetic in the function, not
  the model: each posting's pay times Rexius index over posting index, converted to the
  position's pay unit; `below_market` compares the top of Rexius' range with the median adjusted
  low end; the BLS national median is scaled the same way. The summary is the two passes'
  summaries plus one code-written closing sentence with the adjusted figures. Searches: 15 a
  run by default (secret `NATIONAL_CHECK_MAX_SEARCHES`, per-position override), about 65% to
  pass 1. The standard key `ANTHROPIC_API_KEY_RECRUITING` is used; no new secret.
- `web/positions.js`: a **National market check** section under the local one, with a depth
  dropdown (Lighter 10, Standard 15, Deepest 20), **Run national check** (confirms the cost
  first), the latest run (summary, below-market flag, adjusted medians, the BLS line with a
  link, a table of postings with metro, index, pay as posted and adjusted, the cost-of-living
  source, sources, usage), earlier runs, and **Download report (PDF)** / **Copy as text**
  (`web/market-report.js`, national variants with the adjusted table).
- `scripts/test-policies.sql`: 13 more checks. `supabase/seed.sql`: one made-up finished run.

Cost: about $1.50 a run at Standard at 2026-10 list prices (the first complete hosted run,
Commercial Landscape Project Lead at Eugene/Springfield on 2026-10-30, used 12 searches and
298,531 input / 10,129 output tokens, about $1.52, in 2 minutes 34 seconds), about $2.50 at
Deepest. Caveats the report carries: free cost-of-living indexes are rough and differ by
publisher, so the source is named and the adjustment is approximate; a run takes three to six
minutes, and the Edge Function's wall-clock limit means a very deep run can still end after
the first pass.

**Deploy** like the local check (step 15 item 1): `npm run db:migrate`, then
`npx supabase functions deploy recruiting-national-check --no-verify-jwt`. No vault entries.

## What the PDF restyle created

The three PDFs the tracker builds in the browser (the application hand-off, the market check
report and the national check report) were each laid out by their own copy of a small jsPDF
writer, and the copies had drifted: the market report drew a key/value label on one line, so a
long label ("BLS Heavy and Tractor-Trailer Truck Drivers (53-3032)") ran into its value; a table
heading could end a page with its rows on the next; forty full URLs filled a page of sources;
and a page title scraped from the web could carry an HTML comment into the PDF. The restyle
(2026-10-30, branch `claude/pdf-restyle`) puts the layout in one place and makes the three
documents a set.

- `web/pdf-kit.js` is the shared writer: US Letter page frame, the Rexius wordmark
  (`assets/rexius-logo.png`, converted from the site's WebP) with the document kind and date on
  the right and a green rule under them, a title and subtitle, a continuation header on later
  pages, and a footer with who prepared it and the page count. Section headings keep with their
  first lines, paragraphs never leave a single line behind, table headers repeat after a page
  break and never sit alone at the foot of one, and the caveat sits in a shaded note panel.
  "At a glance" tiles carry the few figures a reader asks first, with a green or amber verdict
  chip on the market reports. Sources are a numbered list with the page title as the link and
  only the host in grey, so forty sources take half a page and still open the page.
- Public Sans, the tracker's own typeface, is embedded (Regular, SemiBold, Bold and Italic,
  about 85 KB each, `web/assets/fonts/`, SIL Open Font License in `OFL.txt` beside them). The
  fonts and the wordmark are fetched once per session, when the first PDF is built, never on
  page load; if a font fails to load the document falls back to Helvetica and still builds.
- `web/application-pdf.js` and `web/market-report.js` keep their document models and the
  "Copy as text" output and only draw with the kit. The application lifts position, location,
  source and start date into tiles; the market reports lift Rexius' range, the market figure and
  the verdict, and move the BLS and cost-of-living detail of a national check into a "Method"
  section where the labels have room. Employer names in the tables link to the posting, which
  replaced the separate URL lines. `stripHtml` in the kit cleans every scraped title.
- `scripts/pdf-samples/` (`npm run pdf:samples`) renders the three documents from invented data
  with the same jsPDF version as a devDependency, into the gitignored `out/` folder. It is how
  the layout was checked and how the next change to it should be.

Nothing in the database or the Edge Functions changed; no migration, no manual step. The
GitHub Pages deploy picks up the new files with the next push to `main`.

---
## What the Spanish 2026 form created

The Spanish application form (Employment Application-ESP 2025, `232824275836160`) had kept the
2025 layout while the English 2026 form moved on: no resume or portfolio upload, no forklift or
herbicide-licence question, no "describe your role" boxes, the old physical-capability and safety
sections still in, and older agreement wording. Editing it in place was ruled out because Jotform
drops a question's answers from every past submission when the question is removed, and that form
is the archive for everything the tracker has purged. On 2026-10-31 (branch
`claude/spanish-form-2026`) a new form was built from the English one instead.

- **Employment Application-ESP 2026** (`263035461572051`, https://form.jotform.com/263035461572051)
  is a clone of the English 2026 form made by `scripts/jotform/clone-spanish-form.mjs` through the
  Jotform API. A clone keeps the question IDs, so every question, type, order, required flag and
  all 25 conditions match the English form, and the tracker reuses the English field map. Each
  label got a Spanish half in the existing "English/ Español" style from
  `scripts/jotform/spanish-2026.translations.mjs`; the English half is taken from the live English
  form at run time, so the two can never drift in wording. Options that are words ("Yes" → "Yes/
  Sí", "Home" → "Home/ Casa", the education levels, the student checkboxes) are bilingual; position
  titles, brand names and "No" stay as they are. The four conditions that compare against a changed
  value ("Yes" on the two "have you worked/applied before" questions, "Other" on the source question,
  the Eugene/Springfield location) were rewritten to the new values. The location option is stored
  as "Eugene-Springfield" because the import's Spanish rule keeps the text before the first "/" and
  the alias table maps it back.
- **Carried over by the clone** (checked on a throwaway clone first, then on the real one): the
  thank-you redirect, now pointed at the Spanish page
  `https://rexius.com/pages/solicitud-de-empleo-de-rexius-gracias` so analytics conversions keep
  working (both thank-you pages load the same Google Ads tag, so the conversion fires as before);
  the webhook into the tracker, with its secret; and the English form's emails. The English form's
  two auto-replies (switched off there) still describe the questionnaire that was dropped, so they
  were deleted from the new form on 2026-10-31; only the notification to the recruiting addresses
  remains. If HR wants Spanish applicants to get a reply, add a fresh autoresponder in the new
  form's **Settings → Emails**. The same two auto-replies were deleted from the English form the same day, so neither form mentions the questionnaire any more.
- **Migration `20261110000100_spanish_form_2026.sql`** inserts the `recruiting.forms` row (label
  "Employment Application-ESP 2026 (Spanish)", language `es`, the form's question list, the field
  map copied from the English row). Until it is applied the webhook rejects the form's submissions
  as "unknown form". `reference/jotform-forms.json` gained the new form's question map and
  `scripts/backfill/clean.test.mjs` checks a submission on it. The 2025 form's row stays active until
  the switch-over below.
- **The script** (`npm run jotform:spanish-form -- --dry-run | --test`) is kept for the record and
  for the next time the English form changes shape: `--dry-run` lists what it would change,
  `--test` builds a throwaway clone, verifies it against the English form and deletes it, and a
  plain run creates a form, the migration and the reference entry. It is not idempotent, so a real
  run makes another form each time. Read-only Jotform API keys cannot clone; the key in `.env`
  needs full access for this one script.

Switch-over, done on 2026-10-31 (kept for the record; the Spanish-speaker read in step 1 was still pending):

1. Read the new form through once at https://www.jotform.com/build/263035461572051 and have a
   Spanish speaker check the agreement, MVR and drug-test paragraphs (questions 219 to 331, 368 and
   238). Fix wording in the builder or in the translations file; a builder fix is final, a file fix
   only matters for a future re-run.
2. `npm run db:migrate` on the hosted project (adds the forms row).
3. Submit one test application on the new form and confirm it appears on the tracker with the
   Spanish location and "Yes" answers cleaned; delete the test afterwards (step 14.4).
4. Point the careers page's Spanish link and the Spanish QR code, if any, at
   `https://form.jotform.com/263035461572051`.
5. Disable the 2025 form in Jotform (**Settings → Form Status**) and run
   `update recruiting.forms set is_active = false where jotform_form_id = '232824275836160';` so a
   late submission through it is rejected rather than imported. Its submissions stay in Jotform
   as the archive.

## What the reopenable-positions change created

Until 2026-11-01 a position row was one opening: a role hired for again got a new row so time to
fill stayed per opening. Seasonal and crew roles open and close several times a year, and a new
row each time split their applicants, aliases, postings, market checks and pay across rows. Now a
position is the role, kept for good, and HR switches it between Open and Closed as the seasons and
contracts go (branch `claude/reopenable-positions`, migration
`20261111000100_position_openings_and_pay_history.sql`):

- **`position_openings`**: one row per period a position was open. A trigger on `positions`
  starts one when the status becomes Open and ends it when the status leaves Open, stamping who
  did it. Reopening on the day it closed carries on the same opening, so a mistaken close leaves no
  gap. Staff can correct an opening's dates and add a note ("Spring crews", "Bend contract") under
  **Openings** in the position drawer; the database refuses overlapping openings, a current
  opening on a position that is not open, and closing the current opening by a date edit (close
  the position instead). Openings cannot be added or deleted from the browser.
- **`position_pay_history`**: an append-only log of the advertised range. A trigger adds a row
  whenever Pay from, Pay to or Per changes, with who and when. The figures cannot be changed or
  deleted from the browser; staff can add or edit the note saying why, either in the "Why the pay
  changed" box that appears in the form when the range changes or later under **Pay history**.
  Every position that had a range on the day the migration ran gets a first row dated then, with
  the note "Range when pay history started; earlier changes were not recorded." This is the range
  Rexius advertises for the role, never an individual's wage (CLAUDE.md section 5).
- **Dropped from `positions`**: `opened_at`, `closed_at` (the openings carry the dates) and
  `filled_by_application_id` (unused; a crew role hires several people a season, and hires come
  from applications reaching Hired). The Opened and Closed date fields and the Filled by picker
  are gone from the form; the list's Opened column shows the latest opening.
- **`report_time_to_fill`** is rebuilt with one row per opening ("Time to fill per opening" on
  the Reports page). An application counts towards the opening it was submitted in, up to the day
  the position next opened, so late applicants after a close still count; hires are those
  applicants who reached Hired, whenever that was. The view carries no pay columns, like every
  report view (`scripts/test-policies.sql` checks this).
- **Everyone with a profile** reads openings and pay history, as they already read positions;
  admin and hr correct dates and notes. Deleting a position deletes its openings and pay history
  with it, and the delete confirmation now says so and points to Closed instead.
- **Existing positions**: each open position gets a current opening from its Opened date, or else
  from the earlier of the day it was added and the day its first linked application arrived. A
  closed position with a Closed date gets one past opening ending then; closed positions with no
  dates get none. On the hosted data (2026-11-01) that is 17 current openings starting between
  2026-06-08 and 2026-10-25, one past opening, and 16 first pay-history rows.
- **Policy checks**: 28 new checks for the two tables and the report; three stale expectations
  were corrected in passing (four forms since the Spanish 2026 form, nine Time in stage rows since
  the Archived stage).

To record a season from before the tracker, an admin can insert a closed opening in the SQL
editor (it bypasses the browser rules but not the overlap check):
`insert into recruiting.position_openings (position_id, opened_at, closed_at, note) values ('<position id>', '2026-03-01', '2026-06-15', 'Spring crews');`

**Deploying.** The migration drops the three columns that the current site still asks for, and
the new site asks for the openings table, so apply and publish together:

1. `npm run db:migrate` (applies `20261111000100` to the hosted project).
2. Merge the pull request straight away; the Pages workflow publishes `web/` in a minute or two.
   Between the two steps the live Positions page cannot load positions. Anyone with the tracker
   open should reload once it is published.

## What the bulk status change created

Two changes to the Positions page (2026-11-09, branch `claude/positions-bulk-status`), made when
the landscape maintenance roles were closed for the winter. No migration.

- **Open or close several positions at once.** Staff get a tick box on each row and one in the
  header that ticks every row shown. While any are ticked, a bar at the bottom of the window
  offers **Set to Open** and **Set to Closed** and asks for confirmation, listing the positions.
  It is one update, so the openings trigger and the market-check trigger run for each row as
  they do for a change in the drawer, and if any row is refused none changes. Reopening a
  position that has market tracking on runs a market check for it at once (unless one ran in the
  last day); the confirmation says how many that is. Ticks only count for rows on screen: a
  filter that hides a ticked row drops it. Managers see no tick boxes.
- **The dropdown check reads Jotform live.** The "Form dropdowns vs open positions" warning used
  the copy of the English form's questions stored in `recruiting.forms.questions`, which is
  written when a form is added and never refreshed. On 2026-11-09 the English form's
  Eugene/Springfield dropdown had 6 roles in Jotform and 11 in that copy, so a role closed in the
  tracker and already taken off the form was still reported as "Dropdown still lists a closed
  role", and open roles missing from the form were not reported. The Spanish 2026 form, which has
  its own copy of the dropdowns (it still listed all 11), was not checked at all. Now:
  - Edge Function `recruiting-form-dropdowns` reads the position dropdowns of every active form
    that has one per location (English 2026 and Spanish 2026; CAS's position is free text) from
    the Jotform API with `JOTFORM_API_KEY`, the webhook's key, and returns the options. It only
    reads; nothing is written to the database or to Jotform. Any tracker user with a two-factor
    session may call it, checked through `recruiting.current_role()`, because every user sees the
    warning. Deployed with `--no-verify-jwt` like the other tracker functions.
  - Each warning names the form it applies to ("English form", "Spanish form", or both), and the
    note under the list says when Jotform was checked, with **Check again** for after an edit in
    Jotform. The page asks again whenever Positions is opened and the last answer is over a
    minute old.
  - If Jotform cannot be reached, the warning says so and keeps the last good answer from this
    visit, or else falls back to the stored copy and says it may be out of date.
  - Each form has its own dropdowns: closing a role for the season means taking it off both the
    English and the Spanish form in Jotform (and adding it back to both when it reopens).
- **Local test.** `npm run webhook:stub` now also serves `GET /form/<id>/questions` from
  `reference/jotform-forms.json`; `STUB_DROP_OPTIONS="<formID>:Label|Label"` leaves options out,
  on one form or on all, to stand for a role taken off a dropdown. With the stub running and
  `npx supabase functions serve --env-file supabase/functions/.env`, the Positions page shows the
  stub's dropdowns; stopping the stub shows the "could not check" note.

**Deploying.** The Jotform key is already an Edge Function secret (step 14), so only the function
is new. Step 1 was done on 2026-11-09 (version 1 active; it answers 401 without a session):

1. `npx supabase functions deploy recruiting-form-dropdowns --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw`
   Check: `curl -s -X POST https://hibjqcgitqtgmkurghlw.supabase.co/functions/v1/recruiting-form-dropdowns`
   answers `401 {"error":"sign in first"}`.
2. Merge the pull request; the Pages workflow publishes `web/`. If the site publishes before the
   function exists, the warning says it could not check Jotform and uses the stored copy, as
   before; nothing else is affected.

## What the good-leads change created

A way to keep a list of people worth calling back (2026-11-09, branch `claude/good-leads`,
migration `20261113000100`): an experienced crew member there was no opening for, a strong
applicant who declined, anyone staff want on file for the spring.

- **A flag, not a stage.** `application_status.is_lead` sits beside the stage, so the stage keeps
  recording what happened (Not selected, Withdrawn, Archived) and no report changes. With it go
  `lead_reason` (required), `lead_revisit_on` (optional: when to look again), `lead_keep_until`,
  and `lead_flagged_by` / `lead_flagged_at`, which a trigger stamps from the session.
- **Retention exception.** A good lead keeps its email, phone, resume and scans past the usual
  six months, until `lead_keep_until`. That date defaults to twelve months after the application
  and the trigger refuses anything later; staff can shorten it. The day after it passes, the
  daily purge job (`purge_contact_details()`, which now calls `expire_leads()` first) clears the
  flag with its reason and dates and then purges the application like any other. Removing the
  flag by hand has the same effect at the next run. The file purge follows `contact_purged_at`,
  so files are held exactly as long as the contact details. An application more than twelve
  months old cannot be flagged. To tighten this later, change the `12 months` in
  `recruiting.keep_lead_fields()`.
- **In the tracker (HR and admin).** The drawer's Review section has **Flag as a good lead**,
  which asks for the reason, an optional revisit date and the keep-until date; once flagged the
  same box edits them and has **Remove flag**. Flagged rows carry a ★ in the list. The filter
  rail has **Good leads**, which lists every lead in any stage, archived included, and the sort
  menu has **Good leads by revisit date**. The CSV export gains "Good lead" and, for staff,
  "Lead reason", "Lead revisit" and "Lead kept until".
- **When a lead applies again.** The duplicate check (same email or phone) marks the new
  application "★ earlier lead" in the list, and its drawer opens with the earlier application's
  date, position and reason. This works only while the earlier application still has its contact
  details, which is what the retention exception is for.
- **On a position.** The position drawer's applicant list starts with "N good leads on file for
  this role": the people to call first when a seasonal role opens again.
- **Managers** see the ★ and "Good lead: Yes" through `applications_for_managers.is_lead`. The
  reason and dates are not in the view, and managers cannot set or remove the flag.
- **Claude is not involved.** The flag is a person's judgment; nothing suggests or ranks leads.
- `scripts/test-policies.sql`: 19 more checks (244 in all).

**Deploying.** The migration must be on the hosted project before the page publishes: the new
page asks for the lead columns and will not load applications without them. The old page works
unchanged with the migration applied.

1. `npm run db:migrate` (applies `20261113000100_good_leads.sql`).
2. Merge the pull request; the Pages workflow publishes `web/`.

## What the careers sync created

Positions follow the job pages on rexius.com (2026-11-10, branch `claude/careers-sync`,
migration `20261114000100`). Until now HR published or took down a page on
https://rexius.com/blogs/careers and then had to open or close the position in the tracker and
retype its pay range. A daily job now does that.

- **Where it reads.** The careers page is a Shopify blog with one article per job. Its Atom feed
  (`/blogs/careers.atom`) lists every published job with title, body and dates in one request,
  and one feed per location tag (`eugene`, `central-oregon`, `lake-oswego`) says where each job
  is. No page scraping, and the only addresses the function can request are that feed and job
  pages under `rexius.com/blogs/careers` (`normalizeUrl()` refuses everything else, and the
  table has a matching check constraint).
- **Pages are tied to positions by address, not title.** `recruiting.careers_pages` holds one
  row per job page ever seen, with `position_id`. The migration seeds it from the rexius.com
  posting rows, which already held each page's address. A new page ties itself only through a
  posting row with its address, or when exactly one position at its location has exactly its
  title; otherwise staff tie it on the Positions page ("Tie to position", "Add position", or
  "Not a job"). The General Application page is seeded as not a job.
- **Status follows changes on the site, not its state.** A position closes when its last live
  page is taken down and opens when a page is published for it. A position staff open or close
  by hand stays that way until the site changes again, and a position that never had a page (a
  role advertised only on Indeed, the CAS roles) is never touched. The opening that starts or
  ends gets a note saying the sync did it.
- **Pay follows the page's "Pay:" line** when the line changes (or is seen for the first time)
  and can be read with confidence: a range, a single amount, "$22.00+", "Up to $82,000
  annually", per hour or per year. `position_pay_history` gets its usual row with a note quoting
  the page. A line with no unit is read as hourly under $200 and yearly from $15,000, and the
  note says so. A line that cannot be read (per week, two different amounts, both hourly and
  yearly) is flagged and the position keeps its range. A range staff edit by hand stays until
  the page's line changes. A page with no pay line never clears a range.
- **Posting rows follow the pages.** One open rexius.com posting row per live tied page, ended
  the day the page goes, so the channel reports show how long each role was on the site.
- **What stops a bad day on the site from closing positions.** A page counts as gone only when
  it is missing from the feed and its own address answers 404, 410 or a permanent redirect. A
  feed that cannot be fetched, is not a feed (a block page), is empty, or lists under half the
  pages the tracker last saw changes nothing; the run is recorded with the reason and the
  Positions page shows it.
- **Each run is logged** in `recruiting.careers_sync_runs` (what changed, what was flagged, or
  why nothing changed). The Positions page shows the last check, the changes of the last 14
  days, and what needs a decision in a box under the list of positions (moved there from above
  the list on 2026-11-19 so the positions come first); HR and admins have a "Check now" link.

The pieces:

- Migration `20261114000100_careers_sync.sql`: `careers_pages` and `careers_sync_runs` (every
  app user reads them; staff may change only a page's `position_id` and `ignored`; nobody
  inserts or deletes from the browser), the seed, `recruiting.request_careers_sync()` (pg_cron
  to pg_net with the vault entries the market-check jobs already use, not callable by app
  users), the daily job `recruiting-careers-sync` at 14:15 UTC, and `update (note)` on
  `position_pay_history` for `service_role`.
- `supabase/functions/_shared/careers.mjs`: the rules as pure functions (feed parsing, the pay
  line reader, `planSync()`), with 26 tests in `scripts/careers-sync/careers.test.mjs`
  (`npm run careers:test`), including every pay line seen on the site.
- `supabase/functions/recruiting-careers-sync/`: fetches, calls `planSync()` and writes what it
  returns. Called by the daily job with `MARKET_CHECK_SECRET`, or by an HR or admin session
  ("Check now"); `{"dry_run": true}` plans without writing. No new secret.
- `web/positions.js`, `web/index.html`, `web/styles.css`: the "rexius.com careers page" box.
  It shows nothing until the tables exist, so the page works before the migration is applied.
- `scripts/careers-sync/dry-run.mjs` (`npm run careers:dry-run`): reads the live site and the
  tracker and prints what the sync would change, writing nothing. It works before the migration
  too. `scripts/careers-sync/stub-site.mjs` (`npm run careers:stub`) is a stand-in careers site
  for the local stack (`CAREERS_BASE` in `supabase/functions/.env`).
- `scripts/test-policies.sql`: twelve checks (256 in all).

Verified on the local stack against the stand-in site: first run, a pay change, a page taken
down and brought back, a hand-reopened position left alone, the site down, a block page, a page
hidden from the list but still up, and the staff session path from the browser. The dry run
against the live site on 2026-11-10 showed one change (Blower Truck Operator, $28–$38/hr to
$35–$40/hr) and five stale posting rows to end.

Deploy order: apply the migration (`npm run db:migrate`), deploy the function
(`npx supabase functions deploy recruiting-careers-sync --no-verify-jwt`), then merge so the
page publishes. `npm run careers:dry-run` at any point shows what the next run would do.

What it does not do: it does not create positions on its own, it does not change the Jotform
dropdowns (the dropdown check on the Positions page still reports those), and it reads nothing
from Indeed or any other channel.

## What Phase 9b created

Applicant summaries with translation (CLAUDE.md section 8, "Phase 9 decisions"). HR or an admin
presses **Summarize** in an application's drawer; Claude reads the application against its
position and writes what relates to the position, what the application does not say, and an
English translation of every written answer that is not in English. It never scores, ranks or
recommends. `docs/applicant-summary-rules.md` is the HR-facing statement of what is sent, what
comes back and what a summary must never say; HR agrees to it before the feature is used.

- `supabase/migrations/20261112000100_applicant_summaries.sql`:
  - four `forms.field_map` keys for written questions the summary reads that had none:
    `certifications` (66), `worked_before_details` (273), `applied_before_details` (275),
    `other_qualifications` (276), the same IDs on all four forms;
  - table `applicant_summaries`, one row per run, never overwritten (`application_id`,
    `position_id`, `requested_by`, `created_at`, `finished_at`, `answer_language`, `summary`,
    `translations`, `had_description`, `model`, token counts, `cost_usd`, `error`). The Edge
    Function is the only writer (service role); admin and hr read; managers and everyone else
    nothing. Each translation item holds the original text copied from the application by the
    function, not written by Claude, and a `manager` flag for answers a manager can already see;
  - table `message_translations`: the reply translator's usage (direction, lengths, tokens,
    cost). The message itself is never stored. Admin and hr read;
  - `applications_for_managers` appends `translation`: the manager-visible translations from the
    newest finished, successful summary. A running or failed run never replaces it.
- `supabase/functions/recruiting-applicant-summary/index.ts`: the Edge Function, with two actions
  and the same caller check as the market check (the user's JWT; admin or hr with a two-factor
  session through `recruiting.current_role()`; gateway JWT check off).
  - `summarize` builds the prompt from an allowlist: the position (title, location, department,
    the linked job description's text) and the application's facts and written answers, each
    written answer keyed so its translation comes back by key. Never sent: name, email, phones,
    address, contact preference, source, referrer, employers' phones, supervisors, files, and the
    age, identity and work-authorisation, fitness-for-duties, drug-policy and contact-employer
    questions. It inserts the row, answers `202 {summary_id}`, and finishes in the background:
    `claude-opus-5-5` at medium effort with structured output (a JSON schema, so the answer always
    parses), the system prompt cached, and refusal fallbacks on (`fallbacks: "default"`). The
    answer is checked again (lengths, list sizes, translation keys it actually sent), usage and
    list-price cost are stored, and any failure (refusal, cut-off answer, bad key, spend cap) is
    stored on the row as `error` and shown in the drawer. One run at a time per application.
  - `translate` turns a message into Spanish (usted, plain Latin American Spanish) or into
    English, at low effort, and returns it to the browser; the usage goes to
    `message_translations`.
- `web/summary.js` (new) and `web/app.js`: for admin and hr a **Summary** section under Review
  (Summarize / Summarize again, a running state that refreshes itself, the latest summary with its
  translations and cost, earlier runs folded) and **Translate a message** under Contact log (open
  by default on Spanish-form applications; Copy puts the text on the clipboard). For managers an
  **English translation** section after Employment history when a summary has one. The four newly
  mapped answers are now labelled rows in the drawer's Application section and the PDF ("Earlier
  Rexius work", "Earlier application", "Licences and certifications", "Other qualifications")
  instead of falling under "Other answers"; the PDF gains "English translation (by Claude)".
- `scripts/summary-test/stub-anthropic.mjs` (`npm run summary:stub`): a stand-in for the Claude
  API so the whole path can be tested locally with no key, no cost and no data leaving the
  machine; `STUB_MODE` exercises refusals, unparseable answers, a bad key and the spend cap, and
  `STUB_DUMP` saves each request so the exact prompt can be read.
- `scripts/test-policies.sql`: 16 more checks (225 in all): hr and admin read summaries and
  usage but cannot write them; managers, users without a profile, hr at `aal1` and anon see none;
  the manager view shows only manager-visible translations, never the `manager` flag, never a
  running or failed run, and always the newest finished one; deleting an application deletes its
  summaries and keeps the usage rows without the link; every form has the four new keys.
  `supabase/seed.sql` gives the Spanish-form sample applicant Spanish answers and adds two
  finished summaries and one translation-usage row (invented text).

Cost at 2026-11 list prices: about five cents a summary and under a cent a message. Every
summary row stores its own cost.

## What the testing sign-in change created

Testing window (2026-11-19). A few people are trying the tracker before it moves inside the
Rexius company app, which will then supply the login and the role. Until then an admin can set
someone up without any email and without an authenticator app.

- Migration `20261119000100_testing_sign_in.sql`: three columns on `recruiting.profiles`
  (`mfa_required`, default true; `must_change_password`; `temp_password_expires_at`) and a new
  `recruiting.current_role()`, still the one place the rule lives. It returns a role when the
  person has a profile, does not hold a temporary password, and either has passed the second
  factor or has had it switched off by an admin. Nobody is switched off by the migration.
- `recruiting-users` (Edge Function): `invite` takes `delivery: "password"` and `mfa_required`;
  `temp_password` makes a new temporary password for someone already listed; `update` takes
  `mfa_required`; `change_password` is the one action a non-admin may call, for themselves, while
  their profile says `must_change_password`. A temporary password is 16 random characters,
  returned once, never logged or stored. It signs in but opens nothing until it is replaced
  (the new one must differ and have 10 characters or more), and after seven days it can no
  longer be replaced.
- `web/`: **Add user** offers a temporary password first, then a one-time link; a **Two-factor**
  column on the Users page switches the authenticator requirement per person; **Temporary
  password** on a row replaces a forgotten password. The sign-in page asks a person with a
  temporary password to choose their own before anything else.
- **No email.** The page hides everything that sends mail (emailed invites, Re-send invite,
  "Forgot your password?") unless `config.js` has `emailSignIn: true`, which the Pages workflow
  does not write. Supabase Auth can still send mail if someone calls it directly, so to stop it
  at the source an organization Administrator can also clear the custom SMTP settings under
  **Authentication → Emails**; nothing in the tracker needs them now.
- Passkeys are not built. Supabase Auth's WebAuthn support was not checked for this change, and
  the company-app sign-in will replace this one.

**What switching two-factor off means.** For that person a password is the only thing between
the public internet and the applicant data their role can read; section 2 of `CLAUDE.md` used to
rule that out. Keep it off only for testers, give testers the Manager role unless they need more,
and switch it back to Required (or remove them) when testing ends.

**Deploying it**, in this order (the page tolerates the old database, the reverse does not hold
for the function):

1. `npm run db:migrate` (applies `20261119000100`).
2. `npx supabase functions deploy recruiting-users --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw`.
3. Merge the pull request; Pages publishes `web/`.

Checked on the local stack: 280 policy checks pass (8 new), and a 21-step run through the
function (make a tester, sign in with the temporary password, see nothing, change it, see the
manager view, switch two-factor back on, replace the password again).

## What the Users page created

Adding someone used to take the Supabase dashboard (Authentication → Invite user) and then
`scripts/make-profile.sql` in the SQL Editor, and an invite sent from the dashboard returned to
the project's Site URL, which on the hosted project was still `http://localhost:3000`. Admins now
do all of it on a **Users** tab in the tracker.

- `web/users.js` (new), `web/index.html`, `web/app.js`, `web/styles.css`: the **Users** page,
  shown to admins only (the tab is hidden for hr and managers, and typing `#/users` sends them to
  Applications). It lists every tracker user with email, role, whether the invite was accepted,
  last sign-in and how many authenticators they have, and offers:
  - **Add user** (called Invite someone until 2026-11-11; see "Sign-in links without email"
    below): email, name and role in one form. Supabase emails a link back to the
    address the page is on (the Pages site, or localhost when working locally); the person
    chooses a password and sets up an authenticator, as in step 13. A non-rexius.com address
    asks for confirmation first. Someone who already has a working login for the other app on the
    shared project gets the role at once and signs in with the password they have;
  - **Role**: a select in each row. Your own row is locked, and the last admin's row is locked;
  - **Rename**: click the name;
  - **Re-send invite** while an invite is not yet accepted;
  - **Reset authenticator**: removes every authenticator a person has, for a lost or replaced
    phone. Their next sign-in is password, then setting up a new authenticator. This replaces
    deleting rows in `auth.mfa_factors` by hand. Your own authenticators stay on the Security page;
  - **Remove**: deletes the tracker profile, which ends access at once, because every policy goes
    through `recruiting.current_role()`. Their notes, stage changes and contact-log entries stay.
    The login itself is deleted only if the invite was never accepted; a used login stays, since
    `auth.users` is shared with the other app. To delete it too, use Authentication → Users in the
    dashboard.
- `supabase/functions/recruiting-users/index.ts` (new): the Edge Function behind the page, with the
  actions `list`, `invite`, `update`, `resend`, `reset_mfa` and `remove` (and `invite_link` since
  2026-11-11). The caller must be an
  admin with a two-factor session, checked through `recruiting.current_role()` like every policy;
  the gateway's JWT check is off as for the other tracker functions. It uses the service role,
  which the page never sees, for sending invites, reading logins and removing another person's
  authenticators. It lists and changes only people who have a `recruiting.profiles` row, so the
  other app's logins are never shown or touched. Invite links return only to an address on its
  own list (`RECRUITING_SITE_URLS`, optional; default the Pages site plus `http://localhost:3000/`
  and `http://127.0.0.1:3000/`), whatever the page sends.
- `supabase/migrations/20261115000100_last_admin_guard.sql`: a trigger on `profiles` that refuses
  to delete or demote the last admin, so nobody can lock the tracker out of user management. It
  holds for the page, the SQL Editor and the dashboard's Delete user (which cascades to profiles).
- `scripts/test-policies.sql`: 5 more checks (261 in all): the last admin cannot be demoted,
  removed, or deleted with their login; an admin can step down once another admin exists;
  renaming is unaffected.
- `scripts/make-profile.sql` stays as the fallback when no admin can sign in.

Verified on the local stack: every action and refusal through the function (an hr user and an
admin without a second factor get 403; your own role, removal and authenticators are refused; an
unknown or foreign return address falls back to the allowed one); in the browser, an invite as HR,
the email's link to "Choose a password", authenticator setup, no Users tab for that HR user, then
as admin a promotion to admin, an authenticator reset and a removal; light and dark themes and
phone width.

On the hosted project (done when the change was merged, or do it by hand):

1. `npm run db:migrate` applies `20261115000100_last_admin_guard.sql`.
2. `npx supabase functions deploy recruiting-users --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw`.
   It needs no secrets of its own.
3. Merge the pull request; the Pages workflow publishes the page.

Two Auth settings matter before you invite more than a person or two (an organization
Administrator changes them in the dashboard):

- **Email sending** (step 13.7): with Supabase's built-in mailer the hosted project sends 2 emails
  an hour, from a supabase.io address. Set **Authentication → Emails → SMTP Settings** to Rexius'
  mail provider.
- **Invite link lifetime**: **Authentication → Sign In / Providers → Email → Email OTP Expiration**
  is 3600 seconds (one hour) on the hosted project. Raise it (86400 is a day) if people do not
  open their email that fast, or use Re-send invite.

The Site URL no longer affects tracker invites, because the page always says where the link
returns to. It is still the default for anything sent without one; setting it to the Pages
address (step 6) is harmless for the apparel app, which uses password sign-in only.

### Sign-in links without email (2026-11-11)

**Invite someone** became **Add user**: the admin types the name, email and role and the person
is set up with that role at once. The form asks how they get their sign-in link:

- **Give me a link to send them myself** (the default): nothing is emailed. The tracker shows a
  one-time link and copies it; the admin sends it by Teams, text or their own mail. This avoids the
  built-in mailer's limit of 2 emails an hour and its supabase.io sender.
- **Email it to them from the tracker**: as before.

Rows whose invite is not yet accepted get **Copy sign-in link**, which makes a fresh link (for an
expired link, or for someone first invited by email). A new link or email replaces the previous
one. Nobody sets a password for someone else: the link only lets the person choose their own, then
set up an authenticator, exactly as an emailed invite does.

How the link works: the function calls Supabase's `auth.admin.generateLink` (type `invite`), which
creates the login without sending mail, and returns the tracker's own address with
`#invite=<token hash>`. The page clears that from the address bar at once and shows "Welcome to
Rexius Recruiter" with a **Continue** button; only the click redeems the token (`verifyOtp`). Mail
and chat link scanners (Outlook Safe Links, Teams previews) that open every link would otherwise
use up a one-time link before the person sees it, which can happen to Supabase's emailed links.
The token sits after `#`, so it never reaches a server log. A used or expired link says so and
points to sign-in. The lifetime is the same **Email OTP Expiration** setting as above.

- `supabase/functions/recruiting-users/index.ts`: `invite` takes `delivery: "link"`; new action
  `invite_link {user_id, redirect_to}`, refused (409) once the invite has been accepted.
- `web/users.js`, `web/index.html`, `web/styles.css`: the delivery choice, the link dialog, the
  row button; `web/app.js`: the welcome screen, and a reload when the link is pasted into a tab
  that already shows the tracker.

Verified on the local stack: a link-added person gets no email, the link opens the welcome screen
(also in a tab where an admin was signed in, who is signed out first), Continue leads to "Choose
a password" and authenticator setup, the same link a second time and an older link replaced by a
newer one are both refused, an hr user gets 403, and phone width has no sideways scroll.

On the hosted project: deploy the function again
(`npx supabase functions deploy recruiting-users --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw`)
before merging; there is no migration.

## What the Jotform time fix did

Every Jotform application was stored with a submitted time three hours late, from the first
backfill until 2026-11-11. Jotform's REST API writes a submission's `created_at` in US Eastern
time, whatever the account's own time zone setting says, and the import read it as Pacific. The
Rexius account is set to America/Los_Angeles, which made Pacific look right. The check that
settled it: a submission that reached the webhook at 5:20 pm Pacific on 2026-11-07 came back from
the API with `created_at` "2026-11-07 20:20:04". Effect: the drawer, PDF and CSV showed times three
hours late, and anything submitted after 9 pm Pacific counted towards the next day in reports.

- **Live fix, 2026-11-11 21:09:59 UTC**: the function secret `JOTFORM_TIMEZONE=America/New_York`
  on the hosted project, so the deployed webhook stores the right time from then on.
- **Code**: `JOTFORM_CLOCK = "America/New_York"` in `supabase/functions/_shared/clean.mjs` is the
  default for both the webhook and the backfill; `JOTFORM_TIMEZONE` still overrides it. The
  backfill's `--since` cutoff is now always an Oregon date (`America/Los_Angeles`) instead of
  following the Jotform zone. `npm run backfill:test` has the 2026-11-07 case as a test.
- **Data**: migration `20261116000100_jotform_times_eastern.sql`, applied to the hosted project on
  2026-11-11, re-read all 156 Jotform applications' times as Eastern (paper applications were
  never affected), with their first history row ("Applied"). Two openings that the
  reopenable-positions migration had dated from a first application moved one day earlier with
  it: Landscape Construction Lead (Central Oregon) to 2026-10-17 and Digital Marketer
  (Eugene/Springfield) to 2026-10-01, so those applications still count towards their opening.
  The "last updated" stamps were not touched. Afterwards every application since November 1 shows
  arriving four to five seconds after its submitted time.
- **One application now shows September 30**, before the October 1 records start, because it was
  submitted after 9 pm Pacific that evening. It was left in place.

To undo the data change, the inverse of the migration's expression is
`((t at time zone 'America/New_York') at time zone 'America/Los_Angeles')`.

## What the update prompt created

The tracker is also used as an installed app: "Add to Home Screen" on an iPhone and "Add to Dock"
in Safari on a Mac. Those stay open for days and never reload by themselves, so after a deploy
they kept running the old page. Now they offer a restart.

- `scripts/pages/stamp-version.sh` (new), run by `.github/workflows/pages.yml` on the deployed
  copy only: writes `version.json` with the first 12 characters of the commit, sets
  `<meta name="app-version">` in `index.html` to the same value, and adds `?v=<version>` to the
  page's own script and stylesheet addresses so a restart loads the new files rather than cached
  ones. The committed `web/` keeps `content="dev"`.
- `web/update-check.js` (new): reads `version.json` (never from cache) when the app comes back to
  the front, when the window gets focus, and every five minutes while it is visible. When the
  version differs it shows "A new version of Rexius Recruiter is ready" with **Later** and
  **Restart**. It never reloads by itself, so a note or form being typed is not lost. A local copy
  (`npx serve web`) is version `dev` and never checks.
- `web/index.html`, `web/styles.css`: the meta tag, the script, the bar.

Verified with a stamped copy served locally: no bar while the versions match; the bar after
`version.json` changed; Restart loaded the new version (`app.js?v=` the new value) and the bar was
gone; phone width with no sideways scroll. Nothing to do by hand: the next deploy after the merge
carries it, and installed apps opened before then pick it up on their next manual reload.

## What the contact date created

Each contact-log entry used to be dated the moment someone clicked **Log contact**, which is
wrong whenever the log is written after the fact (a Friday call logged on Monday, an overnight
voicemail). The log is the record of when a candidate was reached, so the date is now entered.

- `supabase/migrations/20261118000100_contact_logged_at.sql`: `contacts.at` now means when the
  contact happened; new column `logged_at` is when the row was written. A trigger
  (`contacts_stamp`) sets `logged_at` on insert, keeps it on every update whatever the browser
  sends, and refuses a contact dated in the future (five minutes of grace for a fast clock).
  Existing rows get `logged_at = at`. Nothing else reads contacts, so no view or report changes.
- `web/app.js`: the contact form (behind **+ Log a contact**) has a **When** field, filled in with
  the current date and time each time it opens; change it for a contact made earlier. The log is
  sorted by when the contact happened, and an entry logged more than a day after it happened
  shows "logged <date>" after its details.
- `scripts/test-policies.sql`: 6 more checks (271 PASS locally; the one FAIL, "report: the seeded
  crew application counts towards the current opening", is older, depends on the local data and
  does not involve contacts).

Verified on the local stack: the field defaults to now; a contact dated three days back is saved
with that time and shows "logged" with today's date; a date in the future, or a time later
today, is refused with "A contact cannot be in the future".

On the hosted project the migration goes first: `npm run db:migrate`, then merge. A page from
before the migration would still work (it sends no `at`, so the contact is dated now), but the new
page asks for `logged_at`, which does not exist until the migration has run.

---
## What the file viewer created

Clicking a file in the tracker used to open it in a new browser tab, and the application PDF
could only be downloaded from the drawer. Since 2026-11-19 (branch `claude/file-viewer`, `web/`
only, no migration):

- The **Files** column starts with a 📋 icon on every row: the application PDF, built on click
  from the tracker's data exactly as the drawer's button builds it.
- That PDF, and every resume, portfolio and scan (in the Files column and under *Files and
  links* in the drawer), opens in a viewer inside the tracker. Its header has **Download**,
  **Open in new tab** and **Close**; Escape or a click outside closes it.
- The drawer keeps **Download application (PDF)**, which saves the file straight away.

**How it works.** `web/file-viewer.js` takes a function that returns the file's bytes. For a
stored file `web/app.js` uses a storage download as the signed-in user (the same storage
policies as the signed URL it replaces; no link to the bucket reaches the page), and for the
application it takes jsPDF's output. The bytes live in the tab only while the viewer is open.

**Uploaded files are untrusted.** What is displayed is decided from the file's first bytes,
never from its name or stored content type: only a real PDF, PNG, JPEG, GIF or WebP is shown,
re-wrapped as exactly that type. Anything else (an old `.doc`, or an HTML file renamed `.pdf`)
gets a "cannot be shown here" message and the Download button, and is never rendered in the page.

**Word files (.docx) are previewed, not converted** (2026-11-19, branch `claude/word-preview`).
About one resume in five is a `.docx` (23 of 125 files that day; 100 PDFs, one `.doc`, one
image). A real conversion to PDF needs LibreOffice or Word, which cannot run in a Supabase Edge
Function, so it would mean either sending resumes to an outside conversion service or running a
converter of our own; both were turned down for this volume. Instead the viewer lays the document
out as pages with docx-preview 0.4.1 (Apache-2.0) and JSZip 3.10.2 (MIT), pinned on jsDelivr
with integrity hashes:

- The preview runs in a frame with `sandbox="allow-scripts"` and no `allow-same-origin`, so it
  has an opaque origin and cannot reach the tracker's session, storage or page. The frame's own
  Content-Security-Policy allows those two scripts and nothing else: no network requests and no
  inline handlers. Links in the document are dead and embedded HTML chunks are not rendered.
- Nothing is stored and nothing leaves the browser. **Download** hands over the original Word
  file; there is no **Open in new tab** for a preview.
- It is a close preview, not a print-exact one: unusual fonts, text boxes and multi-column
  templates can shift. If the preview fails for any reason (library blocked, a file that is not
  really Word, no answer in 20 seconds) the viewer shows the download-only message.
- To update either library, change the version and the `sha384` hash together in
  `web/file-viewer.js` (`curl -sL <url> | openssl dgst -sha384 -binary | openssl base64 -A`).

**Documents page** (2026-11-19, branch `claude/documents-viewer`). The file link on each row of
the Documents page and the link in a document's drawer open in the same viewer instead of
downloading through a signed URL, so a job description or interview guide can be read without
leaving the tracker. The Storage policies for the `documents/` prefix decide who can read a
file, as before. Not exercised while signed in (the local stack was not running); the viewer
itself is the one verified below.

Known limits: old `.doc` files cannot be previewed, only downloaded; and iPhone and iPad browsers
show an embedded PDF poorly (often the first page only), which is what **Open in new tab** is for.

Verified in the local preview without a database: a generated application PDF, an image, a
non-PDF named `.docx`, a failed load and Escape. The Word preview was checked the same way with
a `.docx` holding Spanish accents and a link (renders, the page cannot read into the frame) and
a zip renamed `.docx` (falls back to download). The storage download path was not exercised
against a live bucket, and no real applicant's Word resume was opened.

## What the review fixes created

A review of the whole project on 2026-11-26 found four things to fix first. Three are code, in
this change; the fourth needs DNS and a repository owner and is written up as steps.

- **Logins the tracker did not make** (migration `20261120000100_login_made_by_tracker.sql`,
  `supabase/functions/recruiting-users/`, `web/users.js`). `auth.users` is shared with the other
  app. **Add user** for an address that already had a login gave it a tracker role, and
  **Temporary password** then replaced that login's password and showed it to the admin: a
  working password for an account the tracker never owned, and a changed password in the other
  app for the person. `profiles.login_made_by_tracker` now records which logins the function
  created. Only for those does it set a temporary password, make a sign-in link, or delete a login
  nobody used; the buttons are hidden for everyone else, and the function refuses whatever the
  page sends. An address whose only login is another app's unaccepted invite is refused until
  that invite is accepted. A before-trigger keeps the flag from being changed by a signed-in
  user, admins included; the function (service role) and the SQL Editor can set it.
  Existing profiles: the migration marks a login as the tracker's when it was created in the ten
  minutes before its profile. Anyone invited from the dashboard and given a profile by script
  later stays unmarked, which is the safe side. To mark one by hand, in the SQL Editor:
  `update recruiting.profiles set login_made_by_tracker = true where user_id = '<id>';`
  **Reset authenticator** still works for every tracker user: removing a second factor opens
  nothing without the password.
- **Reports past 1,000 rows** (`web/reports.js`). The Data API returns at most 1,000 rows per
  request whatever limit is asked for, and the funnel view has a row per position, source and
  stage. A report now asks for its exact row count and, when there is more than one request's
  worth, reads it in pages ordered by every column. A report that still comes up short shows an
  error instead of a table with rows missing.
- **File purge by folder** (`supabase/functions/recruiting-retention/`). The six-month purge
  deleted only the paths in `application_files`, so a file whose row was never written, or was
  deleted or repointed later, stayed in the bucket. It now removes everything in the
  application's own folder (`applications/<form id>/<submission id>/` or
  `manual/<application id>/`) as well, and stamps the application only once the folder lists
  empty. Applications already stamped are not revisited; see the check below.

Order on the hosted project: `npm run db:migrate`, then deploy both functions
(`npx supabase functions deploy recruiting-users --no-verify-jwt` and the same for
`recruiting-retention`), then merge so `web/` publishes. The function reads the new column, so
the migration goes first.

One-off check for files left behind by earlier purges (SQL Editor; it only reads):

```sql
select o.name
from storage.objects o
where o.bucket_id = 'recruiting-files'
  and (o.name like 'applications/%' or o.name like 'manual/%')
  and not exists (select 1 from recruiting.application_files f where f.storage_path = o.name);
```

Any name it lists is a file no row points at. Delete those in the dashboard under **Storage →
recruiting-files** (not with SQL, which leaves the bytes behind).

### A web address of its own (not done; needs DNS and a repository owner)

The tracker is served from `https://rexiusfleet.github.io/rexius-recruiting/`. Every GitHub Pages
site in the organization shares the origin `rexiusfleet.github.io`, and a browser keeps the
tracker's sign-in session where any page on that origin can read it. A script fault in any of
those sites, or anyone who can publish to one, could therefore read a signed-in user's session.
Nothing in this repository can close that; a domain of its own does.

1. Whoever manages DNS for rexius.com adds a CNAME record: `recruiter` → `rexiusfleet.github.io`.
2. A repository owner sets **Settings → Pages → Custom domain** to `recruiter.rexius.com`, waits
   for the DNS check, and ticks **Enforce HTTPS**. An organization owner should also verify the
   domain (**Organization settings → Pages → Add a domain**) so no other account can claim it.
3. In Supabase, **Authentication → URL Configuration**: add `https://recruiter.rexius.com/` to
   the redirect URLs and make it the Site URL if the tracker's old address was.
4. Set the Edge Function secret `RECRUITING_SITE_URLS` to `https://recruiter.rexius.com/` (or
   change `DEFAULT_SITES` in `recruiting-users`), so sign-in links return to the new address.
5. Everyone signs in again at the new address; installed home-screen copies are re-added from it.

This step is unnecessary if sign-in moves into the Rexius company app on its own domain first.

## What the review hardening created

The second batch from the 2026-11-26 review (branch `claude/review-fixes-2`, migration
`20261121000100_review_hardening.sql`).

- **Page policy and library checks** (`web/index.html`, `web/theme-early.js`,
  `scripts/csp/check.mjs`). The page now carries a Content-Security-Policy: scripts only from
  this site and jsDelivr, connections only to this site and the Supabase project, no plugins, no
  inline script. The two CDN script tags carry the SHA-384 of the published npm files, so a CDN
  copy that differs does not run. The theme snippet moved from an inline `<script>` to
  `theme-early.js`. The Word preview's frame answers to the page's policy too, so the policy
  names that frame's script by hash; `npm run csp:check` verifies that hash and both library
  hashes against `node_modules` and prints the right value when one is stale. Run it after
  changing `FRAME_SCRIPT` in `web/file-viewer.js` or either library version.
  **If the Supabase project address ever changes**, add the new one to `connect-src` in
  `index.html`, or the page cannot reach it.
- **jsPDF 4.2.1** (was 3.0.3, which had published advisories). Same API for what the tracker
  uses; `npm run pdf:samples` renders the three PDFs as before.
- **What staff can write to `applications`.** From the browser only a paper application can be
  added (`origin = 'manual'`); a signed-in user can no longer change a row's `origin`,
  `jotform_submission_id`, `form_id`, `contact_purged_at`, `files_purged_at`, or the
  `submitted_at` of a Jotform row (the update goes through with those columns left as they
  were). The webhook, the backfill, the purge jobs and the SQL Editor are not affected.
- **Oregon dates.** `archive_before(date)` and the seasonality report read the date in
  `America/Los_Angeles`; both used UTC, which moved late-evening applications to the next day or
  month.
- **Hired means hired now.** The funnel and time-to-fill reports counted any move to Hired in
  the history, so a mis-click that was corrected stayed a hire. They now count it only while the
  application is still in a hired stage, as the cost and seasonality reports already did. The
  manager view's furthest stage is unchanged.
- **Market checks that never finished.** A run stopped before it saved a result looked like a
  good recent run and the schedule skipped the position for its week or month. The daily job now
  marks a run with no result after an hour as failed, and only a run with a summary counts.
- **Sign-in settings are for admins.** Every tracker user could read every `profiles` row,
  including who signs in without a second factor. Now admins read the table, each user reads
  their own row, and names and roles come from the view `profile_names`.
- **Purge backlog notice.** `recruiting.retention_backlog()` counts applications whose contact
  details were purged more than two days ago and that still have files. Above zero, admin and hr
  see a notice at sign-in: the daily file purge is not getting through. Check **Edge Functions →
  recruiting-retention → Logs** and the two vault secrets from step 15.
- **Notes are not overwritten.** Since 2026-12-04 each note is its own row in
  `application_notes` (README "What the notes log created"), so two people writing at once
  each add a note and nobody's text replaces anybody else's. A status save that matches no row
  is reported instead of showing "Saved".
- **Careers sync write order** (`recruiting-careers-sync`). Positions and postings are written
  first and the page table last, and only when those succeeded, so a failed position update is
  retried by the next run instead of being lost.
- **`backfill --refresh`** keeps a position link the row already has and does not mark a row
  whose files retention removed as having a resume.

Order on the hosted project: `npm run db:migrate`, deploy
`npx supabase functions deploy recruiting-careers-sync --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw`,
then merge so `web/` publishes. Between the migration and the merge, hr and managers see blank
names for other users in history ("changed by"); nothing else changes.

Checked on the local stack: 296 policy checks pass (12 of them new, for this change), the page was exercised under the
new policy (sign-in, list, drawer, Word and PDF viewer, PDF building, every report, Positions,
Documents, Security), the notes conflict and the report paging (API capped at three rows) were
run for real. One older check ("the seeded crew application counts towards the current
opening") fails when run in the evening Pacific time, because the seed dates use UTC; it is not
related to this change.

## What the review follow-ups created

The third batch from the 2026-11-26 review (branch `claude/review-fixes-3`, migration
`20261122000100_review_followups.sql`).

- **Links** (`web/app.js` `safeHref`, `web/positions.js`). The tracker makes a link only from an
  `http` or `https` address (plus `mailto:` and `tel:` for an applicant's own contact details);
  anything else is shown as text. `postings.url` has a matching check constraint, added
  `NOT VALID` so existing rows are left alone until they are next edited.
- **Sign out** clears the session on the device even when the server cannot be reached, then
  reloads the page so nothing about an applicant stays in memory.
- **Oregon dates in the browser.** The applied-on date, the "Applied between" filter, the CSV
  and the per-opening counts use the Oregon calendar date whatever zone the device is set to.
- **Keyboard.** Rows in the Applications, Positions and Documents tables can be reached with Tab
  and opened with Enter or Space.
- **Renamed job pages** (`recruiting-careers-sync`, `_shared/careers.mjs`). When a page that
  left the careers feed answers with a permanent redirect to another job page the feed lists,
  the page was renamed, not taken down: the new page takes over the old one's position and the
  position stays open. A redirect to anything else still counts as gone, and one to a job page
  the feed does not list changes nothing and is flagged.
- **Webhook** (`recruiting-jotform-webhook`). Each call to Jotform gives up after 15 seconds,
  and a 404 is retried (the webhook can arrive just before the submission is readable).
- **Good-lead trigger.** A flagged application whose submitted time later moved earlier no
  longer blocks every other edit (the keep-until date is brought back to the cap), and deleting
  the user who set a flag clears `lead_flagged_by` instead of leaving a dangling reference.
- **Tests run by themselves** (`.github/workflows/tests.yml`). Every pull request and every
  push to `main` runs the unit tests, `npm run csp:check`, and the policy checks against a fresh
  local stack. To make them required before merging, a repository owner turns on branch
  protection for `main` and selects the two jobs (`unit`, `policies`). The policy checks gained
  catalog-wide ones: the manager view's exact column list, no function or table open to `anon`,
  row-level security on every table, a pinned `search_path` on every security definer function.
- **Pages workflow.** Actions are pinned by commit, and the two repository variables are
  checked for shape before they are written into `config.js`.
- **Seed dates** use the Oregon date, so the policy checks no longer fail one check when run
  in the evening.
- **`CLAUDE.md`** is about a fifth shorter: the change-by-change history moved to
  `docs/change-history.md`, with an index and the standing rules left behind.

Order on the hosted project: `npm run db:migrate`, deploy `recruiting-careers-sync` and
`recruiting-jotform-webhook` (both `--no-verify-jwt --project-ref hibjqcgitqtgmkurghlw`), then
merge. Nothing in `web/` depends on this migration, so the order only matters for tidiness.

Left alone on purpose: with no search results at all, a market check cannot label any link
unverified (a decision recorded in `_shared/market-links.mjs`); the manager view's furthest
stage; who may delete a position; README sections stay in this file because code comments cite
them by name.

## What position suggestions created

Summarize now also answers "what else could this person be considered for?" (2026-11-27, branch
`claude/recruiter-position-matching-296c5a`, migration `20261123000100_position_suggestions.sql`).
It stays inside the rule that a summary never scores, ranks or recommends:
`docs/applicant-summary-rules.md` has a new **Other positions** section that HR agrees to before
using it.

- **What a run does.** Besides the summary, Claude is shown the other open and closed positions
  at the location the applicant applied to (title, department, description text; drafts never;
  every location when the application has none, as on the CAS form) and returns up to three the
  application relates to. A position qualifies only when something the applicant wrote meets a
  requirement or main duty stated in its description. Each entry carries those facts and what
  the application does not say about the role. Resumes are still not read.
- **Not a ranking.** Claude names positions by a key (`P1`, `P2`, ...). The function keeps only
  keys it sent, drops the position applied for and any entry without a fact, takes title,
  location and status from the database, and orders the result itself: open first, then by
  title. Whether a position is open is not sent to Claude at all.
- **Descriptions.** `loadDescriptions()` in the function uses the linked document's typed text
  and, when the description is an uploaded file or missing, the text of the position's job page
  on rexius.com. The careers sync keeps that text in the new column `careers_pages.body_text`
  (plain text, at most 12,000 characters), so it is there for a closed position whose page has
  been taken down. The applied-for position gets the same fallback, which gives many summaries
  a job description they did not have before. A position with neither is compared on its title
  alone and the drawer says so.
- **Migration.** `careers_pages.body_text`; `applicant_summaries.other_positions`
  (`[{position_id, title, location, status, had_description, matches[], not_stated[]}]`) and
  `catalog_size` (how many other positions were compared; null on runs from before this
  change); the view `position_suggestions` (admin and hr only): one row per position and
  application from the application's newest finished summary, leaving out an application
  already linked to that position.
- **Tracker.** The drawer's summary has **Other positions this application relates to**, with
  each position's current status (a closed one says when it was last open) and a link to it. A
  position's page has a folded section **Other applications that relate to this role** for
  staff: the list to read when a seasonal role opens again, newest application first.
  **Summarize shown** in the header runs Summarize for up to 25 of the applications currently
  shown that have no run with the comparison yet, two at a time, after a confirmation with the
  count and an estimated cost. Managers see none of this.
- **Cost.** The positions are a second cached block of the prompt, the same for every applicant
  at a location, so runs within five minutes of each other read it from cache. Expect five to
  ten cents a run instead of about three; each row still stores its own cost.
- **Tests.** `npm run careers:test` covers the kept text; `scripts/test-policies.sql` has ten
  more checks (314 in all); the stub Claude API answers with two positions plus three entries
  the function must drop.

To turn it on, in this order (a migration the site depends on goes first):

```sh
npm run db:migrate
npx supabase functions deploy recruiting-careers-sync --no-verify-jwt
npx supabase functions deploy recruiting-applicant-summary --no-verify-jwt
```

Then merge the pull request (that publishes `web/`), and on the Positions page press **Check
now** under the rexius.com sync once so every job page's text is stored before the first run.
Existing summaries show "from before the tracker compared applications with other positions"
until they are summarized again.

## What the new benefit categories created

The market check's benefits gain three categories and tell "says no benefits" apart from "shows
none" (2026-12-03, branch `claude/benefit-categories`, migration
`20261125000100_benefit_categories.sql`).

- **Three categories** staff can tick for a position and a run records for a posting:
  `signing_bonus` (Hiring or sign-on bonus), `referral_bonus` (Referral bonus) and `discount`
  (Employee discount), fifteen in all. `bonus` stays the performance or annual bonus and profit
  sharing, and the prompt now says a sign-on or referral bonus is not one. The migration only
  widens the check on `positions.benefits`.
- **Says no benefits.** A posting that itself says no benefits come with the job now carries
  `"no_benefits": true` inside `market_checks.postings` (no column). The function sets it only
  when no category is listed for that posting. On the position page such a posting reads "Says
  no benefits come with the job", and the benefits line counts those employers apart: "Of 6
  employers found, 2 say they offer no benefits and 1 shows none; the 3 that do list 1 to 3".
  An employer whose postings show no benefits is still never counted as offering none. The
  saved summary (`market_checks.benefits`) gains `postings_saying_none`; the tracker does not
  show it.
- **Earlier runs** have no `no_benefits`, so their employers that show none all count as
  "show no benefits", as before.
- **Tests.** One more policy check: staff can tick the new categories.

To turn it on, in this order (the page offers the new tick boxes, which the old check refuses):

```sh
npm run db:migrate
npx supabase functions deploy recruiting-market-check --no-verify-jwt
```

Then merge the pull request (that publishes `web/`).

## What the market check comparison created

The market check now compares Rexius' own posting with postings for alike jobs, the way a job
seeker would weigh them (2026-12-03, branch `claude/market-check-compare`, migration
`20261126000100_market_check_compare.sql`). It still states facts and counts only: no score, no
advice.

- **Rexius' posting is read.** `recruiting-market-check` sends Claude the text of the
  position's live rexius.com job page (`careers_pages.body_text` from the careers sync, the
  newest page linked to the position that is not gone or ignored, at most 5,000 characters)
  beside the title, location and job description it sent before. It is a public page, so
  nothing new leaves the tracker. Claude searches with the posting's own terms and reports what
  Rexius' posting shows (pay, schedule or home time, requirements, benefits). A pay figure it
  reports for Rexius is kept only when the figure is written in the page text
  (`appearsIn()` in `supabase/functions/_shared/market-compare.mjs`). A position with no live
  page is compared on its description and title, as before.
- **Same, similar or different.** Each posting found is marked `same`, `similar` or
  `different` from Rexius' job, with what differs (for a driver: local or over-the-road, home
  nightly or weekly), plus the schedule or home time and the requirements it states. Inside
  `market_checks.postings`; no new column.
- **Pay in its own unit.** Each posting carries `pay: [{min, max, unit}]` with `unit` hour,
  week, year or mile; "up to $X" has no `min`, "from $X" no `max`. Figures outside sane bounds
  for their unit are dropped. Weekly and yearly pay meet hourly pay at 40 hours a week and 52
  weeks a year; per-mile pay is compared apart. Before, per-mile and weekly figures were left
  out.
- **One figure per employer, alike jobs only.** `comparePay()` counts each employer once (names
  compared as in the benefits block), with the lowest start and the highest top of its
  postings, and uses only the alike (same or similar) postings. When none of them shows pay it
  uses every employer and flags nothing. `comparison` gains `basis` (alike or all),
  `employers`, `starts_counted`, `tops_counted`, `tops_above`, `starts_above` and `per_mile`;
  the older fields keep their names.
- **Where Rexius sits, in counts.** "Of the 5 employers with alike jobs that show pay, 5 of 5
  top out above Rexius' $23/hr, and 4 of 5 start above Rexius' $20/hr." **Below market** now
  means Rexius' top is lower than the median top of employers with alike jobs (before: lower
  than the median *start* others advertise, which almost never happened). Runs from before this
  change keep their old wording; their `comparison` has no `basis` or `per_mile`.
- **What job seekers see.** The new column `market_checks.posting_view` counts, one per
  employer, how many postings show pay, show a set rate or a range rather than only "up to",
  list benefits, state the schedule or home time and offer a sign-on bonus, beside what Rexius'
  posting shows (`postingView()`). The position page, PDF and copied text show it as a table
  with lines such as "Most of them state the schedule or home time; Rexius' posting does not",
  and say where Rexius' posting is up from the position's postings ("No Indeed posting is
  recorded; most job seekers search Indeed" when there is none).
- **Tracker.** Under the run: Rexius against the alike jobs, the "where Rexius sits" lines, the
  verdict as a sentence, the pay table with each row's job (different jobs greyed and left
  out of the figures), the "What job seekers see" table, and for each posting found whether it
  is the same job and what differs. The fold line reads "6 postings (2 alike), 6 with pay ·
  alike jobs $54,080–$74,200/yr". The PDF and **Copy as text** carry the same.
- **Cost.** Longer prompt and answer (`max_tokens` 12,000): expect a few cents more a run.
- **Tests.** `npm run market:test` gains `scripts/market-check/compare.test.mjs` (units,
  bounds, one figure per employer, alike-only, per mile apart, figures checked against
  Rexius' page, the job seeker counts).

To turn it on, in this order (the page reads the new column):

```sh
npm run db:migrate
npx supabase functions deploy recruiting-market-check --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

Then merge the pull request (that publishes `web/`). Make sure the careers sync has run since
2026-11-27 so `careers_pages.body_text` is filled; **Check now** under the rexius.com sync on
the Positions page does it.

**Follow-up the same day** (branch `claude/market-check-verdict`, no migration), after the first
real Flatbed run read "At or above market" while Rexius' per-mile rate was under the one alike
employer's:

- **The verdict weighs per-mile pay too.** By the hour, week or year and per mile are judged
  apart and worded together: **Mixed** when they disagree ("By the year, Rexius' top is at or
  above the middle of what employers with alike jobs top out at; per mile, it is lower"), and
  per mile alone when no time-based pay was found. Mixed is flagged like Below market on the
  position page. `market_checks.below_market` stays the time-based verdict and falls back to
  per mile only when there is none. This applies to every run since 2026-12-03, the Flatbed one
  included, because the tracker works it out from the stored comparison.
- **Base pay only.** The prompt tells Claude to leave out wait, detention, layover, stop,
  accessorial, overtime and shift-differential rates and bonuses, for the postings found and
  for Rexius' own posting (the Flatbed run listed Rexius' $26.75/hr wait rate as pay). New runs
  only.
- One employer reads as one: "The one employer with an alike job that shows pay does not top
  out above Rexius' $82,000/yr" instead of "0 of 1".

To turn it on: deploy `recruiting-market-check` (command above), then merge.

## What the roles change created

Who sees what, as decided on 2026-12-04 (branch `claude/users-421bfb`, migrations
`20261129000100_advertiser_role.sql` and `20261129000200_roles_costs_and_deletes.sql`). Sign-in
is to move into the Rexius company app within weeks, so this change is about roles only; the
temporary passwords, sign-in links and per-person two-factor stay as they are until then.

| Role | What it is for |
| --- | --- |
| Admin | Everything, including every cost figure (ad spend, cost per applicant and per hire, what Claude costs), pipeline stages and the Users page |
| HR | Applications, notes, offers, summaries, positions, postings, documents, exports and the reports, **without any cost figure**; may now delete applications |
| Advertiser (new) | Runs the job ads: postings, ad spend, the spend, cost, source-by-stage and funnel reports; reads applications through `applications_for_managers` like a manager, with no notes, status changes or summaries |
| Manager | Unchanged and parked: nobody gets it until Rexius decides who needs it and what they see |

- **Ad spend is admin and advertiser.** `channel_spend` and the views `report_spend_by_channel_month`
  and `report_cost_by_channel` check the new `recruiting.sees_spend()`. HR still adds and edits
  postings (where a job is advertised is not a cost); `postings` writes and the source-by-stage
  and funnel views check `recruiting.works_on_ads()` (admin, hr, advertiser). The Positions page
  shows **Enter spend**, a posting's spend periods and the spend in the Postings line only to
  admins and the advertiser; the Reports list shows each role only the reports it can read.
- **Claude costs are admin only.** The usage line under a summary, the price after a
  translation, the bulk-summary estimate, the token counts under market and national checks,
  the prices in their hints and confirms, and the spending box on Positions show to admins
  only. `message_translations` (usage and nothing else) becomes admin-only in the database. The
  token and cost columns on `applicant_summaries` and `market_checks` stay readable to HR
  through the Data API, because those rows carry the summaries and checks HR works with, and
  the market and national checks' token columns stay readable to every role (managers and
  advertisers read the checks too). Hiding them is a display rule; enforcing it in the database
  would take admin-only views or column grants. These are business figures, not personal data,
  and Andy chose the display rule on 2026-12-04.
- **What an advertiser can open.** Like a manager, an advertiser reads every table open to "app
  users" (positions, pay history, market and national checks, careers pages, forms, documents at
  the manager level) and every file in `recruiting-files` a manager can: resumes and the scans of
  paper applications under `manual/` (confirmed by Andy on 2026-12-04).
- **HR may delete applications.** A **Delete** fold at the foot of the drawer (admin and HR) is
  for spam, tests and duplicates; the confirm and the text there say a real applicant who was
  not picked goes to a stage instead. Status, notes, contacts, offers, referrals, summaries and
  file rows cascade. A before-delete trigger writes `recruiting.deleted_applications` (no name
  or contact detail: the application id, origin, Jotform submission id, its folder in the
  bucket, the paths its file rows named, who deleted it and when; admins can read it) and puts
  a Jotform submission into `purged_submissions`, so the webhook and the backfill never bring it
  back. The daily file purge now also runs for deleted applications: `recruiting-retention`
  removes their folder and stamps `deleted_applications.files_purged_at`. Until that runs (10:40
  UTC) the files stay in the private bucket, unlinked from anything. Deleting a single file row
  from the browser is no longer allowed for anyone (nothing in the tracker did it, and it would
  have left the bytes in Storage with no purge record); files go with their application or
  through `recruiting-retention`.
- **Users page.** The role picker offers Advertiser; **Add user** starts on HR instead of
  Manager. `recruiting-users` accepts the new role.
- **Tests.** `scripts/test-policies.sql` checks HR without spend or translation usage, admin
  with both, an advertiser (made from the seed's no-profile login inside the test) with spend,
  postings and the five reports but no table access to applications, and the deletion log.

To turn it on, in this order (the page reads the new policies and role):

```sh
npm run db:migrate
npx supabase functions deploy recruiting-retention --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
npx supabase functions deploy recruiting-users --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

Then merge the pull request (that publishes `web/`). The two migrations run as two files on
purpose: Postgres will not use an enum value in the transaction that added it.

## What the Jotform check created

The safety net behind the Jotform webhook (2026-12-04, branch `claude/applications-925caf`,
migration `20261130000100_jotform_check.sql`, Edge Function `recruiting-jotform-check`). Until
now a submission reached the tracker only if Jotform called the webhook and the call worked, and
a resume reached it only if the copy after that call worked. When either failed, the only trace
was a line in the function logs that nobody reads.

- **What runs.** Every hour at minute 17, pg_cron calls `recruiting.request_jotform_check()`,
  which asks the function (through pg_net, with the vault secrets the market check and the
  retention job already use) to list the last seven days of submissions on every active form
  from Jotform's API. It imports any submission the tracker does not have, with the same cleaning
  as the webhook and the backfill, and copies any resume or portfolio that never arrived for an
  application it already has. It skips Jotform's trash, applications deleted in the tracker
  (`purged_submissions`), applications whose files the six-month retention removed, and anything
  imported in the last 15 minutes (its files may still be on their way from the webhook). The
  rules are in `supabase/functions/_shared/intake.mjs`, which the webhook now uses for its file
  copy too; `npm run jotform-check:test` covers them.
- **The forms' questions.** Since 2026-12-30 the same run keeps each active form's question list
  (`forms.questions`) current from the newest submission it listed, so an answer to a question
  added to a form later shows under its wording ("What keeping the forms' questions current
  created").
- **What it records.** One row per run in `recruiting.jotform_check_runs`: forms checked,
  submissions seen, the applications it imported, files copied, what it could not do (a file
  that would not download, a submission that would not import, a form Jotform would not list)
  and Jotform's count of API calls left for the day. IDs and file names only, never answers.
  Admins and HR read the rows; only the function writes them. Rows older than 60 days are
  deleted by the function. A run uses one Jotform API call per form, plus one per file it copies.
- **What staff see.** Once per sign-in, admins and HR get a notice at the top of the tracker
  when the last run could not copy a file or import a submission (with the applicant's name and
  an **Open** button), or when no run has succeeded for six hours. Admins also get a notice when
  the check imported applications the webhook never delivered in the last day: that means the
  webhook itself needs a look (step 14). Nothing shows while all is well.
- **What it does not do.** It never looks further back than seven days (a longer look back can
  be asked for by hand, up to 31 days, below), never re-imports a deleted application, and never
  changes an application it already has: answers edited in Jotform later still need
  `npm run backfill -- --refresh`.

To turn it on, in this order (no new secret: `JOTFORM_API_KEY`, `MARKET_CHECK_SECRET` and the two
vault secrets are already set for the webhook, the market check and the retention job):

```sh
npm run db:migrate
```

```sh
npx supabase functions deploy recruiting-jotform-check --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

```sh
npx supabase functions deploy recruiting-jotform-webhook --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

The webhook is redeployed because its file copy moved into the shared module; it behaves as
before. To see a run without waiting for minute 17, open Dashboard → **SQL Editor** and run
`select recruiting.request_jotform_check();`, wait half a minute, then run
`select ran_at, ok, forms_checked, submissions_seen, imported, files_copied, problems, jotform_calls_left, error from recruiting.jotform_check_runs order by id desc limit 1;`.
A first run that imports something means the webhook had missed it. To look back further once,
for example after the webhook has been off for a while, call the function with `{"days": 31}`
from a shell that has the market-check secret (the curl in step 15, with this function's name
and that body). Then merge the pull request (that publishes `web/`).

**Test it locally** with the Jotform stub (step 14): its `/form/<id>/submissions` lists the
sample and a second submission, "Test Missed", that the webhook never received. Post the sample
to the webhook as in step 14, then

```sh
curl -X POST http://127.0.0.1:54321/functions/v1/recruiting-jotform-check -H 'content-type: application/json' -H 'x-market-check-secret: local-market-secret' -d '{}'
```

Expect `"imported":1` the first time (Test Missed) and `"imported":0` after that; without the
header 401. Delete Test Missed in the tracker and run it again: it stays deleted. Checked this
way on 2026-12-04, along with the three notices.

## What the application filters and bulk change created

`web/` only (2026-12-04, branch `claude/applications-filters-bulk`); nothing to apply or deploy
before merging.

- **Sent to filter.** Lists the names typed in "Sent to / hiring manager" in the drawer, as
  typed, with counts; "(blank)" is the applications not sent to anyone. Because the name is free
  text, "Mike" and "Mike R." show as two entries. The section is hidden until something has been
  sent. Managers and advertisers see it too, since the curated view carries the name.
- **Sent to suggestions** (added the same day, branch `claude/applications-sent-to-suggestions`).
  The drawer's Sent to box offers the names already used, most used first. A name typed with
  different capitals or extra spaces ("bend  maintenance MANAGER") is saved as the spelling
  already in use, and a different name that starts like one in use ("Bend crew") shows
  "Already used: Bend maintenance manager" under the box, so a second spelling is a choice
  rather than an accident. A new name is still saved as typed.
- **Tags filter** (admin and HR, who are the only ones who see tags). An application matches if
  it has any of the ticked tags.
- **Bulk stage change** (admin and HR). Tick applications in the list (or the box in the header
  for every application shown), pick a stage in the bar under the list and press **Move**. The
  confirm names how many move and where. Applications already in that stage are left alone.
  Each moved application gets its own line in the stage history, exactly as if it had been moved
  by hand, so the time-in-stage and funnel reports are unchanged; to undo, select them again and
  move them back. Only applications on screen stay ticked: searching, filtering or sorting so a
  ticked row leaves the list unticks it. The tick column is hidden on phones.

Checked on the local stack on 2026-12-04: the two filters, a two-application move with its two
`status_history` rows written under the HR user, unticking on a narrowed search, and the phone
layout.

## What the live list created

`web/` only (2026-12-04, branch `claude/applications-live-list`); nothing to apply or deploy.

The Applications list used to change only when someone pressed Refresh, with "updated 10 min
ago" as the only hint. Now, once a minute while the tab is visible, the tracker asks the database
two counting questions and, when either answer is not zero, shows a line above the table, for
example "2 new applications · 1 changed by someone else since you loaded the list", with a
**Refresh** button; the browser tab's title starts with "(2)". The list itself does not move
until Refresh is pressed, so a row never shifts under someone's cursor or loses a half-typed
note.

- **New** counts applications imported after the newest one in the loaded list (by
  `imported_at`; for managers and advertisers, by `submitted_at`, or `entered_at` for a paper
  application with an older date on it).
- **Changed by someone else** (admin and HR) counts status rows another user updated after the
  newest one loaded: stage, notes, tags, Sent to and the good-lead flag. A user's own edits are
  never counted. Deletions are not counted; they show at the next Refresh.
- **Cost.** Two count-only requests a minute per open, visible tab; a hidden tab asks nothing
  until it is shown again. Polling was chosen over Supabase Realtime because Realtime would need
  the tables added to its publication, a websocket address in the page's Content-Security-Policy,
  and does not serve the manager view.

Checked on the local stack on 2026-12-04 as HR (one new application and one note changed by
another user; Refresh clears the line and the title; the user's own stage change not counted)
and as a manager (one new application).

## What Needs attention created

`web/` only (2026-12-04, branch `claude/applications-needs-attention`); nothing to apply or
deploy.

An application that has sat in one open stage longer than that stage's limit gets a small
"N d" marker by the name (N is the days in its current stage; the tooltip names the stage and
the limit), counts towards **Needs attention** under Other in the filter rail, and comes first
when the list is sorted by **Waiting longest**.

| Stage | Limit |
| --- | --- |
| Applied | 5 days |
| Reviewed | 7 days |
| Sent to manager | 7 days |
| Interview | 7 days |
| Offer | 5 days |
| Any other open stage (added or renamed later) | 10 days |

Hired, Not selected, Withdrawn and Archived never need attention. The days count from when the
application entered its current stage (`application_status.stage_since`), so moving it to the
next stage, or back, clears the marker. For a paper application that is when it was typed in.
The limits live in `WAIT_DAYS` in `web/app.js`; changing them is a one-line change. Nothing is
sent, assigned or moved automatically.

**Day counter switched off (2026-12-04, branch `claude/applications-hide-day-badge`):** the "N d"
marker by the name is hidden for now, because it may get in the way for some of the people using
the list. The **Needs attention** filter, its count and the **Waiting longest** sort are
unchanged. To bring the marker back, set `SHOW_WAIT_BADGE = true` in `web/app.js`.

Checked on the local stack on 2026-12-04: an application six days in Applied and one twelve
days in Interview were marked and filtered, Waiting longest put them first, and moving one to
Reviewed cleared its marker.

## What the notes log created

Migration `20261201000100_application_notes.sql` and `web/` (2026-12-04, branch
`claude/applications-notes-log`). Apply the migration with `npm run db:migrate` before the
`web/` change merges; no function to deploy.

Notes on an application used to be one box (`application_status.notes`) that everyone in HR
typed into, with no name or date. They are now a log:

- **Table `recruiting.application_notes`**: one row per note with the text (up to 4,000
  characters from the drawer), who wrote it, their name at the time (`author_name`, so the log
  reads right after a user is removed), when, and `edited_at` if it was corrected. The trigger
  `application_notes_stamp` sets the author and time from the session; the browser cannot set
  them, and an update can change only the text.
- **Who**: admin and HR read and add notes, as before; advertisers and managers see none, and
  no view or report carries them. Only the writer can correct or delete a note, and only for
  24 hours after writing it; after that it stands. Notes go when the application is deleted;
  the six-month contact purge leaves them, as it left the old box.
- **The old box**: what was in it was moved into the log as one note per application, marked
  "Earlier notes", dated when the status was last saved and with no author (the old box never
  recorded one). The column was then emptied and a check kept it empty, so the page published
  before this change got an error rather than saving text nobody would see. Migration
  `20261204000100_drop_old_notes_column.sql` dropped the column later the same day (it refuses
  to run if the column still holds text).
- **Drawer**: under Tags, a box and **Add note** (or Ctrl+Enter), then the notes newest first
  with date and name; the writer's own recent notes have **Edit** and **Delete**. Text typed
  and not added yet stays in the box while the page is open, also after closing the drawer.
- **Search** also looks in note text. **CSV** puts every note in the Notes column, oldest
  first, one per line as "date name: text".
- **Live list**: notes added by someone else since the list was loaded are counted ("N new
  notes by someone else").

Checked on the local stack on 2026-12-04: the seeded note showed as Earlier notes and was found
by search; HR added a two-line note, corrected it (marked edited) and deleted it; a note added
by the admin was counted by the live list within a minute; 383 policy checks pass, including
the 24-hour limit, the author stamp, the empty old column and the advertiser, manager and
password-only checks.

## What the follow-up dates created

Migration `20261202000100_follow_ups.sql` and `web/` (2026-12-04, branch
`claude/applications-follow-ups`). Apply the migration with `npm run db:migrate` before the
`web/` change merges; no function to deploy.

An application can carry one follow-up: a day to come back to it and, optionally, what to do
("Call back about interview times"). Admin and HR only, like the rest of the review.

- **Columns** on `application_status`: `follow_up_on` (date, Oregon calendar), `follow_up_note`
  (up to 300 characters), `follow_up_set_by` and `follow_up_set_at`. The trigger
  `keep_follow_up_fields` stamps who set or changed it and when, refuses a new date in the past
  or more than a year ahead (a date that has passed may stay while only the note changes), and
  clears the note and stamps when the date is cleared. The manager view carries none of them.
- **Drawer**: under Tags, **+ Set a follow-up** opens a date (with Tomorrow, In a week, In two
  weeks) and a "What to do" box. Once set it shows the date and note, who set it, and **Done**
  (clears it) and **Change**. Done records nothing else: log the call in the contact log or
  add a note if it matters later.
- **List**: from its date on, an application shows a **Follow up** marker by the name (the
  tooltip has the date and note) and counts towards **Follow-ups due** under Other in the
  filter rail, until someone presses Done. The sort **Follow-up date** puts the soonest first
  and applications without one last.
- **CSV** (admin and HR) adds "Follow up on" and "Follow-up".

Nothing happens on its own when the day comes: no email, no stage change. A good lead's
"Revisit around" date is separate and stays with the lead flag.

Checked on the local stack on 2026-12-04: an application with a follow-up due yesterday showed
the marker and was counted and filtered; Change with In a week moved it to next week and the
marker went; Done cleared it; 389 policy checks pass, including the date limits, the stamps and
the empty manager view.

## What previous / next in the drawer created

`web/` only (2026-12-04, branch `claude/applications-drawer-nav`); nothing to apply or deploy.

The application drawer has **‹** and **›** buttons beside the close button, with "3 of 42", to
step through the list as it is filtered and sorted without closing the drawer. **J** (next)
and **K** (previous) do the same when the cursor is not in a box, so typing a note never moves
on. Stepping past the rows on screen shows the next 100. The list row of the open application
is highlighted and scrolled into view. An application that is not in the list (opened from
another page, or filtered out after it was opened) shows no arrows. Text typed in the note box
and not added yet stays with that application, as before.

Checked on the local stack on 2026-12-04: the buttons and J/K stepped through five
applications in order with the ends disabled, J in the note box did nothing, a search that
left the open application out hid the arrows, and the head fits a phone screen.

## What the cleaner text in the application PDF changed

`web/` only (2026-12-30, branch `claude/applications-pdf-clean-text`); nothing to apply or
deploy.

**What was wrong.** A reference in an application PDF read "Phone: …??Email: …" on one line. The
PDF's font (Public Sans) has no glyph for a tab, and `safeText` in `web/pdf-kit.js` prints "?"
for whatever the font cannot draw. Applicants paste answers from Word and from email signatures,
so tabs are common. A read-only count on 2026-12-30 (character codes only, no answer read out):
8 of 182 applications held such a character, in the employers' responsibilities and the
references answer. There were 87 tabs (81 of them straight after a bullet at the start of a line, which is
what a list pasted from Word leaves, and two gaps of two tabs between two columns), six round
bullets (●) and one run of zero-width spaces. Each printed as a "?".

**What the PDF does now**, before it filters what the font cannot draw:

- Every kind of line end is a line break (Windows and old Mac line ends as before, and now the
  line and paragraph separators and the vertical tab Word uses for a soft return).
- A tab is never drawn. A gap of two or more tabs, which is two columns side by side, becomes a
  line break, so the phone and the email each get a line. One tab, after a bullet or between two
  words, becomes one space. Tabs at either end of a line go.
- Characters that take no room (zero-width spaces and joiners, soft hyphens, direction marks) go.
  Odd spaces become a space.
- Bullets the font lacks (round, square, diamond, arrow, and the private-use ones Word's bullet
  fonts leave behind) become "•"; odd hyphens and the minus sign become "-"; primes become
  straight quotes.
- Emoji and other scripts still print as "?", now one for each character instead of two for an
  emoji.

Only the PDF changes. The stored answer is untouched, the CSV export gives it as stored, and the
drawer shows it as stored (a tab shows there as a gap, which a browser can draw). `web/pdf-kit.js`
is shared, so the market and national check reports clean their text the same way; their text
comes from Claude, where a tab is unlikely.

`npm run pdf:test` (new, and run by `.github/workflows/tests.yml`) holds these rules, with
invented examples. The sample application of `npm run pdf:samples` has a pasted reference with
two tabs and a bulleted list with a tab after each bullet; both were looked at in the rendered
PDF, and the same function was run in a browser on a local-only copy of the site. Not seen on a
real application in a signed-in session.

## What keeping the forms' questions current created

Edge Function `recruiting-jotform-check` and `web/` (2026-12-30, branch
`claude/applications-question-wording`); no migration. Deploy the function, then merge.

**What was wrong.** The drawer and the application PDF showed an answer under the label
"Question 396". The tracker takes every question's wording from `recruiting.forms.questions`,
and that copy was written once, when each form was added (October 2026). Since then Rexius added
four questions to the English form in Jotform: after the third employer, **396** "If you have any
other Professional References not listed above, please list them here with any relevant contact
information:"; above the first employer, **398** "Have you volunteered, played sports, been part
of a school or community club, or any other activities? If so, please list 2-3 of them here:" and
**399** "Please list any references associated with activities listed above along with relevant
contact information."; and a signature, 397, which is never imported. The answers were imported
(the import keeps any answer it is not told to drop), but the tracker had no wording for them. On
2026-12-30 seven English applications held an answer to 396, the first from 2026-11-18; none yet
to 398 or 399. The Spanish 2026 and CAS forms do not have these questions.

**What runs now.** Every submission Jotform's API returns carries the form's whole current
question list beside the answers (id, name, order, type and wording, for headings and unanswered
questions too; it is the form as it stands now, even on an old submission). The hourly check
already lists each active form's newest submissions, so it takes the list from the newest one
and merges it into `forms.questions`. No extra call to Jotform, no new secret, no schedule of its
own. The rules are in `supabase/functions/_shared/form-questions.mjs`, covered by
`npm run jotform-check:test`:

- Only question details are read from the submission. No answer is looked at, kept or logged.
- A new question is added with its wording, type and place. A question the tracker already has
  gets its current wording and place, and keeps its stored `type` and `options`: the file copy
  trusts the stored type of the mapped resume and portfolio questions, and the Positions page
  falls back on the stored dropdown options (a submission does not carry options, so those are
  still read live by `recruiting-form-dropdowns`).
- Nothing is ever dropped. A question that has left the form keeps its wording, so an older
  answer still shows its question, and is marked `removed: true`. That takes a question id that
  is missing from the submission altogether, and a list that is plainly the whole form (at least
  nine in ten of the stored questions are in it); a short or unreadable list changes nothing.
- No `field_map` changes. A new question is labelled, never mapped: its answer is not sent to
  Claude and not shown to managers until someone maps it on purpose.
- A failure here is logged and the import carries on with the list it had.
- The run's answer and the function log say what changed per form, by question id
  (`questions_updated`: added, reworded, moved, removed, restored). A run that changes nothing
  writes nothing.

So a question Rexius adds to a form has its wording in the tracker within the hour, whether or
not anyone has answered it yet. The retired Spanish 2025 form is not checked and cannot change.

**What staff see.** Only admins and HR see these answers (the drawer's "Full application" and
the staff copy of the PDF); nothing changes for managers or advertisers.

- In the PDF's **Work History**, after the skills answer: the activities question and its
  references (398, 399), then the other professional references (396), each under the form's own
  wording. They are asked beside the employers on the form and are what HR checks references
  from. Any other new question shows under "Other answers", also under its own wording.
- In the drawer's "Full application", every answer under the form's wording, in form order.
- If an answer ever arrives for a question the tracker has no wording for yet (the form changed
  less than an hour ago), the label reads "Question 396 (the tracker has no wording for this
  question yet)", so nobody takes the number for a question.
- A question that has left the form takes no part in working out which questions belong to which
  employer; an old answer to one shows under "Other answers" with its wording.

**Personal information.** A reference is another person's name and contact details. These three
answers are stored like the employer's phone and the supervisor's name already are: inside
`applications.answers`, which only admins and HR can read, in no field map, so never in
`applications_for_managers` and never in what a summary sends Claude. The six-month retention
clears the application's own email and phone columns and its files; it does not edit text inside
`answers`, for these answers as for the employer details before them.

**To put it live**, in this order:

```sh
npx supabase functions deploy recruiting-jotform-check --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

The next hourly run (minute 17) brings the lists up to date; then merge the pull request (that
publishes `web/`). Either order is safe: the new `web/` with an old list shows the "no wording
yet" label, and the old `web/` with a new list shows the wording under "Other answers". A dry
run of the merge against the hosted lists on 2026-12-30 (read-only; nothing written) gave what
the first run will do: English 89 questions to 105 (16 added: 396 to 399 and twelve headings and
layout items the October copy had left out), 16 reworded, 27 moved, 30 and 31 marked removed;
CAS 89 to 103 (14 added, all headings and layout items), 14 reworded, 67 moved, 30 and 31 marked
removed; Spanish 2026 stays at 101, 4 reworded, 70 moved, 30 and 31 marked removed. No stored
type or option changes. To see the result, in Dashboard → **SQL Editor**:

```sql
select label, updated_at, (select count(*) from jsonb_object_keys(questions)) as questions,
       questions -> '396' ->> 'text' as q396
from recruiting.forms order by id;
```

**Test it locally** with the Jotform stub: its submissions now carry the form's question list as
the real API's do, and `STUB_NEW_QUESTION=1 npm run webhook:stub` adds question 396 with an
invented answer. Run the check as in "What the Jotform check created": the first run answers
`"questions_updated":[{"form":"260115636145148","added":["396"],…}]` and the drawer shows the
answer under its wording; the second answers `"questions_updated":[]`. Checked this way on
2026-12-30, and with the three forms' live lists loaded into the local database: PDFs for an
English, a CAS and a Spanish 2026 application had their three employer blocks as before, the
English one with 398, 399 and 396 under their wording in Work History.

**Not done.** The Spanish 2026 form does not ask the three new questions; adding them is a
change in Jotform (`scripts/jotform/clone-spanish-form.mjs` made that form from the English one),
and nothing here changes Jotform. The webhook does not refresh the list itself; the hourly check
is at most an hour behind. `reference/jotform-forms.json` stays the October snapshot the tests
and the stub use.

## What the Work History section in the application PDF created

`web/` only (2026-12-18, branch `claude/applications-pdf-work-history`); nothing to apply or
deploy. Asked for by HR, who use the application PDF to review past employment and check
references and need everything the applicant gave about each job in one place.

Until now the PDF's "Employment history" gave each employer's name, title, location, dates,
responsibilities and reason for leaving. The employer's phone number and the supervisor's name
and title were in the staff copy only further down, under "Other answers", as loose questions
that did not say which employer they belonged to.

- **Work History** replaces Employment history in the PDF. Each employer is a numbered block
  headed by its name, with one labelled row for every question that part of the form asks, in
  the form's order: Location, Employer phone, Job title, Role and responsibilities, Start date,
  End date, Supervisor, Supervisor's title, Reason for leaving. (The 2025 Spanish form and the
  CAS form have no separate box for the role, so their blocks have eight rows.)
- **Every row shows, filled in or not.** A box the applicant left empty reads "not given" in
  grey, so the reader can tell "not answered" from "not in the tracker" and finds each fact in
  the same place for every employer. An employer is listed when any of its boxes was filled in
  (before: only with a name or a title).
- **Above the employers:** "May contact current employer" (the form's "If presently employed,
  may we contact your current employer to verify employment?") and "Student or no job yet".
  **Below them:** "Relevant skills and experience", moved here from the Application section
  because the form asks for it in this part, and on the 2025 Spanish form the explanation of
  gaps in employment.
- **No employers:** the section says "No employers were listed on this application." instead of
  being left out.
- **Nothing is shown twice.** What Work History shows is left out of "Other answers".
- **Layout.** An employer's block is not split across pages when it fits on one, and the section
  starts on the page its first employer is on. Under "Other answers" a question now keeps its
  answer's first line on its page.

**Which answers count as that part of the form.** No field map names the phone or supervisor
questions, and nothing is hardcoded per form: for admin and hr, an employer's block is every
question that sits on the form between that employer's first and last mapped question, in the
order `forms.questions` gives, labelled from the form's own question text (the English half on a
Spanish form). The questions just above the first employer that no field map names lead the
section, and one asked straight after the last employer about those jobs closes it. A question
added to a form later is not in `forms.questions` (that copy is never refreshed), so its answer
stays under "Other answers" as before.

**Who sees what is unchanged.** Admin and hr already had every one of these answers in their
copy; they have moved, not appeared. A manager's or advertiser's copy is still built from the
curated view (`applications_for_managers`) and nothing else: the same Work History layout with
the parts that view gives (location, job title, role, dates, reason for leaving), and no
employer phone, supervisor, "may contact current employer" or student row. No field map and no
view changed, so nothing new reaches the manager view or a Claude summary.

**Paper applications** show the seven parts the Add application form keeps per employer, in the
online form's order, with "May contact current employer" and the student box above them. The
paper entry keeps no employer phone or supervisor (the scan read leaves supervisors' names
out), so those rows are absent rather than "not given"; the scan itself has them.

**Fixed on the way (Spanish forms).** Where a Spanish form lets the applicant tick more than one
box (preferred contact method; student / no job experience), the drawer and the PDF kept only
the first ticked box. Each ticked box is now kept, so "Phone/ Teléfono" with "Email/ Correo
electrónico" reads "Phone, Email" instead of "Phone".

**Files.** `web/app.js` (`workHistory()`, used by `applicationModel()`; the per-box fix in
`detailsFromAnswers()`), `web/application-pdf.js` (the employer block, keeping blocks whole) and
the shared `web/pdf-kit.js` (`kv()` can grey a value; new `kvHeight()` and `pageRoom()`; the
market reports use none of the three). `web/index.html` is unchanged; for the minutes after a
release a browser can hold one of these scripts from before it, so the new PDF script also
draws a job in the older shape and the model still carries the older keys. The sample document
of `npm run pdf:samples` has the new section. The drawer's own Employment history is unchanged.

Checked on 2026-12-18 on a copy of `web/` that talks to the local stack, with invented answers
on an English application (three employers, the third nearly empty), a 2025 Spanish one, a
paper one and one with no employer: as hr each PDF had every question of its form's job
part in the right block and nothing repeated under "Other answers"; as a manager the same four
had only the curated parts. A read-only look at the hosted project found every form's stored
questions in the shape this relies on.

## What the markers under the name changed

`web/` only (2026-12-12, branch `claude/applications-name-badges`); nothing to apply or deploy.

In the Applications list a long name pushed the markers that follow it (×2 for applied more
than once, the good-lead star or "★ earlier lead", **Follow up**, **Interview …**, "2 tries")
past the edge of the Applicant column, where they were cut off and could not be seen.

- **Now** the name has a line to itself and ends in "…" when it is too long for the column
  (the full name shows on hover and in the drawer). Under it come the markers, then the email
  (or phone, or "contact details removed").
- **The email gives way first.** It ends in "…" when space runs out (the full address shows on
  hover); with many markers it moves to a line of its own. The markers are never cut off.
- **Every row the same way.** The markers sit under the name whether the name is short or long,
  so they line up at the left of the column instead of moving with the length of each name.
- On narrower screens and phones the name wraps over lines as before; the markers and the email
  follow under it.
- The README sections above and below that put these markers "by the name" or "beside the name"
  (Needs attention, follow-up dates, Called, no answer, interview dates) describe them as they
  were built; they now sit under it.

Checked on 2026-12-12 on a copy of `web/` that talks to the local stack, with two test
applications given long names, a long email and every marker: before, the markers were cut off;
after, all of them showed at full width, at 800 px and at phone width, with no console errors.

## What Select all and Clear all for stages created

`web/` only (2026-12-09, branch `claude/applications-stage-select-all`); nothing to apply or
deploy. Asked for as a quicker way to refine the list beyond the usual view.

Under the stage boxes of the pipeline strip, on the line that says where records start, there
are two links: **Stages: Select all · Clear all**.

- **How the boxes already worked.** With no stage picked the list shows every stage (Archived
  aside): that is the usual view. Picking a box narrows the list to the picked stages. So
  leaving out one or two stages meant picking all the others one at a time.
- **Select all** picks every stage box, so the list shows the same rows as before and one click
  on a box now leaves that stage out. It does not pick Archived while that box is tucked away
  ("Include archived" unticked, and not listing good leads); with it showing, it is picked too.
- **Clear all** unpicks every stage, which is the usual view again. It leaves every other
  filter alone; **Clear filters** in the rail is still the one that resets everything.
- Each link is greyed out when it would change nothing. The picks are remembered with the other
  filters ("What remembering filters created", below), and every role sees the links.

- For the few minutes after a deploy a browser can hold the earlier page with the new script:
  the script then leaves the links out and the list works as before.

Checked on 2026-12-09 with the seed data, on a copy of `web/` that talks to the local stack:
Select all picked the eight stages and left Archived tucked; unpicking Applied left 2 of 5
applications; Clear all brought back all 5; with Include archived ticked, Select all picked all
nine; the picks came back after a reload; the line wraps on a phone-width screen; and with the
earlier page the list and the stage boxes worked with no errors.

## What remembering filters created

`web/` only (2026-12-04, branch `claude/applications-remember-filters`); nothing to apply or
deploy.

The Applications page keeps each user's filters and sort in their browser and puts them back at
the next sign-in or reload: the Form, Location, Position, Source, Sent to and Tags ticks, the
stage chips, the date range, the switches under Other (Has a resume, Applied more than once,
Good leads, Needs attention, Follow-ups due, Include archived) and the sort. While they are in
force the count line says "filters kept from your last visit" with a **Clear** link; the hint
goes once anything is changed, and **Clear filters** clears what is kept as well.

- **Where**: `localStorage` under `rr.filters.<user id>`, so two people on one computer each
  get their own, and nothing is sent anywhere.
- **Not kept**: the search box, because it can hold an applicant's name, email or phone. What
  is kept are position, source and form names, Sent to names, tags, stage numbers, dates and
  on/off switches; no applicant data.
- **Stale values**: a kept tick for something no longer in its list (a position nobody has
  applied to since, a tag removed everywhere) is dropped instead of filtering out everything.
  Tags and Follow-ups due are kept only for admin and HR.

Checked on the local stack on 2026-12-04: Location, Has a resume, an Applied chip, Name A–Z
and a search were set as HR; after a reload all but the search came back with the hint, a
change removed the hint, Clear filters emptied what was kept, and the admin signing in on the
same browser started with clean filters.

## What the outcome reasons created

Migration `20261203000100_outcome_reasons.sql` and `web/` (2026-12-04, branch
`claude/applications-outcome-reasons`). Apply the migration with `npm run db:migrate` before the
`web/` change merges; no function to deploy.

When an application ends without a hire, staff can record why, so the reports can show why
candidates drop out. Admin and HR only.

- **The list**, table `recruiting.outcome_reasons`, in two groups:
  - Our decision: Position filled or closed; Missing a required licence or certification; Not
    enough relevant experience; Schedule or availability does not fit; Location does not fit;
    Did not complete hiring steps; Other (see notes).
  - Applicant's decision: Took another job; Pay; Hours or schedule; Location or commute; No
    longer interested; Could not be reached; Did not come to the interview; Other (see notes).

  There is no page to edit it yet. To add a reason, run in the SQL Editor
  `insert into recruiting.outcome_reasons (side, label, sort_order) values ('applicant', 'New reason', 80);`
  (side is `rexius` or `applicant`). To retire one, set `is_active = false`: applications keep
  it, nobody can pick it again. Reasons describe what happened in hiring, never the person:
  nothing about health, family, age or any other protected detail.
- **Columns** on `application_status`: `outcome_reason_id`, `outcome_reason_set_by`,
  `outcome_reason_set_at`. The trigger `keep_outcome_reason` keeps a reason only while the stage
  is an outcome stage (terminal, not Hired, not Archived: today Not selected and Withdrawn),
  stamps who and when, refuses a retired reason, and clears it when the application moves back
  into the pipeline, to Hired or to Archived. The manager view does not carry it.
- **Drawer**: in Not selected or Withdrawn, a **Reason** box appears under Status. It is
  optional ("Not recorded" until picked); detail goes in a note.
- **List**: an **Outcome reason** filter in the rail ("Ours: …" / "Theirs: …"), shown once any
  application has one, and kept with the other remembered filters. **CSV** adds "Outcome
  reason". A bulk move to Not selected does not ask for a reason; pick it per application.
- **Reports**: no report shows reasons yet. The Reports chat can add one from
  `application_status.outcome_reason_id` and `stage_since` (when the outcome happened).

Checked on the local stack on 2026-12-04: moving an application to Withdrawn showed the Reason
box with both groups, picking "Could not be reached" saved with the name and date and appeared
in the filter, and moving it back to Reviewed cleared it; 398 policy checks pass.

## What the outcome reasons report created

Migration `20261204000300_report_outcome_reasons.sql` and `web/` (2026-12-04, branch
`claude/reports-outcome-reasons`). Apply the migration with `npm run db:migrate` before the `web/` change
merges, because the published Reports page lists the new reports as soon as it is live; no
function to deploy.

Two reports on the Reports page, admin and HR only (the view returns no rows to advertisers,
managers or anyone without a profile), over the reasons staff pick in the drawer
("What the outcome reasons created"):

- **View** `recruiting.report_outcome_reasons`: one row per outcome stage (Not selected,
  Withdrawn), reason, Oregon month, position and location, with a count. `side` is `rexius`,
  `applicant` or `none` (no reason picked). `month` is the month of `stage_since`, when the
  application reached its outcome. `since_reasons` is true when the outcome is on or after
  2026-12-04 (the day reasons could first be picked) or a reason has been picked anyway. Counts
  only; no names, contact details, notes or answers.
- **Outcome reasons**: one line per reason, grouped into our decision, the applicant's decision
  and not recorded, with a subtotal for each side, a column per outcome stage, the total and its
  share of all outcomes shown. Menus above the table narrow it by outcomes (since reasons began,
  the default, or all), month, location and position; the totals and shares follow the choice,
  and so does the CSV. The note under the table gives the share with no reason recorded.
- **Outcome reasons by position**: one line per position with outcomes split into our decision,
  the applicant's decision and not recorded, the share not recorded and the most common reason.
  Same menus without the position one.
- Outcomes from before 2026-12-04 are left out by default: they could not have a reason, so
  counting them would make "Not recorded" measure the date the box appeared rather than whether
  staff use it. Pick **All, including earlier ones** to see them.
- `scripts/test-policies.sql`: eleven checks (counts by side and stage, outcome stages only, the
  `since_reasons` rule and Oregon month, admin and HR see it, advertiser, manager and no profile
  get nothing, no personal columns); the report-view count check is now nine.

## What the honest report figures changed

Migration `20261204000400_report_honest_figures.sql`, `supabase/seed.sql` and `web/`
(2026-12-04, branch `claude/reports-honest-figures`). Apply the migration with
`npm run db:migrate` before the `web/` change merges; no function to deploy.

A pass over the Reports page against the hosted data, fixing figures that said more than the data
could:

- **Time in stage** (view): on the evening of 2026-10-27 the statuses of the applications
  already in hand were brought across from the previous log in one sitting (130 moves in nine
  minutes, 98 of them to Not selected). Those stays measured the wait for the tracker, not
  review, and they were most of the completed stays. A stay that ended on or before 2026-10-27
  (Oregon) is now counted in a new column, **Carried over (Oct 27)**, and left out of the average
  and median.
- **Cost per applicant and per hire** (view): spend is now divided by the applicants and hires
  whose application date (Oregon) falls inside one of that channel's spend periods, shown as
  **Applicants / Hires in spend periods**; the all-time counts stay as their own columns. Before,
  all spend ever entered was divided by every applicant ever recorded, so spend for a month
  before records start, or a month with no spend entered, skewed the figure. The local seed's
  spend period is now the last 30 days so the seeded applications fall inside it.
- **Time to fill**: an opening that opened before records start (2026-10-01) is marked with an
  asterisk and a note: its applicant count is short.
- **Funnel by source**: a share is shown only for a source with at least 10 applications.
- **Seasonality**: the description no longer says spring is the peak; with records from October
  only, it says to compare a month with the same month a year later.
- **Applications by source and stage** and **Funnel by source** say they count applications, not
  people (170 applications from 161 people on 2026-12-04).
- **Spend** and **Offer acceptance** say why they are empty (no spend entered, no offers
  recorded yet) instead of "Nothing to report yet".
- `scripts/test-policies.sql`: five new checks (carried-over stays, averaged stays, cost inside
  and outside the spend periods, cost still hidden from HR).

## What the earlier applications box created

`web/` only (2026-12-04, branch `claude/applications-earlier-in-drawer`); nothing to apply or
deploy.

When the same person has other applications (same email, or same last ten phone digits, among
the loaded applications), the drawer now opens with a box listing them, instead of a plain list
near the bottom. Each line has the date and position (a link that opens it), whether it was
earlier or later, the location, a ★ if it is a good lead, and the stage it ended in. Admin and
HR also see the outcome reason, who it was sent to, a follow-up if one is set, and the latest
note with its date, writer and how many notes there are. Managers and advertisers see date,
position, location, stage and Sent to only, as their view allows.

Checked on the local stack on 2026-12-04: a repeat applicant's drawer showed the earlier
application as Withdrawn, Took another job, with its latest note; the link opened it, and its
own box showed the later application.

## What the report date filters created

Migration `20261204000500_report_date_ranges.sql` and `web/` (2026-12-04, branch
`claude/reports-date-filters`). Apply the migration with `npm run db:migrate` before the `web/`
change merges; no function to deploy.

The Reports page has a **Dates** menu (All dates, Last 30 days, Last 90 days, This month, Last
month, This year, Custom dates) with **From** and **To** boxes. The range is Oregon dates, both
ends included, and stays while the page is open. A line under it says which date the open
report filters on:

| Report | Filters on |
| --- | --- |
| Applications by source and stage, both funnels, Seasonality | the day the application was submitted (new last column `applied_on` on their views) |
| Outcome reasons, by position | the day the application reached Not selected or Withdrawn (new `outcome_on`; the Month menu is gone) |
| Time in stage | stays that began in the range (function `report_time_in_stage_between`) |
| Cost per applicant and per hire | whole spend periods that overlap the range, divided by the applicants inside them; the all-time columns become applicants submitted in the range (`report_cost_by_channel_between`) |
| Offer acceptance | offers made in the range (`report_offer_acceptance_between`) |
| Spend by channel by month | whole months that overlap the range |
| Time to fill | openings open at any time in the range |
| Market history | when the check ran (the change since the last run still compares with the run before it) |

The three functions take `p_from` and `p_to` (null = open), are security definer with the same
checks as their views (`is_staff()`, or `sees_spend()` for cost), and are not callable by
`anon`; the views `report_time_in_stage`, `report_cost_by_channel` and
`report_offer_acceptance` are now the functions with no range, so the rules live in one place.
The count views gain only the date column at the end and are grouped by it as well; the page
adds the rows back up. `scripts/test-policies.sql`: fifteen new checks.

## What "Called, no answer" created

`web/` only (2026-12-04, branch `claude/applications-no-answer`); nothing to apply or deploy.

The drawer's contact log has a **Called, no answer** button beside "+ Log a contact", for admin
and HR. One click logs an outbound call dated now ("Called, no answer.", or "(2nd try)" and so
on when earlier no-answer calls are in the log; the entries carry `template_key = 'no_answer'`)
and sets the application's follow-up to "Call again: no answer on <day>", replacing any
follow-up already set. "then try again" picks the gap: tomorrow, in 2 days (the default), in a
week, or no follow-up (the call is logged and an existing follow-up stays). A day that falls on a
Saturday or Sunday moves to Monday. The notice that follows has **Undo**, which deletes that
log entry and puts the earlier follow-up back (or clears it, if its day has passed). From the
third try the notice mentions that Not selected or Withdrawn with the reason "Could not be
reached" is available; nothing moves the stage on its own.

Checked on the local stack on 2026-12-04 (a Friday): three clicks logged three calls numbered
1st to 3rd, the follow-up became Monday Dec 7 and then Friday Dec 11 for "in a week"; Undo
removed the second call and restored the first follow-up; "no follow-up" logged the call and
left the follow-up alone.

## What the reason with a bulk move created

`web/` only (2026-12-04, branch `claude/applications-bulk-reason`); nothing to apply or deploy.

When the bulk bar's "Move to" is an outcome stage (Not selected, Withdrawn: terminal, not a hire,
not Archived), a **Reason** list appears beside it, the same active reasons as the drawer
grouped by whose decision it was, starting at "Not recorded". With a reason picked:

- selected applications in another stage move and get the reason, in the same update;
- selected applications already in that stage without a reason get it (no stage history line,
  since the stage does not change);
- selected applications already in that stage with a reason keep theirs, so a reason picked one
  at a time is never replaced.

The confirm says how many fall in each group, and the notice afterwards says what was done.
"Not recorded" moves applications as before and leaves reasons alone. Moving to any other stage
hides the list, and the database clears the reason of anything moved out of an outcome stage.

Checked on the local stack on 2026-12-04: four selected (two in Applied, one in Not selected
without a reason, one with "Pay"), moved to Not selected with "Could not be reached": the two
moved with the reason, the third got it, the fourth kept "Pay"; a move to Withdrawn with "Took
another job" set it; a move back to Applied hid the list and cleared the reason.

## What the no-answer count created

`web/` only (2026-12-04, branch `claude/applications-no-answer-count`); nothing to apply or
deploy.

For admin and HR the list now loads each application's contact log dates and kinds
(`contacts(at, template_key)`, which only they can read) and counts the "Called, no answer"
entries since the last other contact: any other entry (a call that got through, an email, a
reply) starts the count again. An application in an open stage with one or more shows "1 try",
"2 tries" beside the name, with the latest date in its tooltip. The filter rail has **No
answer, 2+ tries** with a count, so HR can tick it, select all, and close them with the bulk
bar's reason "Could not be reached". Once an application is closed (Not selected, Withdrawn,
Hired) or archived, the badge and filter leave it alone. The CSV has a "Calls, no answer" column.
The count updates when the drawer's contact log reloads, after either button.

The drawer's "Log a contact" now saves a contact left at the time it filled in as the moment of
saving, to the second, instead of the whole minute, so it sorts after a "Called, no answer"
logged a few seconds earlier. A time someone changed is saved as typed.

Checked on the local stack on 2026-12-04: two no-answer calls showed "2 tries" and the filter
found that application only; a contact logged afterwards cleared another's "1 try"; moving the
first to Not selected removed its badge and the filter count.

## What the interview dates created

Migration `20261205000100_interview_dates.sql` and `web/` (2026-12-04, branch
`claude/applications-interview-date`). Apply the migration with `npm run db:migrate` before the
`web/` change merges; no function to deploy.

An application can carry one interview: a date and time and, optionally, where ("Eugene yard
office", "phone"). Admin and HR only, like the rest of the review; the manager view does not
carry it. In the drawer, under the follow-up, "+ Set an interview" opens a form that starts at
the next weekday, 10 AM; once set, the box shows "Interview Mon, Dec 7, 10:00 AM · Eugene yard
office" (or "Interviewed …" once it has passed) with who set it, Change and Clear. Times are
entered and shown in the computer's own time zone, which is Oregon for Rexius.

- The list marks interviews from today to two weeks ahead beside the name ("Interview Mon
  10:00 AM"; further than a week out, with the date).
- The filter rail has **Interviews this week** (today and the six days after, Oregon calendar)
  with a count, and the sort menu **Interview time**: upcoming first, soonest on top, then past
  interviews, latest first, then the rest.
- The CSV has "Interview" and "Interview where" columns.

The database (trigger `keep_interview_fields`) stamps who set the interview and when, refuses a
new time more than 30 days ago (recording one already held is fine) or more than a year ahead,
keeps an existing time while only the place changes, and blanks the place and stamps when the
time is cleared. Nothing happens on its own: no email or invitation goes to the applicant and
the stage does not change. `scripts/test-policies.sql`: seven new checks.

Checked on the local stack on 2026-12-04 (a Friday): the form started at Monday Dec 7, 10 AM;
saving showed it in the drawer and the list and counted it under Interviews this week; one on
Dec 14 showed with its date but stayed out of this week; one on Dec 1 showed as "Interviewed";
a time two months back was refused by the form; the sort put Dec 7, Dec 14, Dec 1, then the
rest; Clear removed it.

## What bulk tags created

`web/` only (2026-12-04, branch `claude/applications-bulk-tags`); nothing to apply or deploy.

The bulk bar (tick applications in the list; admin and HR) has a **Tag** box beside "Move to",
suggesting the tags already in use, with **Add tag** and **Remove tag** (Enter adds). One tag at a
time goes on, or comes off, every selected application. Tags match without regard to case: "job
fair" and "Job fair" are one tag, and an added tag takes the spelling already in use. Commas are
removed (the drawer's Tags box is comma separated) and a tag is at most 40 characters.
Applications that already have the tag (or, for Remove, do not) are left alone, and the confirm
says how many. Each application is its own update, made after any save still running for it in
the drawer; the notice says how many changed and how many could not be.

Checked on the local stack on 2026-12-04: "job fair," added to three selected applications, one
already tagged "Job fair", added "Job fair" to the other two; "JOB FAIR" removed it from the one
of two selected that had it; the Tags filter counts followed.

## What the Applications review fixes of 2026-12-04 changed

`web/` and `scripts/test-policies.sql` only (2026-12-04, branch `claude/applications-review-fixes`);
nothing to apply or deploy. Fixes from a review of the day's Applications changes (PRs 96 to 110):

- **Unchanged dates out of range save again.** The follow-up and interview forms check dates
  themselves instead of leaving it to the browser, whose lower limit refused an overdue follow-up
  (or an interview over 30 days old) when only "What to do" or "Where" changed. The database
  rules are unchanged.
- **The right contact log after logging a contact.** The log reloads only into the drawer of
  the application it belongs to, so J/K during the reload can no longer show one applicant's
  log, or no-answer count, on another.
- **"Called, no answer" numbers tries like the list.** The "(2nd try)" in the entry, the
  follow-up note and the notice now count only no-answer calls since the last other contact,
  the same count as the "2 tries" badge.
- **A note cannot be added twice.** The draft is taken when Add note is pressed, so a drawer
  redrawn while the note saves (another save finishing) shows an empty box and then the note,
  rather than the same text waiting to be added again.
- **A bulk stage move waits** for a reason or stage save still running in the drawer for any of
  the selected applications, so the single save cannot land afterwards and undo it.
- **The bulk reason list follows the reasons** when they change during the visit, keeping the
  choice where it still exists.

`scripts/test-policies.sql`: the notes check "the time stays" now backdates the note first so it
can fail, and the follow-up and interview checks now also confirm that an unrelated update, or a
spoofed who-and-when with the date unchanged, keeps the stamps (two new checks).

Known and left as is at the time: a contact or note edit that is open in the drawer was lost if
another save for the same application redrew the drawer at that moment. Fixed the same day; see
"What keeping typing across redraws changed".

## What keeping typing across redraws changed

`web/` only (2026-12-04, branch `claude/applications-keep-typing`); nothing to apply or deploy.

Another save for the same application (the follow-up "Called, no answer" sets, a reason, an
interview, a follow-up) redraws the drawer. An open **Log a contact** form now comes back as it
was (kind, direction, when, what happened) and a note being **corrected** comes back with the
text typed so far; the cursor returns to the box if it was there. They are kept in the browser
tab only, per application (contact) or per note (correction), until saved or cancelled, and are
dropped at sign-out. A contact's draft is taken when Log contact is pressed, so a redraw while
it saves cannot offer the same contact again; on an error it is put back. A message template
picked in the contact form is not remembered across a redraw (its text stays in "What
happened"; only the template link on the entry is lost).

Checked on the local stack on 2026-12-04: a half-typed text contact survived a follow-up save
with the cursor still in it and was logged once; a half-finished note correction survived
clearing the follow-up and then saved; Cancel on either left nothing behind when the drawer was
reopened.

## What stage colours per stage created

Migration `20261206000100_stage_colour_keys.sql` and `web/app.js` (2026-12-06). Apply the
migration with `npm run db:migrate` before the `web/` change merges; the page published before
then reads stages with its own column list and ignores the new column.

The tracker used to colour a stage by its place in the list, so adding a stage or reordering
them changed the colour of every stage after it. Each stage now stores which colour it shows:

- `stages.color_key`: one of `new`, `rev`, `sent`, `int`, `offer`, `hired`, `no`, `x`, `arch`.
  It is a key, not a colour value: the colours are the variables `--s-<key>` in
  `web/styles.css`, with light and dark values, and are changed there. Several stages may share
  a key. A check constraint refuses anything else.
- The nine seeded stages (ids 1 to 9) got the key of the colour they already showed, so nothing
  changed on screen.
- A stage added without a key gets `x` (the neutral brown Withdrawn uses). `web/app.js` also
  shows `x` for a key the stylesheet does not have.
- There is no stage editor in the tracker, so an admin sets the key in the SQL Editor:

  ```sql
  update recruiting.stages set color_key = 'int' where name = 'Background check';
  ```

- A tenth colour needs three things in one change: a new `--s-<key>` in `web/styles.css` (light
  and both dark blocks), the key added to `stages_color_key_check`, and to `STAGE_COLOR_KEYS` in
  `web/app.js`.

`scripts/test-policies.sql` has four checks: the seeded keys, the default, a swap of two
stages' `sort_order` leaving their keys alone, and the constraint.

## What reading the scan created

Migration `20261207000100_scan_reads.sql`, the Edge Function `recruiting-scan-read`, the shared
rules in `supabase/functions/_shared/scan-read.mjs` and `web/` (2026-12-07, branch
`claude/scan-read`). Order: apply the migration with `npm run db:migrate`, deploy the function
(step 17), then merge the `web/` change. No new secret: the function reads the same
`ANTHROPIC_API_KEY_RECRUITING` as the summaries.

Paper applications are typed in by admin or HR with the scan attached ("What the manual-entry
change created"). The Add application form now starts with the scan, and under it:

1. a tick box, "I blacked out any Social Security number, driver licence number and date of
   birth on this scan", which the button waits for and which clears when another file is chosen;
2. **Read the scan**. The browser sends the chosen scan to the function (a photo is first
   redrawn at most 2,000 pixels on its long side; the stored scan is still the original file),
   Claude reads it, and within about a minute the boxes fill in: name, email, phone, city and
   state, location, position, how they heard, referred by, start date, language, and the notes.

Staff then check every box against the paper and press Save, exactly as before. A read saves
nothing; what is stored is what staff saved.

- **Marks.** A box a read filled says "From the scan. Check it." until someone changes it. A box
  Claude was unsure of says why ("Check this: the fourth digit could be 1 or 7"), and one it
  could not read at all says "Could not be read". A box the person already typed in is left
  alone and named in the status line. When the form does not say which location, the Location
  box says so.
- **Position.** Claude copies the position as written. The function matches it at the location
  read with `recruiting.match_position` (the import's rule: dropdown label, title, alias); the
  form picks that position when it is open, and otherwise puts the text in "Position as
  written", where the insert trigger links it as for any typed entry.
- **The paper form** (since 2026-12-07, branch `claude/scan-read-form-guide`). The prompt
  carries `FORM_GUIDE` (`supabase/functions/_shared/scan-read.mjs`): where things are on
  Rexius' own five-page Employment Application, by section and label, which question fills
  which box, and which parts are never copied. It says the three logos across the top (Rexius,
  CAS, Western Mobile Storage) are on every copy and do not decide the location, that a box
  with more than one tick is flagged for the person to settle, and that the date beside a
  signature is neither the start date nor a date of birth. The paper form has a **Referral**
  tick box, so the Add application form's "Heard about the job from" list has that option
  too (reports already count a source starting "refer" as the referral channel). The form is
  not final and a Spanish version will follow: the guide tells Claude to go by the pages where
  they differ, and **when the form changes, update `FORM_GUIDE` and `FORM_GUIDE_VERSION`, the
  test beside them and `docs/applicant-summary-rules.md`, then deploy the function.** The
  blank form itself is not in this repository.
- **A number still showing.** Claude is asked which of these it can still read anywhere on the
  pages: a Social Security number, a driver licence number, a date of birth, a bank account
  number. It reports the kind, never the number. The form then shows a warning and refuses to
  save with that scan until another file is chosen or the person presses "It does not; keep this
  scan". Nothing checked this before. Rexius' forms no longer ask for a Social Security number,
  a date of birth or a licence number (CLAUDE.md section 5, recorded 2026-12-07), so on a
  current form this should find nothing; the tick box and the check stay for older forms and
  for what an applicant wrote in unasked.
- **What never comes back.** The answer has no field for a Social Security or licence number, a
  date of birth, a street address or postal code, a signature or pay, and the prompt forbids
  copying them or supervisors' and references' names into the notes. Until 2026-12-07 the
  answers about age, work authorisation, fitness for the duties, contacting a current employer
  and the drug policy were left out too; the form's five yes-or-no boxes now come back as the
  ticked box only ("What paper-form fields created"), and anything else about age,
  citizenship, convictions, health, disability or drug testing is still never copied. The function then removes from the
  notes anything shaped like a Social Security number, a date of birth or a phone number and
  any five or more digits in a row, and drops a "phone" of nine digits. Options outside the
  form's lists are dropped and the start date must be a real date within a year back and two
  years on. `npm run scan-read:test` (28 tests) covers these rules; one test reads
  `web/index.html` so the location and source lists cannot drift from the form.
- **What Claude sees.** This is the one place Claude receives an applicant's name and contact
  details, decided 2026-12-07, and it sees whatever else is visible on the pages; that is what
  the tick box is for. The resume is never sent. Position titles (open and closed) go along to
  help with handwriting. Anthropic's terms are the ones in "Security": deleted within 30 days,
  not used for training.
- **Limits.** PDFs and JPEG, PNG or WebP images; at most 10 files and 20 MB together in one
  read (the function refuses more with a plain message, and the application can still be typed
  in and the scan attached, up to 25 MB a file as before). One try of at most 100 seconds and
  one quick retry, 125 seconds in all, because the gateway gives up at 150.
- **Who and what is logged.** Admin and HR only (the function checks
  `recruiting.current_role()`, so a two-factor session is required). `recruiting.scan_reads`
  holds one row per read: who, when, how many files and bytes, how many boxes were filled and
  how many were unsure, whether a number was still showing, the model, tokens and cost, and the
  error if it failed. No name, no value read, no file name. Admins read it and see what a read
  cost in the form; nobody else does. Function logs carry the same counts and nothing read.
- `SCAN_READ_MODEL` (default `claude-opus-5-5`) and `SCAN_READ_EFFORT` (`low`, `medium`
  (default) or `high`) are optional Edge Function secrets.

`scripts/test-policies.sql`: ten new checks (who reads `scan_reads`, nobody writes it from the
browser, and that it has no column that could hold a name or a value).

Checked on the local stack on 2026-12-07 with the stand-in Claude API (`npm run summary:stub`,
which answers a scan read with "Stub Applicant"): a PDF and a 3000 x 4000 photo were sent as one
document and one 1500 x 2000 JPEG; the boxes filled and were marked; a name typed first was
left alone; a corrected phone lost its mark and survived a second read; the planted numbers in
the stub's notes came back as "[number removed]"; `STUB_READ=sensitive` showed the warning and
blocked Save until it was dismissed; `unreadable` and `partial` showed their messages;
`STUB_MODE=ratelimit`, `refusal` and `badjson` came back as plain errors with a usage row each; a
19 MB PDF was read and a 21 MB one refused; a manager got 403 and HR got no cost; saving stored
the original files under `manual/<id>/`. **Not checked: real handwriting.** That needs the first
hosted read of a real form (step 17).


## What paper-form fields created

Migration `20261208000100_manual_answer_fields.sql`, the Edge Functions `recruiting-scan-read`
and `recruiting-applicant-summary`, the shared list `supabase/functions/_shared/manual-answers.mjs`
and `web/` (2026-12-07, branch `claude/paper-form-fields`). Order: apply the migration with
`npm run db:migrate`, deploy both functions, then merge the `web/` change.

The first real scan read (2026-12-07) put most of the form into "Notes from the paper form":
worked here before, preferred contact, forklift, education, each employer. The paper form asks
the same questions as the online one, so those answers now have boxes of their own and show
where an online application shows them.

- **What is stored.** A paper application's `answers` now hold, besides `manual_notes`: 
  `worked_before`, `worked_before_details`, `applied_before`, `applied_before_details`,
  `contact_method`, `forklift`, `herbicide_licence`, `certifications`, `licence_class`,
  `education`, `student`, `relevant_skills`, `other_qualifications`, and for up to three
  employers `employer_<n>_name`, `_location`, `_title`, `_start`, `_end`, `_reason` and
  `_responsibilities`. These are the key names a Jotform form's `field_map` uses, and a paper
  application's field map points each key at itself (`MANUAL_FIELD_MAP` in the shared module,
  `recruiting.manual_field_map()` in the database, `MANUAL_FIELD_MAP` in `web/app.js`).
  Nothing new is kept: every one is an answer the import already keeps from the online forms.
  No contact detail is among them (the alternate phone is not stored for a paper application),
  so the six-month purge needs no change. No column or table changed.
- **The Add application form** has a section "The rest of the form" with a box for each: lists
  for the yes or no questions, contact method, education and the student boxes (the same
  options as the online form), text for the rest, and three folded employer blocks. Staff
  typing a form in by hand fill what the paper says and leave the rest. The licence box takes
  the class or type: the form refuses to save while it holds five digits in a row, the import's
  rule for the same box. "Anything else on the form" is the old notes box, for whatever has no
  box of its own.
- **Read the scan** fills those boxes too. Claude's answer has one field for each, the lists
  held to their options; every written answer gets the same number scrub as the notes; a
  number in the licence class box empties the box, marks it, and is reported as a licence
  number still showing, which blocks Save until the scan is replaced or dismissed. An
  employer block that gets a value, or a mark, opens itself.
- **Where they show.** The drawer's Contact and Application sections, Employment history and
  the application PDF read a paper application through its field map, so "Education",
  "Worked here before", "Forklift", "Driver licence class", "Skills" and the jobs appear as for
  an online application, and "Full application" lists every answer under the form's question.
  "Notes from the paper form" still shows `manual_notes`.
- **Managers and advertisers** read `applications_for_managers`, which now fills `education`,
  `relevant_skills`, `worked_at_rexius_before`, `applied_before`, `licence_class` and
  `employment_history` for a paper application (they were always empty before) and still
  shows `manual_notes`. The view's columns are unchanged. Forklift, herbicide licence, the
  student boxes, contact preference and certifications are staff-only for a paper application
  now, as they always were for an online one; before, a manager read them inside the notes.
- **Applicant summaries** read a paper application's answers through the same allowlist as an
  online one, so Claude gets "Highest education: GED" as a stated fact, not a line in a note.
  Contact preference is still never sent.
- **Earlier paper applications** keep their notes as they are; nothing converts them.
- **The five yes-or-no answers** (added the same day, branch `claude/paper-form-yes-no`; no
  migration, only `recruiting-scan-read` redeployed). An online application keeps the answers
  to "Are you at least 18 years of age?", the identification and right-to-work question, "may
  we contact your current employer" (Yes, No, Unemployed/NA), the job-duties question and the
  drug-free workplace question in its raw answers, where HR and admins read them under "Full
  application" and in the PDF's "Other answers". A paper application now keeps the same five
  (`over_18`, `right_to_work`, `contact_current_employer`, `can_fulfil_duties`,
  `drug_free_workplace`; `MANUAL_STAFF_KEYS` in the shared module) and shows them in the same
  two places. They are lists, never free text; the read returns the ticked box only and the
  function drops anything else, so an age, a status or an explanation written beside a box is
  never kept. They are in no field map (`recruiting.manual_field_map()` is unchanged), so
  `applications_for_managers` has no way to show them and the summary function, which reads a
  paper application through that map, never sends them to Claude; tests hold both. This
  replaced the read's earlier rule of never copying those five answers.
- **Keeping the lists in step.** `npm run scan-read:test` compares the shared module with the
  form's lists in `web/index.html`, the boxes and limits in `web/app.js`, and
  `recruiting.manual_field_map()` in the migration. A question added to the paper form gets a
  key in the module, a box in the form, a line in `FORM_GUIDE`, and, if managers should see
  it, a column in the view.

`scripts/test-policies.sql`: six new checks (the view reads a paper application's answers and
employers, a Jotform row still reads through its own form, no staff-only answer has a column
in the view, and nothing in a manager's row carries the five yes-or-no answers).

Checked on the local stack on 2026-12-07 with the stand-in Claude API (`npm run summary:stub`,
whose scan read now answers with the paper form's own fields): one read filled 31 boxes and
marked two as unsure, one of them inside the second employer block, which opened itself while
the empty third stayed folded; a name and an education typed first were left alone; a number
typed into the licence box stopped Save with a plain message; `STUB_READ=licence` (a number in
the licence class box) came back with the box empty and marked, the licence-number warning
shown and Save blocked; the saved application showed Prefers, Education, Worked here before,
Applied before with its detail, Forklift, Herbicide licence, Driver licence class, Skills,
Licences and certifications and two jobs in the drawer, 22 answers under "Full application",
and the rest under "Notes from the paper form"; a summary of it sent Claude the same labelled
facts as for an online application, with no name, email, phone or contact preference. All 454
policy checks pass. **Not checked: the real Claude API with the longer answer shape, and real
handwriting in the new boxes.** The answer has 51 fields now (17 before), all required, which
is inside the documented limits for structured answers, but only a read on the hosted project
shows that it is accepted and how well the employer blocks are read. The manager's drawer for
a paper application was checked through the view in the policy checks, not in the browser.

After the deploy the same day, the first read on the hosted project was accepted with the
51-field answer: 25 boxes filled, one marked unsure, about eight cents.

The five yes-or-no answers were checked on the local stack the same way: a read filled all
five and marked them; the saved application listed them under "Full application" (27 answers)
and in the PDF's "Other answers", and not in the drawer's Application section; a summary of it
sent Claude none of the five and no contact detail; 455 policy checks pass, one of them that
nothing in a manager's row carries those answers. **Not checked: the real Claude API with the
56-field answer, and how well ticked boxes are read from a real scan.**

## What deleting from Jotform created

Migrations `20261209000100_jotform_removal.sql` and `20261209000200_jotform_removal_is_permanent.sql`
(comments only), the Edge Function `recruiting-jotform-delete`,
the shared module `supabase/functions/_shared/jotform-delete.mjs` with its tests
(`npm run jotform-delete:test`, 16 tests), and a delete window in `web/`. Asked for on
2026-12-09: a way to clean up tests, duplicates and spam, from the tracker and, separately, from
Jotform too.

- **What was there already.** Since 2026-12-04 admins and HR can delete one application from the
  **Delete** fold at the foot of the drawer ("HR may delete applications", above). The
  submission stayed in Jotform and was never imported again. That is unchanged and is still what
  happens unless the new box is ticked.
- **The delete window.** The drawer's button and a new **Delete…** button, on the bar that
  appears when applications are ticked in the list, open the same window. It lists what is about
  to go (name, position, location, date, stage), says what goes with each one, and asks once. Up
  to 50 applications at a time. It is for spam, tests and duplicates; the window says a real
  applicant who was not picked goes to a stage instead, so the reports stay right.
- **Also delete from Jotform.** When any of the listed applications came through Jotform, an
  admin's window has a tick box, off every time the window opens. Ticked, the page sends those
  applications to `recruiting-jotform-delete` (10 per request, at most 25), which for each one:
  1. looks at the submission in Jotform (`GET /submission/{id}`). It must belong to the form the
     tracker has it under, or it is left alone;
  2. deletes it (`DELETE /submission/{id}`). **This is permanent.** A delete through Jotform's
     API does not go to Jotform's Trash and cannot be restored ("A Jotform delete is permanent",
     below). One that someone already put in the Trash by hand, or that is no longer in Jotform,
     counts as gone and is not deleted again;
  3. deletes the application from the tracker with the caller's own session, so row-level
     security decides and the before-delete trigger records who did it and queues the files for
     the daily purge; then stamps the deletion's row in `deleted_applications`
     (`jotform_removed_at`, `jotform_removed_by`, `jotform_removal`: `deleted`,
     `already_trashed` or `not_found`).

  Jotform comes first. When Jotform refuses, nothing is deleted anywhere, the window stays open
  on what is left and says why, and the box can be unticked to delete from the tracker only.
  Paper applications in the same selection only leave the tracker.
- **Who.** Deleting from the tracker: admin and HR, as before. Deleting from Jotform too:
  **admins only** (decided 2026-12-09, the day it went live, once the delete proved permanent;
  for its first hours HR could as well). HR do not see the box; their window says the
  submission stays in Jotform and that only an admin can also delete it there. The function
  checks the role itself (two-factor session, `recruiting.current_role()`) and answers 403 to
  anyone but an admin.
- **The one write to Jotform.** This function is the only code in the project that changes
  anything in Jotform, and all it can do is delete a submission whose application staff are
  deleting. It reads and returns ids and outcomes, never an applicant's answers, and logs only
  counts. Two tests read the source for these rules.
- **The Jotform key.** The other functions only read from Jotform, and a key with read access
  cannot delete: Jotform answers 401, nothing is deleted, and the window says "the key the
  tracker holds can read but not delete". The function uses the secret `JOTFORM_API_KEY_FULL`
  when it is set and `JOTFORM_API_KEY` otherwise. So either the existing key already has full
  access and nothing needs doing, or a second, full-access key is stored for this function
  alone (step 18). On the hosted project it is the second: `JOTFORM_API_KEY` is read-only and
  stays that way, and `JOTFORM_API_KEY_FULL` has held a full-access key since 2026-12-09.
- **How Jotform refuses.** Seen on the real API on 2026-12-09: every refused call answers
  HTTP 401 "You're not authorized to use (/...)", whether the key is made up, belongs to
  another account, or is a real key without the permission, so Jotform's words cannot tell a
  mistyped key from a read-only one. Where it happens can: a read-only key is let through the
  look-up and refused on the delete ("can read but not delete"); a value Jotform does not
  accept at all is refused on the look-up ("Jotform rejected the tracker's key"). A submission
  id that does not exist answers 404 even to a made-up key.
- **Retention.** A deleted application's contact details go with the row, and its files with
  the next daily purge, as before. Deleting from Jotform as well removes the last copy at once,
  which is the point for spam. Section 5 of `CLAUDE.md` still says Jotform keeps the original
  of everything else.
- **A Jotform delete is permanent.** This section, the window and `CLAUDE.md` first said the
  submission goes to Jotform's Trash for up to 30 days. That was wrong, and was corrected the
  same day (2026-12-09). The 30 days is what Jotform's help pages say about a delete made by
  hand in Inbox or Tables. A delete through the API skips the Trash:
  - after the first three real deletes the API answered 404 "not found" for each id, and
    listing every application form, and `/user/submissions`, with status `DELETED` returned
    nothing;
  - Jotform support, in its forum: "Deleting a submission via API will permanently delete the
    entry" (jotform.com/answers/2974604, 2021), and moving a submission to the Trash through
    the API is not possible;
  - the API reference says only "Delete a single submission."

  A submission trashed by hand does show through the API with status `DELETED` while it is in
  the Trash, which is what the importer has always skipped and what the function's
  `already_trashed` means. So the window now says "deleted from Jotform for good: it does not
  go to Jotform's Trash and cannot be restored", the line turns into a warning while the box is
  ticked, and a test holds that wording. Migration `20261209000200` corrects the column
  comments (comments only). Not known: whether Jotform support could recover a submission
  deleted this way. Assume not.

Checked on the local stack on 2026-12-09 with the stand-in for Jotform
(`scripts/webhook-test/stub-jotform.mjs`, which now accepts a delete): four ticked applications
with the box ticked left three deleted (one deleted in the stand-in first, one the stand-in no
longer had, one from paper) and one kept because the stand-in had it under another form, with
the reason shown; the deletion log carried `deleted`, `not_found` and no stamp for the paper
one, each with who did it. With the stand-in refusing deletes (`STUB_READONLY=1`) nothing was
deleted and the window said the key can only read. One application deleted from the drawer with
the box ticked, and two from the list with it unticked (the stand-in was not asked). The
function answered 401 without a session, 403 for a manager and for a login with no profile, and
400 for a bad request. 459 policy checks pass, four of them new: nobody stamps the log from the
browser, the function's stamp, the three known outcomes, and never on a paper application.

On the hosted project, 2026-12-09: with the read-only key the window said the key can read but
not delete, and nothing was deleted. With `JOTFORM_API_KEY_FULL` added but pasted incompletely
it said Jotform rejected the tracker's key, and again nothing was deleted. With the key pasted
again, three applications were deleted with the box ticked: gone from the tracker, each row in
`deleted_applications` stamped `deleted` with the time and the same person as `deleted_by`, the
three submission ids in `purged_submissions`, and gone from Jotform for good (above).

## What the employee numbers created

The first step of moving sign-in into the Rexius company app (2026-12-10, branch
`claude/employee-number`, migration `20261210000100_profile_employee_id.sql`). People will sign
in to the company app with their employee number, and the tracker will find their role by it.
How the tracker checks the company app's token is not decided yet, so nothing about sign-in,
`current_role()` or two-factor changes here.

- **`profiles.employee_id`.** Text, digits only (1 to 12, a check constraint), unique where set
  (a partial unique index), empty until an admin enters it. Admins set and change it; every
  other user reads their own row only and has no update policy, so cannot change it. It is not
  in the view `profile_names`, which every role reads.
- **Users page.** An **Employee no.** column: click the number (or **Add**) to set, change or
  clear it. **Add user** has an optional Employee number field. Spaces are dropped; anything but
  digits is refused, and a number another tracker user already has is refused with their name.
  Both go through `recruiting-users` (`invite` and `update` accept `employee_id`; `list` returns
  it).
- **Shared project.** The column lives in schema `recruiting` only. `auth.users` is shared with
  the Apparel app, which may keep employee numbers in its own profiles; nothing here touches
  auth or the apparel schema.
- **Tests.** `scripts/test-policies.sql` checks that an admin sets, changes and clears numbers,
  that numbers are unique and digits only, that HR reads but cannot change its own, that a
  manager reads and sets none, and that `profile_names` has no such column. Invented numbers
  only.

To turn it on, in this order (the page reads the new column through the function):

```sh
npm run db:migrate
npx supabase functions deploy recruiting-users --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

Then merge the pull request (that publishes `web/`).

## What removing two-factor did

Two-factor sign-in removed from the tracker (decided by Andy on 2026-12-09, branch
`claude/drop-two-factor`, migration `20261211000100_remove_two_factor.sql`). Sign-in now comes
through the Rexius company app, whose tokens never carry `aal2`, and two-factor was designed
before that layer existed. **After this change, a direct email-and-password sign-in alone opens
the tracker** for anyone who has a profile; there is no authenticator code at any point.

- **`recruiting.current_role()`** no longer looks at the JWT's `aal` claim or at
  `profiles.mfa_required`. It still returns null for a login with no profile and for a profile
  that holds an admin's temporary password (`must_change_password`), which opens nothing until
  the person chooses their own password. The own-row policy on `profiles` is renamed from
  "... before MFA" to "profiles: users can read their own row".
- **`profiles.mfa_required`** was left in place, unused, until the new page was live (the old
  page read it at sign-in), then dropped by migration `20261211000200_drop_mfa_required.sql`
  (branch `claude/drop-mfa-required`).
- **Authenticators already set up are not deleted.** `auth.users` and `auth.mfa_factors` are
  shared with the Apparel app, so the tracker stops asking for them and leaves them alone. One
  side effect: Supabase Auth itself asks for the code before it changes the password of a login
  that has an authenticator, so such a person cannot choose a new password through a sign-in or
  reset link. The page says so and points them to an admin's **Temporary password**, which is
  set through `recruiting-users` and is not affected.
- **`web/`:** the "Set up two-factor" and "Enter your code" screens are gone, and so is the
  **Security** page (`web/security.js`), which held nothing but authenticator management. The
  Rexius company-app sign-in (`rxCheckProfile` in `web/app.js`) no longer refuses a token that
  is not `aal2`. The Users page loses its **Two-factor** column, its **Reset authenticator**
  button and the "Require an authenticator app" box in **Add user**.
- **`recruiting-users`:** the `reset_mfa` action is gone, `invite` and `update` ignore an
  `mfa_required` field instead of storing it (so the old page keeps working until the merge),
  and `list` no longer counts authenticators. The other functions changed only in comments and
  in the wording of two refusals (`recruiting-form-dropdowns`, `recruiting-careers-sync`); they
  check the role through `current_role()` as before, so they pick the change up from the
  database without a redeploy.
- **Tests:** `scripts/test-policies.sql` now checks that an `aal1` session (password only) and a
  JWT with no `aal` claim have their role, that `mfa_required` is gone, and that a
  temporary password still opens nothing at either level. The checks that used a password-only
  session as a stand-in for "no access" use a login with no profile instead.

What this leaves to watch: with no second factor, password strength and the shared GitHub
Pages address matter more. Anyone with a profile who signs in here directly is protected by
their password alone, and the session saved in the browser is readable by scripts on the other
sites that share `rexiusfleet.github.io` ("What the review fixes created" has the steps for a
domain of the tracker's own).

To turn it on, in this order:

```sh
npm run db:migrate
npx supabase functions deploy recruiting-users --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
npx supabase functions deploy recruiting-form-dropdowns --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
npx supabase functions deploy recruiting-careers-sync --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

Then merge the pull request (that publishes `web/`). Once the new page is live, apply the
follow-up migration `20261211000200` with `npm run db:migrate`; it drops `profiles.mfa_required`
and needs no deploy.

## What the Rexius sign-in created

Sign-in through the Rexius company app, done on the server (2026-12-10, branch
`claude/rexius-signin`, Edge Function `recruiting-rexius-signin`, no migration). It replaces the
browser flow added to `web/app.js` in commits `bb7d9b7` and `c2dd568`, in which the page fetched
the Rexius token itself: that token is always for one shared login, `recruitingAuth@rexius.com`
(an HR profile), and the employee number came back beside it, unsigned, so the database saw only
the shared login and everyone who came in that way was HR.

How it works now:

1. The Rexius app opens the tracker with `?code=<one-time code>`. The page takes the code out of
   the address at once and posts it to `recruiting-rexius-signin`.
2. The function posts the code server to server to `https://app.rexius.com/API/authAPI.php`
   (header `X-Auth-Code`, as the browser did), checks `success == 1`, parses `employee` (JSON in
   a string) and requires `EmpID` to be digits.
3. It looks up `recruiting.profiles` by `employee_id` and reads that profile's login. Refused:
   no row, no tracker role, a profile still holding an admin's temporary password (it opens
   nothing until the password is changed; the person signs in with it once below), a login
   with no email, and a login whose `app_metadata.rexius_emp_id` is set to another number.
4. It makes a magic link for that profile's own login (`generateLink` type `magiclink`: no
   email is sent) and returns only the hashed token. The page redeems it with
   `verifyOtp({token_hash, type: "magiclink"})`, which gives a normal session, so row-level
   security sees the person's own login and role. Whoever was signed in on that browser before
   is signed out first, and a failed Rexius sign-in never falls back to them.

Rules (the same in the Apparel app, which builds the same function in its own repo):

- **One refusal for every failure.** No profile, no role, a bad employee number, a temporary
  password, no email, a mismatched `rexius_emp_id`, a refused or failed Rexius reply, a bad
  code, an error in the function: all answer 403 "You don't have access to Rexius Recruiter.",
  so nobody can probe which employee numbers exist. The function log names the reason
  (`no_profile`, `refused`, ...), never the code, the token or the number.
- **Browsers may call it only from the site.** CORS allows `https://rexiusfleet.github.io` and
  `http://localhost` / `127.0.0.1` on any port; the other tracker functions still allow any
  origin. (The local stack's gateway answers `*` whatever the function says, so this shows
  only on the hosted project.) No new secrets.
- **Session length.** A normal Supabase session, kept until sign-out; there is no re-check with
  the Rexius app (Kevin's 40-minute refresh is gone). Removing someone's role or profile ends
  their access at once through `current_role()`. Agreed with the Apparel app.
- **Anyone not added is refused.** Nothing creates a login or a profile. An admin adds a person
  on the Users page and enters their employee number there.
- **One login per employee across both apps.** `auth.users` is shared with the Apparel app, so
  a person who is in both should have one login, which each app's own profile points to by
  employee number.
- **Admins keep password sign-in** (approved by Andy, 2026-12-10). Password sign-in stays on the
  page for everyone for now.
- **Nothing from the Rexius reply is kept.** The token, the refresh code and the projectKey are
  dropped as soon as the reply is read; the name is never read; the code is never logged. The
  function logs outcomes only (`signed in (hr)`, `no_access`, `refused`, ...).
- The page no longer calls `app.rexius.com` (removed from `connect-src`) and no longer keeps a
  Rexius refresh code in `localStorage` (an old one is deleted on load).
- **The shared login is left alone.** `recruitingAuth@rexius.com` and its HR profile "Recruiting
  Auth" stay until Andy decides, once this flow is shown to work; nothing new uses them.

Not known yet: whether `authAPI.php` answers a call from a server (no browser `Origin`). It could
not be checked without a real code. If it refuses, the function answers the one refusal
above, its log says `refused`, and the person can still sign in with a password.

Tests: `npm run rexius-signin:test` (a stand-in for the Rexius API, invented codes and numbers;
also checks that the page no longer calls the Rexius app). Checked on the local stack with the
function served against a local stub: a known employee number signs in as that person, an
unknown one is refused without reopening the earlier session, password sign-in and sign-out
work.

To turn it on, in this order:

```sh
npx supabase functions deploy recruiting-rexius-signin --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

Then merge the pull request (that publishes `web/`), give each person's profile their employee
number on the Users page, and open the tracker from the Rexius app. Tell the Rexius app's
developer that the tracker now exchanges the code on its server.

## What the employee-number stamps created

Matching the Apparel app (2026-12-12, branch `claude/rexius-stamp`, migration
`20261212000100_rexius_emp_stamp.sql`). The Rexius sign-in now needs two things to agree: the
profile's `employee_id` and a stamp on the login itself, `app_metadata.rexius_emp_id`.

- **The stamp is written only by `recruiting-users`** when an admin sets or changes an employee
  number on the Users page. The Rexius sign-in refuses a login with no stamp, or with a stamp
  that differs from the Rexius EmpID, with the same single refusal as every other failure. So a
  number typed straight into `recruiting.profiles` never lets anyone in. The Apparel app writes
  the same key on the same shared logins.
- **One login per employee across both apps.** Adding someone with a number looks for (a) the
  login carrying that number, else (b) the login with that email if it carries no stamp (it is
  then stamped), else (c) makes a new login, email confirmed, already stamped. Refused: two
  logins carry the number; (a) and (b) are different logins; (a) exists with another email and
  (b) finds nothing; (b) carries another number. A stamp never moves between logins. A login the
  tracker did not make keeps everything but the stamp, and its existing stamp is never changed.
  Clearing a number leaves the stamp.
- **Add user: "No password".** A new delivery choice for someone who signs in only through the
  Rexius app (needs the employee number). Supabase gives such a login a random password nobody
  knows.
- **Check tag.** The Users page shows **Check** beside a number whose login does not carry the
  same stamp; clicking the number and saving it again writes the stamp.
- **`recruiting.auth_user_ids_by_employee(text)`** returns the logins carrying a stamp. Service
  role only (the Apparel equivalent is `apparel.auth_user_ids_by_employee`).
- **Backfill.** The migration stamps the logins of profiles that already have a number and no
  stamp, unless another login carries that number. On the hosted project that is Andy's login,
  the only profile with a number, so the stricter sign-in does not lock him out.
- **Sign-in also** takes the verify type from `generateLink`'s `verification_type` (falling back
  to `magiclink`), and may log the employee number (not secret), never the code or the token.

Order, so nobody is locked out: apply the migration and check the stamp on Andy's login, deploy
`recruiting-users`, then `recruiting-rexius-signin`, then merge (the page change only adds the
Check tag, the No password choice and the verify type).

```sh
npm run db:migrate
npx supabase functions deploy recruiting-users --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
npx supabase functions deploy recruiting-rexius-signin --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
```

## Manual steps in Supabase (do these in order)

You need: a terminal with Node 22 or newer (the Supabase CLI runs through `npx`; the
migration runner needs one `npm install`), and access to the `AM Projects` project in the Supabase dashboard; steps 1, 5 and 6
need the Administrator or Owner role in the Supabase organization, as does setting the Edge Function secrets in step 14; the rest work as a Developer. Run every command from
the root of this repo.

Never paste a key, password, or token into chat, a file in this repo, or a commit. Everything
secret is set either in the dashboard or as an environment variable in your own shell. The
`.gitignore` keeps `.env` files and the CLI's link state out of git.

### 1. Confirm the project is on a paid plan

Dashboard → your organization → **Billing**. The plan must be Pro (or higher). Free projects
pause after 7 idle days, which would silently drop the Jotform webhook once Phase 5 is live.

### 2. Collect the project's public details

- **Project ref**: Dashboard → **Project Settings** → **General** → "Project ID". It is 20
  lowercase letters. The project URL is `https://<ref>.supabase.co`.
- **Public key for the frontend**: **Project Settings** → **API Keys**. Use the **publishable
  key** (`sb_publishable_…`). If the page shows only the Legacy tab, the `anon` key does the same
  job. Either is safe to ship in the browser; RLS does the protecting. Do not copy the
  `service_role` or `sb_secret_` key anywhere.
- **Postgres version**: Dashboard → **SQL Editor** → run `show server_version;`. If the major
  version is not 17, change `major_version` under `[db]` in `supabase/config.toml` to match (the
  local Docker stack must match the hosted database; the migration itself runs on 15, 16, or 17).

### 3. Link the CLI to the project

```sh
npx supabase login
```

This opens a browser to approve the CLI. If a browser is not available, create a personal
access token at Dashboard → account menu → **Access Tokens**, then run
`npx supabase login --token <token>` (the token stays in your home directory, not in the repo).
Alternatively export it as `SUPABASE_ACCESS_TOKEN` in your shell for the session.

```sh
npx supabase link --project-ref <ref>
```

The CLI asks for the database password. That is the password you chose when creating the
project. If you do not have it: **Project Settings** → **Database** → **Reset database
password**. To avoid the prompt in future runs, export it as `SUPABASE_DB_PASSWORD` for the
session. The link state is written to `supabase/.temp/`, which is gitignored.

The link command may print a warning that the local config differs from the remote project
(auth and API settings). That is expected until steps 5 and 6 are done. Linking is for Edge
Functions and secrets in later phases; migrations do not go through it (next step).

### 4. Apply the migration

Migrations are applied by this repo's own runner, not by `npx supabase db push`. The reason is
in "Two repos, one project" below; the short version is that `db push` would make the
inventory app's CLI stop working on the shared project.

Get the connection string: Dashboard → **Connect** (button in the top bar) → the **Direct /
Connection string** tile → under **Connection Method** pick **Session pooler** (not Direct, which
is IPv6-only, and not Transaction pooler, which is port 6543) → copy the URI and replace
`[YOUR-PASSWORD]` with the database password from step 3. The host looks like
`aws-1-us-west-2.pooler.supabase.com`; the number and region are the project's own. Put it in a file named `.env` at the root of this repo (copy
`.env.example`), which git ignores:

```
SUPABASE_DB_URL=postgresql://postgres.<ref>:<password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres
```

Then:

```sh
npm install
npm run db:status
npm run db:migrate
npm run db:status
```

The first status lists every migration in `supabase/migrations/` as pending; migrate applies
each inside its own transaction and records it in `recruiting.schema_migrations`; the second
status shows them as applied. In the dashboard, **Table Editor** → schema selector (top left,
says `public`) → pick `recruiting` → you should see the tables. (In a narrow window the table
list is hidden; widen it or use **SQL Editor** → `select * from recruiting.schema_migrations;`.)

**If you cannot get the database password** (resetting it needs the Administrator or Owner role
in the Supabase organization; Developers can only read settings), the same SQL can go through
the dashboard, which connects with your dashboard login instead:

```sh
npm run db:print
```

prints each migration wrapped in `begin; … commit;` with the matching
`recruiting.schema_migrations` row, ready to paste into **SQL Editor** one file at a time, oldest
first, skipping any the history table already lists. The runner recognises them as applied
afterwards, so switching back to `npm run db:migrate` later is seamless.

If the runner reports a certificate error ("self-signed certificate in certificate chain"):
**Project Settings** → **Database** → **SSL Configuration** → download the certificate, and add
`SUPABASE_DB_SSL_CA=/path/to/prod-ca-2021.crt` to `.env`.

### 5. Expose the `recruiting` schema in the Data API

Dashboard → **Project Settings** → **Data API** → **Exposed schemas** → add `recruiting` → Save.
Leave `public` and `apparel` in the list: the inventory app uses `apparel` (it moved out of
`public` on 2026-10-27), and taking a schema off the list is a project-wide change.

Check from a terminal (replace the two placeholders):

```sh
curl -s "https://<ref>.supabase.co/rest/v1/profiles?select=user_id" \
  -H "apikey: <publishable key>" \
  -H "Authorization: Bearer <publishable key>" \
  -H "Accept-Profile: recruiting"
```

Expected result: an error whose message says `permission denied for schema recruiting`. That is
correct: the request ran as `anon`, which has no access by design. If instead the message says
the schema must be one of `public, graphql_public`, the schema is not exposed yet; wait a minute
after saving and retry.

### 6. Auth settings

Dashboard → **Authentication** → **URL Configuration**:

- **Site URL**: `https://rexiusfleet.github.io/rexius-recruiting/` once the site is published
  (step 13); `http://localhost:3000` until then. Invite and reset emails sent from the dashboard
  link to the Site URL, so it has to be the page people should land on. This setting is shared
  with the inventory app, whose code only uses password sign-in; the one effect is that a
  password-recovery email sent from the dashboard for one of its users would open the recruiter
  page, where the person can still set their password.
- **Redirect URLs**: add `https://rexiusfleet.github.io/rexius-recruiting/**`,
  `http://localhost:3000/**` and `http://127.0.0.1:3000/**`. The page's "Forgot your password?"
  link names the page's own address as the return address, and Supabase only honours addresses
  on this list.

Dashboard → **Authentication** → **Sign In / Providers**:

- **Email** provider: enabled (it is by default). Keep "Confirm email" on.
- **Allow new users to sign up**: turn **off**. Users are invited by an admin; nobody should be
  able to create an account from the login page. (Admin-created users and invites still work
  with this off.)

Dashboard → **Authentication** → **Multi-Factor**:

- **TOTP** (authenticator app): the tracker no longer uses it (two-factor removed 2026-12-09,
  "What removing two-factor did"). Leave the setting as it is: the project is shared with the
  Apparel app, and logins that set up an authenticator earlier keep it.

Do these in the dashboard, not with `npx supabase config push`. Auth URLs and exposed schemas
are project-wide settings shared with the inventory app, and a config push from either repo
would replace them with that repo's `config.toml`. `npx supabase config diff` is safe to run to
compare, and `config.toml` still drives the local Docker stack.

### 7. Create your own admin user

Dashboard → **Authentication** → **Users** → **Add user** → **Create new user**. Enter your
Rexius email and a password (10 characters or more) and tick **Auto Confirm User**.

Then give that user the admin role, either from the repo root (uses the `.env` connection):

```sh
npm run db:make-admin -- you@rexius.com "Your Name"
```

or, without the connection string, open `scripts/make-admin.sql`, change the email and name on
its first `select` line, and run it in **SQL Editor**. Either way the result is one row in
`recruiting.profiles` with role `admin`. Re-running for the same email updates the row rather
than adding a second. HR and managers are invited in step 13; `scripts/make-profile.sql` is the
same statement with the role as a third value.

### 8. Where secrets go

| Secret | Needed from | Where to set it |
| --- | --- | --- |
| Database password | Step 3 | Prompted by `supabase link`, or `SUPABASE_DB_PASSWORD` in your shell |
| `SUPABASE_DB_URL` (connection string, contains the password) | Step 4 and every later migration | `.env` at the repo root, gitignored |
| CLI access token | Step 3 | `supabase login`, or `SUPABASE_ACCESS_TOKEN` in your shell |
| `JOTFORM_API_KEY` | Phase 4 (backfill) and 5 (webhook) | For the backfill: `.env` at the repo root (step 10). For the webhook: an Edge Function secret (step 14): Dashboard → **Edge Functions** → **Secrets**, or `npx supabase secrets set --env-file supabase/functions/.env` with the key in that gitignored file (an org Administrator; a Developer can view secrets but not create them) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Phase 4 (backfill) | `.env` at the repo root. The service-role key is in **Project Settings** → **API Keys**; it bypasses RLS and never goes near the frontend |
| `JOTFORM_API_KEY_FULL` | Deleting from Jotform (step 18), optional | An Edge Function secret, set like the webhook's `JOTFORM_API_KEY`. A Jotform key with full access, used only by `recruiting-jotform-delete`; without it that function uses `JOTFORM_API_KEY`, which then needs full access itself |
| `JOTFORM_WEBHOOK_SECRET` | Phase 5 | Same as the webhook's `JOTFORM_API_KEY`. Any long random string you make up (`openssl rand -hex 32`); it goes on the webhook URL in Jotform and nowhere else |
| `ANTHROPIC_API_KEY_RECRUITING` | Phase 9 | Same as the webhook's `JOTFORM_API_KEY` (set 2026-10-30). Created in the Claude Console (platform.claude.com) inside the `recruiting` workspace, which carries its own monthly spend cap; linked to a service account, not a person. The suffix says which app on the shared project owns it |
| `MARKET_CHECK_SECRET` | Phase 9a (step 15) | Same as `JOTFORM_WEBHOOK_SECRET`: any long random string you make up. It is also stored in Supabase Vault as `recruiting_market_check_secret` (with the function URL as `recruiting_market_check_url`) so the daily job can send it; nowhere else |

`supabase/.env` and every `.env*` file are gitignored. Jotform's API key comes from Jotform →
account settings → API (a read-only key is enough for the backfill).

### 9. Local development (optional)

The frontend is static. Serve `web/` from the repo root:

```sh
npx serve web        # http://localhost:3000, which is why that URL is registered in step 6
```

(or `python3 -m http.server 3000 --directory web`). `web/config.js` is committed with the local
Docker stack's URL and publishable key, so out of the box the page talks to the local stack below;
to work against the hosted project instead, swap in its URL and publishable key as the comment in
that file explains, and do not commit that change until Phase 8. In the Claude desktop app,
`.claude/launch.json` starts the same server for the in-app browser.

A full local Supabase stack (`npx supabase start`) needs Docker Desktop running and gives you a
throwaway copy of the project: API at `http://127.0.0.1:54321`, Studio at
`http://127.0.0.1:54323`, Postgres at `127.0.0.1:54322`. Its API, auth and redirect settings
come from `supabase/config.toml`, so none of the dashboard steps above apply to it.
`npx supabase db reset` replays `supabase/migrations/` and then `supabase/seed.sql`, which
creates four local sign-ins (password `localdev-password` for all):

| Email | Role |
| --- | --- |
| `admin@local.test` | admin |
| `hr@local.test` | hr |
| `manager@local.test` | manager |
| `nobody@local.test` | none (auth user without a profile; must see nothing) |

plus five invented applications in different stages, a referral, a contact, a posting and a
month of spend. Sign in to the tracker with each to see the three role views and the no-access page. `scripts/test-policies.sql` exercises every policy as each of those users and as
`anon` and `service_role`; run it after any migration change:

```sh
docker exec -i supabase_db_rexius-recruiting psql -U postgres -d postgres -v ON_ERROR_STOP=0 -f - < scripts/test-policies.sql
```

Every line should begin with `PASS`. Its row counts assume the fresh seed, so run it right after
`db reset`, before a backfill. The runner can target the local database too, with
`SUPABASE_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres`, but `db reset` is the
simpler way locally. Starting only what the current phases need is faster:
`npx supabase start -x realtime,imgproxy,inbucket,edge-runtime,logflare,vector,supavisor`
(keep `storage-api`; the backfill uploads to it).

To fill the local stack with real applications, follow step 10 with `SUPABASE_URL` set to
`http://127.0.0.1:54321` and the local service-role key from `npx supabase status`; start with
`--limit 25`.

### 10. Run the backfill (Phase 4)

Order matters: the bucket migration first, then the schema exposed (step 5), then the script.

1. **Apply the migration.** `npm run db:migrate` if `SUPABASE_DB_URL` works for you. If the
   database password is still unavailable, `npm run db:print` and paste the
   `20261027000100_storage_bucket_recruiting_files.sql` block into **SQL Editor**, or send it
   through the Management API the way Phase 3 was applied (the CLI token stays in your keychain;
   nothing is pasted into chat):

   ```sh
   npm run db:print | awk '/20261027000100/,/^commit;$/' > /tmp/bucket.sql &&    curl -s -X POST "https://api.supabase.com/v1/projects/<ref>/database/query"      -H "Authorization: Bearer $(security find-generic-password -s 'Supabase CLI' -w)"      -H "Content-Type: application/json"      --data "$(node -e 'process.stdout.write(JSON.stringify({query: require("fs").readFileSync("/tmp/bucket.sql","utf8")}))')"
   ```

   Check: Dashboard → **Storage** shows a private bucket `recruiting-files`.
2. **Expose the schema** (step 5) if not done yet; the script talks to the Data API.
3. **Put the three variables in `.env`** at the repo root (never in chat or a commit):
   `JOTFORM_API_KEY` (Jotform → account settings → API), `SUPABASE_URL`
   (`https://<ref>.supabase.co`) and `SUPABASE_SERVICE_ROLE_KEY` (**Project Settings** → **API
   Keys** → the `service_role` key on the Legacy tab, or an `sb_secret_…` key). The service-role
   key bypasses RLS; it belongs only in `.env` and in Edge Function secrets.
4. **Dry run, then a small real run, then everything:**

   ```sh
   npm run backfill -- --dry-run
   npm run backfill -- --form 232764918957171 --limit 25
   npm run backfill
   ```

   Expect roughly 1,300 English, 230 Spanish and 55 CAS applications, a few hundred files, and
   zero failures. Re-running is safe; it skips what is already there. `scripts/backfill/README.md`
   has every option and the cleanup rules.
5. **Check in the dashboard.** **Table Editor** → schema `recruiting` → `applications` has the
   rows and `application_status` has one row per application in stage "Applied"; **Storage** →
   `recruiting-files` → `applications/` has one folder per form.

Delete the service-role key from `.env` afterwards if you prefer; the webhook (Phase 5) gets its
own copy as a function secret.

### 11. Point the frontend at the hosted project (Phase 8 prerequisites)

The tracker is complete and verified locally; it works against the hosted project once:

1. Migrations `20261028000100` through `20261029000400` are applied (done, as of 2026-10-26).
   After the hosted backfill, click "Re-link applications" on the Positions page (or run
   `select recruiting.relink_applications();`) once; the insert trigger handles rows that arrive
   later. (Done 2026-10-27: 1,608 applications imported, 1,219 linked to a position.)
2. Schema `recruiting` is exposed in the Data API (step 5).
3. The page's URL is registered under Authentication → URL Configuration (step 6).
4. The deployed `config.js` holds the hosted URL and publishable key: the GitHub Pages workflow
   writes it from the repository variables in step 13. (For a hand-run copy against the hosted
   project, edit `web/config.js` locally as its comment says and do not commit it.)
5. Each user has an auth account and a `profiles` row (steps 7 and 13).
6. The three manual-entry migrations (`20261030000100` to `20261030000300`) are applied; the
   hosted project had the twelve files up to `20261029000400` as of 2026-10-26. Check with
   `select version from recruiting.schema_migrations order by 1;` in SQL Editor and apply any
   missing file with `npm run db:print` and the editor (step 4).

### 12. Phase 7 data to enter by hand

Nothing in Phase 7 is imported; these are typed in through the app by admin or hr:

- **Positions**: department, hiring manager, advertised pay range, opened and closed dates for
  the 17 seeded open roles, and dates for the ten closed roles the migration added from the data.
  Check the drift box on the Positions page after changing the Jotform dropdowns.
- **Aliases**: the Positions page lists every position text with no match. Link each to a
  position (or add it as a new, usually closed, position). Texts that cannot be linked ("Any",
  blank) are counted but not listed.
- **Postings and spend**: for each open position, add where it is posted and, per month, the
  spend, views and applies from Indeed, Craigslist and Google Ads reporting. The cost-per-applicant
  and cost-per-hire report stays empty for a channel until spend is entered for it.
- **Documents**: upload the current job descriptions and interview guides, set "Visible to"
  (managers may see descriptions; keep interview guides at HR), and paste message templates as
  text. Link each description to its position from the position's drawer.
- **Offers and referrals**: record offers from the applicant drawer as they happen (the
  acceptance and time-to-fill reports depend on them); tick Hired and enter the bonus date on
  the referral when paid.

### 13. Host on GitHub Pages and invite users (Phase 8)

The site is the same `web/` folder the workflow in `.github/workflows/pages.yml` uploads; nothing
is built. Its address is `https://rexiusfleet.github.io/rexius-recruiting/` (the rexius-apparel
site lives beside it). The repository moved from the personal account `andy-rexius` to the
`RexiusFleet` organization on 2026-10-30; GitHub redirects the old Git URL but not the old Pages
address, and only the organization's owners hold admin on the repository, so Pages settings,
repository variables and branch protection are theirs to change (an owner can also grant admin). GitHub Pages sites are public pages: anyone with the address sees the
sign-in card, and nothing else, because every piece of data is behind Supabase Auth and
row-level security and the page ships only the public key.

1. **Pages on a private repository.** (Written when the repository was private. It has since been made public, which is the second option below; checked 2026-11-28.) `rexius-recruiting` was private, and GitHub only publishes
   Pages from a private repository on a paid plan (GitHub Pro for a personal account, Team for an
   organization). Open **Settings → Pages**; if it asks you to upgrade, either upgrade the plan
   or make the repository public (**Settings → General → Danger Zone → Change visibility**), as
   rexius-apparel is. Public would expose the code, migrations, docs, the Jotform question maps
   and `docs/positions-seed.csv` (titles and, once filled in, departments, managers and pay
   ranges). It holds no keys, passwords or applicant data; `.gitignore` keeps `.env` out.
2. **Source.** **Settings → Pages → Build and deployment → Source**: choose **GitHub Actions**
   (not "Deploy from a branch", which would publish the repo root).
3. **Variables.** **Settings → Secrets and variables → Actions → Variables → New repository
   variable**: `SUPABASE_PUBLISHABLE_KEY` = the publishable key from Supabase **Project
   Settings → API Keys** (`sb_publishable_…`, or the legacy `anon` JWT). Optionally
   `SUPABASE_URL` = `https://hibjqcgitqtgmkurghlw.supabase.co` (the default when unset). These are
   Variables, not Secrets: the value is public by design and ends up in the page.
4. **Deploy.** Merge the Phase 8 pull request; the workflow runs on the push to `main`. To run it
   by hand later: **Actions → Deploy web to GitHub Pages → Run workflow**. The run's summary
   shows the site address; the first deploy can take a few minutes to become reachable.
5. **Auth URLs.** Step 6 with the Pages address as Site URL and in the redirect list. Without the
   redirect entry, invite and reset links fail with "redirect_to is not allowed".
6. **Check.** Open the site, sign in as your admin (step 7). The Applications page is empty until
   the hosted backfill (step 10) has run; the local stack's data is never copied up.
7. **Email sending.** Supabase's built-in mailer is meant for development: a few messages per
   hour, from a `supabase.io` address, to any recipient. Before inviting more than a couple of
   people, set **Authentication → Emails → SMTP Settings** to Rexius' mail provider so invites
   come from a rexius.com address and are not rate-limited (an organization Administrator does
   this). The invite and recovery templates under **Authentication → Emails → Templates** can
   stay as they are; both link to the Site URL.
8. **Invite each HR user and manager.** Sign in as an admin and open the **Users** tab
   ("What the Users page created"). **Invite someone** takes their email, name and role and sends
   the email; they click the link, land on the site, choose a password,
   and are in. If the link has expired, **Re-send invite** sends a fresh one. Changing a role
   and removing access are on the same page.
   Without an admin who can sign in, the old route still works: **Authentication → Users →
   Invite user** in the dashboard, then `scripts/make-profile.sql` in the SQL Editor straight
   away, before they open the email, so they do not land on the "No access" screen.
   Managers see every location for now; the `profiles.location` column is for a later scoping
   policy.
9. **Local development keeps working.** `npx serve web` uses the committed `config.js` with the
   local stack's values. Do not commit hosted values into it; the workflow supplies them.

### 14. Turn on the Jotform webhook (Phase 5)

After this, every new submission on the three forms appears in the tracker within seconds,
and the backfill is only for catching up after an outage. The function is deployed by a
Developer; the two secrets need an organization Administrator or Owner (a Developer can see
secrets but not create them).

1. **Set the two secrets** (Administrator). Dashboard → **Edge Functions** → **Secrets** →
   add `JOTFORM_API_KEY` (Jotform → account settings → **API**; read-only is enough; the same
   key the backfill uses is fine) and `JOTFORM_WEBHOOK_SECRET` (a long random string, for
   example the output of `openssl rand -hex 32`; keep it somewhere you can paste it into Jotform
   in step 3). The CLI alternative is a gitignored file with those two lines and
   `npx supabase secrets set --env-file supabase/functions/.env`. `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY` are injected by Supabase; do not add them. Optional:
   `JOTFORM_TIMEZONE`, the zone Jotform's API writes submission times in (default and hosted
   value `America/New_York`: US Eastern, whatever the Jotform account's own setting says; see
   "What the Jotform time fix did"), and `JOTFORM_API_BASE` for an EU account. Nothing is pasted into chat, a file in this repo, or a commit.
2. **Deploy** (Developer is enough; the CLI must be linked, step 3):

   ```sh
   npx supabase functions deploy recruiting-jotform-webhook --no-verify-jwt
   ```

   The function's URL is `https://hibjqcgitqtgmkurghlw.supabase.co/functions/v1/recruiting-jotform-webhook`.
   Dashboard → **Edge Functions** should list it with JWT verification off. Deploying before the
   secrets exist is harmless: the function answers 503 "function not configured" until they do.
   Check from your shell (expect `{"ok":true,...}`; the secret value comes from the dashboard, not
   from this file):

   ```sh
   curl "https://hibjqcgitqtgmkurghlw.supabase.co/functions/v1/recruiting-jotform-webhook?secret=<JOTFORM_WEBHOOK_SECRET>"
   ```

3. **Add the webhook to each of the three forms** in Jotform: open the form → **Settings** →
   **Integrations** → search **Webhooks** → paste the function URL with the secret as its
   query string:

   ```
   https://hibjqcgitqtgmkurghlw.supabase.co/functions/v1/recruiting-jotform-webhook?secret=<JOTFORM_WEBHOOK_SECRET>
   ```

   → **Complete Integration**. Do this for Employment Application 2026 (`260115636145148`),
   Employment Application-ESP 2025 (`232824275836160`) and CAS Employment Application 2026
   (`232764918957171`). Employment Application-ESP 2026 (`263035461572051`) was cloned from the
   English form with the webhook already on it ("What the Spanish 2026 form created"). A form not
   in `recruiting.forms` (the QR card, internal and referral forms) would be rejected with
   "unknown form", so do not add it there.
4. **Confirm it works.** Submit a test application on one form (your own name, a throwaway
   email, a small PDF as the resume). Within a few seconds it is on the tracker's Applications
   page in stage Applied with the resume in the drawer; the function's **Logs** show
   `inserted application …` then `1 of 1 file(s) copied`. Delete the test row afterwards in
   **Table Editor** → `recruiting.applications` (the status, history and file rows go with it)
   and the file under **Storage** → `recruiting-files` → `applications/<form>/<submission>/`, or
   leave it and move it to Archived. If nothing arrives: Jotform → the form → **Settings** →
   **Integrations** → **Webhooks** shows the delivery status, and the function's Logs say why
   it was rejected.
5. **Catching up.** If the project was paused or the function was down, run
   `npm run backfill` (step 10); it skips every submission the webhook already imported.

**Test it locally** (no Jotform key, no real data), with the local stack running (step 9):

```sh
cp supabase/functions/.env.example supabase/functions/.env   # gitignored; dummy values are fine
npm run webhook:stub                                          # terminal 1: fake api.jotform.com on 8787
npx supabase functions serve --env-file supabase/functions/.env   # terminal 2
```

Then, in a third terminal, post what Jotform would post (the stub's sample is form
`260115636145148`, submission `6990000000000000001`):

```sh
curl -X POST -F formID=260115636145148 -F submissionID=6990000000000000001 -F rawRequest='{}' \
  "http://127.0.0.1:54321/functions/v1/recruiting-jotform-webhook?secret=local-test-secret"
```

Expect `{"status":"inserted",...}` the first time and `{"status":"exists",...}` on every
repeat; the row ("Test Webhook", Eugene/Springfield, Landscape Maintenance Crew Member) is on
the local tracker in Applied with `resume.pdf` attached, and its `answers` hold no `30`, `238`
or `324` key. Without `?secret=` the answer is 401; with `formID=123456` it is 400 "unknown
form". Checked this way on 2026-10-27.

### 15. Turn on the market check (Phase 9a)

The migration and the function are deployed like every other change; the schedule needs two
vault secrets and one function secret on top. Tracking is off for every position until HR
turns it on, so nothing runs (and nothing is spent) before step 4.

1. **Apply the migration and deploy the function** (Developer is enough; the CLI must be
   linked, step 3):

   ```sh
   npm run db:migrate
   ```

   ```sh
   npx supabase functions deploy recruiting-market-check --no-verify-jwt
   ```

   The function's URL is `https://hibjqcgitqtgmkurghlw.supabase.co/functions/v1/recruiting-market-check`.
   The migration enables `pg_cron` and `pg_net`; Dashboard → **Integrations** → **Cron** lists
   the job `recruiting-market-checks` once it has run, and **Database** → **Extensions** shows
   both enabled. No dashboard step is needed for either.
2. **Set the shared secret** (Administrator) in two places with the same value, any long random
   string (`openssl rand -hex 32`). As the function secret: Dashboard → **Edge Functions** →
   **Secrets** → `MARKET_CHECK_SECRET` (or `npx supabase secrets set` with the gitignored
   `supabase/functions/.env`). And in the vault, so Postgres can send it: Dashboard → **SQL
   Editor**, run (the two values are the only things to edit; the URL is not secret, it just
   lives beside the secret so one place holds both):

   ```sql
   select vault.create_secret('https://hibjqcgitqtgmkurghlw.supabase.co/functions/v1/recruiting-market-check', 'recruiting_market_check_url', 'Phase 9a: the market-check function');
   select vault.create_secret('<the same random string>', 'recruiting_market_check_secret', 'Phase 9a: value of the function secret MARKET_CHECK_SECRET');
   ```

   `ANTHROPIC_API_KEY_RECRUITING` is already set (step 8). Nothing is pasted into chat, a
   file in this repo, or a commit.
3. **Run one check by hand and read its cost.** Open the tracker → **Positions** → an open
   position → **Market check** → **Check now**. The section shows "Running…" and, after one to
   two minutes, the summary, the ranges found, the postings and the sources, with the usage line
   (searches, tokens, model, seconds) at the bottom. In the Claude Console
   (platform.claude.com) → **Usage**, filter by the `recruiting` workspace: the run appears
   as one request with the same token counts; **Cost** shows what it cost in dollars. If the
   row says "Anthropic rejected the API key", the secret is wrong or belongs to another
   workspace; "rate limit or spend cap reached" means the workspace cap is hit. The function's
   **Logs** carry the position and run IDs and the outcome, never the content.
4. **Turn tracking on** for the roles that are urgent: the same section → **Track on a schedule
   while open** → Weekly or Monthly. An open position is checked at once when tracking is turned
   on, then again each morning once its last successful run is older than the cadence. Closing
   the position stops the schedule; **Check now** keeps working on any position. A few roles
   weekly is under $10 a month; all open positions weekly would be about $35.
5. **Test the schedule without waiting**: SQL Editor → `select recruiting.run_due_market_checks();`
   returns how many checks it requested (0 when every tracked position was checked in the last
   day). Dashboard → **Integrations** → **Cron** → the job → **Logs** shows each daily run.

**Test it locally** (no real key), with the local stack running (step 9): copy
`supabase/functions/.env.example` to `supabase/functions/.env` (its dummy
`ANTHROPIC_API_KEY_RECRUITING` is the point), start `npx supabase functions serve --env-file
supabase/functions/.env`, sign in to the local tracker as `hr@local.test` and press **Check
now** on any position: the run ends within seconds with "Anthropic rejected the API key" stored
on the row and shown in the section, which is the error path end to end. From a shell, the
Postgres path:

```sh
curl -X POST http://127.0.0.1:54321/functions/v1/recruiting-market-check -H 'content-type: application/json' -H 'x-market-check-secret: local-market-secret' -d '{"position_id":"<an open position id>"}'
```

Expect `{"status":"started","check_id":...}`; without the header 401, with a closed position
`{"status":"skipped",...}`. Checked this way on 2026-10-30.

### 16. Turn on applicant summaries (Phase 9b)

No new secret: the function reads the same `ANTHROPIC_API_KEY_RECRUITING` as the market check.
Nothing runs until someone presses Summarize.

1. **HR reads and agrees to `docs/applicant-summary-rules.md`.** That is the condition CLAUDE.md
   sets for this phase. Any change HR asks for goes into that file and into `SYSTEM_PROMPT` in the
   function together.
2. **Apply the migration and deploy the function** (Developer is enough):

   ```sh
   npm run db:migrate
   ```

   ```sh
   npx supabase functions deploy recruiting-applicant-summary --no-verify-jwt
   ```

   The migration and the new `web/` must ship together: the drawer reads `applicant_summaries`
   and the manager view's `translation` column. Apply the migration, then merge the pull request
   so Pages publishes the new site.
3. **Try it on a made-up application first.** Add a paper application (Applications → Add
   application) with an invented name and a few Spanish answers in the notes, open it and press
   **Summarize**. The section shows "Claude is reading the application" and, within a minute, the
   summary, the English translation and a cost line. Check it against the rules page. Then try
   **Translate a message** under Contact log. In the Claude Console → Usage, filtered to the
   `recruiting` workspace, the two requests appear. Delete the test application afterwards
   (Table Editor → `recruiting.applications`; its summary goes with it).
4. Optional: `APPLICANT_SUMMARY_MODEL` as an Edge Function secret changes the model (default
   `claude-opus-5-5`).

**Test it locally** (no key, no cost), with the local stack running (step 9): in one terminal
`npm run summary:stub`; in another, serve the functions with an env file that points at the stub
(copy `supabase/functions/.env.example` and uncomment `APPLICANT_SUMMARY_API_BASE`):

```sh
npx supabase functions serve --env-file supabase/functions/.env
```

Sign in to the local tracker as `hr@local.test` and press Summarize on any application: the
summary comes back marked "(stub)" with a "(stub translation)" for each Spanish answer. Start the
stub with `STUB_MODE=refusal`, `badjson`, `auth` or `ratelimit` to see each error stored on the
row and shown in the drawer, and with `STUB_DUMP=<folder>` to read the exact request the
function sends. Checked this way on 2026-11-03, including as `manager@local.test` (English
translation shown, no summary, no translator).

### 17. Turn on reading the scan

No new secret: the function reads `ANTHROPIC_API_KEY_RECRUITING`. Nothing runs until someone
presses Read the scan in the Add application form.

1. **Apply the migration and deploy the function** (Developer is enough), before the `web/`
   change is merged:

   ```sh
   npm run db:migrate
   ```

   ```sh
   npx supabase functions deploy recruiting-scan-read --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
   ```

2. **Try it on a made-up form first.** Fill in a blank paper application by hand with invented
   details, scan or photograph it, and in Applications -> Add application choose the scan, tick
   the box and press **Read the scan**. Compare every box with the paper: this is the test of
   how well handwriting is read, which nothing local can show. Then delete the test application
   if you saved it.
3. Optional: `SCAN_READ_MODEL` and `SCAN_READ_EFFORT` as Edge Function secrets. `high` reads
   more carefully and takes longer; try it if phone numbers or emails come back wrong.

**Test it locally** (no key, no cost): as for step 16, with `SCAN_READ_API_BASE` uncommented in
`supabase/functions/.env`. Any PDF or image comes back as "Stub Applicant". Start the stub with
`STUB_READ=sensitive`, `unreadable` or `partial` for the other answers.

### 18. Turn on deleting from Jotform

Deleting from the tracker alone needs nothing new. For the "Also delete from Jotform" box:

1. **Apply the migration and deploy the function** (Developer is enough), before the `web/`
   change is merged:

   ```sh
   npm run db:migrate
   ```

   ```sh
   npx supabase functions deploy recruiting-jotform-delete --no-verify-jwt --project-ref hibjqcgitqtgmkurghlw
   ```

2. **Try it on a test submission.** Submit the English form once with made-up details, wait for
   it to appear in the tracker, tick it, press **Delete…**, tick **Also delete it from Jotform**
   and delete. The submission is then gone from Jotform for good: it is not in Jotform's Trash
   and cannot be restored, so try this only on a made-up submission.
3. **Only if the window says the key can read but not delete:** the key the tracker holds has
   read access. Either
   - in Jotform, open your account's **Settings**, then **API**, and change that key's
     permission from Read Access to Full Access (nothing to change in Supabase), or
   - in the same place create a second key with Full Access and store it for this function
     alone: Supabase Dashboard, **Edge Functions**, **Secrets**, add `JOTFORM_API_KEY_FULL` with
     the key as its value. The other functions keep reading with the first key.

   The key goes into Jotform's and Supabase's own pages only: never into chat, a file or a
   commit. No redeploy is needed after adding a secret.
4. **If the window says Jotform rejected the tracker's key:** Jotform refused the look-up, so
   the value in `JOTFORM_API_KEY_FULL` is not a key Jotform accepts for these forms. Its
   permission is not the cause. Most often the paste was incomplete (the value box is masked):
   copy the key again on Jotform's API page, all 32 letters and digits, and add the secret
   again under the same name, which replaces it. That is what happened on 2026-12-09. To see
   whether a new paste differs from the last without seeing either, compare the digest in
   `npx supabase secrets list --project-ref hibjqcgitqtgmkurghlw` before and after: it is the
   SHA-256 of the value. If a correct paste is still refused, the key was made under a Jotform
   login that does not own the forms.

**Test it locally** (no key, no real data): start the stand-in (`npm run webhook:stub`), serve
the functions with `JOTFORM_API_BASE` pointing at it (`supabase/functions/.env.example`), and
add an application whose `jotform_submission_id` is `6990000000000000001` on the English form.
`STUB_READONLY=1` makes the stand-in refuse deletes the way a read-only key is refused.

## Two repos, one project

The inventory app is its own project in its own repository and environment; the only thing it
shares with this one is the `AM Projects` Supabase project. Nothing in the inventory repo needs
to know this repo exists. Three things make that hold.

**Schemas.** This app creates objects only in schema `recruiting`, plus its own Storage bucket
and `recruiting-` prefixed Edge Functions. `auth.users` is shared; each app keeps its own
`profiles` table. The inventory app's only obligations are to use its own schema and not touch
`recruiting`.

**Migrations.** The Supabase CLI keeps one migration history per project
(`supabase_migrations.schema_migrations`), and `supabase db push` refuses to run while that
table lists a version it cannot find locally. If both repos used `db push`, each would break the
other's. So this repo never uses `db push`: `npm run db:migrate` applies files from
`supabase/migrations/` and records them in its own table, `recruiting.schema_migrations`. The
CLI's history table is never created or written by this repo, so the inventory repo can use
`db push`, `db pull`, or whatever it likes. (If it runs `db pull` or `db diff` it will see the
`recruiting` schema in the database; scoping those commands to its own schema with `-s` keeps
its files clean. That is its choice and nothing here depends on it.)

Do not run `npx supabase db push` from this repo, even once: it would write this app's versions
into the CLI's history and the inventory app's next push would fail. `npx supabase migration
list` and `db pull` are also not useful here. The local Docker stack is unaffected:
`npx supabase start` and `db reset` still apply `supabase/migrations/` locally.

**Project-wide settings.** Exposed schemas, auth URLs, signup, and email settings are shared.
Change them in the dashboard, adding to what is there rather than replacing it, and never run
`supabase config push` from this repo. `config.toml` drives only the local Docker stack.

## Security: where applicant data is and who can reach it

Applicant records are personal information. This section is the standing answer to "can anyone
outside the app get at it?" and must be kept true as phases land. Checked against the hosted
project on 2026-10-26, when it held no applicant data at all; the backfilled data existed only
on the developer's machine.

### Layers on the hosted project

| Layer | What it guarantees | How it is enforced |
| --- | --- | --- |
| Public API key (`anon` / publishable) | Identifies the project; grants nothing | `anon` has no `usage` on schema `recruiting`, so every unauthenticated request fails at the schema before reaching a table. Verified with the curl check in step 5 |
| Sign-in | Accounts exist only when an admin creates or invites them | Public signup is off (step 6). People sign in through the Rexius company app, or here with email and password through Supabase Auth. **Since 2026-12-09 there is no second factor: a password alone opens the tracker for anyone with a profile** ("What removing two-factor did"), so a stolen or guessed password reaches whatever that person's role can see. A temporary password from an admin opens nothing until it is replaced. Invite and reset links only return to addresses on the redirect allow list |
| Hosting | The published page holds no data and no secret | GitHub Pages serves static files from `web/`; the only project-specific values are the URL and publishable key, which grant nothing (row above). A Pages site is public, so the sign-in card is visible to anyone; nothing behind it is |
| Profile row | A login without a `recruiting.profiles` row sees nothing | Every policy calls `recruiting.current_role()`, which returns null without a profile. `scripts/test-policies.sql` checks this for every table and the curated view |
| Role | Managers and advertisers never see notes, tags, raw answers, offers, referrals, contacts or history; HR and advertisers see no Claude costs, and HR no ad spend | Managers and advertisers have no select policy on those tables; they read `applications_for_managers`, which does not contain those columns. `channel_spend` and the spend and cost views are admin and advertiser only (`sees_spend()`), `message_translations` admin only ("What the roles change created") |
| Row-level security | Decides per row, on every query, for every table | Enabled in the same migration that creates each table; the test script asserts no table in `recruiting` has it off |
| Files | Resumes, portfolios, library documents and scanned paper applications are never public | Bucket `recruiting-files` is private. A file is reachable only through a signed URL that expires in minutes, issued only to a signed-in user a storage policy allows. Library documents (`documents/` prefix) are further gated by the document's `min_role`: the storage policy requires a `recruiting.documents` row the caller may read. Scans of paper applications typed in by staff live under the `manual/` prefix with the same read rule as resumes (any user with a profile); only admin and hr can upload there, and nothing can be replaced or deleted from the browser. A scan is stored as an image only, so anything on the paper that section 5 says is never stored (SSN, licence number, date of birth, signature) must be blacked out before upload; the form says so |
| Reports | Managers get no aggregate figures | Every `report_*` view checks the caller's role inside the view: `is_staff()` for most, `sees_spend()` (admin, advertiser) for spend and cost, `works_on_ads()` (admin, hr, advertiser) for source by stage and the funnel; the views carry counts, sums and dates only, never notes, answers, pay or contact details |
| Transport and storage | Encrypted in transit and at rest | TLS everywhere; Supabase encrypts database and storage volumes (AWS us-west-2) |
| Contact details and files | Email, phone, resumes, portfolios and scans are held for six months, then removed (up to twelve months for an application staff flagged as a good lead, "What the good-leads change created") | A daily pg_cron job calls `recruiting.purge_contact_details()`, which nulls email, phone and their normalised forms and drops the alternate phone from `answers` on applications submitted more than six months ago that are in a terminal stage or have not changed stage in six months, stamping `contact_purged_at`. A trigger keeps a purged row purged through a `--refresh` backfill or a webhook redelivery. The same day the Edge Function `recruiting-retention` (called through pg_net with the market-check vault secret) deletes the application's files from Storage and their rows, and a trigger refuses new ones. Neither helper is callable by app users. Name, city, state, position, source, stage and history stay, so reports are unchanged; the drawer and PDF say "removed after six months" ("What the contact-retention change created") |
| Never stored | SSNs, bank details, dates of birth, government IDs, wages, signed offer letters, driver licence numbers and expiry dates, signatures, initials, street addresses | No column exists for them; the importer drops the licence number and expiry, signature, initials and street-address answers before writing `answers` (CLAUDE.md section 5); only the applicant's city and state are kept. The licence class or type is kept (since 2026-10-28; many roles need a CDL) and the importer drops it when it looks like a number. The test script and the backfill tests assert none of the rest remain. Offers (Phase 7) have no pay field; positions hold only the advertised range |

### Credentials that bypass all of the above

Two secrets give full read and write access to everything, ignoring every policy: the
**service-role key** (Project Settings → API Keys) and the **database password**. Rules:

- They are never committed, never pasted into chat, never put in `web/`. The frontend ships only
  the project URL and the publishable key, which are public by design.
- The service-role key is used only by the backfill script and Edge Functions. On a developer's
  machine it lives in the gitignored `.env`; on Supabase it is injected into Edge Functions.
- The webhook's shared secret (`JOTFORM_WEBHOOK_SECRET`) and the Jotform API key let a caller
  insert applications and read Jotform, not read the database. They live in Edge Function
  secrets and, the shared secret only, on the webhook URL inside Jotform's form settings. Rotate
  both by setting new values and updating the three webhook URLs (step 14).
- Rotate either one if a laptop holding `.env` is lost, or a person who had the key leaves.
  Rotating the service-role key does not affect the frontend.

### People with dashboard access

Anyone with a seat in the Rexius organization on Supabase can open the Table Editor and read
every row of every schema, and Owners and Administrators can copy the service-role key. This is
the widest exposure in the design and it is a people decision, not a code one.

**Decision (2026-10-26):** everyone with a seat in the Rexius Supabase organization is a Rexius
employee authorized to view application data, so organization-wide dashboard access is
acceptable. The conditions that keep it acceptable:

- Nothing in CLAUDE.md section 5's "never stored" list is ever imported or typed in (no SSNs,
  bank details, dates of birth, government IDs, wages, signed offer letters, licence numbers,
  signatures, initials). Every import path enforces this and the tests assert it.
- The organization's member list stays Rexius-only and is reviewed when someone joins or leaves
  (Organization → Team). A departing member's seat is removed the same day, and the
  service-role key is rotated if they were an Owner or Administrator.
- Multi-factor authentication is on for every dashboard member (Account → Security).

If any of those stop being true, the fallback is a Supabase project of its own for recruiting:
the migrations re-run there with `npm run db:migrate`, the frontend changes two lines in
`web/config.js`, and the "shared project" row in CLAUDE.md section 2 is updated.

### Development data on a developer's machine

During development the full applicant set is imported into the local Docker stack, not the
hosted project. That copy:

- listens on localhost only (`127.0.0.1:54321` API, `54322` database) with Docker's default
  local password, and disappears from memory with `npx supabase stop`; the data stays in a
  Docker volume until `npx supabase stop --no-backup`;
- sits beside a gitignored `.env` holding the Jotform API key and, when the hosted import is
  run, the service-role key.

So a developer's machine must have full-disk encryption (FileVault) and a locked screen, and
should run `npx supabase stop --no-backup` when the local data is no longer needed. Nothing
from the local stack is ever synced to the hosted project except by an explicit backfill run.

### Other places the data exists

- **Jotform** remains the source of record and holds the complete submissions, including the
  fields this app never imports. Its access is managed in Jotform, separately from this app.
- **GitHub**: the repository is public (checked 2026-11-28) and holds no applicant data and no secrets. The
  `reference/` files have blanked values and the seed data is invented. Keep it that way: never
  commit an export, a log with applicant rows, or a screenshot with real names.
- **Browser downloads**: the CSV exports (applications, and each report) are plain files on
  whoever downloaded them. Treat the applications export like any spreadsheet of personal data;
  the report exports hold aggregates only.
- **Anthropic (Claude API)**: an applicant summary sends the allowlisted answers of one
  application and the position's job description; a translated message sends that message. Never
  the name, email, phones, address, referrer, files, or the age, work-authorisation, fitness and
  drug-policy answers (`docs/applicant-summary-rules.md` has the full list). Requests go through
  Rexius' Claude Console organization (`recruiting` workspace). Anthropic's published terms for
  commercial API use: inputs and outputs deleted within 30 days unless flagged under the usage
  policy or kept by law, and not used for model training. The market and national checks send
  only position details, never applicant data. **Reading a paper application's scan** (since
  2026-12-07) is the one exception to "never the name": the scan staff chose goes to Claude as
  it is, so Claude sees the name, contact details and anything else not blacked out on the
  pages ("What reading the scan created"). Nothing from a read is kept by the tracker until
  staff save the application.
- **Library documents**: job descriptions, interview guides and templates are Rexius documents,
  not applicant data. They live in the same private bucket under `documents/` and are reachable
  only by the roles their `min_role` allows. Do not upload anything containing an individual's
  pay or a signed offer letter.

### Checks to repeat

After any migration: `scripts/test-policies.sql` on the local stack, all `PASS`. After any
hosted settings change: the curl check in step 5 must still say `permission denied for schema
recruiting`. Before each phase ships: `git grep` the repo for email addresses and phone
numbers and confirm only the invented ones appear.

## Conventions

See `docs/database-conventions.md` for the rules every migration follows (schema, grants, RLS,
naming, personal-information handling). The phase plan and the Jotform field maps are in
`CLAUDE.md`.
