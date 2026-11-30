# Deployment

How a change reaches production, in what order, and what stands in the way of a mistake. Read
from the workflows and scripts on 2026-11-28. Of the hosted settings, only the repository's visibility and branch protection were read (from
GitHub's public API); every other setting says "not verified". The step-by-step commands are in
`README.md` "Manual steps in Supabase".

## 1. What production is

| Part | Where | Changed by |
| --- | --- | --- |
| The site | GitHub Pages, https://rexiusfleet.github.io/rexius-recruiting/ | A push to `main` that touches `web/` |
| The database | Supabase project `hibjqcgitqtgmkurghlw`, schema `recruiting` | `npm run db:migrate` from a developer's machine |
| Edge Functions | Same project | `npx supabase functions deploy <name> --no-verify-jwt` from a developer's machine |
| Secrets and settings | Supabase dashboard | An organization Administrator, by hand |

The repository is `RexiusFleet/rexius-recruiting`, default and production branch `main`. Only the
organization's owners hold admin on the repository, so Pages settings, repository variables and
branch protection are theirs to change.

## 2. Order of a release

Merging publishes the site within minutes, and the site assumes the database and functions it
talks to are already current. So:

1. **Tests** pass on the pull request (`docs/TESTING.md`).
2. **Migration** applied to the hosted project: `ALLOW_PRODUCTION=1 npm run db:status`, then
   `ALLOW_PRODUCTION=1 npm run db:migrate` (without the prefix both refuse to leave this machine).
   Each file runs in one transaction and is recorded in `recruiting.schema_migrations`.
3. **Edge Functions** the change touches, deployed.
4. **Secrets** the change needs, set by an Administrator.
5. **Merge** the pull request. The site publishes.
6. **Check** the live site, and record in the pull request what was applied and when.

A pull request that needs steps 2 to 4 says so, in order, in its description. Steps 2 to 5 each
need the product lead's go-ahead for that release; an AI agent does none of them on its own
(`AGENTS.md` rule 13).

## 3. The site

`.github/workflows/pages.yml`, on a push to `main` touching `web/`, `scripts/pages/` or the
workflow itself, or run by hand:

1. Checks out the repository.
2. Overwrites `web/config.js` with the hosted project URL and the publishable key from the
   repository variable `SUPABASE_PUBLISHABLE_KEY`. It stops if the key is empty, looks like a
   secret key, or either value has unexpected characters.
3. Stamps the version for the update prompt.
4. Uploads the `web/` folder as it is and publishes it, with one retry.

Nothing is built. Actions are pinned by commit.

**What is published.** Exactly the contents of `web/`: the HTML, CSS and scripts, `assets/`,
`config.js`, `version.json`, and `web/README.md`. Nothing outside `web/` is served by the site:
not `docs/`, `notes/`, `supabase/`, `scripts/` or the root documents. Test fixtures and seed data
are outside `web/`.

Two things follow that are easy to get wrong:

- **Everything in `web/` is public and readable by anyone**, signed in or not, including every
  script. Nothing confidential, and no privileged key, may ever be placed there. The sign-in
  screen protects data, not code.
- **The repository itself is also public** (checked 2026-11-28), so every other file is readable
  on GitHub too. Not being published by Pages does not make a file private.

## 4. The database

- `scripts/db-migrate.mjs` applies pending files oldest first, each in a transaction, under an
  advisory lock, and warns if an applied file's checksum changed. It connects with
  `SUPABASE_DB_URL` from a gitignored `.env`.
- `npm run db:print` prints the same SQL for pasting into the dashboard's SQL Editor when the
  connection string is not available.
- Never `supabase db push` or `supabase config push` (`docs/OPERATIONS.md`).
- A migration is written to be safe to apply before the site that uses it is published. When that
  is impossible, the pull request says the two must go together and in which order.
- There are no down-migrations. Undoing a schema change means writing a new migration.
- A migration that touches anything outside schema `recruiting` (extensions, `storage`, `cron`,
  `auth`) affects the other app and needs agreeing first.

## 5. Rollback and recovery

| Failure | Detection | Recovery |
| --- | --- | --- |
| Site deploy fails | GitHub emails the committer; the Actions tab | Re-run the workflow. The previous site stays up meanwhile |
| A bad site change is published | Someone notices | Revert the commit on `main`; the workflow republishes |
| A migration fails | The runner stops; the transaction rolls back | Fix with a new file |
| A migration succeeds but is wrong | Someone notices | A new migration. Data it destroyed comes back only from a backup |
| A function deploy is bad | Function logs; someone notices | Redeploy the previous version from its commit |
| Data lost or damaged | Someone notices | Supabase backups, if on. **Not verified:** whether the project has daily backups or point-in-time recovery, how far back, and who may restore. A restore is project-wide and would roll back the other app's data too. Storage objects are not part of a database restore |

No restore has been rehearsed.

## 6. Safeguards: what is enforced and what is only written down

| Safeguard | Status |
| --- | --- |
| Tests run on every pull request | Enforced by workflow |
| Tests must pass before merging | **Not enforced.** `main` is not a protected branch, has no required checks, and the repository has no rulesets (read from GitHub's API on 2026-11-28) |
| Changes reach `main` only by reviewed pull request | **Convention.** Anyone with write access can push straight to `main`, which deploys |
| Deploy needs approval | **None.** A push to `main` deploys. The `github-pages` environment could carry required reviewers; not verified |
| A secret key cannot be deployed to the site | Enforced by workflow for the common key formats |
| Workflow permissions are minimal | Enforced: read contents, write Pages |
| Production migrations need approval | **Convention**, with a guard against accidents: the scripts refuse a hosted target unless started with `ALLOW_PRODUCTION=1`. Anyone holding the connection string can still run them |
| Function deploys need approval | **Convention.** Anyone with a Developer seat and the CLI can deploy |
| Destructive migrations get a second look | **Convention** |
| AI agents do not push, merge or deploy unasked | **Convention** (`AGENTS.md`), plus whatever the tool's own permission prompts enforce |

Recommended, for the organization's owners to decide (`ROADMAP.md`): a ruleset on `main` requiring
a pull request and the two test jobs; required reviewers on the `github-pages` environment; a
second person able to do each production step.
