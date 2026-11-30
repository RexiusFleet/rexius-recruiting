# Database conventions

Rules every migration in `supabase/migrations/` follows. Phase 2 established them; later phases
must not drift from them without updating this file.

## Schema and ownership

- Everything the app owns is in schema `recruiting`: tables, views, enums, functions, triggers.
  Nothing is created in `public`, or in `apparel`, the schema of the inventory app sharing the
  project (its tables moved there from `public` on 2026-10-27).
- `auth.users` is shared with the inventory app. Each app has its own `profiles` table in its own
  schema; a person can have a row in both.
- Storage uses the private bucket `recruiting-files`, created by migration (`insert into
  storage.buckets … on conflict do update`) with policies on `storage.objects` named like table
  policies (`"recruiting-files: app users can read files"`). `authenticated` has a `select` policy
  (anyone with a profile, so signed URLs work for managers too) and an `insert` policy limited to
  admin and hr and to the `manual/` prefix (scans of paper applications); everything else is
  written by `service_role` (backfill, webhook), which bypasses RLS. A new prefix gets its own
  policies that name the prefix, never a bucket-wide write. Nothing in the `storage` schema is
  altered. Edge Functions are prefixed `recruiting-`.

## Grants

Objects in a custom schema are invisible to the Data API until granted, so every migration grants
explicitly. There are no default privileges set on the schema; forgetting a grant fails closed.

| Role | Gets |
| --- | --- |
| `anon` | Nothing. Not even `usage` on the schema. The frontend always sends a signed-in user's JWT |
| `authenticated` | `usage` on the schema; `select`/`insert`/`update`/`delete` on tables as the feature needs; `execute` on helper functions. RLS filters the rows |
| `service_role` | `all` on tables; `execute` on functions. Used only by the backfill script and Edge Functions, never by the browser |

Functions are executable by `public` by default in Postgres. Every function the app creates does
`revoke execute … from public` and then grants `authenticated` and `service_role` as needed.

## Row-level security

- `alter table … enable row level security` appears in the same migration that creates the
  table, before any grant on it.
- Policies are written `to authenticated` and use `recruiting.current_role()`, which returns
  `admin`, `hr`, `manager`, or null (no profile). Null means no access everywhere.
- Policy names are `"<table>: <who> can <verb> <what>"` so `pg_policies` reads as a sentence.
- Role matrix (from CLAUDE.md section 7):
  - `admin`: read and write everything, including `profiles`.
  - `hr`: read and write everything except `profiles`.
  - `manager`: read only, and only through curated views that omit notes, offers, and the raw
    `answers` JSON. Managers get `select` on those views and nothing on the underlying tables.
- Helper functions used inside policies are `security definer` with `set search_path = ''` and
  fully schema-qualified references, so they can read `profiles` without recursing through its
  own policies and cannot be hijacked by a malicious search path.

## Shared project

The inventory app shares the Supabase project from its own, unrelated repository. This repo
applies migrations with `npm run db:migrate` (`scripts/db-migrate.mjs`), which records them in
`recruiting.schema_migrations`, and never with `supabase db push`, which would write to the
CLI's project-wide history table and break the inventory app's pushes. Never run `supabase
config push` either; project-wide settings are changed in the dashboard. README.md, "Two repos,
one project", has the reasoning.

Consequences for writing migrations: each file runs in one transaction (so no `create index
concurrently` or other statements that refuse to run inside a transaction; an enum value added
with `alter type … add value` cannot be used in the same file), plain SQL only (no psql
meta-commands), and a file is never edited after it has been applied (the runner stores a
checksum and warns).

## Naming

- Migrations: `YYYYMMDDHHMMSS_short_description.sql`, lower snake case. Once a migration has been
  pushed to the hosted project it is never edited; write a new one.
- Tables plural, columns snake case, timestamps `timestamptz` ending in `_at`, foreign keys
  `<table singular>_id`.
- Enums are `recruiting.<thing>` (`user_role`, `position_status`, `posting_channel`, `file_kind`,
  `contact_kind`, `contact_direction`, `offer_outcome`, `feedback_verdict`, `document_kind`).
  Stages are a table, not an enum, because admins edit them.
- Helper functions: `current_role()` (role or null), `is_staff()` (admin or hr),
  `set_updated_at()` (trigger), `first_stage_id()`, `role_rank()`. Policies use the first two
  only; a new helper needs a reason in its comment.

## Triggers and views

- Derived rows are written by triggers, not by the app or the importer: `application_status`
  and the first `status_history` row on application insert; a `status_history` row and
  `stage_since` on every stage change. Trigger functions are `security definer` with
  `set search_path = ''`, and the tables they write get no insert grant for `authenticated`
  where the app has no business writing them (`status_history`).
- Curated views (`applications_for_managers`) run with the owner's privileges on purpose, so
  managers can read through tables they have no policy on. The view's `where` clause is
  therefore the access check and must call `recruiting.current_role()`. Mark such views
  `security_barrier`. Never add a restricted column (notes, `answers`, offers, wages) to one.
  `applications_for_managers.translation` is not one: it holds English translations of answers
  the view already shows, filtered on the `manager` flag the summary function sets per answer
  (Phase 9b); summaries themselves never reach a manager. `position_suggestions` is built the
  same way but its `where` clause is `recruiting.is_staff()`: it lists which applications'
  summaries named a position, for admin and hr only.
- Tables with `updated_at` get a `before update` trigger calling `set_updated_at()`.

## Seed data

- Reference data the app needs to function (stages, forms, positions) is seeded by a migration
  with `on conflict do nothing` guards, so it reaches the hosted project with the schema.
- Development data (test users, sample applications) lives only in `supabase/seed.sql`, which
  the local stack loads on `db reset` and the hosted project never sees. Sample people and
  employers are invented.

## Personal information

CLAUDE.md section 5 is binding. In the database that means: no column anywhere for Social
Security numbers, bank details, dates of birth, government IDs, wages, or signed offer letters;
driver licence, signature, and initials answers are dropped before `answers` is written; resumes
and scans of paper applications are private objects in Storage served through short-lived signed
URLs. A scan is stored as an image only, and staff black out those fields before uploading it.

## Local validation before pushing

Before `npm run db:migrate` against the hosted project, apply the new migration to the local
stack (`npx supabase db reset` with Docker) and run `scripts/test-policies.sql` (command in the
README); add checks for every new table or policy so each role is exercised. Where a feature is
reachable through the Data API, also sign in locally as each `*@local.test` user and hit the
endpoint. Phases 2 and 3 were checked that way.
