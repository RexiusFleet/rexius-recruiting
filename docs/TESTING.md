# Testing and development environments

How to run and check a change without touching real applicants' information, what the automated
tests cover, and what they do not. Last updated 2026-11-28. Test counts were read from the test
files; the tests were not run to write this document.

## 1. Environments that exist

| Environment | What it is | Data | Who may use it |
| --- | --- | --- | --- |
| **Local stack** | Supabase's Docker stack on the developer's machine, plus `web/` served on localhost:3000 | Invented: `supabase/seed.sql` | Anyone working on the code |
| **CI** | GitHub Actions on every pull request and on `main`: the same local stack, started fresh | Invented | Automatic |
| **Production** | The hosted Supabase project and the published site | Real applicants | Staff through the app; developers only when an assignment authorises a specific step |

There is no staging environment and no demo mode of the hosted site. A migration or Edge Function
is first exercised with real data when it is applied to production. `ROADMAP.md` has this as a
gap.

## 2. Running locally with invented data

Needs Node 22 or newer and Docker.

```sh
npm install
npx supabase start          # local Postgres, Auth, Storage on 127.0.0.1
npx supabase db reset       # applies every migration, then supabase/seed.sql
npm run serve               # http://localhost:3000, already pointed at the local stack
```

The seed creates four sign-ins, all with the password `localdev-password`, which exists only on
the local stack:

| Email | Role |
| --- | --- |
| `admin@local.test` | admin |
| `hr@local.test` | hr |
| `manager@local.test` | manager |
| `nobody@local.test` | none; must see nothing |

and five invented applications (`@example.com` addresses, 555 numbers) in different stages, with a
referral, contacts, postings, spend, market checks, openings and summaries.

Edge Functions run locally with `npx supabase functions serve --env-file supabase/functions/.env`
(copy `supabase/functions/.env.example`; its dummy values are the point). Three stand-ins replace
the outside services, so nothing real is called and nothing is spent:

| Stand-in | Replaces | Start |
| --- | --- | --- |
| `scripts/webhook-test/stub-jotform.mjs` | api.jotform.com, with one invented submission and file | `npm run webhook:stub` |
| `scripts/summary-test/stub-anthropic.mjs` | The Anthropic API; modes for refusal, bad JSON, auth and rate-limit errors | `npm run summary:stub` |
| `scripts/careers-sync/stub-site.mjs` | rexius.com careers feed | `npm run careers:stub` |

README steps 14 to 16 have the exact commands and expected answers for each.

**Do not fill the local stack from the real Jotform account.** README step 9 ends by showing how;
that was the practice while the app was being built and is superseded by `AGENTS.md` section 2.
If a task cannot be done on invented data, say so and ask.

A local test cannot send anything to an applicant: the app has no sending code, and the local
stack's Auth email goes to a local mail catcher.

## 3. Automated tests

| Command | Cases | Covers | Needs |
| --- | --- | --- | --- |
| `npm run backfill:test` | 22 | Import cleanup per form, never-import fields, licence-class guard, dates and the Eastern clock; file download allowlist, redirects, size cap, key never sent off-host | Nothing |
| `npm run careers:test` | 28 | Careers feed parsing, pay-line reading, the sync's planning rules | Nothing |
| `npm run market:test` | 8 | Market-check link classification | Nothing |
| `npm run guard:test` | 7 | The production guard: local and hosted addresses told apart, refusal without `ALLOW_PRODUCTION=1` in the shell, a value set later (as `.env` would) ignored, no credential printed | Nothing |
| `npm run csp:check` | 3 | Integrity hashes and the frame-script hash in `web/index.html` | `npm install` |
| `scripts/test-policies.sql` | about 315 | Access as admin, hr, manager, no profile, password-only session, temporary password, `anon` and `service_role`, for every table, view and storage prefix; triggers and guards; every table has RLS on; every privileged function pins its search path; the manager view's column list is pinned | Local stack, fresh `db reset` |

Run the policy checks right after a reset (their row counts assume the seed):

```sh
docker exec -i supabase_db_rexius-recruiting psql -U postgres -d postgres -v ON_ERROR_STOP=0 -f - < scripts/test-policies.sql
```

Every line should begin `PASS`. In a git worktree the container name follows the folder; find it
with `docker ps --format '{{.Names}}' | grep supabase_db_`.

`.github/workflows/tests.yml` runs all six on every pull request and on `main`, with no secret
and no contact with the hosted project. Passing is not required before merging unless a
repository owner turns that on (`docs/DEPLOYMENT.md`).

There is no linting, no type checking, no browser test and no end-to-end test.

## 4. What is not tested automatically

| Area | Today |
| --- | --- |
| The page (`web/`): sign-in, filters, drawer, exports, phone layout | Checked by hand in a browser against the local stack, as each of the four users |
| Edge Function handlers (webhook, users, summary, market, careers, retention) | By hand with the stand-ins. The rules they share (`_shared/*.mjs`) are unit-tested; the handlers are not |
| Signed URLs through the real Storage API | By hand |
| pg_cron, pg_net and Vault wiring | Only on production |
| Two people editing at once | Not tested |
| Hosted settings (Auth, exposed schemas) | The curl check in README step 5, by hand |

## 5. Scenarios worth automating

Recommendations, not existing tests. "Partly" means a related check exists.

| Scenario | Covered now |
| --- | --- |
| An authorised user signs in and sees their role's data | Database side yes (policy checks); through the page no |
| A user without a profile, or with a password-only session, sees nothing | Database side yes |
| Manager cannot read notes, offers, answers, reports | Yes |
| Removing a profile ends access | Partly: "no profile" is tested; the removal itself is not |
| Expired session | No |
| Intake from an invented Jotform payload, end to end | Cleanup yes; the webhook handler no |
| The same submission delivered twice | No (unique index exists; by hand on 2026-10-27) |
| Interrupted import and re-run | No |
| A form gains or loses a question | Partly: missing fields in cleanup tests |
| Two concurrent stage changes | No |
| Stage changes write history | Yes |
| Search, filters, CSV content and the formula guard | No |
| Export limited by role | Database side only |
| No never-stored field reaches the database | Yes, in cleanup tests and policy checks |
| Retention purge and good-lead exception | Partly: function reach, trigger refusal, lead trigger |
| Phone and desktop layout | No |
| Webhook down, then backfill catches up | No |
| Each scenario in `docs/BUSINESS-RULES.md` section 12 | Mostly no |

## 6. Rules

- Invented people only, in fixtures, seeds, stubs, screenshots and pull requests. Use
  `@example.com` or `@local.test` and 555 numbers.
- No fixture is made by blanking a real submission's values unless every value is replaced.
- A new table or policy gets checks in `scripts/test-policies.sql` in the same pull request.
- Report what was run and what was not. "Checked in the browser as hr and manager" is a result;
  "should work" is not.
