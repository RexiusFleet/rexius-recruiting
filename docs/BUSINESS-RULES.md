# Business rules: how recruiting works in the tracker

The recruiting procedures the app supports, stated apart from the code, so that a technical
change cannot quietly alter one. Each rule says what enforces it today and how sure we are that
it is what Rexius wants.

Status words used below:

- **Decided**: recorded in an earlier decision (`SPEC.md`, `docs/change-history.md`, `notes/`).
- **As built**: the app behaves this way, read from the code on 2026-11-28, but no record shows
  that HR or the recruiting lead chose it as a rule. Treat it as current behaviour to preserve,
  and as a question for the next review with HR.
- **Open**: no rule exists.

Nothing here was written from Rexius' HR policies; none are in the repository. Where the app's
behaviour may differ from how Rexius actually recruits, it is flagged, not resolved.

## 1. How an applicant enters

| Rule | Status | Enforced by |
| --- | --- | --- |
| An application submitted on one of the active Jotform forms appears in the tracker within seconds, in the first stage | Decided | Webhook; database trigger |
| The tracker's records start on 2026-10-01 (Oregon date). Earlier submissions stay in Jotform only | Decided 2026-10-30 | Backfill's default cutoff |
| A paper application is typed in by admin or hr, with the date the paper was received and a scan attached. It is never re-entered into Jotform | Decided | Database allows only `manual` inserts from the browser |
| Before a scan is uploaded, any SSN, licence number, date of birth or signature on it is blacked out | Decided | **People only** |
| An application is one submission. A person who applies twice has two applications | As built | Unique submission ID; nothing merges people |
| Submissions from other Jotform forms are rejected | Decided | Webhook checks `forms` |

## 2. Positions and locations

| Rule | Status | Enforced by |
| --- | --- | --- |
| Each application names one location (Eugene/Springfield, Central Oregon, Lake Oswego, or CAS) and one position text | As built | Form design |
| The application is linked to a position when its text matches the position's form label, title or an alias at that location; open positions are preferred | Decided | Database function and trigger |
| CAS applications keep the position as typed and are never "unmatched" | Decided 2026-10-29 | Importer |
| A position is a role kept for good. Opening and closing it creates dated openings; an application counts toward the opening it was submitted in | Decided 2026-11-01 | Triggers |
| Staff link an unmatched text to a position by adding an alias; waiting applications link at once | Decided | Trigger |
| The rexius.com careers page opens and closes positions when its job pages appear and disappear, and copies a changed pay line. It never creates a position | Decided 2026-11-10 | Edge Function rules, with tests |
| Only the advertised pay range of a position is held. No individual's pay, offered or agreed, is held anywhere | Decided | No column exists |
| Departments and hiring managers per position | Open | Data not yet entered |

One person applying for two positions makes two applications, each with its own stage, notes and
history. The page shows them to staff as "Also applied" (section 3). Nothing links their outcomes.

## 3. Repeat and duplicate applicants

| Rule | Status | Enforced by |
| --- | --- | --- |
| Two applications are shown as the same person when they share an email (ignoring case) or the last ten digits of a phone number | As built | The page; the database only stores the normalised values |
| Duplicates are flagged, never merged, hidden or rejected. Staff see a badge, an "Also applied" list and an "Applied more than once" filter | As built | Page |
| A new application from someone earlier flagged as a good lead shows "earlier lead" | Decided 2026-11-09 | Page |
| The same Jotform submission delivered twice creates one application | Decided | Database unique index |
| Archived applications still count when looking for duplicates | Decided 2026-10-31 | Page |

Open: what staff should do with a duplicate (which one proceeds, whether the other is closed)
is left to judgment. People who share a phone or an email (a household, for instance) are shown
as the same person; staff must check.

## 4. Stages

Nine stages are seeded. Admins can rename, reorder or add stages.

| Order | Stage | Kind | Meaning |
| --- | --- | --- | --- |
| 1 | Applied | | Arrived; nobody has reviewed it. Every application starts here |
| 2 | Reviewed | | HR has looked at it |
| 3 | Sent to manager | | Handed to a hiring manager |
| 4 | Interview | | |
| 5 | Offer | | |
| 6 | Hired | terminal, hire | |
| 7 | Not selected | terminal | |
| 8 | Withdrawn | terminal | |
| 9 | Archived | terminal, archive | Set aside without an outcome: neither a hire nor a rejection |

The meanings in the right-hand column for stages 2 to 5 are read from the names and the reports;
the repository holds no written definition of when an application should move. **Open: for HR
to define, if they want consistency between people.**

| Rule | Status | Enforced by |
| --- | --- | --- |
| Only admin and hr change a stage. Managers see it | Decided | Database policy |
| Only a person changes a stage. Nothing in the app moves an application on its own, with one exception: the bulk archive below, which a staff member runs | Decided | No such code exists |
| Any stage may be changed to any other, including out of Hired, Not selected, Withdrawn or Archived | As built | Nothing restricts it |
| Every change is recorded with who and when, and the record cannot be edited from the app | Decided | Trigger; no write access to history |
| "Archive before a date" moves applications still in Applied and submitted before that date to Archived, recorded as done by the system | Decided 2026-10-27 | Function, staff only |
| Archived applications are hidden from the list, pipeline bar and CSV unless asked for; they still count in applicants-per-source and per-month figures | Decided 2026-10-31 | Page; report views |
| Reports count a hire only while the application is still in Hired | Decided 2026-11-26 | Report views |

Open: whether any order should be required (for example, no Offer without an Interview), and
whether leaving a terminal stage should need a reason. Today a mis-click is corrected by changing
the stage again, and both changes stay in the history.

## 5. Hand-off, notes and contact

| Rule | Status | Enforced by |
| --- | --- | --- |
| Hand-off to a manager is the stage "Sent to manager" plus a free-text "Sent to / hiring manager" name. The name is not tied to a user account and does not limit who sees the application | As built | Page |
| Every manager sees every application, in every location | Decided "for now" | View |
| A manager may record their own verdict (interested, pass, undecided) and a note on an application; staff read it. It is an opinion for HR, and changes nothing by itself | As built | Policy: managers write only their own rows |
| Notes and tags are one shared field per application, for admin and hr only. A save that would overwrite a colleague's newer notes is refused | Decided 2026-11-26 | Page check |
| The contact log records contact that happened elsewhere (email, call, text, in person): direction, summary, when it happened, when it was logged. The app sends nothing to applicants | Decided | No sending code exists |
| A contact cannot be dated in the future; a late entry shows when it was logged | Decided 2026-11-19 | Trigger |
| Interviews are tracked as a stage only. There is no scheduling, interviewer or outcome record | As built | |
| Notes, contact summaries and lead reasons must not contain anything on the never-stored list | Decided | **People only** |

## 6. Offers, hires and referrals

| Rule | Status | Enforced by |
| --- | --- | --- |
| An offer is recorded with its date, position, outcome (pending, accepted, declined, withdrawn) and response date. Never a wage; never the letter | Decided | No field exists |
| Recording an offer or its acceptance does not change the stage; staff do both | As built | |
| A referral records the referrer as written, the matched employee, whether the hire happened and when the bonus was paid. A bonus date requires a hire | As built | Check constraint |
| Whether and when a referral bonus is owed | Open | Not in the app; Rexius policy |

## 7. Good leads

| Rule | Status | Enforced by |
| --- | --- | --- |
| Staff may flag an application as a good lead, with a required reason, an optional revisit date and a keep-until date | Decided 2026-11-09 | Trigger |
| The flag is beside the stage, never a stage | Decided | Schema |
| It delays the six-month removal of contact details and files, to at most twelve months after the application; then it clears itself | Decided | Trigger; daily job |
| Managers see that an application is flagged, not why | Decided | View |

## 8. Claude-written aids

Governed by `docs/applicant-summary-rules.md`. HR's agreement to that page is the condition set
for using the feature; the repository does not record that the agreement was given. In short: a summary is requested by a person, for one application, states only what the
application says, and never scores, ranks, compares or recommends. The "other positions" it lists
are ordered by the function (open first, then by title), not by Claude, and nothing acts on them.
Only admin and hr see summaries. Any change to these rules needs HR's agreement first.

## 9. Search, reports and export

| Rule | Status | Enforced by |
| --- | --- | --- |
| Staff filter by stage, form, location, position, source, date, resume, repeat applicant, good lead, and free text over name, email, phone and position | As built | Page |
| Reports are for admin and hr only and hold counts, sums and dates, never notes, answers, pay or contact details | Decided | Views |
| Admin and hr export the filtered applications with every column. Managers export the columns they can see, which include email and phone | As built | Data is limited by the view; the button is not limited by role |
| Exported cells that could be read as formulas are neutralised | Decided 2026-10-28 | Page |
| The application PDF is built from the tracker's own data, never copied from Jotform's PDF, which shows never-stored fields | Decided 2026-10-28 | Page |

Open: whether managers should be able to export contact details at all, and how long anyone
may keep an export.

## 10. Corrections, retention and deletion

| Rule | Status | Enforced by |
| --- | --- | --- |
| Contact details and files are removed six months after the application once it is in a terminal stage or has not moved in six months. Name, place, position, source, stage and history stay | Decided 2026-10-30 | Daily jobs |
| A re-applicant arrives as a new application with fresh details | Decided | |
| An applicant's edit in Jotform after submitting does not reach the tracker | As built | Only a manual refresh would bring it |
| Staff can correct an application's imported details in place. No record is kept of what was changed | As built | Policy allows it; the page offers it only in places |
| Only an admin can delete an application, and only outside the page. Its history, notes, contacts, offers and files records go with it; the original stays in Jotform | As built | Policy; cascade |
| Who may ask for a deletion or correction, who approves it, and what is done in Jotform | Open | **For HR** |

## 11. Who approves what

| Change | Decided by |
| --- | --- |
| Interface, wording, reports layout, technical design | Product lead |
| What a role can see or do; stages and their meaning; what managers see | Product lead with HR |
| What applicant information is kept, for how long, and deletion requests | HR, with whoever advises Rexius on employment records |
| Anything that sends applicant information to an outside service, or has software assess applicants | HR and leadership, before any work starts |
| Changes to the Jotform forms | Whoever owns the forms in HR |
| Shared Supabase project settings, accounts, billing | IT or the organization's administrators |

This table is the product lead's working understanding as of 2026-11-28, written down so it can
be corrected. No document from Rexius assigns these authorities.

## 12. Scenarios

Invented people. The outcome is what the app does today; "rule?" says whether that outcome is a
decided rule. These are the cases worth turning into automated tests (`docs/TESTING.md`).

| # | Scenario | What happens today | Rule? |
| --- | --- | --- | --- |
| 1 | Dana Example applies for Yard Associate in Eugene and, a week later, for Delivery Driver in Bend, with the same email | Two applications, each in Applied, each showing the other under "Also applied" | As built |
| 2 | Jotform delivers Dana's submission twice | One application; the second delivery is answered "exists" | Decided |
| 3 | Dana edits her phone number in Jotform after submitting | The tracker keeps the old number | As built; open whether it should |
| 4 | Two HR users open Dana's application; one moves it to Interview while the other moves it to Not selected | The later save wins; both changes are in the history | As built |
| 5 | The same two both edit her notes | The second save is refused with a conflict message | Decided |
| 6 | HR moves an application to Hired by mistake, then back to Offer | Both changes are in the history; reports stop counting it as a hire; the manager view's "furthest stage" still says Hired | Decided for reports; the view is a known inconsistency |
| 7 | A manager's profile is removed | Their next request returns nothing; the page shows "No access" | Decided |
| 8 | A manager opens an application | Sees contact details, experience and resume; no notes, offers or summary | Decided |
| 9 | Seven months after applying, an application sits in Not selected | Email, phones and files are gone; the row and its history remain | Decided |
| 10 | The same, but flagged as a good lead | Kept until the keep-until date, at most twelve months after applying | Decided |
| 11 | An admin deletes an application in the dashboard, and the backfill is run later | The application comes back as new, in Applied, without its history | As built; almost certainly not wanted |
| 12 | A walk-in hands over a paper form | HR types it in with the received date and a blacked-out scan; it joins the same pipeline, duplicate check and reports | Decided |
| 13 | An applicant asks Rexius to delete their information | No procedure | Open |
