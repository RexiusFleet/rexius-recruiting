# Documentation framework for any developer or AI tool (2026-11-28)

**Decided by:** product lead (assignment); the document set awaits their review
**Status:** proposed until committed

## Decision

The repository, not any tool's conversation history, is the project's memory. `AGENTS.md` is the
single shared instruction file. Tool-specific files import it and add only what is particular to
the tool. Each kind of knowledge has one home (the table in `AGENTS.md` section 3).

## Why

Development moves between AI tools with separate usage limits, and the app must stay maintainable
by Rexius whoever or whatever built it. Until now the whole brief lived in `CLAUDE.md`, which
other tools do not read.

## What was done with the earlier brief

`CLAUDE.md` was the project brief, about 220 lines. Its content was moved, not rewritten: product
scope and decisions to `SPEC.md`; working conventions to `AGENTS.md`; the Jotform field map and
cleanup rules to `docs/JOTFORM-INTEGRATION.md`; the personal-information rules to
`docs/DATA-GOVERNANCE.md`; the data model to `docs/DATA-MODEL.md`; roles to
`docs/SECURITY-PRIVACY.md`; the Phase 9 decisions to a note here. Code comments and older
documents still cite "CLAUDE.md section N", so `CLAUDE.md` keeps a table mapping each old section
to its new home. Source comments were not edited, because the assignment excluded code changes.

## Considered and not chosen

- **Renaming `CLAUDE.md` to `AGENTS.md` and symlinking.** Loses the place for Claude-specific
  notes, and symlinks behave differently across systems.
- **Folding `docs/change-history.md` into `CHANGELOG.md`.** Its entries carry rules, and many
  files point to it. It is frozen as the record to 2026-11-27; `CHANGELOG.md` starts after.
- **Creating `GEMINI.md`, Cursor rules and Copilot instructions now.** None exists, and a file
  that only repeats `AGENTS.md` is a second copy to keep true. Add a pointer file when a tool is
  actually used here and shown not to read `AGENTS.md`.
- **Rewriting `README.md`.** It is the working runbook; only its introduction changed.

## New rules introduced, for confirmation

These were not in any earlier record and are in force as working practice until confirmed or
changed (`ROADMAP.md` section 3):

- Development and testing use invented data only. Earlier practice backfilled real applications
  into the local stack.
- Repository access does not imply production access; each production step is authorised per
  assignment.
- Branches are named `<tool>/<topic>`.

## Open

- Whether Codex, Antigravity and other tools pick up `AGENTS.md` in this repository has not been
  tested here.
- Which AI tools Rexius approves for its code.
- Whether the repository should remain public. Decided by the product lead on 2026-11-28: the
  weakness findings stay in the documents either way, because the code they describe is already
  public and the findings are needed to maintain the app.
