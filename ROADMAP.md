# Roadmap

Where the tracker could go next, and what is waiting on a decision.

**This is not a work order.** Nothing here is to be started by a developer or an AI agent until
the product lead assigns it, and items marked HR, IT or Owners need that party's agreement first.
"Proposed" means nobody has approved it.

Last updated: 2026-11-28.

## 1. Current priority

Getting HR and hiring managers onto the live tracker. As of 2026-11-19 the admin was the only
user. Adding people is done from the Users page and needs no development.

## 2. Approved

| Item | Notes |
| --- | --- |
| **Market history report** | Under Reports: compare a position's market checks run to run and season to season, grouped by position. The only feature recorded as "next planned" |
| **Sign-in through the Rexius company app** | Recorded as the intended direction (users and roles by employee number). No design, date or owner on the company-app side is recorded. When it happens, the testing-window relaxations (per-person two-factor switch, temporary passwords) are to be removed |

## 3. Decisions needed

Grouped by who can make them. Until decided, the app's current behaviour stands.

**Product lead**

- Confirm the working rules introduced with the documentation framework on 2026-11-28: invented
  data only for development; proposed product principles 6 to 10 in `SPEC.md`; the
  `<tool>/<topic>` branch naming.
- Whether the repository should stay public (section 5, first item).
- `CHANGELOG.md` going forward with `docs/change-history.md` frozen, as set up, or one file.

**Product lead with HR**

- Written meaning of each stage, and whether any order of stages should be required or leaving a
  terminal stage should need a reason.
- What staff should do with a duplicate applicant.
- Whether managers should be limited to their location or to applications sent to them.
- Whether managers should be able to export applicants' email and phone.
- Whether an edit or deletion made in Jotform should reach the tracker.
- Whether a manual correction to an imported application should be recorded.
- Confirmation, recorded in the repository, that HR agreed to `docs/applicant-summary-rules.md`
  including its "Other positions" section.
- Departments and hiring managers for the positions data.

**HR, with whoever advises Rexius on employment records**

- Whether the six-month removal of contact details and files, with the row and Jotform original
  kept, meets Rexius' record-keeping obligations for job applications; and how long Jotform
  should keep submissions.
- A procedure for an applicant's request to see, correct or delete their information.
- Whether anything should be able to pause the purge for a named application.
- How long exports may be kept.
- Any future use of AI on applicant information beyond what `docs/applicant-summary-rules.md`
  allows, including reading resumes. Not proposed here; listed so it is clear whose decision it
  would be.

**IT and the organization's administrators**

- Which AI development tools are approved for Rexius code, and under which accounts; and which
  connectors those accounts may have attached while working on Rexius code.
- A second tracker admin, and a second person able to run a release.
- Who the owners and administrators are in GitHub, Supabase, Jotform and the Claude Console; a
  periodic review of seats; multi-factor on each.
- Whether sharing one Supabase project between two apps remains acceptable, given that the
  service-role key and backups span both (`docs/OPERATIONS.md` section 2).
- Backups: what exists, how far back, who may restore.
- Who is told, and how fast, if applicant information is exposed.

**Repository owners (GitHub)**

- Protect `main`: require a pull request, the two test jobs and code-owner review
  (`.github/CODEOWNERS` lists the instruction files). Today anyone with write access can
  push to `main`, which publishes the site.
- Required reviewers on the `github-pages` environment.
- A web address of its own for the tracker (README "A web address of its own"), unless the
  company-app move comes first.

## 4. Proposed: security and privacy

Not approved. Evidence for each is in `docs/SECURITY-PRIVACY.md` section 5.

1. End the testing window deliberately: a date, and a check that no profile has two-factor off.
2. Apply the "tracker-made login" guard to authenticator reset and invite re-send.
3. Enforce the company email domain in the Users function, if Rexius wants that rule.
4. An idle timeout for sessions.
5. Separate secrets for the retention function and the others.
6. Move the webhook secret from the URL to a header, if Jotform supports it.
7. Stamp "who did it" columns in the database, and make market-check rows read-only from the
   browser.
8. Restrict the two helper functions any project user can call.
9. Correct the README's "repository is private" passages (two are annotated; the surrounding
   steps still read as written in October).

## 5. Proposed: reliability and integration

1. **Review the repository's public visibility.** It holds no secret and no applicant data, but it
   publishes the schema, the policies, the forms' question maps, position titles and, now, an
   account of the app's weak points. Options: make it private (GitHub Pages from a private
   repository needs a paid organization plan), or accept it knowingly.
2. Record admin deletions in `purged_submissions` and remove their files, so a deleted application
   cannot return on the next backfill.
3. A daily reconciliation that compares recent Jotform submission IDs with the tracker and reports
   what is missing; a marker on applications whose file copy failed.
4. A review step for new form questions: import only mapped questions, or flag unmapped ones.
5. Refresh `forms.questions` from Jotform, or stop relying on it for the file-copy gate.
6. ~~A confirmation prompt before the backfill writes to the hosted project.~~ Done 2026-11-29
   for every script that loads `.env`: `ALLOW_PRODUCTION=1` (`scripts/lib/production-guard.mjs`).
7. Protect stage, assignee and tags from silent overwrite the way notes are.
8. One definition of "reached Hired" across the manager view and the reports.
9. An alert when the webhook, a daily job or a deploy fails.

## 6. Proposed: testing and development

1. Automated tests for the webhook handler against the Jotform stand-in: first delivery, repeat
   delivery, unknown form, failed file copy.
2. Browser tests for sign-in and the role views on the local stack with the seeded users.
3. The scenarios in `docs/BUSINESS-RULES.md` section 12 as regression tests.
4. A second, non-production Supabase project to rehearse migrations and function deploys.
5. Have a second AI tool (Codex, Antigravity) take a small assignment from `AGENTS.md` alone, to
   test that the instructions are sufficient.
6. Bring `scripts/backfill/README.md` in line with the code (three stale statements).

## 7. Proposed: documentation and upkeep

1. Split `README.md`: keep getting-started and the hosted runbook, move the per-phase "What X
   created" sections to `docs/` as a build log.
2. Split `web/app.js` if it keeps growing. No behaviour change.
3. Rehearse a restore, then write the procedure.

## 8. Longer term

Named in earlier planning as possibilities, with no approval or design: role overviews and posting
drafts written by Claude from a position's description; manager feedback with a fuller interface;
location scoping for managers.

## 9. Blockers

None for the current priority. The security items in section 4 that touch `auth.users` or project
settings wait on agreement with whoever runs the inventory app.
