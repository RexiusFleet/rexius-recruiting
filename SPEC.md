# Rexius Recruiter: product specification

What the app is, who it is for, what belongs in it and what does not. How recruiting works inside
it is in `docs/BUSINESS-RULES.md`; how it is built is in `ARCHITECTURE.md`.

Last updated: 2026-11-28. Sections 1 to 6 describe what is built and in use. Section 7 separates
what is decided from what is only proposed.

## 1. Purpose

Before the tracker, applications arrived in Jotform and were followed in a separate log. The
tracker gives Rexius' recruiting lead, HR team and hiring managers one place that:

1. Logs every job application automatically from the Jotform application forms, and paper
   applications typed in by staff, with status tracking, notes, hand-off to managers, resume
   access, duplicate detection, a contact log and CSV export.
2. Tracks the positions Rexius hires for, where each was advertised (rexius.com, Indeed,
   Craigslist, Google Ads, referral), what each channel cost, and which applicants it produced.
3. Keeps a library of job descriptions, interview guides and message templates.
4. Reports on recruiting: time to fill, time in stage, applicants per posting, cost per applicant
   and per hire by channel, source quality, offer acceptance, seasonality.
5. Gives HR reading aids written by Claude: a market check per position (pay references and who
   else is hiring, from public postings) and a summary of one application with an English
   translation of Spanish answers.

Rexius context: landscape and forest-products company in Oregon; locations Eugene/Springfield,
Central Oregon (Bend) and Lake Oswego, plus CAS, which has its own application form; seasonal
hiring with spring as the peak; many Spanish-speaking applicants; recruiting runs mainly through
Indeed, plus Craigslist, Google Ads, referrals (there is a referral bonus) and the careers page
at https://rexius.com/blogs/careers.

## 2. Users and roles

Three roles exist. A person with a sign-in but no role sees nothing.

| Role | Who | Can |
| --- | --- | --- |
| Admin | The recruiting lead / product lead | Everything HR can, plus manage users and roles, and delete an application |
| HR | HR team | Read and change applications, status, notes, contacts, offers, referrals, positions, postings, spend, documents; run summaries and market checks; export |
| Manager | Hiring managers | Read a curated view of applications (contact, position, availability, experience, resume), positions and the documents their role allows; leave their own feedback on an application. No notes, offers, raw answers, contact log, reports or summaries |

Managers see every location for now. `profiles.location` exists for a later scoping rule that has
not been decided. The full matrix and what enforces it are in `docs/SECURITY-PRIVACY.md`.

As of 2026-11-19 the only profile on the hosted project was the admin's; adding HR and managers
is the remaining rollout step.

## 3. Principles

Principles 1 to 5 are established: each is recorded in an earlier decision and enforced in the
code. Principles 6 to 10 were proposed with the documentation framework on 2026-11-28; they
describe how the project has in fact been run, but nobody at Rexius has adopted them as policy.
They are listed in `ROADMAP.md` for confirmation.

1. **Applicant privacy.** The app keeps the least it needs, never stores the items on the
   never-stored list, removes contact details and files after six months, and shows each role
   only what it needs. (`docs/DATA-GOVERNANCE.md`)
2. **People decide.** The app supports hiring decisions and makes none. Claude summarises and
   surfaces; it never scores, ranks or recommends, and nothing moves an application on its own.
3. **Security in the database.** A password alone reaches no applicant data; access is decided
   per row by the database, not by the page.
4. **Jotform stays the record of what the applicant submitted.** The tracker holds a cleaned
   copy and everything Rexius adds (status, notes, offers, positions).
5. **Plain and simple.** Static pages, no build step, no framework; plain wording; staff need no
   technical knowledge.
6. *Proposed.* **Recruiting efficiency:** less administrative effort, better visibility.
7. *Proposed.* **Data accuracy:** applicant information stays reliable and traceable to its
   source and to who changed it.
8. *Proposed.* **Business continuity:** Rexius can run and maintain the app without any one
   developer, AI tool or personal account.
9. *Proposed.* **Intentional development:** a feature needs a business need, not only
   feasibility.
10. *Proposed.* **Cost and maintainability:** choices weigh value against running cost and
    long-term support.

## 4. Features in use

Each is described where it is specified; this list is the index.

| Area | What it does | Detail |
| --- | --- | --- |
| Intake | Jotform webhook for new submissions; backfill script for catching up; paper applications typed in with a scan | `docs/JOTFORM-INTEGRATION.md`, `docs/BUSINESS-RULES.md` |
| Applications page | Pipeline strip, filters, table, detail drawer, inline status, assignee, tags, notes, contact log, duplicates, good-lead flag, file viewer, application PDF, CSV export | `docs/BUSINESS-RULES.md` |
| Positions | Roles that open and close, openings and pay history, aliases, postings and spend, drift check against the forms' dropdowns, careers-page sync | `docs/BUSINESS-RULES.md`, README |
| Offers and referrals | Offer history without wages; referral bonus tracking | `docs/BUSINESS-RULES.md` |
| Documents | Library with a minimum role per document | README "What Phase 7 created" |
| Reports | Eight report views, staff only, with CSV export | README "What Phase 7 created" |
| Market check, national check | Opt-in per position; dated runs with sources and cost | `notes/2026-10-29-phase-9-decisions.md`, README |
| Applicant summaries, translation, position suggestions | On demand, HR and Admin only; rules agreed with HR | `docs/applicant-summary-rules.md` |
| Users and sign-in | Admin Users page; password plus authenticator code | `docs/SECURITY-PRIVACY.md` |
| Retention | Contact details and files removed after six months; good leads kept up to twelve | `docs/DATA-GOVERNANCE.md` |

## 5. Decisions already made

| Decision | Why |
| --- | --- |
| Standalone app on Supabase and GitHub, not a Claude artifact | Managers and HR need their own logins and roles |
| Three roles: Admin, HR, Manager (view only); managers see all locations for now | Simple to reason about; location scoping is a later column and policy |
| Email and password sign-in through Supabase Auth, plus a required authenticator code (TOTP) on every sign-in since 2026-10-28 | A password alone must never reach applicant data |
| Testing window since 2026-11-19: an admin can switch the authenticator off per person and hand out a temporary password that must be changed at first sign-in; the tracker sends no email | Sign-in is to move into the Rexius company app, which will supply users and roles by employee number |
| One Supabase project shared with the apparel inventory app, separated by schema, bucket and function name | One project to pay for and administer; `docs/OPERATIONS.md` has the limits of that separation and the fallback |
| Jotform intake by webhook plus a backfill through Jotform's REST API | Live data, no refresh button |
| Licence numbers and expiry, signatures, initials and street addresses are never imported; the licence class is | Personal-information rules; many roles need a CDL |
| Resumes are copied into Supabase Storage and served by signed URL | Managers must not need Jotform logins |
| Static HTML and JavaScript frontend on GitHub Pages | No build server needed |
| Status, notes, offers and positions live only in Supabase; Jotform stays the record of the raw submission | One place to change things |
| Paper applications are typed into the tracker with a scan attached, not re-entered into Jotform | They should sit in the same pipeline and reports; a Jotform re-entry would forge a submission |
| Records start 2026-10-01; contact details and files are kept six months; good leads up to twelve | `docs/DATA-GOVERNANCE.md` |
| Everyone with a seat in the Rexius Supabase organization may see applicant data in the dashboard (2026-10-26), on stated conditions | README "People with dashboard access" |
| Claude summarises and surfaces; it never scores or ranks applicants | `notes/2026-10-29-phase-9-decisions.md` |
| The Claude Console organization, key and bill belong to Rexius | Same reason the GitHub organization does |

Smaller decisions are recorded with the change that made them in `docs/change-history.md`.

## 6. Out of scope

- Scoring, ranking, recommending or rejecting applicants, or any automatic stage change.
- Storing wages, offer letters, or anything on the never-stored list.
- Writing to Jotform, or creating positions from the careers page.
- Sending email or text to applicants. The contact log records what staff did elsewhere; the
  translator produces text for staff to send themselves.
- Reading resumes with Claude. A resume can hold never-stored fields; adding this is a decision
  for HR.
- The other Jotform forms in the account (Internal Employment Application 2026, Employment
  Application: QR Card, Employment Application 2025, Referral Application).
- Onboarding, payroll, or anything after the hire.

## 7. Delivery history and what is open

Built in phases, each one pull request:

| Phase | Delivered | Status |
| --- | --- | --- |
| 0 Prototype | Artifact tracker proving data and mappings (`reference/prototype-tracker.html`) | done |
| 1 Spec | Planning document | done |
| 2 Repo and Supabase setup | Layout, config, schema `recruiting`, README manual steps | done |
| 3 Schema and roles | Tables, enums, RLS, helpers, seeded stages and positions | done |
| 4 Backfill | `scripts/backfill/`, private bucket | done |
| 5 Webhook | Edge Function `recruiting-jotform-webhook` | done, merged 2026-10-27 |
| 6 Frontend and login | `web/` tracker | done |
| 7 Positions, channels, documents, reports | Positions UI, postings and spend, aliases, offers, referrals, library, Reports | done, merged 2026-10-26 |
| 8 Hosting and invites | GitHub Pages workflow, invite and reset flow | done, site live 2026-10-27 |
| 9a Market check | Edge Function `recruiting-market-check` | done, merged 2026-10-30 |
| 9b Applicant summaries | Edge Function `recruiting-applicant-summary`, reply translator | done, merged 2026-11-03 |

About thirty smaller changes followed; `docs/change-history.md` has one entry for each.

**Open product questions** (ask only when the work needs the answer):

- Whether managers should eventually leave feedback through a fuller interface (the table and a
  simple form exist).
- Department and hiring manager per position, for the positions data.
- Whether managers should be limited to their own location.
- Whether the inventory app needs anything beyond the shared-user convention.
- When sign-in moves into the Rexius company app, and what happens to the testing-window
  relaxations then.

What is planned or proposed next is in `ROADMAP.md`.
