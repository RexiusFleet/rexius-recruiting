-- Employee numbers on tracker users: the first step of moving sign-in into the Rexius company app.
--
-- People will sign in to the company app with their employee number, and the tracker will look
-- up their role by that number. How the tracker verifies the company app's token is not decided
-- yet, so this migration only stores the number: current_role(), two-factor and sign-in are
-- unchanged.
--
-- profiles.employee_id: digits only, unique where set, null until an admin enters it. Admins set
-- and change it on the Users page (through recruiting-users, or the existing admin update policy
-- on profiles). Everyone else reads their own row only (policy "profiles: users can read their
-- own row before MFA") and has no update policy, so cannot change it. It is not added to the view
-- profile_names, which every role reads.
--
-- The column is in schema recruiting only. auth.users is shared with the Apparel app, which may
-- keep employee numbers of its own; nothing here touches auth or the apparel schema.

alter table recruiting.profiles
  add column employee_id text;

alter table recruiting.profiles
  add constraint profiles_employee_id_digits check (employee_id ~ '^[0-9]{1,12}$');

create unique index profiles_employee_id_key on recruiting.profiles (employee_id)
  where employee_id is not null;

comment on column recruiting.profiles.employee_id is
  'Rexius employee number (digits only, unique where set). Set by admins on the Users page; the '
  'company-app sign-in will match people by it. Each user reads their own; not in profile_names.';
