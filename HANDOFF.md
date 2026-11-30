# Handoff: where development stands

A snapshot for whoever picks the work up next. Rewrite it when it stops being true; do not append
a history (that is `CHANGELOG.md`). It describes `main`. Work on a branch is described in that
branch's pull request and folded in here when it merges.

**Last updated:** 2026-11-29, with the agent guardrails change.

## State of `main`

- The documentation framework (pull request 66), the six shared skills (pull request 68) and
  `docs/EMPLOYEE-APP-INTEGRATION.md` (commit `0df3b30`, pushed straight to `main`) landed on
  2026-11-28 and changed no code. The guardrails change after them added
  `scripts/lib/production-guard.mjs`, `.claude/settings.json` and `.github/CODEOWNERS`.
- **Hosted steps now need a prefix:** `ALLOW_PRODUCTION=1 npm run db:migrate` and the like.
  Without it the scripts refuse to leave this machine. The last change to the app was
  pull request 65 (Pages deploy retry, 2026-11-27); the last feature was position suggestions
  (pull request 64).
- The app is live and feature-complete through Phase 9b plus the later changes listed in
  `docs/change-history.md`.
- No feature work is in progress and no pull request is open, apart from any that edits this
  file.
- The repository is public and its documents describe known weaknesses; the product lead decided
  on 2026-11-28 that they stay in (`notes/2026-11-28-documentation-framework.md`).

## Not verified: check before relying on it

Nobody looked at the hosted project or the dashboards while writing this.

- Whether migrations `20261120000100` to `20261123000100` are applied to the hosted project, and
  whether `recruiting-careers-sync` and `recruiting-applicant-summary` were redeployed for
  position suggestions. The site that needs them is published. Check with `npm run db:status`
  (authorised) or in the SQL Editor.
- Hosted Auth settings (sign-up off, redirect URLs); last noted as "not re-checked" in November.
- Whether anyone besides the admin has been added as a user since 2026-11-19, and whether anyone
  has two-factor switched off.
- Whether HR's agreement to `docs/applicant-summary-rules.md` was given and to which version.

## Known problems

No open bug is recorded. Verified weaknesses and limits are listed where they belong:
`docs/SECURITY-PRIVACY.md` section 5, `docs/DATA-MODEL.md` section 5,
`docs/JOTFORM-INTEGRATION.md` section 6. The ones most worth knowing before touching anything:

- `main` is unprotected: a push to it publishes the site with no review or required test.
- The repository is public.
- Sign-in is in a declared testing state: two-factor can be off per person.
- An application deleted by an admin returns on the next backfill.
- A missed Jotform delivery is silent.
- One person, one machine, one admin account run everything.

## Waiting on a decision

`ROADMAP.md` section 3 has the full list by owner. Nearest to blocking real use: HR's view on
retention and on deletion requests, and protection of `main`.

## Recommended next steps

1. Decide whether the repository stays public.
2. Ask a repository owner to protect `main`.
3. Verify the hosted project matches `main` (first bullet under "Not verified").
4. Add a second admin.
5. Then the approved feature: the Market history report.

## For the next developer or agent

- Read `AGENTS.md` first. The release order (migration, functions, then merge) is the rule most
  easily broken, and merging is deploying.
- The Supabase project is shared with another app. Never `supabase db push` or `config push`.
- Before changing a feature, read its entry in `docs/change-history.md`.
- Fetch before branching; a local `main` can be well behind `origin/main`.
- Tests: `npm run backfill:test`, `careers:test`, `market:test`, `csp:check`, `guard:test`, and
  `scripts/test-policies.sql` on a freshly reset local stack. The five npm tests passed on
  2026-11-29; the policy checks were not run then (no database change).
- Not done by the guardrails change, and still open: a repository-level git identity on each
  clone (`git config --local user.email`), equivalent permission settings for Codex and
  Antigravity, and confirming the owner named in `.github/CODEOWNERS`.
