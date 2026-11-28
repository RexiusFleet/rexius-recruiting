# Architecture

How Rexius Recruiter is built today, and which file is responsible for what. Read from the
repository on 2026-11-28. Plans and proposals are in `ROADMAP.md`, not here.

## 1. The whole thing

```
 Applicants                Staff and managers (browser)
     │                               │
     ▼                               ▼
  Jotform forms            GitHub Pages: static site from web/
     │ webhook             (public files; holds only the project URL
     │                      and publishable key)
     ▼                               │ supabase-js: Auth, Data API, Storage, Functions
┌───────────────────────── Supabase project "AM Projects" ─────────────────────────┐
│  (shared with the apparel inventory app; this app's parts shown)                  │
│                                                                                    │
│  Edge Functions (Deno)            Postgres, schema `recruiting`                    │
│   recruiting-jotform-webhook ──▶   tables + row-level security                     │
│   recruiting-users                 views (manager view, reports)                   │
│   recruiting-applicant-summary     triggers (history, guards, retention)           │
│   recruiting-market-check    ◀──   pg_cron daily jobs ──pg_net──▶ functions        │
│   recruiting-national-check        Vault (function URL + shared secret)            │
│   recruiting-careers-sync                                                          │
│   recruiting-retention            Storage: private bucket `recruiting-files`       │
│   recruiting-form-dropdowns       Auth: `auth.users` (shared), TOTP                │
└──────────┬──────────────────────────────┬──────────────────────┬──────────────────┘
           ▼                              ▼                      ▼
      Jotform API                  Anthropic API          rexius.com careers feed
  (submissions, files,          (market checks, summaries,     (read only)
   dropdown options)             translation; web search)
```

There is one hosted environment: production. Development happens on a local Docker copy of the
Supabase stack with invented data. There is no staging environment.

## 2. Frontend

Plain HTML, CSS and JavaScript in `web/`, no framework and no build step. `web/index.html` loads
`@supabase/supabase-js` 2.118.0 and jsPDF 4.2.1 from pinned jsDelivr URLs with integrity hashes,
and carries the page's Content-Security-Policy. Pages are chosen by URL hash.

| File | Responsible for |
| --- | --- |
| `app.js` | Supabase client, sign-in gate, routing, Applications page, drawer, all application writes, CSV export, paper-application form; exposes `window.RR` to the other scripts |
| `security.js` | A user's own authenticator devices |
| `users.js` | Admin Users page, through the function `recruiting-users` |
| `positions.js` | Positions, openings, aliases, postings and spend, drift check, careers box, market checks |
| `documents.js` | Document library |
| `reports.js` | Reports over the `report_*` views, with CSV export |
| `summary.js` | Applicant summaries, translator, the manager's translation display |
| `file-viewer.js` | In-app viewer for PDFs, images and Word files (sandboxed frame) |
| `pdf-kit.js`, `application-pdf.js`, `market-report.js` | PDFs built in the browser |
| `update-check.js` | Offers a restart when a newer deploy is live; never reloads on its own |
| `config.js` | Project URL and publishable key. Committed with the local stack's values; the deploy workflow writes the hosted values |
| `theme.js`, `theme-early.js`, `styles.css` | Light and dark appearance |

The page is a convenience layer. It decides what to show; the database decides what is allowed.

## 3. Backend

**Database.** Postgres in Supabase, everything in schema `recruiting`: 25 tables, the manager
view, eight report views, about twenty triggers. Access is by row-level security keyed on
`recruiting.current_role()`. `docs/DATA-MODEL.md` and `docs/SECURITY-PRIVACY.md` describe it;
`supabase/migrations/` is the source.

**Auth.** Supabase Auth, email and password plus TOTP. `auth.users` is shared with the other app;
this app's membership and roles are in `recruiting.profiles`.

**Storage.** One private bucket, `recruiting-files`, read through five-minute signed URLs.

**Edge Functions** (`supabase/functions/`), all Deno, all with Supabase's token check off and
their own check inside:

| Function | Called by | Does | Calls out to |
| --- | --- | --- | --- |
| `recruiting-jotform-webhook` | Jotform (shared secret) | Imports one new submission and its files | Jotform |
| `recruiting-form-dropdowns` | Page (any role) | Reads the forms' position dropdowns live | Jotform |
| `recruiting-users` | Page (admin) | Adds people, roles, temporary passwords, two-factor reset, removal | Supabase Auth admin API |
| `recruiting-applicant-summary` | Page (admin, hr) | Summary of one application; reply translator | Anthropic |
| `recruiting-market-check`, `recruiting-national-check` | Page (admin, hr); the daily job and a trigger for the first | Pay and demand references for a position | Anthropic with web search |
| `recruiting-careers-sync` | Daily job; page (admin, hr) | Keeps positions in step with rexius.com job pages | rexius.com |
| `recruiting-retention` | Daily job only | Deletes files of applications past retention | none |

Shared rule modules in `supabase/functions/_shared/` are plain JavaScript so Node scripts and
tests can import them: `clean.mjs` (import cleanup), `download.mjs` (file copy guard),
`careers.mjs` (sync rules), `market-links.mjs` (link checks).

**Scheduled work.** Four pg_cron jobs run daily (contact purge, file purge, market checks, careers
sync). The three that need a function call it through pg_net, reading the function URL and a
shared secret from Supabase Vault.

**Scripts** (`scripts/`), run by a developer: the migration runner (`db-migrate.mjs`), the
backfill, admin and profile helpers, the unmatched purge, tests, stub servers, PDF samples, the
Pages version stamp, and the one-off Spanish form clone.

## 4. Data flows

1. **Application in:** Jotform → webhook → `applications` (+ triggers) → files to Storage.
   `docs/JOTFORM-INTEGRATION.md`.
2. **Staff work:** browser → Data API under the user's token → tables, with triggers writing
   history. Files open through signed URLs.
3. **Summary:** browser → function → allowlisted answers and position text to Anthropic →
   `applicant_summaries`. No name or contact details leave. `docs/applicant-summary-rules.md`.
4. **Market check:** browser or daily job → function → position details to Anthropic with web
   search → `market_checks`. No applicant data.
5. **Careers sync:** daily job → function → rexius.com feed → `careers_pages`, position status,
   advertised pay.
6. **Retention:** daily job nulls contact details in SQL; a second job has the retention function
   delete files.
7. **Deploy:** push to `main` → GitHub Actions → GitHub Pages. `docs/DEPLOYMENT.md`.

The app sends no email or text to applicants. Email from Supabase Auth (invites, resets) is
switched off in the page during the testing window.

## 5. Security boundaries

- The browser and everything in `web/` is untrusted and public.
- The Data API boundary is row-level security. The publishable key grants nothing.
- Edge Functions and scripts holding the service-role key are trusted and bypass every policy,
  for both apps in the project.
- Anyone with a seat in the Supabase organization is inside the boundary (decision of
  2026-10-26).
- Jotform, Anthropic and GitHub each hold part of the picture under their own access control.

## 6. Logging and monitoring

Edge Functions write to their console (IDs, counts, token usage), visible in the Supabase
dashboard. pg_cron keeps its run log. Careers sync and market checks record each run in a table,
and staff see a notice when the file purge is behind. GitHub emails the committer when a workflow
fails.

There is no alerting, no uptime check, no error reporting from the browser, and nothing that
notices a missed Jotform delivery.

## 7. Why it is built this way

| Choice | Reason | Recorded in |
| --- | --- | --- |
| Supabase and a static site instead of a Claude artifact | Separate logins and roles for HR and managers | `SPEC.md` |
| No framework, no build | Nothing to maintain or host beyond files; any developer can read it | `SPEC.md` |
| One Supabase project for two apps | One project to run; separated by schema, bucket and function prefix | `docs/OPERATIONS.md` |
| Own migration runner | `supabase db push` keeps one history per project and would break the other app | README "Two repos, one project" |
| Webhook re-fetches the submission | The posted body cannot be trusted; one cleanup path for webhook and backfill | `docs/JOTFORM-INTEGRATION.md` |
| Curated view for managers | Column-level restriction that the page cannot bypass | `docs/database-conventions.md` |
| PDFs made in the browser | Jotform's PDF shows never-stored fields; server conversion needs an outside service | `docs/change-history.md` |
| Anthropic's server-side web search | No scraping code of our own | `notes/2026-10-29-phase-9-decisions.md` |

The reasoning behind the choice of Supabase and GitHub Pages over alternatives was made in
planning conversations that are not in the repository; only the outcome above is recorded.

## 8. Known limits and technical debt

- One environment. A migration or function is first exercised for real in production.
- No automated tests of the page or of any Edge Function handler (`docs/TESTING.md`).
- `web/app.js` is about 1,800 lines in one file.
- `README.md` is about 2,500 lines, mostly a build log by phase.
- Sign-in is in a declared testing state (`docs/SECURITY-PRIVACY.md`).
- The site shares its web origin with the organization's other Pages sites.
- Integrity and concurrency limits: `docs/DATA-MODEL.md` section 5. Integration gaps:
  `docs/JOTFORM-INTEGRATION.md` section 6.
