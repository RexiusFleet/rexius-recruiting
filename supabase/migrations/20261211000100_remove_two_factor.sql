-- Two-factor sign-in removed (decided by Andy on 2026-12-09).
--
-- Since 20261102000100 every policy went through recruiting.current_role(), which returned null
-- unless the session's JWT said aal2 (an authenticator code had been entered); 20261119000100
-- let an admin switch that off per person (profiles.mfa_required) for the testing window.
-- Sign-in now comes through the Rexius company app (web/app.js, RX_ENDPOINT), whose tokens are
-- never aal2, and two-factor was designed before that layer existed. So current_role() stops
-- looking at the assurance level and at mfa_required: a signed-in user with a profile has their
-- role, whether they came through the Rexius app or signed in here with a password alone.
--
-- Kept: a profile that still holds an admin's temporary password (must_change_password) has no
-- role until the person chooses their own, because direct password sign-in stays for now.
--
-- Left alone on purpose:
--   * auth.mfa_factors. auth.users is shared with the other app on this project, so authenticators
--     people set up earlier are not deleted; the tracker simply stops asking for them.
--   * The column profiles.mfa_required. Nothing reads it after this migration, but the page that
--     is live until this change merges still selects it at sign-in, so dropping it now would
--     break sign-in in the gap. A later migration drops it once the new page is published.
--
-- The policy that let a person read their own profile row "before MFA" stays (the page still
-- reads the row to tell "no access" and "temporary password" apart); only its name changes.

create or replace function recruiting.current_role()
returns recruiting.user_role
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
  from recruiting.profiles p
  where p.user_id = auth.uid()
    and not p.must_change_password;
$$;

comment on function recruiting.current_role() is
  'Role of the calling user from recruiting.profiles, or null if they have no profile or still '
  'have a temporary password from an admin. Two-factor sign-in is not required since '
  '2026-12-09 (migration 20261211000100). Use in every recruiting.* RLS policy.';

alter policy "profiles: users can read their own row before MFA" on recruiting.profiles
  rename to "profiles: users can read their own row";

comment on column recruiting.profiles.mfa_required is
  'Unused since 2026-12-09 (two-factor sign-in removed, migration 20261211000100); to be dropped '
  'once the page that no longer reads it is published.';
