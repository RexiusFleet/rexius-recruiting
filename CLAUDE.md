@AGENTS.md

# Claude Code: what is particular to this tool

The shared instructions are in `AGENTS.md`, imported above. Everything a person or another AI tool
also needs belongs there or in the documents it lists, never here. This file holds only what
applies to Claude Code and the Claude desktop app.

## Claude-specific notes

- `.claude/launch.json` starts `npx serve web` on port 3000 for the app's built-in browser
  (configuration name `web`). The page talks to the local Supabase stack, so start that first
  (`docs/TESTING.md`).
- Sessions usually run in a git worktree under `.claude/worktrees/`. A worktree has no `.env` and
  no Supabase link, which is the safe default: do not copy or symlink the developer's `.env` into
  one unless the assignment needs the hosted project and says so.
- `.claude/settings.json` is checked in. It refuses outright the three Supabase commands that
  would break the other app, a force-push, and reading `.env`; it makes Claude Code ask before any
  command that reaches the hosted project, pushes or merges; and it turns off the claude.ai
  connectors of whichever account is signed in, so a Jotform or Drive connector is not on hand in
  this repository. It backs up the rules in `AGENTS.md`; it does not replace them, and a shell
  command can be worded to slip past a pattern. A connector the desktop app attaches itself may
  still appear: `AGENTS.md` section 2 applies to it.
- Branches made here are named `claude/<topic>`.
- `.claude/skills/project-*/SKILL.md` are adapters only: each tells Claude Code to read the
  shared procedure in `.agents/skills/` (`AGENTS.md` section 10), and is set to run only when
  typed (`/project-start` and so on). Edit the procedure there, never here.
- Claude Code's per-user memory is a convenience for one person's sessions. Anything the project
  depends on goes in the repository, where every tool and person can read it.

## Where the old sections of this file went

Until 2026-11-28 this file was the whole project brief. Code comments, migrations, the README and
`docs/` still say "CLAUDE.md section N"; read those as follows. The full earlier text is in git
history (`git show 898d43c:CLAUDE.md`).

| Old section | Now in |
| --- | --- |
| 1 What we are building | `SPEC.md` sections 1 and 4 |
| 2 Decisions already made | `SPEC.md` section 5 |
| 3 Working conventions | `AGENTS.md` sections 4 to 8; `docs/OPERATIONS.md` for the shared project |
| 4 Jotform sources, field map, value cleanup | `docs/JOTFORM-INTEGRATION.md` |
| 5 Personal-information rules | `docs/DATA-GOVERNANCE.md` |
| 6 Data model | `docs/DATA-MODEL.md` |
| 7 Roles and policies | `docs/SECURITY-PRIVACY.md` |
| 8 Phases | `SPEC.md` section 7; the index of later changes and their rules is `docs/change-history.md` |
| 8 Phase 9 decisions | `notes/2026-10-29-phase-9-decisions.md` |
| 9 Open questions | `SPEC.md` section 7 and `ROADMAP.md` |
| 10 Kickoff prompt for Phase 2 | Dropped; Phase 2 is done |
