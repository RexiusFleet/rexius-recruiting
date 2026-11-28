# Decision notes

Dated records of significant decisions: what was decided, why, what else was considered, what was
put off, and who approved it. One file per decision, named `YYYY-MM-DD-short-topic.md`, never
rewritten afterwards; a later decision that changes an earlier one gets its own note that says so.

Write a note when a decision changes scope, a role's access, what applicant information is kept
or sent anywhere, the architecture, or an account or ownership arrangement. Routine changes need
only their `CHANGELOG.md` line.

This repository is public. A note records the decision and its reasoning. It never contains
applicant or employee information, a private conversation, or anything about an individual.

Suggested shape:

```markdown
# Title (date)

**Decided by:** role or body, not a private exchange
**Status:** decided | superseded by <note>

## Decision
## Why
## Considered and not chosen
## Deferred or open
```

## Index

| Note | Subject |
| --- | --- |
| `2026-10-29-phase-9-decisions.md` | Market check and applicant summaries: scope, limits, cost, account ownership |
| `2026-11-28-documentation-framework.md` | One shared instruction file and document set for every developer and AI tool |

Decisions made before this folder existed are recorded where they were made: `SPEC.md` section 5,
`docs/change-history.md`, and README "People with dashboard access" (2026-10-26).
