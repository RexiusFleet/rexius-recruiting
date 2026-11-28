# Operations: ownership, shared infrastructure and administration

Who owns each account the tracker depends on, what is shared with other Rexius applications, and
how routine administration is done. Last updated 2026-11-28.

Sources: the repository, its earlier decision records, and GitHub's public API for the repository
itself. No dashboard was opened, so membership lists, billing and most settings are marked
"not verified". **No credential, recovery detail or account password belongs in this file.**

## 1. Who owns what

| Resource | Owner | Evidence | Depends on one person? |
| --- | --- | --- | --- |
| GitHub repository `RexiusFleet/rexius-recruiting` | Rexius, in the `RexiusFleet` organization since 2026-10-30 (moved from a personal account) | GitHub API | Organization owners hold admin; the product lead has write access only. Who the owners are: not verified |
| GitHub Pages site | Same organization | Workflow; README step 13 | Settings are the owners' |
| Supabase project "AM Projects" (`hibjqcgitqtgmkurghlw`) | Rexius' Supabase organization | README; decision of 2026-10-26 | The product lead is an Administrator. Other Owners and Administrators: not verified |
| Supabase billing (a paid plan is required) | Not verified | README step 1 | Unknown |
| Jotform account and the four forms | Rexius | Forms are Rexius' application forms | Who administers the account and who issued the API key: not verified |
| Claude Console organization, `recruiting` workspace, API key | Rexius; linked to the Rexius Claude Team account, key tied to a service account, workspace has a monthly cap | `notes/2026-10-29-phase-9-decisions.md` | Console admins: not verified |
| rexius.com careers pages | Rexius | Read only by the tracker | Not this project's |
| Domain and DNS | None used; the site is on github.io | | A custom domain would need whoever manages rexius.com DNS |
| Monitoring, error reporting | None exist | | |

**Dependencies on individuals or personal resources found:**

- All development to date was done by one person with AI tools. Roughly half the commits carry a
  company email identity and half a personal private-relay identity; the repository itself is
  Rexius'. Worth tidying so authorship is consistently a Rexius identity.
- Production migrations, function deploys and the backfill run from that one person's machine,
  using credentials in that machine's `.env` and CLI login. Nobody else is set up to do them.
- As of 2026-11-19 the only tracker profile was that person's admin account. The database
  refuses to remove the last admin, so the account cannot be deleted by accident, but a second
  admin is needed for continuity.
- The planning history before the repository existed is in a personal claude.ai Project. What
  mattered from it is in this repository; the Project is not needed to maintain the app.
- AI tools used for development run under whichever account the developer signs in with. Which
  tools Rexius has approved for its code is not recorded anywhere in the repository.

Nothing in the running application depends on a personal account.

## 2. Shared infrastructure

The Supabase project is shared with one other Rexius application, the apparel inventory tracker
and department invoicer ("the inventory app"), which lives in its own repository.

| Thing | Recruiter's own | Shared with the inventory app |
| --- | --- | --- |
| Database schema | `recruiting` | The inventory app has its own (`public` according to `docs/database-conventions.md`, `inventory` according to the original brief; not verified). Same database, same server |
| Tables for users and roles | `recruiting.profiles` | `auth.users`: one login per person across both apps |
| Storage | Bucket `recruiting-files` and its five policies | The `storage.objects` table the policies sit on |
| Edge Functions | Those prefixed `recruiting-` | The function secrets store; the project's function quota |
| Scheduled jobs | Four jobs named `recruiting-…` | The `pg_cron` and `pg_net` extensions, which this app enabled project-wide |
| Vault | Two secrets named `recruiting_…` | The vault |
| Migration history | `recruiting.schema_migrations` | The Supabase CLI's own history table, which this repository never touches |
| Project settings | None | Exposed schemas, Auth settings (sign-up, URLs, password rules, email, MFA), API keys, database password |
| Service-role key, database password | None | **One of each for the whole project** |
| Backups and restore | None | Project-wide |
| Plan limits and bill | None | Project-wide |
| GitHub Pages origin | Path `/rexius-recruiting/` | `rexiusfleet.github.io`, shared with the organization's other sites, so browser storage is shared |

**A separate schema is an organising boundary, not a security boundary.** What actually separates
the two apps:

- For signed-in users: row-level security. An inventory-app user is `authenticated` here too, and
  gets nothing because they have no `recruiting.profiles` row. That is enforced and tested from
  this side. Whether the inventory app's tables are equally closed to a recruiter user
  is that repository's matter and was not examined.
- For privileged access: nothing. The service-role key, the database password and a dashboard seat
  reach both apps' data. Every Edge Function that holds the service-role key could read the
  other app's tables. Anyone who can deploy a function to the project has that power.
- For settings: nothing. A change to Auth settings or exposed schemas for one app applies to the
  other.

Known cross-application effects:

- `supabase db push`, `db pull` or `config push` from this repository would break or overwrite
  the other app's setup. Hence the own migration runner (README "Two repos, one project").
- The Auth **Site URL** is the recruiter's page, so a recovery email sent from the dashboard for an
  inventory user opens the recruiter page.
- Deleting from `auth.users` the login of the tracker's last admin is refused by this app's
  trigger, whichever app or dashboard attempts it.
- The Users page acts on `auth.users`. It is limited to people with a recruiter profile and to
  logins it created, except for resetting an authenticator and re-sending an invite
  (`docs/SECURITY-PRIVACY.md` finding 4).
- A restore from backup rolls back both apps.

**Rule:** an assignment for the recruiter authorises nothing in the inventory app, and a change is
not safe merely because it names the `recruiting` schema. Anything touching `auth`, `storage`,
extensions, cron, vault, project settings or keys is a change to both and is agreed first.

The recorded fallback if sharing stops being acceptable is a Supabase project of its own for
recruiting: re-run the migrations there and change the two values in the deployed `config.js`.

## 3. Procedures that exist

| Task | How | Who |
| --- | --- | --- |
| Add a user | Tracker → Users → Add user: name, email, role. Pass on the temporary password out of band; they must change it at first sign-in and set up an authenticator | Admin |
| Change a role or name | Users page | Admin |
| Remove a user | Users page → Remove. Access ends at once | Admin |
| Reset a lost authenticator | Users page | Admin |
| No admin can sign in | Dashboard → Authentication, then `scripts/make-profile.sql` or `make-admin.sql` in the SQL Editor (README steps 7 and 13) | Supabase Administrator |
| Someone leaves Rexius | Remove them on the Users page; remove their Supabase, GitHub, Jotform and Claude Console seats; rotate the service-role key if they were a Supabase Owner or Administrator, and anything in an `.env` they held | Admin, with the organization's administrators |
| Applications stopped arriving | Jotform → form → Settings → Integrations → Webhooks for delivery status; Supabase → Edge Functions → `recruiting-jotform-webhook` → Logs. Then `npm run backfill` to catch up, with authorisation (`docs/JOTFORM-INTEGRATION.md`) | Developer |
| Site did not update after a merge | GitHub → Actions → "Deploy web to GitHub Pages"; re-run | Developer |
| Looking into an error | Function logs and the run tables hold IDs and counts, not applicant content. Reproduce on the local stack with invented data. Do not copy production rows into a chat, an issue or a test | Developer |
| Apply a migration, deploy a function, set a secret | `docs/DEPLOYMENT.md`; README steps 4, 8, 14 to 16 | Developer; Administrator for secrets |
| Rotate the webhook secret | New `JOTFORM_WEBHOOK_SECRET`, then update the webhook URL on each active form | Administrator |
| Change a Jotform form | `docs/JOTFORM-INTEGRATION.md` section 7 | Form owner with a developer |
| Enter positions, postings, spend, documents | In the tracker (README step 12) | Admin, HR |

## 4. Procedures that do not exist

Gaps, not instructions. Each needs an owner before it can be written (`ROADMAP.md`).

- Restoring from backup; nobody has checked what backups exist or tried a restore.
- Responding to a suspected exposure of applicant information: who is told, in what time.
- Handling an applicant's request to see, correct or delete their information.
- A periodic review of who has seats in Supabase, GitHub, Jotform and the Claude Console.
- Routine rotation of keys and secrets.
- Noticing that the webhook, a daily job or the site is down.
- Handing maintenance to another person: nobody else has been walked through a release.

## 5. Handing over maintenance

What a successor needs, none of which is a secret that lives in this repository:

1. Write access to the repository, and an owner willing to change its settings.
2. An Administrator seat in the Rexius Supabase organization.
3. Access to the Jotform account, enough to see form settings and issue an API key.
4. Admin access to the `recruiting` workspace in the Claude Console.
5. Their own `.env` built from `.env.example`, with values taken from those dashboards.
6. To read `AGENTS.md`, `HANDOFF.md`, then this file and `docs/DEPLOYMENT.md`.

Recommended before it is needed: a second person does one release end to end, and a second admin
exists in the tracker.
