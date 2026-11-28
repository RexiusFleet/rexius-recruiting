# Security and privacy: sign-in, roles and access

Who can get in, what each role can do, and what enforces it. Read from the migrations, Edge
Functions and `web/` on 2026-11-28. **Hosted settings (Supabase Auth, GitHub) were not inspected**;
where a safeguard depends on one, it says so. What information is held and for how long is in
`docs/DATA-GOVERNANCE.md`. README "Security: where applicant data is and who can reach it" is the
longer narrative of the same layers.

This repository is public, so this file is too. It describes design, not secrets.

## 1. Authentication: proving who you are

| Topic | As built | Enforced by |
| --- | --- | --- |
| Method | Email and password through Supabase Auth, then a six-digit code from an authenticator app (TOTP) on every sign-in | Supabase Auth; the database refuses a role to a session without the second factor (below) |
| Who has an account | Only people an admin adds on the Users page. The page has no sign-up form and makes no sign-up call | Page. Sign-up is also meant to be off in the hosted Auth settings (README step 6): **a dashboard setting, not verified here** |
| Company email | **Not enforced.** The Users page asks an admin to confirm before adding an address outside rexius.com; the function behind it has no such check | A confirmation box only |
| Adding a person | Users page → Edge Function `recruiting-users` (admin only). During the testing window it creates the login with a generated temporary password that the admin passes on; the tracker sends no email. The password opens nothing until replaced and lapses after seven days | Function; `current_role()` is null while `must_change_password` |
| Two-factor per person | An admin can switch the requirement off for one person (`profiles.mfa_required`). **That person then reaches applicant data with a password alone.** A testing-window relaxation of 2026-11-19 | Database honours the flag |
| Lost authenticator | An admin resets it on the Users page; the user enrols again. A user manages their own devices on the Security page | Function |
| Forgotten password | An admin issues a new temporary password. The emailed reset link exists in the code but is hidden unless `config.js` sets `emailSignIn`, which neither the committed nor the deployed file does | Page |
| Session | Kept in the browser's localStorage by supabase-js; refreshed automatically. **No idle timeout.** Token lifetime is a hosted Auth setting, not verified | Supabase Auth |
| Sign-out | Ends the session everywhere, clears it on the device even if the server cannot be reached, reloads | Page |
| Removing a person | Users page deletes the profile; access ends at once because every policy needs it. The login itself is deleted only if the tracker created it and it was never used | Function; database |

The planned end state is sign-in through the Rexius company app, which would supply users and
roles by employee number. It is not built and has no date.

## 2. Authorisation: what you may do once in

Being signed in grants nothing. Every table policy calls `recruiting.current_role()`, which
returns a role only when all of these hold: the user has a `recruiting.profiles` row; they are not
on a temporary password; and either their session passed the second factor (`aal2`) or
`mfa_required` is off for them. Otherwise it returns null, and null means no rows anywhere.

Where each restriction is enforced:

| Layer | What it stops |
| --- | --- |
| Schema grant | `anon` (no sign-in) has no access to schema `recruiting` at all |
| Row-level security on every table | A signed-in user without a role; a manager on staff-only tables; any write a role may not make |
| Curated views | Managers reach applications only through `applications_for_managers`, which leaves out notes, tags, raw answers, offers, lead reason and summaries. Reports filter on `is_staff()` inside each view |
| Column grants and triggers | Staff changing history, purge stamps, a Jotform row's identity; removing the last admin |
| Storage policies | Reading a library document above your role; uploading outside `manual/` and `documents/`; replacing or deleting a scan |
| Edge Functions | Each checks the caller's token and role, or a shared secret, in its own code |
| The page | Hides what a role cannot use. **Never the only control**, with the exceptions listed in section 5 |

`scripts/test-policies.sql` exercises these as every role on the local stack (about 315 checks)
and runs on every pull request.

## 3. Permissions matrix

The three roles are the only ones that exist. "Staff" means admin and hr.

| | Admin | HR | Manager | Signed in, no role |
| --- | --- | --- | --- | --- |
| **View** applications | All columns | All columns | Curated view: contact details, position, availability, education, skills, employment history, files, stage, assignee, good-lead flag, translations | Nothing |
| View notes, tags, contact log, offers, referrals, stage history, raw answers, summaries, reports | Yes | Yes | No | No |
| View resumes, portfolios, scans | Yes | Yes | Yes, every application's | No |
| View positions, postings, aliases, openings, pay history, market checks, careers pages, forms | Yes | Yes | Yes (not channel spend) | No |
| View library documents | All | All | Those whose `min_role` is manager | No |
| **Create** a paper application, with scan | Yes | Yes | No | No |
| **Edit** stage, assignee, notes, tags, good lead; log contacts; record offers and referrals | Yes | Yes | No | No |
| Edit positions, postings, spend, aliases, documents | Yes | Yes | No | No |
| Leave feedback on an application | No | No | Own rows only | No |
| Edit pipeline stages | Yes | No | No | No |
| **Delete** an application or a file row | Yes (dashboard or API; no button) | No | No | No |
| Delete positions, postings, spend, aliases, documents, offers, contacts | Yes | Yes | No | No |
| **Export** applications CSV, application PDF | Yes, all columns | Yes, all columns | Yes, curated columns, **including email and phone** | No |
| Export report CSVs | Yes | Yes | No | No |
| **Run** summaries, translation, market and national checks, careers sync | Yes | Yes | No | No |
| **Communicate** with applicants | The app sends nothing for anyone; staff log contacts made elsewhere | | | |
| **Administer** users, roles, two-factor, temporary passwords | Yes | No | No | No |

Managers are not limited by location or by assignment: a manager sees every application and can
open every resume. That is the decision in `SPEC.md` section 5 ("for now").

Not decided: whether managers should export contact details; whether HR should be able to delete
positions and contacts; whether managers should be scoped to their location.

## 4. Privileged credentials and operations

| Credential | Power | Where it lives | Who can obtain it |
| --- | --- | --- | --- |
| Publishable (anon) key | Identifies the project; grants nothing in `recruiting` | In the published page, by design | Anyone |
| Service-role key | Everything, ignoring every policy, in **both** apps' data | Injected into Edge Functions; a developer's gitignored `.env` when the backfill is run | Supabase organization Owners and Administrators |
| Database password / connection string | Same | A developer's `.env` | Same |
| `JOTFORM_API_KEY` | Read Jotform submissions (the clone script needed write) | Edge Function secret; `.env` | Jotform account holders |
| `JOTFORM_WEBHOOK_SECRET` | Trigger an import of a real submission | Edge Function secret; on the webhook URL in each form's settings | Anyone who can open those settings |
| `MARKET_CHECK_SECRET` | Call four functions: market check, national check, careers sync, retention | Edge Function secret; Supabase Vault | Organization Administrators |
| `ANTHROPIC_API_KEY_RECRUITING` | Spend on the `recruiting` workspace, up to its cap | Edge Function secret | Claude Console admins |

Functions that act with the service-role key: the webhook, market and national checks, applicant
summary, careers sync, retention, users. `recruiting-form-dropdowns` acts as the calling user.
All have Supabase's built-in token check off and authenticate in their own code. Functions log
IDs, counts and token usage, not applicant content (one exception: a file name in a copy-failure
warning).

The Users function can create, invite, set a password for and delete logins in `auth.users`,
which the other app shares. It lists and touches only people with a `recruiting.profiles` row,
and sets passwords, makes links or deletes only for logins it created.

Browser side: `web/index.html` carries a Content-Security-Policy (scripts from the site and
jsDelivr only, connections to the Supabase project only, no objects, no base URI) and integrity
hashes on the two CDN libraries; `npm run csp:check` verifies them. The deploy workflow refuses a
key that looks like a secret key.

## 5. Findings

**Verified in the source.** None is changed by this document; `ROADMAP.md` carries them.

1. With `mfa_required` off for a person, a password alone reaches applicant data. Intended for the
   testing window; there is no date or check that ends it.
2. No idle timeout; a session persists in the browser until sign-out.
3. Company email is not enforced on the server.
4. The admin "reset authenticator" and "re-send invite" actions do not check
   `login_made_by_tracker`, unlike password and link actions. An admin could remove the
   authenticator of a login that belongs to someone who also uses the other app.
5. One shared secret gates four functions, including the one that deletes files.
6. The webhook secret travels in the URL.
7. Any signed-in user of the shared project, including the other app's users, can call two helper
   functions (`match_position`, `first_stage_id`). They reveal only a position's ID for a guessed
   title and a stage ID.
8. Managers can export every applicant's email and phone to CSV. The data is what their view
   allows; whether the export is wanted is a business question.
9. The Content-Security-Policy is a meta tag, so it cannot forbid framing; styles allow inline;
   scripts allow all of jsDelivr (only the two static tags are pinned by hash).
10. The deploy workflow's secret-key guard matches the newer key format and the words
    `service_role`; a legacy JWT-format service-role key pasted into the variable would pass it.
11. Staff-level API access can alter some records the page treats as fixed (`docs/DATA-MODEL.md`
    section 5, items 3 to 6).
12. The site shares the origin `rexiusfleet.github.io` with the organization's other Pages sites,
    so they share browser storage. Steps for an address of its own are written in README "A web
    address of its own" and not done.
13. `main` is not a protected branch and the repository has no rulesets (GitHub API, 2026-11-28):
    anyone with write access can push to `main`, which publishes the site, with no review and no
    required test.
14. Two README passages say the repository is private. It is public (checked 2026-11-28). The
    repository holds no secret and no applicant data, but it does publish the schema, policies,
    form question maps, position titles and this analysis.

**Not verifiable from the repository.** Each needs someone with the right access to look.

- Hosted Auth settings: sign-up off, minimum password length, redirect allow list, token lifetime,
  TOTP enabled. `supabase/config.toml` configures the local stack only.
- Who is in the Supabase organization, the GitHub organization, the Jotform account and the
  Claude Console, and whether each has multi-factor on.
- Whether backups are on, and who can restore them.
- Whether any real applicant data remains in a developer's local Docker volume.

## 6. Rules for anyone changing this area

- A change to a policy, grant, view or `current_role()` needs new checks in
  `scripts/test-policies.sql`, and a line in the pull request saying what access changed.
- Never add a column to `applications_for_managers` without checking it against section 3.
- Never loosen sign-in or a policy to make development easier. The local stack has four seeded
  users for exactly that purpose (`docs/TESTING.md`).
- A suspected weakness is reported to the product lead, without credential values and without
  trying it against the hosted project.
