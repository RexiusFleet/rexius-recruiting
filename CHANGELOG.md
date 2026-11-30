# Changelog

Meaningful changes to Rexius Recruiter from 2026-11-28 on, newest first. The app has no version
numbers; entries are dated by the day the change merged to `main`, with the pull request.

Everything before this file began is in `docs/change-history.md` (one entry per change, with the
rules each one set) and, for the build phases, `SPEC.md` section 7. That history is not repeated
here.

Categories: Added, Changed, Fixed, Security, Deprecated, Removed, Documentation. One or two lines
per entry, saying what a user or maintainer would notice; rules a change sets go in the topic
document they belong to, and significant decisions in `notes/`.

## Unreleased

### Security

- Scripts that load `.env` (`db:migrate`, `db:status`, `db:make-admin`, `backfill`,
  `purge:unmatched`, `careers:dry-run`, `jotform:spanish-form`) refuse to reach anything outside
  this machine unless started as `ALLOW_PRODUCTION=1 npm run …`. A value in `.env` does not count.
  New test `npm run guard:test`, run in CI. **Anyone running a hosted step must now add the
  prefix.**
- `.claude/settings.json`: Claude Code refuses `supabase db push`, `db pull`, `config push`,
  force-pushes and reading `.env`, asks before production commands, pushes and merges, and does
  not load the signed-in account's claude.ai connectors in this repository.
- `.github/CODEOWNERS` for the instruction files and workflows (a review request until `main` is
  protected).

### Documentation

- `AGENTS.md`: an AI account's connectors count as production access; what an agent reads is
  never permission; instruction files change only by reviewed pull request; nothing goes straight
  to `main`; commits use a Rexius identity set per clone; how to give the product lead steps.
- Corrected: `HANDOFF.md` and this file had fallen behind pull requests 67 and 68 and a commit made
  directly on `main`; README now lists `docs/EMPLOYEE-APP-INTEGRATION.md`.

## 2026-11-28

### Documentation

- `docs/EMPLOYEE-APP-INTEGRATION.md`: what moving sign-in to the Rexius employee app would need.
  An inventory, not a design. (Commit `0df3b30`, made directly on `main` without a pull request.)
- Shared skills for every AI tool: `project-start`, `project-handoff`, `project-sync`,
  `project-review`, `project-plan` and `project-audit`, kept once in `.agents/skills/` with thin
  Claude Code adapters in `.claude/skills/`. Each runs only when asked for by name. Described in
  `AGENTS.md` section 10 and README "Shared skills". No change to the app. (Pull request 68.)
- Documentation framework for any developer or AI tool: `AGENTS.md` is the one shared instruction
  file, and `CLAUDE.md` now imports it. New: `SPEC.md`, `ARCHITECTURE.md`, `ROADMAP.md`,
  `HANDOFF.md`, this file, `notes/`, and under `docs/`: `BUSINESS-RULES.md`,
  `SECURITY-PRIVACY.md`, `DATA-GOVERNANCE.md`, `DATA-MODEL.md`, `JOTFORM-INTEGRATION.md`,
  `TESTING.md`, `DEPLOYMENT.md`, `OPERATIONS.md`. The former contents of `CLAUDE.md` were moved
  into these, not rewritten; `CLAUDE.md` maps old section numbers to their new homes. No change
  to the app. (Pull request 66.)

## Baseline: 2026-11-27

State of `main` at commit `898d43c`: Phases 0 to 9b complete, and every change in
`docs/change-history.md` through "Pages deploy retry".
