-- Employee-number stamp on logins, for sign-in through the Rexius company app (2026-12-10).
--
-- The Rexius sign-in (Edge Function recruiting-rexius-signin) lets someone in only when their
-- profile's employee_id matches the Rexius EmpID AND their login carries the same number in
-- app_metadata.rexius_emp_id. The stamp is written only by the Users page's function
-- (recruiting-users, service role) when an admin sets a number, so a number typed straight into
-- recruiting.profiles never lets anyone in. The Apparel app, which shares auth.users, writes the
-- same key, so one person has one login across both apps.
--
-- 1. recruiting.auth_user_ids_by_employee(text): the logins carrying a stamp, for the Users
--    function's lookup when an admin adds or edits someone. Service role only.
-- 2. Backfill: logins of profiles that already have an employee_id and carry no stamp get one,
--    so the stricter sign-in check does not lock them out (on the hosted project: Andy's login
--    only, the one profile with a number on 2026-12-09). A login already stamped with a different
--    number is left alone; the Users page shows "Check" for it.

create or replace function recruiting.auth_user_ids_by_employee(emp text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select u.id from auth.users u
  where emp ~ '^[0-9]{1,12}$'
    and u.raw_app_meta_data ->> 'rexius_emp_id' = emp
$$;

revoke all on function recruiting.auth_user_ids_by_employee(text) from public, anon, authenticated;
grant execute on function recruiting.auth_user_ids_by_employee(text) to service_role;

comment on function recruiting.auth_user_ids_by_employee(text) is
  'Logins whose app_metadata.rexius_emp_id equals the given employee number (normally zero or one). '
  'Service role only; used by recruiting-users. Same as apparel.auth_user_ids_by_employee.';

update auth.users u
set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('rexius_emp_id', p.employee_id)
from recruiting.profiles p
where p.user_id = u.id
  and p.employee_id is not null
  and (u.raw_app_meta_data ->> 'rexius_emp_id') is null
  -- never give one number to a second login
  and not exists (select 1 from auth.users o where o.id <> u.id and o.raw_app_meta_data ->> 'rexius_emp_id' = p.employee_id);
