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

### Documentation

- Shared skills for every AI tool: `project-start`, `project-handoff`, `project-sync`,
  `project-review`, `project-plan` and `project-audit`, kept once in `.agents/skills/` with thin
  Claude Code adapters in `.claude/skills/`. Each runs only when asked for by name. Described in
  `AGENTS.md` section 10 and README "Shared skills". No change to the app.

## 2026-11-28

### Documentation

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
