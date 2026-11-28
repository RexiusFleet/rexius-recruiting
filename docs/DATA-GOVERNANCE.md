# Data governance: applicant information

What personal information the tracker holds, what it never holds, where it goes, and how long it
stays. Section 2 is binding on every import path, column, test fixture and prompt
(`AGENTS.md` rule 5). Categories were taken from the form definitions, field maps, schema and
code; no applicant record was read to write this.

Last updated: 2026-11-28.

## 1. What is held, and where it goes

| Category | Source | Stored in | Who can read it in the app | Leaves the tracker to | In CSV / PDF export |
| --- | --- | --- | --- | --- | --- |
| Name | Form, or typed from paper | `applications` | Admin, HR, Manager | Nowhere | Yes |
| Email, phone, alternate phone, contact preference | Form or paper | `applications` (and `answers`) | Admin, HR, Manager | Nowhere | Yes, including a manager's export |
| City and state | Form or paper | `applications` | Admin, HR, Manager | Anthropic, in a summary request | Yes |
| Position, location, source, referrer, start date | Form or paper | `applications` | Admin, HR, Manager | Position, location and start date to Anthropic in a summary request; source and referrer never | Yes |
| Education, skills, employment history (employer, place, title, dates, duties, reason for leaving), licence class, forklift and herbicide answers | Form | `applications.answers` | Admin and HR in full; Manager through the curated view | Anthropic, in a summary request | Application PDF |
| Every other answered question not on the never-import list | Form | `applications.answers` | Admin and HR only | Only the mapped keys listed in `docs/applicant-summary-rules.md` | Application PDF (staff) |
| Resume, portfolio | Form upload, or attached to a paper application | Storage, private bucket | Admin, HR, Manager, by five-minute signed link | Nowhere. Claude does not read files | Downloadable one at a time |
| Scan of a paper application | Uploaded by staff | Storage, `manual/` | Admin, HR, Manager | Nowhere | Downloadable |
| Stage, stage history, assignee | Staff | `application_status`, `status_history` | Admin, HR; Manager sees the stage and assignee | Nowhere | Stage and assignee |
| Notes, tags, contact log, offers (no wages), referral record, good-lead reason and dates | Staff | their own tables | Admin, HR only | Nowhere | Notes, tags and lead fields in the staff CSV |
| Manager feedback | Manager | `manager_feedback` | Admin, HR; the manager who wrote it | Nowhere | No |
| Claude-written summary, translations, other positions | Edge Function | `applicant_summaries` | Admin, HR; Manager sees only English translations of answers they can already read | Came from Anthropic | No |
| App users: name, role, email (in Supabase Auth) | Admin | `profiles`, `auth.users` | Admin; everyone sees names and roles | Nowhere | No |

All of it is confidential. All of it is in the Supabase project's backups, on Supabase's terms;
this repository configures no backup of its own and the backup settings were not checked. An
export, once downloaded, is a plain file on that person's device and outside the app's control.

Other places the same information exists: **Jotform** holds the complete original submissions,
including everything the tracker refuses to import, under Jotform's own access control. The
**Supabase dashboard** shows every row to every member of the Rexius Supabase organization
(decision of 2026-10-26, with conditions, in README "People with dashboard access").

## 2. Rules

These apply to the webhook, the backfill, manual entry and every later import. They were section 5 of the project brief until 2026-11-28 and are unchanged.

- **Never stored anywhere:** Social Security numbers, bank details, dates of birth, government ID numbers, offered or agreed wages, signed offer letters.
- **Dropped at import:** driver licence number and expiry (30, 31), signature images (238, 333, 369), initials (324–332), and since 2026-10-28 the street address (263: street, apartment line and postal code; only city and state are kept, in their own columns, and the rows imported before then were purged by migration `20261103000100`). Anyone who needs them opens the submission in Jotform via the stored `jotform_url`. The licence class or type (35) is kept since 2026-10-28 because many roles need a CDL; it is a free-text box under the licence number, so the importer drops an answer with five or more digits in a row or over 60 characters.
- **Role-restricted:** offers and offer history, notes, and the raw cleaned `answers` JSON are HR and Admin only. Managers see a curated summary (contact, position, availability, experience, resume).
- **Resumes:** copied into the `recruiting-files` bucket; served to signed-in users through short-lived signed URLs; never public.
- **Scans of paper applications:** stored under `manual/<application id>/` in the same bucket as images only (nothing is read out of them into a column), with the same read rule as resumes (any user with a profile, via signed URL); only admin and hr can upload, and nothing under `manual/` can be replaced or deleted from the browser. A paper form may show an SSN, licence number, date of birth or signature, so staff black those out before uploading; the form and the README say so. The typed fields are the same ones the import keeps, plus one free-text `answers.manual_notes` that managers see.
- **Retention:** the tracker's records start on 2026-10-01 (Oregon time). Everything before 2026-01-01 was deleted on 2026-10-28, and on 2026-10-30 the 1,232 archived applications from January to September went too, because bulk-archived imports with no notes or outcome skewed totals and gave people false context; the backfill's default `--since` cutoff (`2026-10-01`) keeps them out, the tracker and Reports page say where records start, and Jotform and the previous log remain the archive. Candidates re-apply after a year anyway. **Contact details are kept for six months** (decided 2026-10-30): a daily pg_cron job calls `recruiting.purge_contact_details()`, which removes email, phone and the alternate phone from applications submitted more than six months ago that are in a terminal stage or have not changed stage in six months, and stamps `contact_purged_at`; name, city, state, position, source, stage and history stay so reports are unchanged, a before-update trigger keeps a purged row purged, and a re-applicant arrives as a new row with fresh details. The same day the Edge Function `recruiting-retention` (pg_cron → `recruiting.request_file_purge()` → pg_net, using the market-check vault secret) deletes the application's resumes, portfolios and scans from Storage and their `application_files` rows, stamps `files_purged_at`, and a trigger refuses new files for it; hires included. Jotform keeps the original. **Good leads are the one exception** (decided 2026-11-09): an application staff flag as a good lead (`application_status.is_lead`, with a required reason) is skipped by the purge until `lead_keep_until`, which defaults to twelve months after the application and cannot be later; then the same daily job clears the flag with its reason and dates and the six-month rule applies again. The reason and dates are HR and Admin only; managers see the flag.
- **Claude (Anthropic API):** applicant summaries (Phase 9b) send one application's allowlisted answers and the position's job description; the reply translator sends the message being translated. Never sent: name, email, phones, address, contact preference, source, referrer, employers' phones, supervisors, files, and the age, identity and work-authorisation, fitness-for-duties, drug-policy and contact-employer answers. The same run sends the title, department and description text of the other open and closed positions at the location applied to, and lists up to three the application relates to, each with the stated facts behind it (position suggestions, 2026-11-27); resumes are still not read. Summaries are HR and Admin only and never score, rank or recommend; managers see only the English translation of answers they can already read. Translated messages are not stored. `docs/applicant-summary-rules.md` is the HR-facing list, kept in step with `SYSTEM_PROMPT` in the function. Requests go through Rexius' Claude Console organization; Anthropic's commercial terms delete API inputs and outputs within 30 days (longer only if flagged or required by law) and do not train on them. The market and national checks send position details only.


## 3. Retention, correction and deletion: what is decided and what is not

Decided, by the product lead with the recruiting team, on the dates in section 2: the six-month
removal of contact details and files, the twelve-month limit for good leads, and the 2026-10-01
start of records. These are the tracker's own rules.

Not established anywhere in this repository, and not to be assumed:

- Whether Rexius has a written records-retention policy for job applications, and whether the
  six-month rule satisfies the employment-record retention periods that apply to Rexius. The
  tracker keeps the application's name, position, stage and history indefinitely and Jotform keeps
  the original, but nobody with legal or HR authority has confirmed in writing that this is
  sufficient. **For HR or counsel.**
- How long Jotform keeps submissions, and who decides. The tracker treats Jotform as the archive.
- What happens when an applicant asks for a correction or for their information to be deleted.
  The mechanics exist (staff can edit a row; an admin can delete one in the dashboard; Jotform is
  separate), but no procedure says who decides, what is done in Jotform, or what is recorded.
- Legal holds. Nothing pauses the daily purge for a named application other than the good-lead
  flag, which was not designed for that.
- How long CSV and PDF exports may be kept by the people who download them.

No retention behaviour is to be added or changed until the first point has an owner.

## 4. What is enforced by the system, and what depends on people

| Safeguard | Enforced by |
| --- | --- |
| Never-stored items have no column; never-import questions are dropped | Code and schema, with tests |
| A new form question that asks for something sensitive is kept out | **People.** The import keeps any question not on the never-import list (`docs/JOTFORM-INTEGRATION.md` section 7) |
| Sensitive items on a scanned paper form are blacked out | **People.** The scan is an image nobody inspects |
| Nothing sensitive is typed into notes, contact summaries or lead reasons | **People** |
| Contact details and files go after six months | Daily jobs; staff see a notice when the file purge is behind |
| Only allowlisted answers go to Anthropic | Code: the function builds the request from named keys and never from the whole `answers` |
| A summary contains no score, ranking or recommendation | The prompt and a structured output format. The function checks the shape of the answer, not its wording. **People** read it against `docs/applicant-summary-rules.md` |
| Developers and AI agents do not read production data | **People.** Nothing technical stops someone holding the service-role key or a dashboard seat (`AGENTS.md` section 2) |
| Real applicant data is not used for development | **People**, since 2026-11-28. Earlier practice, described in README "Development data on a developer's machine", was to backfill real applications into the local stack; README step 9 still shows how. Whether any local copy remains was not checked |
