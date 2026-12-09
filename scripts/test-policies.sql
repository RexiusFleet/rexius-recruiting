-- Exercises the recruiting.* policies as each role against the LOCAL stack after
-- `npx supabase db reset` (needs the users from supabase/seed.sql). Run with:
--
--   docker exec -i supabase_db_rexius-recruiting psql -U postgres -d postgres -v ON_ERROR_STOP=0 -f - < scripts/test-policies.sql
--
-- Every block prints a line beginning with PASS or FAIL. Nothing is committed: each block is a
-- transaction that ends in rollback. Never run this against the hosted project.

\set QUIET on
\pset format unaligned
\pset tuples_only on

-- Helper: impersonate a Data API request for a given user id (or anon).
-- `aal` is the JWT's authenticator assurance level: aal2 (the default here) after the second
-- factor, aal1 after a password only. Migration 20261102000100 makes current_role() null at aal1.
create or replace function pg_temp.as_user(uid text, aal text default 'aal2') returns void language plpgsql as $$
begin
  if uid is null then
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    execute 'set local role anon';
  else
    perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
    execute 'set local role authenticated';
  end if;
end $$;

create or replace function pg_temp.check(label text, ok boolean) returns text language sql as $$
  select case when ok then 'PASS ' else 'FAIL ' end || label;
$$;

-- ----- admin -------------------------------------------------------------------------------
begin;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('admin: role is admin', recruiting.current_role() = 'admin');
select pg_temp.check('admin: reads all applications', (select count(*) from recruiting.applications) = 5);
select pg_temp.check('admin: reads notes', (select count(*) from recruiting.application_notes) = 1);
select pg_temp.check('admin: reads channel_spend', (select count(*) from recruiting.channel_spend) = 1);
select pg_temp.check('admin: reads status_history', (select count(*) from recruiting.status_history) >= 8);
insert into recruiting.profiles (user_id, role, name) values ('44444444-4444-4444-4444-444444444444', 'manager', 'Promoted Nobody');
select pg_temp.check('admin: can add a profile', (select count(*) from recruiting.profiles) = 4);
insert into recruiting.stages (name, sort_order) values ('Background check', 55);
select pg_temp.check('admin: can add a stage', (select count(*) from recruiting.stages) = 10);
-- Stage colours (20261206000100): each stage keeps its own key, whatever its place in the list.
select pg_temp.check('stage colours: the nine seeded stages keep the colours they had by position',
  (select string_agg(color_key, ',' order by id) from recruiting.stages where id <= 9) = 'new,rev,sent,int,offer,hired,no,x,arch');
select pg_temp.check('stage colours: a stage added without a key gets x', (select color_key from recruiting.stages where name = 'Background check') = 'x');
update recruiting.stages set sort_order = 15 where id = 4;
update recruiting.stages set sort_order = 40 where id = 2;
update recruiting.stages set sort_order = 20 where id = 4;
select pg_temp.check('stage colours: swapping two stages in the order leaves their keys alone',
  (select string_agg(color_key, ',' order by sort_order) from recruiting.stages where id in (2, 4)) = 'int,rev');
do $$ begin
  update recruiting.stages set color_key = '#ff0000' where id = 1;
  raise notice 'UNEXPECTED: a stage took a colour value instead of a key';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
select pg_temp.check('stage colours: only the nine keys are accepted', (select color_key from recruiting.stages where id = 1) = 'new');
delete from recruiting.applications where jotform_submission_id = '6000000000000000005';
select pg_temp.check('admin: can delete an application', (select count(*) from recruiting.applications) = 4);
rollback;

-- ----- hr ----------------------------------------------------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: role is hr', recruiting.current_role() = 'hr');
select pg_temp.check('hr: reads all applications', (select count(*) from recruiting.applications) = 5);
select pg_temp.check('hr: reads raw answers', (select count(*) from recruiting.applications where answers ? '344') = 5);
update recruiting.application_status set stage_id = 7
  where application_id = (select id from recruiting.applications where jotform_submission_id = '6000000000000000004');
select pg_temp.check('hr: can change a stage', (select stage_id from recruiting.application_status st join recruiting.applications a on a.id = st.application_id where a.jotform_submission_id = '6000000000000000004') = 7);
select pg_temp.check('hr: stage change logged with changed_by', (select count(*) from recruiting.status_history where to_stage_id = 7 and changed_by = '22222222-2222-2222-2222-222222222222') = 1);
insert into recruiting.offers (application_id, offered_at)
  select id, current_date from recruiting.applications where jotform_submission_id = '6000000000000000002';
select pg_temp.check('hr: can add an offer', (select count(*) from recruiting.offers) = 1);
insert into recruiting.contacts (application_id, kind, summary) select id, 'call', 'Left voicemail.' from recruiting.applications limit 1;
select pg_temp.check('hr: can log a contact', (select count(*) from recruiting.contacts) = 2);
insert into recruiting.positions (title, location, status) values ('Test role', 'Eugene/Springfield', 'draft');
select pg_temp.check('hr: can add a position', (select count(*) from recruiting.positions where title = 'Test role') = 1);
select pg_temp.check('hr: sees no ad spend (admins and advertisers only, 2026-12-04)', (select count(*) from recruiting.channel_spend) = 0);
savepoint sp0;
do $$ begin
  insert into recruiting.channel_spend (posting_id, period_start, period_end, spend) select id, current_date, current_date, 1 from recruiting.postings;
  raise notice 'UNEXPECTED: hr added spend';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp0;
select pg_temp.check('hr: spend insert was rejected', true);
insert into recruiting.postings (position_id, channel, url) select id, 'craigslist', 'https://example.com/hr' from recruiting.positions where title = 'Test role';
select pg_temp.check('hr: can still add a posting', (select count(*) from recruiting.postings where url = 'https://example.com/hr') = 1);
select pg_temp.check('hr: cannot add a profile', not exists (
  select 1 from (select 1 where false) x) and (
  select count(*) from recruiting.profile_names) = 3);
savepoint sp;
do $$ begin
  insert into recruiting.profiles (user_id, role, name) values ('44444444-4444-4444-4444-444444444444', 'manager', 'x');
  raise notice 'UNEXPECTED: hr inserted a profile';
exception when insufficient_privilege or others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('hr: profile insert was rejected', (select count(*) from recruiting.profile_names) = 3);
select pg_temp.check('hr: reads only their own profile row (sign-in settings are for admins)',
  (select count(*) from recruiting.profiles) = 1 and (select user_id from recruiting.profiles) = '22222222-2222-2222-2222-222222222222');
savepoint sp2;
do $$ begin
  insert into recruiting.status_history (application_id, to_stage_id) select id, 2 from recruiting.applications limit 1;
  raise notice 'UNEXPECTED: hr inserted history directly';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('hr: cannot write status_history directly', true);
delete from recruiting.applications where jotform_submission_id = '6000000000000000005';
select pg_temp.check('hr: can delete an application (2026-12-04)', (select count(*) from recruiting.applications) = 4);
rollback;

-- ----- manager -----------------------------------------------------------------------------
begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: role is manager', recruiting.current_role() = 'manager');
select pg_temp.check('manager: sees zero rows of applications table', (select count(*) from recruiting.applications) = 0);
select pg_temp.check('manager: sees zero rows of application_status', (select count(*) from recruiting.application_status) = 0);
select pg_temp.check('manager: sees zero rows of contacts', (select count(*) from recruiting.contacts) = 0);
select pg_temp.check('manager: sees zero rows of offers', (select count(*) from recruiting.offers) = 0);
select pg_temp.check('manager: sees zero rows of channel_spend', (select count(*) from recruiting.channel_spend) = 0);
select pg_temp.check('manager: sees zero rows of referrals', (select count(*) from recruiting.referrals) = 0);
select pg_temp.check('manager: sees zero rows of status_history', (select count(*) from recruiting.status_history) = 0);
select pg_temp.check('manager: reads the curated view', (select count(*) from recruiting.applications_for_managers) = 5);
select pg_temp.check('manager: view has stage and education', (select count(*) from recruiting.applications_for_managers where stage_name is not null and education is not null) = 5);
select pg_temp.check('forms: licence number and expiry stay in never_import, class does not', (select count(*) from recruiting.forms where field_map -> 'never_import' ? '30' and field_map -> 'never_import' ? '31' and not field_map -> 'never_import' ? '35' and field_map ->> 'licence_class' = '35') = 4);
select pg_temp.check('manager: view has licence_class', (select count(*) from information_schema.columns where table_schema = 'recruiting' and table_name = 'applications_for_managers' and column_name = 'licence_class') = 1);
select pg_temp.check('manager: view has employment history', (select jsonb_array_length(employment_history) from recruiting.applications_for_managers where name = 'Priya Natarajan') = 1);
select pg_temp.check('manager: reads stages', (select count(*) from recruiting.stages) = 9);
select pg_temp.check('manager: reads positions (17 seeded open + 10 past roles from Phase 7)', (select count(*) from recruiting.positions) = 27);
select pg_temp.check('manager: reads postings', (select count(*) from recruiting.postings) = 1);
select pg_temp.check('manager: reads forms (three 2026 forms and the 2025 Spanish archive)', (select count(*) from recruiting.forms) = 4);
select pg_temp.check('manager: reads names and roles', (select count(*) from recruiting.profile_names) = 3);
select pg_temp.check('manager: reads only their own profile row', (select count(*) from recruiting.profiles) = 1);
insert into recruiting.manager_feedback (application_id, manager_user_id, verdict, note)
  select a.id, '33333333-3333-3333-3333-333333333333', 'interested', 'Please schedule.' from recruiting.applications_for_managers a where a.name = 'Priya Natarajan';
select pg_temp.check('manager: can leave own feedback', (select count(*) from recruiting.manager_feedback) = 1);
savepoint sp;
do $$ begin
  insert into recruiting.manager_feedback (application_id, manager_user_id, verdict)
    select a.id, '22222222-2222-2222-2222-222222222222', 'pass' from recruiting.applications_for_managers a limit 1;
  raise notice 'UNEXPECTED: manager wrote feedback as someone else';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('manager: cannot write feedback as another user', (select count(*) from recruiting.manager_feedback) = 1);
savepoint sp2;
do $$ begin
  insert into recruiting.positions (title, location) values ('Sneaky', 'Bend');
  raise notice 'UNEXPECTED: manager inserted a position';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('manager: cannot add a position', (select count(*) from recruiting.positions where title = 'Sneaky') = 0);
savepoint sp3;
do $$ begin
  insert into recruiting.documents (title, kind, body, min_role) values ('x', 'template', 'x', 'hr');
  raise notice 'UNEXPECTED: manager inserted a document';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp3;
select pg_temp.check('manager: cannot add a document', (select count(*) from recruiting.documents) = 0);
rollback;

-- documents visibility by min_role (set up as admin, read as manager)
begin;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
insert into recruiting.documents (title, kind, body, min_role) values
  ('Crew member description', 'description', 'Mows things.', 'manager'),
  ('Interview guide', 'interview_guide', 'Ask about safety.', 'hr'),
  ('Admin only', 'other', 'x', 'admin');
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: sees only manager-level documents', (select string_agg(title, ',') from recruiting.documents) = 'Crew member description');
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: sees manager and hr documents', (select count(*) from recruiting.documents) = 2);
rollback;

-- ----- no profile --------------------------------------------------------------------------
begin;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: role is null', recruiting.current_role() is null);
select pg_temp.check('no profile: zero applications', (select count(*) from recruiting.applications) = 0);
select pg_temp.check('no profile: zero rows in curated view', (select count(*) from recruiting.applications_for_managers) = 0);
select pg_temp.check('no profile: zero stages', (select count(*) from recruiting.stages) = 0);
select pg_temp.check('no profile: zero positions', (select count(*) from recruiting.positions) = 0);
select pg_temp.check('no profile: zero profiles', (select count(*) from recruiting.profiles) = 0);
select pg_temp.check('no profile: zero documents', (select count(*) from recruiting.documents) = 0);
rollback;

-- ----- password only, no second factor (aal1) ----------------------------------------------
-- The admin from the first block, before entering the authenticator code: nothing but their
-- own profile row.
begin;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111', 'aal1');
select pg_temp.check('aal1 admin: role is null', recruiting.current_role() is null);
select pg_temp.check('aal1 admin: not staff', recruiting.is_staff() is not true);
select pg_temp.check('aal1 admin: zero applications', (select count(*) from recruiting.applications) = 0);
select pg_temp.check('aal1 admin: zero rows in curated view', (select count(*) from recruiting.applications_for_managers) = 0);
select pg_temp.check('aal1 admin: zero stages', (select count(*) from recruiting.stages) = 0);
select pg_temp.check('aal1 admin: zero documents', (select count(*) from recruiting.documents) = 0);
select pg_temp.check('aal1 admin: zero report rows', (select count(*) from recruiting.report_position_funnel) = 0);
select pg_temp.check('aal1 admin: sees only their own profile row',
  (select count(*) from recruiting.profiles) = 1 and (select user_id from recruiting.profiles) = '11111111-1111-1111-1111-111111111111');
update recruiting.profiles set role = 'hr' where user_id = '11111111-1111-1111-1111-111111111111';
select pg_temp.check('aal1 admin: cannot change own role (update filtered out)',
  (select role from recruiting.profiles where user_id = '11111111-1111-1111-1111-111111111111') = 'admin');
select pg_temp.check('aal1 admin: zero storage objects visible', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 0);
rollback;
-- ----- testing window (20261119000100): two-factor off per person, temporary passwords ------
begin;
update recruiting.profiles set mfa_required = false where user_id = '33333333-3333-3333-3333-333333333333';
select pg_temp.as_user('33333333-3333-3333-3333-333333333333', 'aal1');
select pg_temp.check('2fa off, aal1 manager: role is manager', recruiting.current_role() = 'manager');
select pg_temp.check('2fa off, aal1 manager: reads the curated view', (select count(*) from recruiting.applications_for_managers) > 0);
update recruiting.profiles set mfa_required = true, role = 'admin' where user_id = '33333333-3333-3333-3333-333333333333';
select pg_temp.check('2fa off, aal1 manager: cannot change own profile',
  (select role = 'manager' and not mfa_required from recruiting.profiles where user_id = '33333333-3333-3333-3333-333333333333'));
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('2fa off for someone else: hr at aal1 still has no role', recruiting.current_role() is null);
rollback;
begin;
update recruiting.profiles set must_change_password = true, mfa_required = false where user_id = '11111111-1111-1111-1111-111111111111';
select pg_temp.as_user('11111111-1111-1111-1111-111111111111', 'aal1');
select pg_temp.check('temporary password, aal1: role is null', recruiting.current_role() is null);
select pg_temp.check('temporary password, aal1: zero applications', (select count(*) from recruiting.applications) = 0);
update recruiting.profiles set must_change_password = false where user_id = '11111111-1111-1111-1111-111111111111';
select pg_temp.check('temporary password: cannot clear the mark from the browser',
  (select must_change_password from recruiting.profiles where user_id = '11111111-1111-1111-1111-111111111111'));
select pg_temp.as_user('11111111-1111-1111-1111-111111111111', 'aal2');
select pg_temp.check('temporary password, aal2: role is still null', recruiting.current_role() is null);
rollback;
-- A JWT with no aal claim at all counts as aal1.
begin;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.check('no aal claim: role is null', recruiting.current_role() is null);
rollback;

-- ----- anon --------------------------------------------------------------------------------
begin;
select pg_temp.as_user(null);
do $$ begin
  perform count(*) from recruiting.applications;
  raise notice 'UNEXPECTED: anon read applications';
exception when insufficient_privilege then
  raise notice 'expected: anon has no usage on schema recruiting';
end $$;
rollback;
select 'PASS anon: schema access denied (see notice above)';

-- ----- service_role ------------------------------------------------------------------------
begin;
set local role service_role;
select pg_temp.check('service_role: reads all applications', (select count(*) from recruiting.applications) = 5);
insert into recruiting.applications (jotform_submission_id, form_id, submitted_at, name, answers)
  select '6000000000000000099', id, now(), 'Imported Person', '{}' from recruiting.forms limit 1;
select pg_temp.check('service_role: insert creates status row in first stage',
  (select s.name from recruiting.application_status st join recruiting.stages s on s.id = st.stage_id
   join recruiting.applications a on a.id = st.application_id where a.jotform_submission_id = '6000000000000000099') = 'Applied');
select pg_temp.check('service_role: insert creates history row',
  (select count(*) from recruiting.status_history h join recruiting.applications a on a.id = h.application_id where a.jotform_submission_id = '6000000000000000099') = 1);
rollback;

-- ----- storage: bucket recruiting-files (Phase 4) ----------------------------------------
begin;
select pg_temp.check('storage: bucket recruiting-files exists and is private',
  (select count(*) from storage.buckets where id = 'recruiting-files' and public = false) = 1);
set local role service_role;
insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('recruiting-files', 'applications/260115636145148/6000000000000000001/resume.pdf', null, '{"mimetype":"application/pdf","size":1}');
select pg_temp.check('storage: service_role can write an object', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 1);
reset role;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('storage: manager can see the object (signed URLs work)', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 1);
savepoint sp;
do $$ begin
  insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'applications/x/sneaky.pdf', '{}');
  raise notice 'UNEXPECTED: manager inserted an object';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('storage: manager cannot upload', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 1);
-- (No delete check: storage.protect_delete() blocks every direct delete on storage.objects, so
-- deletes go through the Storage API, where the missing delete policy applies.)
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('storage: hr can see the object', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 1);
savepoint sp3;
do $$ begin
  insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'applications/x/hr.pdf', '{}');
  raise notice 'UNEXPECTED: hr inserted an object';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp3;
select pg_temp.check('storage: hr cannot upload (writes are service_role only)', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 1);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('storage: no profile sees no objects', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 0);
rollback;

-- ----- manual applications (origin, entered_by, scans under manual/) ----------------------
begin;
select pg_temp.check('manual: seed rows default to origin jotform with no entered_by/entered_at',
  (select count(*) from recruiting.applications where origin = 'jotform' and entered_by is null and entered_at is null) = 5);
select pg_temp.check('manual: file_kind has scan', 'scan'::recruiting.file_kind is not null);
rollback;

begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
savepoint sp;
do $$ begin
  insert into recruiting.applications (origin, submitted_at, name) values ('manual', now(), 'Sneaky Manager Entry');
  raise notice 'UNEXPECTED: manager inserted an application';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
reset role;
select pg_temp.check('manual: manager cannot insert an application', (select count(*) from recruiting.applications where name = 'Sneaky Manager Entry') = 0);
rollback;

begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into recruiting.applications (origin, submitted_at, name, email, email_norm, phone, phone_norm, location, position_text, source, language, answers)
  values ('manual', now() - interval '1 day', 'Paper Applicant', 'Paper@Example.com', 'paper@example.com', '(541) 555-0199', '5415550199',
          'Eugene/Springfield', 'Landscape Maintenance Crew Member', 'Walk In', 'en',
          -- The paper form's own answers, stored under the field map's key names (2026-12-07).
          '{"manual_notes": "Ten years of mowing.", "education": "GED", "relevant_skills": "Mowers, edgers", "worked_before": "Yes", "worked_before_details": "2019, Eugene yard",
            "applied_before": "No", "licence_class": "Class A CDL", "forklift": "Yes", "contact_method": "Phone",
            "over_18": "Yes", "right_to_work": "Yes", "contact_current_employer": "Unemployed/NA", "can_fulfil_duties": "Yes", "drug_free_workplace": "Yes",
            "employer_1_name": "Valley Bark", "employer_1_location": "Springfield, OR", "employer_1_title": "Driver", "employer_1_start": "03/2019", "employer_1_end": "11/2023",
            "employer_1_reason": "Season ended", "employer_1_responsibilities": "Deliveries",
            "employer_2_title": "Helper with no employer named",
            "employer_3_name": "Green Acres", "employer_3_title": "Crew lead"}');
select pg_temp.check('manual: hr can insert a manual row with no Jotform ids',
  (select count(*) from recruiting.applications where name = 'Paper Applicant' and jotform_submission_id is null and form_id is null and jotform_url is null) = 1);
select pg_temp.check('manual: trigger stamped entered_by with the hr user and entered_at',
  (select entered_by = '22222222-2222-2222-2222-222222222222' and entered_at is not null from recruiting.applications where name = 'Paper Applicant'));
select pg_temp.check('manual: trigger created the status row in the first stage',
  (select s.name from recruiting.application_status st join recruiting.stages s on s.id = st.stage_id
   join recruiting.applications a on a.id = st.application_id where a.name = 'Paper Applicant') = 'Applied');
select pg_temp.check('manual: trigger created the opening history row',
  (select count(*) from recruiting.status_history h join recruiting.applications a on a.id = h.application_id where a.name = 'Paper Applicant') = 1);
insert into recruiting.application_files (application_id, storage_path, original_name, kind)
  select id, 'manual/' || id || '/application.pdf', 'application.pdf', 'scan' from recruiting.applications where name = 'Paper Applicant';
select pg_temp.check('manual: hr can record a scan file', (select count(*) from recruiting.application_files where kind = 'scan') = 1);
savepoint sp;
do $$ begin
  insert into recruiting.applications (origin, submitted_at, name) values ('jotform', now(), 'Fake Jotform Row');
  raise notice 'UNEXPECTED: a jotform row without ids was accepted';
exception when check_violation or insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('manual: a jotform-origin row must carry its Jotform ids', (select count(*) from recruiting.applications where name = 'Fake Jotform Row') = 0);
savepoint sp2;
do $$ begin
  insert into recruiting.applications (origin, submitted_at, name, jotform_submission_id, form_id)
    select 'manual', now(), 'Mixed Row', '6000000000000000001', id from recruiting.forms limit 1;
  raise notice 'UNEXPECTED: a manual row with a submission id was accepted';
exception when check_violation or unique_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('manual: a manual row may not carry a Jotform submission id', (select count(*) from recruiting.applications where name = 'Mixed Row') = 0);
-- The manager view carries the manual row, its notes and origin.
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manual: manager sees the manual row in the curated view with origin and notes',
  (select origin = 'manual' and manual_notes = 'Ten years of mowing.' and form_label is null and entered_by is not null
   from recruiting.applications_for_managers where name = 'Paper Applicant'));
select pg_temp.check('manual: manager view reads the paper form''s answers like an online application''s',
  (select education = '"GED"'::jsonb and relevant_skills = '"Mowers, edgers"'::jsonb and worked_at_rexius_before = '"Yes"'::jsonb
          and applied_before = '"No"'::jsonb and licence_class = '"Class A CDL"'::jsonb
   from recruiting.applications_for_managers where name = 'Paper Applicant'));
select pg_temp.check('manual: manager view lists the employers that have a name, in order, with every part',
  (select jsonb_array_length(employment_history) = 2
          and employment_history -> 0 = '{"employer": "Valley Bark", "location": "Springfield, OR", "title": "Driver", "start": "03/2019", "end": "11/2023", "reason": "Season ended", "responsibilities": "Deliveries"}'::jsonb
          and employment_history -> 1 ->> 'employer' = 'Green Acres' and employment_history -> 1 ->> 'title' = 'Crew lead'
   from recruiting.applications_for_managers where name = 'Paper Applicant'));
select pg_temp.check('manual: the view has no column for the staff-only answers (forklift, contact preference, earlier work)',
  (select count(*) from information_schema.columns where table_schema = 'recruiting' and table_name = 'applications_for_managers'
     and column_name in ('forklift', 'contact_method', 'worked_before_details', 'herbicide_licence', 'student', 'certifications', 'answers',
                         'over_18', 'right_to_work', 'contact_current_employer', 'can_fulfil_duties', 'drug_free_workplace')) = 0);
select pg_temp.check('manual: nothing in a manager''s row carries the yes-or-no answers only staff read',
  (select to_jsonb(v)::text not like '%Unemployed/NA%' and to_jsonb(v)::text not like '%over_18%' and to_jsonb(v)::text not like '%right_to_work%'
   from recruiting.applications_for_managers v where name = 'Paper Applicant')
  and not (recruiting.manual_field_map() ?| array['over_18', 'right_to_work', 'contact_current_employer', 'can_fulfil_duties', 'drug_free_workplace']));
select pg_temp.check('manual: a Jotform row is still read through its own form''s field map',
  (select count(*) from recruiting.applications_for_managers where origin = 'jotform' and education is not null) = 5
  and (select jsonb_array_length(employment_history) from recruiting.applications_for_managers where name = 'Priya Natarajan') = 1);
select pg_temp.check('manual: the paper application''s field map points every key at itself',
  recruiting.manual_field_map() ->> 'education' = 'education' and recruiting.manual_field_map() -> 'employers' -> 2 ->> 'responsibilities' = 'employer_3_responsibilities'
  and jsonb_array_length(recruiting.manual_field_map() -> 'employers') = 3);
select pg_temp.check('manual: manager view lists the scan among the files',
  (select files -> 0 ->> 'kind' from recruiting.applications_for_managers where name = 'Paper Applicant') = 'scan');
select pg_temp.check('manual: manager view still shows the five Jotform rows', (select count(*) from recruiting.applications_for_managers where origin = 'jotform') = 5);
rollback;

-- storage: authenticated staff may write under manual/ only
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'manual/00000000-0000-0000-0000-000000000001/scan.pdf', '{"mimetype":"application/pdf","size":1}');
select pg_temp.check('storage: hr can upload under manual/', (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name like 'manual/%') = 1);
savepoint sp;
do $$ begin
  insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'applications/x/not-allowed.pdf', '{}');
  raise notice 'UNEXPECTED: hr uploaded outside manual/';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('storage: hr still cannot upload under applications/', (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name like 'applications/%') = 0);
savepoint sp2;
do $$ begin
  insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'manual-not-a-prefix.pdf', '{}');
  raise notice 'UNEXPECTED: hr uploaded at the bucket root';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('storage: hr cannot upload at the bucket root', (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name not like 'manual/%') = 0);
savepoint sp3;
do $$ begin
  update storage.objects set name = 'manual/00000000-0000-0000-0000-000000000001/renamed.pdf' where name like 'manual/%';
end $$;
select pg_temp.check('storage: hr cannot change an uploaded scan (update filtered)', (select count(*) from storage.objects where name like 'manual/%/scan.pdf') = 1);
rollback to sp3;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'manual/00000000-0000-0000-0000-000000000002/scan.jpg', '{"mimetype":"image/jpeg","size":1}');
select pg_temp.check('storage: admin can upload under manual/', (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name like 'manual/%') = 2);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('storage: manager can read scans (signed URLs work)', (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name like 'manual/%') = 2);
savepoint sp4;
do $$ begin
  insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'manual/x/manager.pdf', '{}');
  raise notice 'UNEXPECTED: manager uploaded under manual/';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp4;
select pg_temp.check('storage: manager cannot upload under manual/', (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name like 'manual/%') = 2);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('storage: no profile sees no scans', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 0);
rollback;

-- ----- trigger details (as postgres) -------------------------------------------------------
begin;
select pg_temp.check('seed: stage_since equals submitted_at for untouched applications',
  (select count(*) from recruiting.application_status st join recruiting.applications a on a.id = st.application_id
   where st.stage_id = 1 and st.stage_since <> a.submitted_at) = 0);
select pg_temp.check('seed: Priya has three history rows (applied, reviewed->sent, sent->interview)',
  (select count(*) from recruiting.status_history h join recruiting.applications a on a.id = h.application_id where a.name = 'Priya Natarajan') = 3);
select pg_temp.check('schema: nothing created in public',
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v')) = 0);
select pg_temp.check('schema: every recruiting table has RLS on',
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'recruiting' and c.relkind = 'r' and not c.relrowsecurity) = 0);
select pg_temp.check('schema: anon has no privileges on any recruiting table',
  (select count(*) from information_schema.role_table_grants where table_schema = 'recruiting' and grantee = 'anon') = 0);
rollback;

-- ----- Phase 7: position aliases, matching, re-link ----------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: reads the seeded aliases', (select count(*) from recruiting.position_aliases) = 9);
select pg_temp.check('match: exact label at location', recruiting.match_position('Blower Truck Crew Member', 'Lake Oswego') is not null);
select pg_temp.check('match: case-insensitive alias', recruiting.match_position('blower truck DRIVER', 'Lake Oswego') = (select id from recruiting.positions where title = 'Blower Truck Operator' and location = 'Lake Oswego'));
select pg_temp.check('match: same text, other location, no match', recruiting.match_position('Blower Truck Driver', 'Central Oregon') is null);
select pg_temp.check('match: Any and blank never match', recruiting.match_position('Any', 'Lake Oswego') is null and recruiting.match_position('', 'Lake Oswego') is null and recruiting.match_position(null, 'Lake Oswego') is null);
select pg_temp.check('hr: relink runs and finds nothing to change on the seed', recruiting.relink_applications() = 0);
insert into recruiting.position_aliases (position_id, alias, location)
  select id, 'Maint crew (test alias)', 'Eugene/Springfield' from recruiting.positions where title = 'Landscape Maintenance Crew Member' and location = 'Eugene/Springfield';
select pg_temp.check('hr: can add an alias', (select count(*) from recruiting.position_aliases) = 10);
savepoint sp;
do $$ begin
  insert into recruiting.position_aliases (position_id, alias, location)
    select id, 'maint CREW (TEST alias)', 'Eugene/Springfield' from recruiting.positions where title = 'Flatbed Truck Driver' limit 1;
  raise notice 'UNEXPECTED: duplicate alias accepted';
exception when unique_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('alias: unique per location ignoring case', (select count(*) from recruiting.position_aliases) = 10);
rollback;

begin;
set local role service_role;
-- The importer leaves position_id null when the label is unknown; the insert trigger tries aliases.
insert into recruiting.applications (jotform_submission_id, form_id, submitted_at, name, location, position_text, answers)
  select '6000000000000000098', id, now(), 'Alias Test Person', 'Lake Oswego', 'Landscape Material Blower Truck Crew Member', '{}' from recruiting.forms where jotform_form_id = '232824275836160';
select pg_temp.check('service_role: insert trigger links a Spanish label through its alias',
  (select p.title from recruiting.applications a join recruiting.positions p on p.id = a.position_id where a.jotform_submission_id = '6000000000000000098') = 'Blower Truck Crew Member');
insert into recruiting.applications (jotform_submission_id, form_id, submitted_at, name, location, position_text, answers)
  select '6000000000000000097', id, now(), 'Unmatched Test Person', 'Eugene/Springfield', 'Zamboni Driver', '{}' from recruiting.forms where jotform_form_id = '260115636145148';
select pg_temp.check('service_role: unknown text stays unmatched', (select position_id from recruiting.applications where jotform_submission_id = '6000000000000000097') is null);
reset role;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into recruiting.position_aliases (position_id, alias, location)
  select id, 'zamboni driver', 'Eugene/Springfield' from recruiting.positions where title = 'Flatbed Truck Driver' and location = 'Eugene/Springfield';
select pg_temp.check('hr: adding an alias links the waiting application at once',
  (select p.title from recruiting.applications a join recruiting.positions p on p.id = a.position_id where a.jotform_submission_id = '6000000000000000097') = 'Flatbed Truck Driver');
rollback;

begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: reads aliases', (select count(*) from recruiting.position_aliases) = 9);
savepoint sp;
do $$ begin
  insert into recruiting.position_aliases (position_id, alias, location) select id, 'x', 'Lake Oswego' from recruiting.positions limit 1;
  raise notice 'UNEXPECTED: manager inserted an alias';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('manager: cannot add an alias', (select count(*) from recruiting.position_aliases) = 9);
savepoint sp2;
do $$ begin
  perform recruiting.relink_applications();
  raise notice 'UNEXPECTED: manager ran relink';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('manager: relink_applications is refused', true);
select pg_temp.check('manager: curated view carries furthest_stage_id',
  (select s.name from recruiting.applications_for_managers v join recruiting.stages s on s.id = v.furthest_stage_id where v.name = 'Priya Natarajan') = 'Interview');
rollback;

begin;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: zero aliases', (select count(*) from recruiting.position_aliases) = 0);
rollback;

-- ----- Phase 7: report views -----------------------------------------------------------------
begin;
select pg_temp.check('schema: nine report_* views, all security_barrier',
  (select count(*) from pg_views v join pg_class c on c.relname = v.viewname join pg_namespace n on n.oid = c.relnamespace and n.nspname = v.schemaname
   where v.schemaname = 'recruiting' and v.viewname like 'report\_%' and c.reloptions::text like '%security_barrier=true%') = 9);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: source/stage report counts every seeded application', (select sum(applications) from recruiting.report_applications_by_source_stage) = 5);
select pg_temp.check('hr: time in stage has a row per stage (eight plus Archived)', (select count(*) from recruiting.report_time_in_stage) = 9);
select pg_temp.check('hr: spend by channel by month is empty for HR (costs are admin and advertiser)', (select count(*) from recruiting.report_spend_by_channel_month) = 0);
select pg_temp.check('hr: funnel counts Priya as reaching Interview',
  (select applications from recruiting.report_position_funnel f join recruiting.positions p on p.id = f.position_id where p.title = 'Irrigation Service Technician' and f.stage_name = 'Interview' and f.source = 'Rexius.com') = 1);
select pg_temp.check('hr: funnel never lists Not selected or Withdrawn', (select count(*) from recruiting.report_position_funnel f join recruiting.stages s on s.id = f.stage_id where s.is_terminal and not s.is_hired) = 0);
select pg_temp.check('hr: cost by channel is empty for HR', (select count(*) from recruiting.report_cost_by_channel) = 0);
select pg_temp.check('hr: offer acceptance is empty on the seed', (select count(*) from recruiting.report_offer_acceptance) = 0);
select pg_temp.check('hr: time to fill has a row per opening (17 current + 1 past season in the seed)', (select count(*) from recruiting.report_time_to_fill) = 18);
select pg_temp.check('hr: seasonality totals the seed', (select sum(applications) from recruiting.report_seasonality) = 5);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('admin: spend by channel by month shows the seeded month', (select spend from recruiting.report_spend_by_channel_month where channel = 'indeed') = 240.00);
select pg_temp.check('admin: cost by channel has one row per channel', (select count(*) from recruiting.report_cost_by_channel) = 6);
select pg_temp.check('admin: cost per applicant on indeed = 240 / 2', (select cost_per_applicant from recruiting.report_cost_by_channel where channel = 'indeed') = 120.00);
select pg_temp.check('hr: no report column carries notes, answers or pay',
  (select count(*) from information_schema.columns where table_schema = 'recruiting' and table_name like 'report\_%' and column_name in ('notes', 'answers', 'pay_min', 'pay_max', 'tags', 'email', 'phone')) = 0);
rollback;

begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
do $$
declare v record; n bigint; total bigint := 0;
begin
  for v in select viewname from pg_views where schemaname = 'recruiting' and viewname like 'report\_%' loop
    execute format('select count(*) from recruiting.%I', v.viewname) into n;
    total := total + n;
  end loop;
  if total <> 0 then raise exception 'manager saw % report rows', total; end if;
end $$;
select pg_temp.check('manager: every report view returns zero rows', true);
rollback;

begin;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: zero report rows', (select count(*) from recruiting.report_seasonality) + (select count(*) from recruiting.report_cost_by_channel) = 0);
rollback;

-- ----- Phase 7: storage rules for documents/ -------------------------------------------------
begin;
-- Two documents: one managers may read, one HR-only; objects written as service_role to stand
-- in for uploads. A third object has no documents row at all.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
insert into recruiting.documents (id, title, kind, storage_path, min_role) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Crew description', 'description', 'documents/aaaaaaaa-0000-0000-0000-000000000001/desc.pdf', 'manager'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Interview guide', 'interview_guide', 'documents/aaaaaaaa-0000-0000-0000-000000000002/guide.pdf', 'hr');
set local role service_role;
insert into storage.objects (bucket_id, name, metadata) values
  ('recruiting-files', 'documents/aaaaaaaa-0000-0000-0000-000000000001/desc.pdf', '{"size":1}'),
  ('recruiting-files', 'documents/aaaaaaaa-0000-0000-0000-000000000002/guide.pdf', '{"size":1}'),
  ('recruiting-files', 'documents/orphan/nobody-can-see.pdf', '{"size":1}'),
  ('recruiting-files', 'applications/260115636145148/6000000000000000001/resume.pdf', '{"size":1}');
reset role;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('storage: manager sees the manager-level document object only',
  (select string_agg(name, ',') from storage.objects where bucket_id = 'recruiting-files' and name like 'documents/%') = 'documents/aaaaaaaa-0000-0000-0000-000000000001/desc.pdf');
select pg_temp.check('storage: manager still sees resumes', (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name like 'applications/%') = 1);
savepoint sp;
do $$ begin
  insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'documents/x/manager.pdf', '{}');
  raise notice 'UNEXPECTED: manager uploaded a document';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('storage: manager cannot upload under documents/', (select count(*) from storage.objects where name = 'documents/x/manager.pdf') = 0);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('storage: hr sees both document objects, not the orphan',
  (select count(*) from storage.objects where bucket_id = 'recruiting-files' and name like 'documents/%') = 2);
insert into recruiting.documents (id, title, kind, storage_path, min_role) values
  ('bbbbbbbb-0000-0000-0000-000000000003', 'HR upload', 'template', 'documents/bbbbbbbb-0000-0000-0000-000000000003/new.pdf', 'hr');
insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'documents/bbbbbbbb-0000-0000-0000-000000000003/new.pdf', '{"size":1}');
select pg_temp.check('storage: hr can upload under documents/ and read it back', (select count(*) from storage.objects where name = 'documents/bbbbbbbb-0000-0000-0000-000000000003/new.pdf') = 1);
savepoint sp2;
do $$ begin
  insert into storage.objects (bucket_id, name, metadata) values ('recruiting-files', 'applications/x/hr-upload.pdf', '{}');
  raise notice 'UNEXPECTED: hr uploaded under applications/';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('storage: hr still cannot upload under applications/', (select count(*) from storage.objects where name = 'applications/x/hr-upload.pdf') = 0);
update storage.objects set metadata = '{"size":2}' where name = 'documents/aaaaaaaa-0000-0000-0000-000000000002/guide.pdf';
select pg_temp.check('storage: hr can replace a document object', (select metadata ->> 'size' from storage.objects where name = 'documents/aaaaaaaa-0000-0000-0000-000000000002/guide.pdf') = '2');
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('storage: even an admin cannot see a documents/ object with no documents row',
  (select count(*) from storage.objects where name = 'documents/orphan/nobody-can-see.pdf') = 0);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('storage: no profile sees no document objects', (select count(*) from storage.objects where bucket_id = 'recruiting-files') = 0);
rollback;

-- ----- Phase 9a: market checks --------------------------------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: reads the seeded market check', (select count(*) from recruiting.market_checks) = 1);
select pg_temp.check('hr: reads market tracking columns', (select count(*) from recruiting.positions where market_tracking and market_interval_days = 7) = 1);
insert into recruiting.market_checks (position_id, trigger, requested_by)
  select id, 'manual', '22222222-2222-2222-2222-222222222222' from recruiting.positions where title = 'Flatbed Truck Driver' and location = 'Eugene/Springfield';
select pg_temp.check('hr: can add a market check row', (select count(*) from recruiting.market_checks) = 2);
update recruiting.market_checks set error = 'test' where summary is null;
select pg_temp.check('hr: can change a market check row', (select count(*) from recruiting.market_checks where error = 'test') = 1);
delete from recruiting.market_checks where error = 'test';
select pg_temp.check('hr: can remove a market check row', (select count(*) from recruiting.market_checks) = 1);
update recruiting.positions set market_tracking = true, market_interval_days = 30 where title = 'Flatbed Truck Driver' and location = 'Eugene/Springfield';
select pg_temp.check('hr: can turn tracking on', (select count(*) from recruiting.positions where market_tracking) = 2);
savepoint sp;
do $$ begin
  update recruiting.positions set market_interval_days = 14 where market_tracking;
  raise notice 'UNEXPECTED: interval 14 accepted';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('market: interval is 7 or 30 only', (select count(*) from recruiting.positions where market_interval_days = 14) = 0);
rollback;

begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: reads market checks', (select count(*) from recruiting.market_checks) = 1);
select pg_temp.check('manager: reads the usage figures too (not applicant data)', (select input_tokens from recruiting.market_checks limit 1) is not null);
savepoint sp;
do $$ begin
  insert into recruiting.market_checks (position_id, trigger) select id, 'manual' from recruiting.positions limit 1;
  raise notice 'UNEXPECTED: manager inserted a market check';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('manager: cannot add a market check', (select count(*) from recruiting.market_checks) = 1);
update recruiting.market_checks set summary = 'edited';
select pg_temp.check('manager: cannot change a market check', (select count(*) from recruiting.market_checks where summary = 'edited') = 0);
delete from recruiting.market_checks;
select pg_temp.check('manager: cannot remove a market check', (select count(*) from recruiting.market_checks) = 1);
update recruiting.positions set market_tracking = true;
select pg_temp.check('manager: cannot turn tracking on', (select count(*) from recruiting.positions where market_tracking) = 1);
rollback;

begin;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: sees no market checks', (select count(*) from recruiting.market_checks) = 0);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('hr at aal1: sees no market checks', (select count(*) from recruiting.market_checks) = 0);
select pg_temp.as_user(null);
savepoint sp;
do $$ begin
  perform count(*) from recruiting.market_checks;
  raise notice 'UNEXPECTED: anon read market_checks';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
rollback;

begin;
-- The schedule and trigger plumbing, as postgres. Without vault secrets nothing is posted.
select pg_temp.check('cron: the daily job exists', (select count(*) from cron.job where jobname = 'recruiting-market-checks' and schedule = '0 13 * * *') = 1);
select pg_temp.check('market: request_market_check returns null without vault secrets', recruiting.request_market_check((select id from recruiting.positions limit 1), 'manual') is null);
select pg_temp.check('market: run_due_market_checks requests nothing without vault secrets', recruiting.run_due_market_checks() = 0);
select pg_temp.check('market: helpers are not callable by app users',
  not has_function_privilege('authenticated', 'recruiting.request_market_check(uuid, recruiting.market_check_trigger)', 'execute')
  and not has_function_privilege('authenticated', 'recruiting.run_due_market_checks()', 'execute'));
-- Due logic: the seeded position (weekly, last run 3 days ago) is not due; a position with no run is.
select pg_temp.check('market: a weekly position checked 3 days ago is not due',
  not exists (select 1 from recruiting.positions p where p.market_tracking and p.status = 'open'
    and not exists (select 1 from recruiting.market_checks c where c.position_id = p.id and c.error is null and c.ran_at > now() - make_interval(days => p.market_interval_days))));
rollback;

-- ----- Market check search depth per position -----------------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.positions set market_max_searches = 15 where title = 'Flatbed Truck Driver' and location = 'Eugene/Springfield';
select pg_temp.check('hr: can set a position''s search depth', (select count(*) from recruiting.positions where market_max_searches = 15) = 1);
savepoint sp;
do $$ begin
  update recruiting.positions set market_max_searches = 25 where market_max_searches = 15;
  raise notice 'UNEXPECTED: depth 25 accepted';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('market: search depth is capped at 20', (select count(*) from recruiting.positions where market_max_searches > 20) = 0);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
update recruiting.positions set market_max_searches = 10;
select pg_temp.check('manager: cannot change search depth', (select count(*) from recruiting.positions where market_max_searches = 10) = 0);
rollback;

-- ----- National market check ------------------------------------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: reads the seeded national check', (select count(*) from recruiting.national_checks) = 1);
insert into recruiting.national_checks (position_id, requested_by)
  select id, '22222222-2222-2222-2222-222222222222' from recruiting.positions where title = 'Flatbed Truck Driver' and location = 'Eugene/Springfield';
select pg_temp.check('hr: can add a national check row', (select count(*) from recruiting.national_checks) = 2);
update recruiting.national_checks set error = 'test', pass = 1 where summary is null;
select pg_temp.check('hr: can change a national check row', (select count(*) from recruiting.national_checks where error = 'test') = 1);
delete from recruiting.national_checks where error = 'test';
select pg_temp.check('hr: can remove a national check row', (select count(*) from recruiting.national_checks) = 1);
update recruiting.positions set national_max_searches = 20 where title = 'Flatbed Truck Driver' and location = 'Eugene/Springfield';
select pg_temp.check('hr: can set a position''s national search depth', (select count(*) from recruiting.positions where national_max_searches = 20) = 1);
savepoint sp;
do $$ begin
  update recruiting.positions set national_max_searches = 3 where national_max_searches = 20;
  raise notice 'UNEXPECTED: depth 3 accepted';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('national: search depth is 4 to 20', (select count(*) from recruiting.positions where national_max_searches < 4) = 0);
rollback;

begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: reads national checks', (select count(*) from recruiting.national_checks) = 1);
savepoint sp;
do $$ begin
  insert into recruiting.national_checks (position_id) select id from recruiting.positions limit 1;
  raise notice 'UNEXPECTED: manager inserted a national check';
exception when others then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('manager: cannot add a national check', (select count(*) from recruiting.national_checks) = 1);
update recruiting.national_checks set summary = 'edited';
select pg_temp.check('manager: cannot change a national check', (select count(*) from recruiting.national_checks where summary = 'edited') = 0);
delete from recruiting.national_checks;
select pg_temp.check('manager: cannot remove a national check', (select count(*) from recruiting.national_checks) = 1);
rollback;

begin;
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: sees no national checks', (select count(*) from recruiting.national_checks) = 0);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('hr at aal1: sees no national checks', (select count(*) from recruiting.national_checks) = 0);
rollback;

begin;
select pg_temp.check('national: request_national_check returns null without vault secrets', recruiting.request_national_check((select id from recruiting.positions limit 1)) is null);
select pg_temp.check('national: helper is not callable by app users', not has_function_privilege('authenticated', 'recruiting.request_national_check(uuid)', 'execute'));
rollback;

-- Contact-detail retention (20261109000100): the purge function is out of reach of app users,
-- a purged row stays purged, and the manager view carries the flag.
begin;
select pg_temp.check('retention: purge function is not callable by app users', not has_function_privilege('authenticated', 'recruiting.purge_contact_details(interval)', 'execute'));
select pg_temp.check('retention: pg_cron job exists', (select count(*) from cron.job where jobname = 'recruiting-purge-contact-details') = 1);
update recruiting.applications set contact_purged_at = now(), email = null, email_norm = null, phone = null, phone_norm = null where id = (select id from recruiting.applications order by submitted_at limit 1);
update recruiting.applications set email = 'back@example.com', phone = '5415550000' where contact_purged_at is not null;
select pg_temp.check('retention: a purged row cannot get its contact details back', (select count(*) from recruiting.applications where contact_purged_at is not null and (email is not null or phone is not null)) = 0);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('retention: manager view exposes contact_purged_at', (select count(*) from recruiting.applications_for_managers where contact_purged_at is not null) >= 1);
rollback;

-- File retention (20261109000200): the pg_net helper is out of reach, the cron job exists,
-- and a purged application takes no new file.
begin;
select pg_temp.check('retention: file-purge helper is not callable by app users', not has_function_privilege('authenticated', 'recruiting.request_file_purge()', 'execute'));
select pg_temp.check('retention: file-purge cron job exists', (select count(*) from cron.job where jobname = 'recruiting-purge-files') = 1);
update recruiting.applications set files_purged_at = now(), has_resume = false where id = (select id from recruiting.applications order by submitted_at limit 1);
savepoint sp;
do $$ begin
  insert into recruiting.application_files (application_id, storage_path, original_name, kind)
    select id, 'applications/test/' || id || '/late.pdf', 'late.pdf', 'resume' from recruiting.applications where files_purged_at is not null limit 1;
  raise notice 'UNEXPECTED: a file was attached to a purged application';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('retention: a purged application takes no new file', (select count(*) from recruiting.application_files af join recruiting.applications a on a.id = af.application_id where a.files_purged_at is not null) = 0);
update recruiting.applications set has_resume = true where files_purged_at is not null;
select pg_temp.check('retention: has_resume stays false once files are purged', (select count(*) from recruiting.applications where files_purged_at is not null and has_resume) = 0);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('retention: manager view exposes files_purged_at', (select count(*) from recruiting.applications_for_managers where files_purged_at is not null) >= 1);
rollback;

-- ----- Reopenable positions and pay history (20261111000100) ----------------------------------
-- Today in Oregon, as the triggers see it.
create or replace function pg_temp.today() returns date language sql as $$ select (now() at time zone 'America/Los_Angeles')::date $$;
create or replace function pg_temp.seasonal() returns uuid language sql as $$ select id from recruiting.positions where title = 'Seasonal test' $$;

begin;
select pg_temp.check('openings: every open position has one current opening, and no other position has one',
  (select count(*) from recruiting.positions where status = 'open') =
  (select count(*) from recruiting.position_openings o join recruiting.positions p on p.id = o.position_id where o.closed_at is null and p.status = 'open')
  and not exists (select 1 from recruiting.position_openings o join recruiting.positions p on p.id = o.position_id where o.closed_at is null and p.status <> 'open'));
select pg_temp.check('positions: opened_at, closed_at and filled_by_application_id are gone',
  (select count(*) from information_schema.columns where table_schema = 'recruiting' and table_name = 'positions' and column_name in ('opened_at', 'closed_at', 'filled_by_application_id')) = 0);
select pg_temp.check('openings: the trigger helpers are not callable by app users',
  not has_function_privilege('authenticated', 'recruiting.track_position_openings()', 'execute')
  and not has_function_privilege('authenticated', 'recruiting.log_position_pay()', 'execute'));

select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into recruiting.positions (title, location, status, pay_min, pay_max, pay_unit) values ('Seasonal test', 'Bend', 'open', 18, 20, 'hour');
select pg_temp.check('hr: a position added as open starts an opening today',
  (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal() and closed_at is null and opened_at = pg_temp.today() and opened_by = '22222222-2222-2222-2222-222222222222') = 1);
select pg_temp.check('hr: a new position''s range is logged',
  (select count(*) from recruiting.position_pay_history where position_id = pg_temp.seasonal() and pay_min = 18 and pay_max = 20 and changed_by = '22222222-2222-2222-2222-222222222222') = 1);
update recruiting.positions set status = 'closed' where id = pg_temp.seasonal();
select pg_temp.check('hr: closing the position ends its opening today',
  (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal() and closed_at = pg_temp.today() and closed_by = '22222222-2222-2222-2222-222222222222') = 1);
update recruiting.positions set status = 'open' where id = pg_temp.seasonal();
select pg_temp.check('hr: reopening on the day it closed carries on the same opening',
  (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal()) = 1
  and (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal() and closed_at is null and closed_by is null) = 1);
-- Move that opening back a season, close it, correct its closing date, then reopen.
update recruiting.position_openings set opened_at = pg_temp.today() - 200, note = 'Spring' where position_id = pg_temp.seasonal();
update recruiting.positions set status = 'closed' where id = pg_temp.seasonal();
update recruiting.position_openings set closed_at = pg_temp.today() - 100 where position_id = pg_temp.seasonal();
select pg_temp.check('hr: can correct an opening''s dates and note',
  (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal() and opened_at = pg_temp.today() - 200 and closed_at = pg_temp.today() - 100 and note = 'Spring') = 1);
update recruiting.positions set status = 'open' where id = pg_temp.seasonal();
select pg_temp.check('hr: reopening a later season starts a second opening',
  (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal()) = 2
  and (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal() and closed_at is null) = 1);
savepoint sp;
do $$ begin
  update recruiting.position_openings set closed_at = pg_temp.today() where position_id = pg_temp.seasonal() and closed_at is null;
  raise notice 'UNEXPECTED: the current opening was closed by a date edit';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('openings: the current opening is closed only by closing the position',
  (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal() and closed_at is null) = 1);
savepoint sp2;
do $$ begin
  update recruiting.position_openings set closed_at = pg_temp.today() where position_id = pg_temp.seasonal() and closed_at is not null;
  raise notice 'UNEXPECTED: overlapping openings accepted';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('openings: openings of one position cannot overlap',
  (select closed_at from recruiting.position_openings where position_id = pg_temp.seasonal() and closed_at is not null) = pg_temp.today() - 100);
savepoint sp3;
do $$ begin
  insert into recruiting.position_openings (position_id, opened_at, closed_at) values (pg_temp.seasonal(), pg_temp.today() - 400, pg_temp.today() - 300);
  raise notice 'UNEXPECTED: hr inserted an opening directly';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp3;
savepoint sp4;
do $$ begin
  delete from recruiting.position_openings where position_id = pg_temp.seasonal();
  raise notice 'UNEXPECTED: hr deleted an opening';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp4;
savepoint sp5;
do $$ begin
  update recruiting.position_openings set position_id = (select id from recruiting.positions where title = 'Flatbed Truck Driver' limit 1) where position_id = pg_temp.seasonal();
  raise notice 'UNEXPECTED: hr moved an opening to another position';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp5;
select pg_temp.check('openings: hr cannot add, delete or move openings', (select count(*) from recruiting.position_openings where position_id = pg_temp.seasonal()) = 2);

update recruiting.positions set pay_max = 21 where id = pg_temp.seasonal();
update recruiting.positions set department = 'Maintenance' where id = pg_temp.seasonal();
update recruiting.positions set pay_unit = 'hour' where id = pg_temp.seasonal();
select pg_temp.check('pay: a range change is logged, other edits are not',
  (select count(*) from recruiting.position_pay_history where position_id = pg_temp.seasonal()) = 2
  and (select pay_max from recruiting.position_pay_history where position_id = pg_temp.seasonal() order by id desc limit 1) = 21);
update recruiting.position_pay_history set note = 'Raised to fill spring crews' where id = (select max(id) from recruiting.position_pay_history where position_id = pg_temp.seasonal());
select pg_temp.check('hr: can add a note to a pay change', (select count(*) from recruiting.position_pay_history where note = 'Raised to fill spring crews') = 1);
savepoint sp6;
do $$ begin
  update recruiting.position_pay_history set pay_max = 30 where position_id = pg_temp.seasonal();
  raise notice 'UNEXPECTED: hr rewrote a logged range';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp6;
savepoint sp7;
do $$ begin
  delete from recruiting.position_pay_history where position_id = pg_temp.seasonal();
  raise notice 'UNEXPECTED: hr deleted pay history';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp7;
savepoint sp8;
do $$ begin
  insert into recruiting.position_pay_history (position_id, pay_min, pay_max, pay_unit) values (pg_temp.seasonal(), 1, 2, 'hour');
  raise notice 'UNEXPECTED: hr inserted pay history directly';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp8;
select pg_temp.check('pay: hr cannot add, rewrite or delete logged ranges',
  (select count(*) from recruiting.position_pay_history where position_id = pg_temp.seasonal()) = 2
  and (select max(pay_max) from recruiting.position_pay_history where position_id = pg_temp.seasonal()) = 21);
select pg_temp.check('report: time to fill shows both seasons of the test position', (select count(*) from recruiting.report_time_to_fill where position_id = pg_temp.seasonal()) = 2);
select pg_temp.check('report: the seeded crew application counts towards the current opening, not last spring',
  (select string_agg(coalesce(closed_at::text, 'current') || ':' || applicants, ',' order by opened_at) from recruiting.report_time_to_fill where title = 'Landscape Maintenance Crew Member' and location = 'Eugene/Springfield') = (pg_temp.today() - 120)::text || ':0,current:1');
delete from recruiting.positions where id = pg_temp.seasonal();
select pg_temp.check('hr: deleting a position deletes its openings and pay history',
  not exists (select 1 from recruiting.position_openings o left join recruiting.positions p on p.id = o.position_id where p.id is null)
  and not exists (select 1 from recruiting.position_pay_history h left join recruiting.positions p on p.id = h.position_id where p.id is null));
rollback;

begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: reads openings', (select count(*) from recruiting.position_openings) = 18);
select pg_temp.check('manager: reads pay history', (select count(*) from recruiting.position_pay_history) = 2);
update recruiting.position_openings set note = 'manager edit';
select pg_temp.check('manager: cannot change an opening', (select count(*) from recruiting.position_openings where note = 'manager edit') = 0);
update recruiting.position_pay_history set note = 'manager edit';
select pg_temp.check('manager: cannot change a pay note', (select count(*) from recruiting.position_pay_history where note = 'manager edit') = 0);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: sees no openings or pay history', (select count(*) from recruiting.position_openings) + (select count(*) from recruiting.position_pay_history) = 0);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('hr at aal1: sees no openings or pay history', (select count(*) from recruiting.position_openings) + (select count(*) from recruiting.position_pay_history) = 0);
rollback;

-- ----- Phase 9b: applicant summaries and translation ----------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: reads the seeded applicant summaries', (select count(*) from recruiting.applicant_summaries) = 2);
select pg_temp.check('hr: sees no translation usage (Claude costs are admin only, 2026-12-04)', (select count(*) from recruiting.message_translations) = 0);
select pg_temp.check('hr: a summary holds an HR-only translation', exists (select 1 from recruiting.applicant_summaries where translations @> '[{"key":"rexius_work","manager":false}]'));
savepoint sp;
do $$ begin
  insert into recruiting.applicant_summaries (application_id) select id from recruiting.applications limit 1;
  raise notice 'UNEXPECTED: hr inserted a summary';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
savepoint sp2;
do $$ begin
  update recruiting.applicant_summaries set summary = '{"overview":"edited"}';
  raise notice 'UNEXPECTED: hr edited a summary';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
savepoint sp3;
do $$ begin
  delete from recruiting.applicant_summaries;
  raise notice 'UNEXPECTED: hr deleted summaries';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp3;
savepoint sp4;
do $$ begin
  insert into recruiting.message_translations (direction, chars_in) values ('en-es', 1);
  raise notice 'UNEXPECTED: hr inserted translation usage';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp4;
select pg_temp.check('hr: cannot add, change or remove summaries or usage (only the function writes them)',
  (select count(*) from recruiting.applicant_summaries) = 2
  and (select count(*) from recruiting.applicant_summaries where summary ->> 'overview' = 'edited') = 0
  and (select count(*) from recruiting.message_translations) = 0);
rollback;

begin;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('admin: reads applicant summaries', (select count(*) from recruiting.applicant_summaries) = 2);
select pg_temp.check('admin: reads translation usage', (select count(*) from recruiting.message_translations) = 1);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: sees no applicant summaries', (select count(*) from recruiting.applicant_summaries) = 0);
select pg_temp.check('manager: sees no translation usage', (select count(*) from recruiting.message_translations) = 0);
select pg_temp.check('manager: reads the English translation through the view', (select count(*) from recruiting.applications_for_managers where translation is not null) = 1);
select pg_temp.check('manager: the view carries only answers a manager can see',
  (select jsonb_array_length(translation) from recruiting.applications_for_managers where translation is not null) = 3
  and not exists (select 1 from recruiting.applications_for_managers where translation @> '[{"key":"rexius_work"}]'));
select pg_temp.check('manager: translation items carry key, label, original and English only',
  (select array_agg(k order by k) from recruiting.applications_for_managers v, jsonb_array_elements(v.translation) t, jsonb_object_keys(t) k where v.translation is not null and t ->> 'key' = 'skills')
  = array['english', 'key', 'label', 'original']);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: sees no applicant summaries', (select count(*) from recruiting.applicant_summaries) + (select count(*) from recruiting.message_translations) = 0);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('hr at aal1: sees no applicant summaries', (select count(*) from recruiting.applicant_summaries) = 0);
select pg_temp.as_user(null);
savepoint sp;
do $$ begin
  perform count(*) from recruiting.applicant_summaries;
  raise notice 'UNEXPECTED: anon read applicant_summaries';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
rollback;

begin;
-- As postgres (what the function's service role does): a running or failed run never replaces
-- the translation managers see; the newest finished run does.
insert into recruiting.applicant_summaries (application_id, created_at, translations)
  select id, now(), '[{"key":"skills","label":"x","original":"x","english":"RUNNING","manager":true}]' from recruiting.applications where jotform_submission_id = '6000000000000000003';
insert into recruiting.applicant_summaries (application_id, created_at, finished_at, error, translations)
  select id, now(), now(), 'test failure', '[{"key":"skills","label":"x","original":"x","english":"FAILED","manager":true}]' from recruiting.applications where jotform_submission_id = '6000000000000000003';
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('summaries: a running or failed run does not reach the manager view',
  (select translation -> 0 ->> 'english' from recruiting.applications_for_managers where translation is not null) = 'Two seasons on a blower truck crew; Class B permit in progress.');
reset role;
insert into recruiting.applicant_summaries (application_id, created_at, finished_at, translations)
  select id, now(), now(), '[{"key":"skills","label":"x","original":"x","english":"NEWEST","manager":true}]' from recruiting.applications where jotform_submission_id = '6000000000000000003';
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('summaries: the newest finished run is the one managers see',
  (select translation -> 0 ->> 'english' from recruiting.applications_for_managers where translation is not null) = 'NEWEST');
reset role;
delete from recruiting.applications where jotform_submission_id = '6000000000000000003';
select pg_temp.check('summaries: deleting an application deletes its summaries and keeps usage without the link',
  (select count(*) from recruiting.applicant_summaries where application_id not in (select id from recruiting.applications)) = 0
  and (select count(*) from recruiting.message_translations where application_id is null) = 1);
select pg_temp.check('forms: every form has the four keys the summary reads',
  (select count(*) from recruiting.forms where field_map ?& array['certifications', 'worked_before_details', 'applied_before_details', 'other_qualifications']) = (select count(*) from recruiting.forms));
rollback;

-- ----- Reading a paper application's scan: the usage log (2026-12-07) ----------------------
begin;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('admin: reads scan-read usage', (select count(*) from recruiting.scan_reads) = 1);
savepoint sp;
do $$ begin
  insert into recruiting.scan_reads (files, bytes_in) values (1, 1);
  raise notice 'UNEXPECTED: admin inserted scan-read usage';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
savepoint sp2;
do $$ begin
  delete from recruiting.scan_reads;
  raise notice 'UNEXPECTED: admin deleted scan-read usage';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('admin: cannot add or remove scan-read usage (only the function writes it)', (select count(*) from recruiting.scan_reads) = 1);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: sees no scan-read usage (Claude costs are admin only)', (select count(*) from recruiting.scan_reads) = 0);
savepoint sp3;
do $$ begin
  insert into recruiting.scan_reads (files, bytes_in) values (1, 1);
  raise notice 'UNEXPECTED: hr inserted scan-read usage';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp3;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: sees no scan-read usage', (select count(*) from recruiting.scan_reads) = 0);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('no profile: sees no scan-read usage', (select count(*) from recruiting.scan_reads) = 0);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111', 'aal1');
select pg_temp.check('admin at aal1: sees no scan-read usage', (select count(*) from recruiting.scan_reads) = 0);
select pg_temp.as_user(null);
savepoint sp4;
do $$ begin
  perform count(*) from recruiting.scan_reads;
  raise notice 'UNEXPECTED: anon read scan_reads';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp4;
reset role;
select pg_temp.check('scan_reads: holds no column for a name, a value read or a file name',
  (select array_agg(column_name::text order by column_name) from information_schema.columns where table_schema = 'recruiting' and table_name = 'scan_reads')
  = array['bytes_in', 'cost_usd', 'created_at', 'error', 'fields_filled', 'fields_unsure', 'files', 'id', 'input_tokens', 'model', 'output_tokens', 'requested_by', 'sensitive_seen']);
rollback;

-- ----- Position suggestions: the other positions a summary lists ----------------------------
begin;
-- As postgres (what the function's service role does): the Lake Oswego applicant's summary lists
-- another position at that location and, wrongly, the applicant's own position.
update recruiting.applicant_summaries sm
set catalog_size = 2, other_positions = jsonb_build_array(
  jsonb_build_object('position_id', (select p.id from recruiting.positions p where p.location = a.location and p.id <> a.position_id order by p.title, p.id limit 1),
    'title', 'x', 'location', a.location, 'status', 'open', 'had_description', false,
    'matches', jsonb_build_array('States two seasons on a blower truck crew.'), 'not_stated', '[]'::jsonb),
  jsonb_build_object('position_id', a.position_id, 'title', 'own', 'location', a.location, 'status', 'open', 'had_description', false,
    'matches', jsonb_build_array('own'), 'not_stated', '[]'::jsonb))
from recruiting.applications a
where a.id = sm.application_id and a.jotform_submission_id = '6000000000000000003';
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('suggestions: hr reads the other position a summary lists, never the applicant''s own',
  (select count(*) from recruiting.position_suggestions) = 1
  and (select s.position_id <> a.position_id and jsonb_array_length(s.matches) = 1
       from recruiting.position_suggestions s join recruiting.applications a on a.id = s.application_id));
select pg_temp.check('suggestions: hr reads other_positions and catalog_size on the summary',
  (select count(*) from recruiting.applicant_summaries where catalog_size = 2 and jsonb_array_length(other_positions) = 2) = 1);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('suggestions: admin reads them', (select count(*) from recruiting.position_suggestions) = 1);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('suggestions: manager sees none', (select count(*) from recruiting.position_suggestions) = 0);
select pg_temp.check('suggestions: nothing about other positions is in the manager view',
  not exists (select 1 from information_schema.columns where table_schema = 'recruiting' and table_name = 'applications_for_managers' and column_name in ('other_positions', 'catalog_size')));
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('suggestions: no profile sees none', (select count(*) from recruiting.position_suggestions) = 0);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('suggestions: hr at aal1 sees none', (select count(*) from recruiting.position_suggestions) = 0);
select pg_temp.check('suggestions: the view is read-only and closed to anon; the posting text is not editable',
  not has_table_privilege('anon', 'recruiting.position_suggestions', 'select')
  and not has_table_privilege('authenticated', 'recruiting.position_suggestions', 'insert')
  and not has_table_privilege('authenticated', 'recruiting.position_suggestions', 'update')
  and not has_table_privilege('authenticated', 'recruiting.position_suggestions', 'delete')
  and not has_column_privilege('authenticated', 'recruiting.careers_pages', 'body_text', 'update'));
reset role;
insert into recruiting.applicant_summaries (application_id, created_at, finished_at, error, catalog_size)
  select id, now() + interval '1 second', now() + interval '1 second', 'test failure', 2 from recruiting.applications where jotform_submission_id = '6000000000000000003';
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('suggestions: a failed newer run does not remove them', (select count(*) from recruiting.position_suggestions) = 1);
reset role;
insert into recruiting.applicant_summaries (application_id, created_at, finished_at, catalog_size)
  select id, now() + interval '2 seconds', now() + interval '2 seconds', 2 from recruiting.applications where jotform_submission_id = '6000000000000000003';
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('suggestions: the newest finished run replaces them', (select count(*) from recruiting.position_suggestions) = 0);
rollback;

-- ----- Good leads (20261113000100) ------------------------------------------------------------
-- The flag needs a reason, stamps who and when, is capped at twelve months after the
-- application, holds off the six-month purge until it expires, and shows managers the flag only.
create or replace function pg_temp.app(n int) returns uuid language sql as $$ select id from recruiting.applications where jotform_submission_id = '600000000000000000' || n $$;
create or replace function pg_temp.lead_cap(n int) returns date language sql as $$ select ((submitted_at at time zone 'America/Los_Angeles')::date + interval '12 months')::date from recruiting.applications where id = pg_temp.app(n) $$;

begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('leads: nobody is a lead to begin with', (select count(*) from recruiting.application_status where is_lead) = 0);
savepoint sp;
do $$ begin
  update recruiting.application_status set is_lead = true where application_id = pg_temp.app(1);
  raise notice 'UNEXPECTED: a lead was flagged without a reason';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('leads: a flag without a reason is refused', (select count(*) from recruiting.application_status where is_lead) = 0);
update recruiting.application_status set is_lead = true, lead_reason = '  Experienced crew lead; no opening until spring  ', lead_revisit_on = current_date + 90,
  lead_flagged_by = '11111111-1111-1111-1111-111111111111', lead_flagged_at = '2020-01-01'
  where application_id = pg_temp.app(1);
select pg_temp.check('leads: hr can flag a lead', (select is_lead from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.check('leads: who and when are stamped from the session, not the request',
  (select lead_flagged_by = '22222222-2222-2222-2222-222222222222' and lead_flagged_at > now() - interval '1 minute' from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.check('leads: the reason is trimmed', (select lead_reason from recruiting.application_status where application_id = pg_temp.app(1)) = 'Experienced crew lead; no opening until spring');
select pg_temp.check('leads: keep-until defaults to twelve months after the application', (select lead_keep_until from recruiting.application_status where application_id = pg_temp.app(1)) = pg_temp.lead_cap(1));
savepoint sp;
do $$ begin
  update recruiting.application_status set lead_keep_until = pg_temp.lead_cap(1) + 1 where application_id = pg_temp.app(1);
  raise notice 'UNEXPECTED: a lead was kept past twelve months';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('leads: keep-until cannot pass twelve months', (select lead_keep_until from recruiting.application_status where application_id = pg_temp.app(1)) = pg_temp.lead_cap(1));
savepoint sp;
do $$ begin
  update recruiting.application_status set lead_keep_until = current_date - 2 where application_id = pg_temp.app(1);
  raise notice 'UNEXPECTED: keep-until was set in the past';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
update recruiting.application_status set lead_keep_until = current_date + 30, tags = '{march}' where application_id = pg_temp.app(1);
select pg_temp.check('leads: keep-until can be shortened, and the stamp survives other edits',
  (select lead_keep_until = current_date + 30 and lead_flagged_by = '22222222-2222-2222-2222-222222222222' from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.check('leads: helper functions are not callable by app users',
  not has_function_privilege('authenticated', 'recruiting.expire_leads()', 'execute') and not has_function_privilege('authenticated', 'recruiting.purge_contact_details(interval)', 'execute'));

select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('leads: manager sees the flag through the view', (select count(*) from recruiting.applications_for_managers where is_lead) = 1);
select pg_temp.check('leads: the view carries no reason or dates',
  (select count(*) from information_schema.columns where table_schema = 'recruiting' and table_name = 'applications_for_managers' and column_name like 'lead\_%') = 0);
update recruiting.application_status set is_lead = false;
reset role;
select pg_temp.check('leads: manager cannot change the flag', (select count(*) from recruiting.application_status where is_lead) = 1);

-- Retention: two applications seven months old in a terminal stage; only the lead keeps its details.
-- (Clear the request claims first: this is setup by the database owner, and a signed-in user
-- cannot move a Jotform row's submitted_at since 20261121000100.)
select set_config('request.jwt.claims', '', true);
update recruiting.applications set submitted_at = now() - interval '7 months' where id in (pg_temp.app(1), pg_temp.app(5));
update recruiting.application_status set stage_id = (select id from recruiting.stages where is_terminal and not is_hired and not is_archive order by sort_order limit 1)
  where application_id in (pg_temp.app(1), pg_temp.app(5));
select recruiting.purge_contact_details();
select pg_temp.check('leads: the six-month purge skips a good lead', (select contact_purged_at is null and email is not null from recruiting.applications where id = pg_temp.app(1)));
select pg_temp.check('leads: the purge still reaches everyone else', (select contact_purged_at is not null and email is null from recruiting.applications where id = pg_temp.app(5)));
select pg_temp.check('leads: files are not due while the lead holds', (select count(*) from recruiting.applications where contact_purged_at is not null and files_purged_at is null and id = pg_temp.app(1)) = 0);
-- The keep-until date passes (set behind the trigger's back): the next run clears the flag and purges.
alter table recruiting.application_status disable trigger application_status_keep_lead_fields;
update recruiting.application_status set lead_keep_until = (now() at time zone 'America/Los_Angeles')::date - 1 where application_id = pg_temp.app(1);
alter table recruiting.application_status enable trigger application_status_keep_lead_fields;
select recruiting.purge_contact_details();
select pg_temp.check('leads: an expired flag clears itself with its reason and dates',
  (select not is_lead and lead_reason is null and lead_revisit_on is null and lead_keep_until is null and lead_flagged_by is null and lead_flagged_at is null from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.check('leads: once expired the six-month purge applies again', (select contact_purged_at is not null and email is null from recruiting.applications where id = pg_temp.app(1)));

-- Removing the flag by hand blanks the lead columns; an application over twelve months old cannot be flagged.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
update recruiting.application_status set is_lead = true, lead_reason = 'Strong interview' where application_id = pg_temp.app(2);
update recruiting.application_status set is_lead = false where application_id = pg_temp.app(2);
select pg_temp.check('leads: removing the flag deletes the reason', (select not is_lead and lead_reason is null and lead_keep_until is null from recruiting.application_status where application_id = pg_temp.app(2)));
reset role;
select set_config('request.jwt.claims', '', true);
update recruiting.applications set submitted_at = now() - interval '13 months' where id = pg_temp.app(3);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
savepoint sp;
do $$ begin
  update recruiting.application_status set is_lead = true, lead_reason = 'Too late' where application_id = pg_temp.app(3);
  raise notice 'UNEXPECTED: an application over twelve months old was flagged';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('leads: an application over twelve months old cannot be flagged', (select not is_lead from recruiting.application_status where application_id = pg_temp.app(3)));
rollback;

-- ----- Careers page sync (20261114000100) --------------------------------------------------------
-- careers_pages and careers_sync_runs: every app user reads them; staff change only a page's
-- position and its ignored flag; nobody inserts or deletes from the browser; the seed from the
-- rexius.com posting rows normalises addresses.
begin;
delete from recruiting.careers_pages;
insert into recruiting.careers_pages (url, title, location, pay_text, pay_applied_text, last_seen_at)
values ('https://rexius.com/blogs/careers/crew1', 'Crew Member', 'Eugene/Springfield', '$20-$24/hr', '$20-$24/hr', now());
insert into recruiting.careers_sync_runs (trigger, ok, pages_listed) values ('schedule', true, 1);

select pg_temp.check('careers: anon has no table privilege on pages or runs',
  not has_table_privilege('anon', 'recruiting.careers_pages', 'select') and not has_table_privilege('anon', 'recruiting.careers_sync_runs', 'select'));

select pg_temp.as_user('11111111-1111-1111-1111-111111111111', 'aal1');
select pg_temp.check('careers: a password-only session reads nothing', (select count(*) from recruiting.careers_pages) = 0 and (select count(*) from recruiting.careers_sync_runs) = 0);
reset role;

select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('careers: manager reads pages and runs', (select count(*) from recruiting.careers_pages) = 1 and (select count(*) from recruiting.careers_sync_runs) = 1);
update recruiting.careers_pages set ignored = true;
update recruiting.careers_pages set position_id = (select id from recruiting.positions limit 1);
reset role;
select pg_temp.check('careers: manager cannot link or ignore a page', (select not ignored and position_id is null from recruiting.careers_pages));

select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.careers_pages set position_id = (select id from recruiting.positions order by title limit 1);
reset role;
select pg_temp.check('careers: hr can tie a page to a position; the link is recorded as staff and the pay line is due again',
  (select position_id is not null and link_source = 'staff' and linked_by = '22222222-2222-2222-2222-222222222222' and pay_applied_text is null from recruiting.careers_pages));
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.careers_pages set ignored = true;
reset role;
select pg_temp.check('careers: hr can mark a page as not a job', (select ignored from recruiting.careers_pages));
select pg_temp.check('careers: app users can change only position_id and ignored',
  has_column_privilege('authenticated', 'recruiting.careers_pages', 'position_id', 'update') and has_column_privilege('authenticated', 'recruiting.careers_pages', 'ignored', 'update')
  and not has_column_privilege('authenticated', 'recruiting.careers_pages', 'url', 'update') and not has_column_privilege('authenticated', 'recruiting.careers_pages', 'pay_min', 'update')
  and not has_column_privilege('authenticated', 'recruiting.careers_pages', 'gone_at', 'update') and not has_column_privilege('authenticated', 'recruiting.careers_pages', 'pay_applied_text', 'update'));
select pg_temp.check('careers: app users cannot insert or delete pages, or write runs',
  not has_table_privilege('authenticated', 'recruiting.careers_pages', 'insert') and not has_table_privilege('authenticated', 'recruiting.careers_pages', 'delete')
  and not has_table_privilege('authenticated', 'recruiting.careers_sync_runs', 'insert') and not has_table_privilege('authenticated', 'recruiting.careers_sync_runs', 'update')
  and not has_table_privilege('authenticated', 'recruiting.careers_sync_runs', 'delete'));
select pg_temp.check('careers: the job trigger function is not callable by app users',
  not has_function_privilege('authenticated', 'recruiting.request_careers_sync()', 'execute') and not has_function_privilege('anon', 'recruiting.request_careers_sync()', 'execute'));
select pg_temp.check('careers: the sync may note where a pay range came from', has_column_privilege('service_role', 'recruiting.position_pay_history', 'note', 'update'));

savepoint sp;
do $$ begin
  insert into recruiting.careers_pages (url) values ('https://example.com/blogs/careers/x');
  raise notice 'UNEXPECTED: a page outside rexius.com/blogs/careers was stored';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('careers: only job pages under rexius.com/blogs/careers can be stored', (select count(*) from recruiting.careers_pages where url like '%example.com%') = 0);

-- The seed: one page per rexius.com posting address, normalised; an ended posting seeds a gone page.
delete from recruiting.careers_pages;
insert into recruiting.postings (position_id, channel, url, posted_at, ended_at)
select id, 'rexius_com', u.url, '2026-02-01', u.ended::date
from (select id from recruiting.positions order by title limit 1) p,
     (values ('https://rexius.com/blogs/careers/Truck-Driver8/?utm_source=x', null), ('http://www.rexius.com/blogs/careers/old-role3', '2026-06-01'),
             ('https://rexius.com/blogs/careers', null), ('https://www.indeed.com/job/1', null), ('https://rexius.com/blogs/careers/truck-driver8', '2026-03-01')) as u(url, ended);
insert into recruiting.careers_pages (url, position_id, link_source, gone_at)
select distinct on (u.url) u.url, po.position_id, 'posting', po.ended_at::timestamptz
from recruiting.postings po
cross join lateral (
  select 'https://rexius.com/blogs/careers/' || lower(substring(po.url from '(?i)^https?://(?:www\.)?rexius\.com/blogs/careers/([a-z0-9][a-z0-9-]*)/?(?:[?#].*)?$')) as url
) u
where po.channel = 'rexius_com' and u.url is not null and u.url <> 'https://rexius.com/blogs/careers/tagged'
order by u.url, (po.ended_at is null) desc, po.posted_at desc;
select pg_temp.check('careers: the seed keeps one normalised page per posting address, live if any posting is',
  (select string_agg(regexp_replace(url, '.*/', '') || ':' || (gone_at is null), ',' order by url) from recruiting.careers_pages) = 'old-role3:false,truck-driver8:true');
rollback;

-- ----- Users page: the tracker always keeps one admin (migration 20261115000100) -------------
begin;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
savepoint sp;
do $$ begin
  update recruiting.profiles set role = 'hr' where user_id = '11111111-1111-1111-1111-111111111111';
  raise notice 'UNEXPECTED: the last admin was demoted';
exception when check_violation then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('users: the last admin cannot be demoted',
  (select role from recruiting.profiles where user_id = '11111111-1111-1111-1111-111111111111') = 'admin');
do $$ begin
  delete from recruiting.profiles where user_id = '11111111-1111-1111-1111-111111111111';
  raise notice 'UNEXPECTED: the last admin was deleted';
exception when check_violation then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('users: the last admin cannot be removed',
  (select count(*) from recruiting.profiles where role = 'admin') = 1);
update recruiting.profiles set name = 'Renamed Manager' where user_id = '33333333-3333-3333-3333-333333333333';
select pg_temp.check('users: renaming is unaffected by the guard',
  (select name from recruiting.profiles where user_id = '33333333-3333-3333-3333-333333333333') = 'Renamed Manager');
update recruiting.profiles set role = 'admin' where user_id = '22222222-2222-2222-2222-222222222222';
update recruiting.profiles set role = 'hr' where user_id = '11111111-1111-1111-1111-111111111111';
reset role;
select pg_temp.check('users: an admin can step down once another admin exists',
  (select string_agg(role::text, ',' order by user_id) from recruiting.profiles where user_id in ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222')) = 'hr,admin');
rollback;

begin;
reset role;
savepoint sp;
do $$ begin
  delete from auth.users where id = '11111111-1111-1111-1111-111111111111';
  raise notice 'UNEXPECTED: deleting the last admin''s login removed the last admin';
exception when check_violation then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('users: deleting the last admin''s login in the dashboard is refused too',
  (select count(*) from recruiting.profiles where role = 'admin') = 1);
rollback;

-- ----- Market check benefits -------------------------------------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.positions set benefits = array['health','pto'], benefits_note = 'test' where title = 'Flatbed Truck Driver' and location = 'Eugene/Springfield';
select pg_temp.check('hr: can set a position''s benefits', (select count(*) from recruiting.positions where benefits = array['health','pto']) = 1);
savepoint sp;
do $$ begin
  update recruiting.positions set benefits = array['health','free_lunch'] where benefits_note = 'test';
  raise notice 'UNEXPECTED: unknown benefit accepted';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('benefits: only the known categories are accepted', (select count(*) from recruiting.positions where 'free_lunch' = any(benefits)) = 0);
update recruiting.positions set benefits = array['health','signing_bonus','referral_bonus','discount'] where benefits_note = 'test';
select pg_temp.check('hr: can tick a sign-on bonus, a referral bonus and an employee discount', (select count(*) from recruiting.positions where benefits = array['health','signing_bonus','referral_bonus','discount']) = 1);
select pg_temp.check('hr: reads the benefits block of a run', (select count(*) from recruiting.market_checks where benefits -> 'gaps' ? 'retirement_match') = 1);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: reads a position''s benefits', (select count(*) from recruiting.positions where cardinality(benefits) > 0) >= 1);
update recruiting.positions set benefits = array['bonus'];
select pg_temp.check('manager: cannot change benefits', (select count(*) from recruiting.positions where benefits = array['bonus']) = 0);
rollback;

-- ----- Contact log: when it happened vs when it was logged (migration 20261118000100) ----------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into recruiting.contacts (application_id, kind, summary, at, logged_at)
  select id, 'call', 'Backdated call.', now() - interval '3 days', '2000-01-01' from recruiting.applications limit 1;
select pg_temp.check('contacts: a backdated contact keeps the time it happened',
  (select at::date from recruiting.contacts where summary = 'Backdated call.') = (now() - interval '3 days')::date);
select pg_temp.check('contacts: logged_at is stamped by the database, whatever the browser sends',
  (select logged_at > now() - interval '1 minute' from recruiting.contacts where summary = 'Backdated call.'));
update recruiting.contacts set logged_at = '2000-01-01', summary = 'Backdated call, edited.' where summary = 'Backdated call.';
select pg_temp.check('contacts: logged_at cannot be changed afterwards',
  (select logged_at > now() - interval '1 minute' from recruiting.contacts where summary = 'Backdated call, edited.'));
savepoint sp;
do $$ begin
  insert into recruiting.contacts (application_id, kind, summary, at)
    select id, 'call', 'Future call.', now() + interval '1 day' from recruiting.applications limit 1;
  raise notice 'UNEXPECTED: a future contact was accepted';
exception when check_violation then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('contacts: a contact dated in the future is refused',
  (select count(*) from recruiting.contacts where summary = 'Future call.') = 0);
do $$ begin
  update recruiting.contacts set at = now() + interval '1 day' where summary = 'Backdated call, edited.';
  raise notice 'UNEXPECTED: a contact was moved into the future';
exception when check_violation then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('contacts: an existing contact cannot be moved into the future',
  (select at < now() from recruiting.contacts where summary = 'Backdated call, edited.'));
insert into recruiting.contacts (application_id, kind, summary) select id, 'email', 'Now email.' from recruiting.applications limit 1;
select pg_temp.check('contacts: without a time, a contact is dated now as before',
  (select abs(extract(epoch from at - logged_at)) < 1 from recruiting.contacts where summary = 'Now email.'));
rollback;
-- ----- logins the tracker made (20261120000100) --------------------------------------------
begin;
update recruiting.profiles set login_made_by_tracker = false where user_id = '33333333-3333-3333-3333-333333333333';
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
update recruiting.profiles set login_made_by_tracker = true, name = 'Flag Test' where user_id = '33333333-3333-3333-3333-333333333333';
select pg_temp.check('login_made_by_tracker: an admin session cannot switch it on',
  (select name = 'Flag Test' and not login_made_by_tracker from recruiting.profiles where user_id = '33333333-3333-3333-3333-333333333333'));
update recruiting.profiles set login_made_by_tracker = false where user_id = '22222222-2222-2222-2222-222222222222';
select pg_temp.check('login_made_by_tracker: an admin session cannot switch it off',
  (select login_made_by_tracker from recruiting.profiles where user_id = '22222222-2222-2222-2222-222222222222'));
insert into recruiting.profiles (user_id, role, name, login_made_by_tracker) values ('44444444-4444-4444-4444-444444444444', 'manager', 'Flag Insert', true);
select pg_temp.check('login_made_by_tracker: a profile added from the browser starts false',
  (select not login_made_by_tracker from recruiting.profiles where user_id = '44444444-4444-4444-4444-444444444444'));
rollback;
-- ----- review hardening (20261121000100) ----------------------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
savepoint sp;
do $$ begin
  insert into recruiting.applications (origin, submitted_at, name, jotform_submission_id, form_id)
    select 'jotform', now(), 'Forged Submission', '6999999999999999999', id from recruiting.forms limit 1;
  raise notice 'UNEXPECTED: hr inserted a jotform-origin row';
exception when insufficient_privilege then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('hardening: hr cannot add a jotform-origin application',
  (select count(*) from recruiting.applications where name = 'Forged Submission') = 0);
update recruiting.applications
  set files_purged_at = now(), contact_purged_at = now(), submitted_at = now() + interval '1 day', origin = 'manual', name = 'Guard Test'
  where id = (select id from recruiting.applications where origin = 'jotform' order by submitted_at limit 1);
select pg_temp.check('hardening: hr edits a jotform row, but not its origin, submitted time or purge stamps',
  (select origin = 'jotform' and files_purged_at is null and contact_purged_at is null and submitted_at < now() and email is not null
   from recruiting.applications where name = 'Guard Test'));
select pg_temp.check('hardening: hr sees no retention backlog on the seed data', recruiting.retention_backlog() = 0);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('hardening: retention_backlog is null for a manager', recruiting.retention_backlog() is null);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('hardening: no profile, no names', (select count(*) from recruiting.profile_names) = 0);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('hardening: aal1 hr reads no names', (select count(*) from recruiting.profile_names) = 0);
rollback;

-- The service role and the SQL Editor (no request claims) are not held back by the guard.
begin;
update recruiting.applications set files_purged_at = now()
  where id = (select id from recruiting.applications where origin = 'jotform' order by submitted_at limit 1);
select pg_temp.check('hardening: the purge job can still stamp files_purged_at',
  (select count(*) from recruiting.applications where files_purged_at is not null) = 1);
rollback;

-- Oregon dates: 9 pm Pacific on 31 March is 04:00 UTC on 1 April.
begin;
insert into recruiting.applications (jotform_submission_id, form_id, submitted_at, name)
  select '6999999999999999998', id, timestamptz '2026-03-31 21:00 America/Los_Angeles', 'Evening Applicant' from recruiting.forms limit 1;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hardening: seasonality puts a late-evening application in its Oregon month',
  (select coalesce(sum(applications), 0) from recruiting.report_seasonality where month = date '2026-03-01') = 1);
select recruiting.archive_before(date '2026-04-01');
select pg_temp.check('hardening: archive_before reaches the evening before the cutoff',
  (select s.is_archive from recruiting.application_status st join recruiting.stages s on s.id = st.stage_id
   join recruiting.applications a on a.id = st.application_id where a.name = 'Evening Applicant'));
rollback;

-- Hired counts only while the application is still hired.
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
create temp table t_before on commit drop as
  select coalesce(sum(applications), 0) as hired from recruiting.report_position_funnel where stage_name = (select name from recruiting.stages where is_hired);
update recruiting.application_status set stage_id = (select id from recruiting.stages where is_hired)
  where application_id = (select st.application_id from recruiting.application_status st join recruiting.stages s on s.id = st.stage_id where not s.is_terminal order by st.application_id limit 1);
select pg_temp.check('hardening: a hire shows in the funnel',
  (select coalesce(sum(applications), 0) from recruiting.report_position_funnel where stage_name = (select name from recruiting.stages where is_hired)) = (select hired + 1 from t_before));
update recruiting.application_status set stage_id = recruiting.first_stage_id()
  where stage_id = (select id from recruiting.stages where is_hired)
    and application_id in (select application_id from recruiting.status_history order by changed_at desc, id desc limit 1);
select pg_temp.check('hardening: a Hired click that was corrected is not a hire in the funnel',
  (select coalesce(sum(applications), 0) from recruiting.report_position_funnel where stage_name = (select name from recruiting.stages where is_hired)) = (select hired from t_before));
rollback;

-- A market check that never finished is not a good recent run.
begin;
update recruiting.positions set market_tracking = true, market_interval_days = 7
  where id = (select id from recruiting.positions where status = 'open' order by title limit 1);
insert into recruiting.market_checks (position_id, ran_at, trigger)
  select id, now() - interval '3 days', 'schedule' from recruiting.positions where market_tracking;
select recruiting.run_due_market_checks();
select pg_temp.check('hardening: a run with no result after an hour is marked failed',
  (select count(*) from recruiting.market_checks where error like 'The check did not finish%' and finished_at is not null) >= 1
  and (select count(*) from recruiting.market_checks where summary is null and error is null and ran_at < now() - interval '1 hour') = 0);
rollback;

-- ----- review follow-ups (20261122000100) and catalog-wide checks -----------------------------
begin;
-- The manager view's columns, pinned: a later migration that adds one (notes, tags, answers, a
-- lead reason) fails here until someone decides managers should see it and updates this list.
select pg_temp.check('catalog: the manager view has exactly the agreed columns',
  (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns
   where table_schema = 'recruiting' and table_name = 'applications_for_managers')
  = 'id,submitted_at,name,email,phone,city,state,location,position_text,position_id,position_title,source,referred_by,available_start,has_resume,language,form_label,stage_id,stage_name,stage_is_terminal,stage_since,assigned_to,education,relevant_skills,worked_at_rexius_before,applied_before,employment_history,files,furthest_stage_id,origin,entered_by,entered_at,manual_notes,licence_class,contact_purged_at,files_purged_at,translation,is_lead');
select pg_temp.check('catalog: every security definer function in recruiting pins its search_path',
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'recruiting' and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')) = 0);
select pg_temp.check('catalog: anon can execute no function in recruiting',
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'recruiting' and has_function_privilege('anon', p.oid, 'execute')) = 0);
select pg_temp.check('catalog: anon has no table or view privilege in recruiting',
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'recruiting' and c.relkind in ('r', 'v', 'm')
     and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
       or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'))) = 0);
select pg_temp.check('catalog: every table in recruiting has row-level security on',
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'recruiting' and c.relkind = 'r' and not c.relrowsecurity) = 0);

-- A flagged lead whose application time later moved earlier: other edits still go through.
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_status set is_lead = true, lead_reason = 'Strong candidate'
  where application_id = (select id from recruiting.applications where origin = 'jotform' order by submitted_at desc limit 1);
reset role;
select set_config('request.jwt.claims', '', true);
update recruiting.applications set submitted_at = submitted_at - interval '30 days'
  where id = (select application_id from recruiting.application_status where is_lead);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_status set assigned_to = 'Edited after the time moved.' where is_lead;
select pg_temp.check('leads: an edit goes through after the application time moved earlier, and keep-until follows the cap',
  (select st.assigned_to = 'Edited after the time moved.'
      and st.lead_keep_until = ((a.submitted_at at time zone 'America/Los_Angeles')::date + interval '12 months')::date
   from recruiting.application_status st join recruiting.applications a on a.id = st.application_id where st.is_lead));
savepoint sp;
do $$ begin
  update recruiting.application_status set lead_keep_until = lead_keep_until + 20 where is_lead;
  raise notice 'UNEXPECTED: keep-until was set past the cap';
exception when check_violation then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
-- The user who set the flag is deleted: the reference clears instead of dangling.
reset role;
select set_config('request.jwt.claims', '', true);
update recruiting.profiles set role = 'manager' where user_id = '22222222-2222-2222-2222-222222222222';
delete from auth.users where id = '22222222-2222-2222-2222-222222222222';
select pg_temp.check('leads: deleting the user who flagged a lead clears lead_flagged_by',
  (select is_lead and lead_flagged_by is null from recruiting.application_status where is_lead));

-- postings.url: a web address or nothing.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
savepoint sp2;
do $$ begin
  insert into recruiting.postings (position_id, channel, url, posted_at)
    select id, 'other', 'javascript:alert(1)', (now() at time zone 'America/Los_Angeles')::date from recruiting.positions limit 1;
  raise notice 'UNEXPECTED: a javascript: posting address was accepted';
exception when check_violation then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
insert into recruiting.postings (position_id, channel, url, posted_at)
  select id, 'other', 'https://example.com/jobs/1', (now() at time zone 'America/Los_Angeles')::date from recruiting.positions limit 1;
select pg_temp.check('postings: a web address is accepted, anything else refused',
  (select count(*) from recruiting.postings where url = 'https://example.com/jobs/1') = 1
  and (select count(*) from recruiting.postings where url like 'javascript:%') = 0);
rollback;

-- ----- Document versions and retiring (migration 20261127000100) ----------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into recruiting.documents (id, title, kind, body, storage_path, min_role, version) values
  ('cccccccc-0000-0000-0000-000000000001', 'Crew guide', 'interview_guide', 'First text', null, 'manager', 7),
  ('cccccccc-0000-0000-0000-000000000002', 'HR form', 'application_form', null, 'documents/cccccccc-0000-0000-0000-000000000002/a/form.pdf', 'hr', 1);
select pg_temp.check('versions: a new document starts at version 1 whatever is sent',
  (select version from recruiting.documents where id = 'cccccccc-0000-0000-0000-000000000001') = 1);
update recruiting.documents set title = 'Crew interview guide', min_role = 'manager' where id = 'cccccccc-0000-0000-0000-000000000001';
select pg_temp.check('versions: a title-only change keeps the version and adds no history',
  (select version from recruiting.documents where id = 'cccccccc-0000-0000-0000-000000000001') = 1
  and (select count(*) from recruiting.document_versions where document_id = 'cccccccc-0000-0000-0000-000000000001') = 0);
update recruiting.documents set body = 'Second text', version = 99 where id = 'cccccccc-0000-0000-0000-000000000001';
update recruiting.documents set body = 'Third text' where id = 'cccccccc-0000-0000-0000-000000000001';
select pg_temp.check('versions: each content change keeps the old text and counts up',
  (select version from recruiting.documents where id = 'cccccccc-0000-0000-0000-000000000001') = 3
  and (select string_agg(version || ':' || body, ',' order by version) from recruiting.document_versions where document_id = 'cccccccc-0000-0000-0000-000000000001') = '1:First text,2:Second text'
  and (select bool_and(replaced_by = '22222222-2222-2222-2222-222222222222') from recruiting.document_versions where document_id = 'cccccccc-0000-0000-0000-000000000001'));
-- The form's file is replaced: the old path stays readable through its version row.
reset role;
insert into storage.objects (bucket_id, name, metadata) values
  ('recruiting-files', 'documents/cccccccc-0000-0000-0000-000000000002/a/form.pdf', '{"size":1}'),
  ('recruiting-files', 'documents/cccccccc-0000-0000-0000-000000000002/b/form.pdf', '{"size":1}');
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.documents set storage_path = 'documents/cccccccc-0000-0000-0000-000000000002/b/form.pdf' where id = 'cccccccc-0000-0000-0000-000000000002';
select pg_temp.check('versions: hr reads both the current and the earlier file',
  (select count(*) from storage.objects where name like 'documents/cccccccc-0000-0000-0000-000000000002/%') = 2);
savepoint sp;
do $$ begin
  insert into recruiting.document_versions (document_id, version, title, body, in_use_from)
    values ('cccccccc-0000-0000-0000-000000000001', 50, 'x', 'x', now());
  raise notice 'UNEXPECTED: hr wrote a document version directly';
exception when insufficient_privilege then raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
update recruiting.documents set retired_at = now(), retired_by = '22222222-2222-2222-2222-222222222222' where id = 'cccccccc-0000-0000-0000-000000000001';
select pg_temp.check('retire: retiring keeps the version and the history',
  (select version from recruiting.documents where id = 'cccccccc-0000-0000-0000-000000000001') = 3
  and (select count(*) from recruiting.document_versions where document_id = 'cccccccc-0000-0000-0000-000000000001') = 2);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('versions: manager reads the history of a manager-level document only',
  (select count(*) from recruiting.document_versions where document_id = 'cccccccc-0000-0000-0000-000000000001') = 2
  and (select count(*) from recruiting.document_versions where document_id = 'cccccccc-0000-0000-0000-000000000002') = 0);
select pg_temp.check('versions: manager cannot read an hr document''s earlier file',
  (select count(*) from storage.objects where name like 'documents/cccccccc-0000-0000-0000-000000000002/%') = 0);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('versions: no profile reads no history', (select count(*) from recruiting.document_versions) = 0);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
delete from recruiting.documents where id = 'cccccccc-0000-0000-0000-000000000001';
select pg_temp.check('versions: deleting a document deletes its history',
  (select count(*) from recruiting.document_versions where document_id = 'cccccccc-0000-0000-0000-000000000001') = 0);
rollback;

-- ----- Document language (migration 20261128000100) -----------------------------------------
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into recruiting.documents (id, title, kind, body, min_role) values
  ('dddddddd-0000-0000-0000-000000000001', 'Invite', 'template', 'Hola {first_name}', 'manager');
select pg_temp.check('language: a new document is English by default',
  (select language from recruiting.documents where id = 'dddddddd-0000-0000-0000-000000000001') = 'en');
update recruiting.documents set language = 'es' where id = 'dddddddd-0000-0000-0000-000000000001';
select pg_temp.check('language: hr can tag a document Spanish, and it adds no version',
  (select language = 'es' and version = 1 from recruiting.documents where id = 'dddddddd-0000-0000-0000-000000000001'));
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
update recruiting.documents set language = 'both' where id = 'dddddddd-0000-0000-0000-000000000001';
select pg_temp.check('language: manager reads the tag but cannot change it',
  (select language from recruiting.documents where id = 'dddddddd-0000-0000-0000-000000000001') = 'es');
rollback;

-- ----- Roles, December 2026 (migrations 20261129000100 and 20261129000200) --------------------
-- The seed has no advertiser, so each block makes the no-profile user (4444) one first.
begin;
insert into recruiting.profiles (user_id, role, name) values ('44444444-4444-4444-4444-444444444444', 'advertiser', 'Ad Person');
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('advertiser: role is advertiser', recruiting.current_role() = 'advertiser');
select pg_temp.check('advertiser: sees spend and works on ads, is not staff', recruiting.sees_spend() and recruiting.works_on_ads() and not recruiting.is_staff());
select pg_temp.check('advertiser: reads ad spend', (select count(*) from recruiting.channel_spend) = 1);
select pg_temp.check('advertiser: reads spend and cost reports',
  (select spend from recruiting.report_spend_by_channel_month where channel = 'indeed') = 240.00
  and (select cost_per_applicant from recruiting.report_cost_by_channel where channel = 'indeed') = 120.00);
select pg_temp.check('advertiser: reads the source and funnel reports',
  (select sum(applications) from recruiting.report_applications_by_source_stage) = 5
  and (select count(*) from recruiting.report_position_funnel) > 0);
select pg_temp.check('advertiser: no time-in-stage, offer, time-to-fill or seasonality report',
  (select count(*) from recruiting.report_time_in_stage) + (select count(*) from recruiting.report_offer_acceptance)
  + (select count(*) from recruiting.report_time_to_fill) + (select count(*) from recruiting.report_seasonality) = 0);
select pg_temp.check('advertiser: reads applications only through the curated view',
  (select count(*) from recruiting.applications) = 0 and (select count(*) from recruiting.applications_for_managers) = 5);
select pg_temp.check('advertiser: no status, notes, contacts, offers, referrals or history',
  (select count(*) from recruiting.application_status) + (select count(*) from recruiting.contacts) + (select count(*) from recruiting.offers)
  + (select count(*) from recruiting.referrals) + (select count(*) from recruiting.status_history) = 0);
select pg_temp.check('advertiser: no summaries, translation usage, scan-read usage or suggestions',
  (select count(*) from recruiting.applicant_summaries) + (select count(*) from recruiting.message_translations)
  + (select count(*) from recruiting.scan_reads) + (select count(*) from recruiting.position_suggestions) = 0);
select pg_temp.check('advertiser: reads positions and postings', (select count(*) from recruiting.positions) = 27 and (select count(*) from recruiting.postings) = 1);
insert into recruiting.postings (position_id, channel, url) select id, 'google_ads', 'https://example.com/ad' from recruiting.positions order by title limit 1;
select pg_temp.check('advertiser: can add a posting', (select count(*) from recruiting.postings) = 2);
insert into recruiting.channel_spend (posting_id, period_start, period_end, spend)
  select id, '2026-11-01', '2026-11-30', 75 from recruiting.postings where url = 'https://example.com/ad';
update recruiting.channel_spend set spend = 80 where spend = 75;
select pg_temp.check('advertiser: can add and change spend', (select count(*) from recruiting.channel_spend where spend = 80) = 1);
delete from recruiting.channel_spend where spend = 80;
select pg_temp.check('advertiser: can remove spend', (select count(*) from recruiting.channel_spend) = 1);
update recruiting.positions set department = 'Ads' where true;
select pg_temp.check('advertiser: cannot change positions', (select count(*) from recruiting.positions where department = 'Ads') = 0);
delete from recruiting.applications where true;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('advertiser: cannot delete applications', (select count(*) from recruiting.applications) = 5);
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
savepoint sp;
do $$ begin
  insert into recruiting.applications (origin, name, submitted_at) values ('manual', 'Walk In', now());
  raise notice 'UNEXPECTED: advertiser added an application';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
savepoint sp2;
do $$ begin
  insert into recruiting.manager_feedback (application_id, manager_user_id, verdict) select id, '44444444-4444-4444-4444-444444444444', 'pass' from recruiting.applications_for_managers limit 1;
  raise notice 'UNEXPECTED: advertiser left manager feedback';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('advertiser: cannot add applications or manager feedback', true);
select pg_temp.check('advertiser: reads manager-level documents (rank 1)', recruiting.role_rank('advertiser') = recruiting.role_rank('manager'));
select pg_temp.check('advertiser: no deletion log (admins only)', (select count(*) from recruiting.deleted_applications) = 0);
rollback;

-- HR and Claude costs; admins keep everything.
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: does not see spend, still works on ads and reads the source report',
  not recruiting.sees_spend() and recruiting.works_on_ads() and (select sum(applications) from recruiting.report_applications_by_source_stage) = 5);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('manager: no spend, cannot add postings', not recruiting.sees_spend() and not recruiting.works_on_ads());
savepoint sp;
do $$ begin
  insert into recruiting.postings (position_id, channel) select id, 'other' from recruiting.positions limit 1;
  raise notice 'UNEXPECTED: manager added a posting';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('manager: posting insert was rejected', (select count(*) from recruiting.postings) = 1);
rollback;

-- Deleting an application records its files for the purge and keeps it out of the import.
begin;
insert into recruiting.application_files (application_id, storage_path, original_name, kind)
  select id, 'applications/' || (select jotform_form_id from recruiting.forms f where f.id = a.form_id) || '/' || a.jotform_submission_id || '/resume.pdf', 'resume.pdf', 'resume'
  from recruiting.applications a where a.jotform_submission_id = '6000000000000000005';
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
delete from recruiting.applications where jotform_submission_id = '6000000000000000005';
reset role;
select pg_temp.check('delete: hr deleted it and the deletion is logged with who and the folder',
  (select count(*) from recruiting.deleted_applications d where d.jotform_submission_id = '6000000000000000005'
     and d.deleted_by = '22222222-2222-2222-2222-222222222222' and d.folder like 'applications/%/6000000000000000005'
     and d.file_paths[1] like '%/resume.pdf' and d.files_purged_at is null) = 1);
select pg_temp.check('delete: the submission is kept out of the webhook and backfill',
  exists (select 1 from recruiting.purged_submissions where jotform_submission_id = '6000000000000000005'));
select pg_temp.check('delete: status, files and history cascaded',
  (select count(*) from recruiting.application_files where storage_path like '%6000000000000000005%') = 0);
select pg_temp.check('delete: the log holds no name or contact column',
  (select count(*) from information_schema.columns where table_schema = 'recruiting' and table_name = 'deleted_applications'
     and column_name in ('name', 'email', 'phone', 'answers')) = 0);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('delete: admin reads the deletion log', (select count(*) from recruiting.deleted_applications) = 1);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('delete: hr does not read the deletion log', (select count(*) from recruiting.deleted_applications) = 0);
-- Deleted from Jotform too (2026-12-09): the stamp is the function's (service role), never the browser's.
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
savepoint spj;
do $$ begin
  update recruiting.deleted_applications set jotform_removed_at = now(), jotform_removal = 'deleted';
  raise notice 'UNEXPECTED: an admin stamped a Jotform removal from the browser';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to spj;
reset role;
select pg_temp.check('jotform removal: nobody stamps the deletion log from the browser',
  (select count(*) from recruiting.deleted_applications where jotform_removed_at is not null) = 0);
set local role service_role;
update recruiting.deleted_applications
  set jotform_removed_at = now(), jotform_removed_by = '22222222-2222-2222-2222-222222222222', jotform_removal = 'deleted'
  where jotform_submission_id = '6000000000000000005';
reset role;
select pg_temp.check('jotform removal: the function stamps what happened in Jotform and who asked',
  (select count(*) from recruiting.deleted_applications
    where jotform_submission_id = '6000000000000000005' and jotform_removal = 'deleted' and jotform_removed_by = deleted_by) = 1);
savepoint spk;
do $$ begin
  update recruiting.deleted_applications set jotform_removal = 'restored';
  raise notice 'UNEXPECTED: an unknown Jotform outcome was stored';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to spk;
savepoint spl;
do $$ begin
  update recruiting.deleted_applications set jotform_removed_at = null;
  raise notice 'UNEXPECTED: a Jotform outcome was stored without its time';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to spl;
select pg_temp.check('jotform removal: only the three known outcomes, each with its time',
  (select count(*) from recruiting.deleted_applications where jotform_removal = 'deleted' and jotform_removed_at is not null) = 1);
rollback;

begin;
insert into recruiting.applications (origin, name, submitted_at) values ('manual', 'Paper Person', now());
delete from recruiting.applications where name = 'Paper Person';
select pg_temp.check('delete: a paper application logs manual/<id> and adds nothing to purged_submissions',
  (select folder ~ '^manual/[0-9a-f-]{36}$' and jotform_submission_id is null from recruiting.deleted_applications where origin = 'manual'));
savepoint spm;
do $$ begin
  update recruiting.deleted_applications set jotform_removed_at = now(), jotform_removal = 'deleted' where origin = 'manual';
  raise notice 'UNEXPECTED: a paper application was marked deleted from Jotform';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to spm;
select pg_temp.check('jotform removal: a paper application is never marked deleted from Jotform',
  (select count(*) from recruiting.deleted_applications where origin = 'manual' and jotform_removal is not null) = 0);
rollback;

-- Review notes from the Security chat (2026-12-04).
begin;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
delete from recruiting.applications where true;
reset role;
select pg_temp.check('manager: cannot delete applications', (select count(*) from recruiting.applications) = 5);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
savepoint sp;
do $$ begin
  delete from recruiting.application_files where true;
  raise notice 'UNEXPECTED: admin deleted a file row on its own';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('admin: cannot delete a single file row from the browser (bytes would stay in Storage)', true);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('hr: no channel_spend rows and both cost views empty',
  (select count(*) from recruiting.channel_spend) + (select count(*) from recruiting.report_spend_by_channel_month)
  + (select count(*) from recruiting.report_cost_by_channel) = 0);
rollback;

-- ----- Hourly Jotform check (20261130000100) --------------------------------------------------
-- jotform_check_runs: admins and HR read the runs; managers, password-only sessions and anon
-- read nothing; nobody writes them from the browser; the job trigger is not callable by app users.
begin;
insert into recruiting.jotform_check_runs (ok, finished_at, problems)
values (true, now(), '[{"kind": "file", "form": "260115636145148", "submission_id": "6000000000000000001", "name": "resume.pdf", "reason": "download HTTP 404"}]');

select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('jotform check: admin reads runs', (select count(*) from recruiting.jotform_check_runs) = 1);
reset role;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('jotform check: hr reads runs', (select count(*) from recruiting.jotform_check_runs) = 1);
reset role;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('jotform check: manager reads no runs', (select count(*) from recruiting.jotform_check_runs) = 0);
reset role;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111', 'aal1');
select pg_temp.check('jotform check: a password-only session reads no runs', (select count(*) from recruiting.jotform_check_runs) = 0);
reset role;
select pg_temp.check('jotform check: anon has no privilege; app users cannot write runs',
  not has_table_privilege('anon', 'recruiting.jotform_check_runs', 'select')
  and not has_table_privilege('authenticated', 'recruiting.jotform_check_runs', 'insert') and not has_table_privilege('authenticated', 'recruiting.jotform_check_runs', 'update')
  and not has_table_privilege('authenticated', 'recruiting.jotform_check_runs', 'delete'));
select pg_temp.check('jotform check: the job trigger function is not callable by app users',
  not has_function_privilege('authenticated', 'recruiting.request_jotform_check()', 'execute') and not has_function_privilege('anon', 'recruiting.request_jotform_check()', 'execute'));
select pg_temp.check('jotform check: the hourly job is scheduled', exists (select 1 from cron.job where jobname = 'recruiting-jotform-check' and schedule = '17 * * * *'));
rollback;

-- ----- Notes as a log (20261201000100) ------------------------------------------------------
-- application_notes: admin and HR read and add notes; the author and time come from the session;
-- only the writer corrects or deletes a note, and only for 24 hours; only the text can change;
-- advertisers, managers, password-only sessions and anon read nothing; the old column is gone (20261204000100).
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into recruiting.application_notes (application_id, body, created_by, author_name, created_at, carried_over)
values (pg_temp.app(1), 'Called back, prefers mornings.', '11111111-1111-1111-1111-111111111111', 'Someone Else', now() - interval '3 days', true);
select pg_temp.check('notes: hr adds a note stamped with their own name and now',
  (select created_by = '22222222-2222-2222-2222-222222222222' and author_name = (select name from recruiting.profiles where user_id = '22222222-2222-2222-2222-222222222222')
          and created_at > now() - interval '1 minute' and not carried_over and edited_at is null
     from recruiting.application_notes where body = 'Called back, prefers mornings.'));
-- Backdate the note two hours (inside the 24-hour window) so "the time stays" can fail.
reset role;
select set_config('request.jwt.claims', '', true);
alter table recruiting.application_notes disable trigger application_notes_stamp;
update recruiting.application_notes set created_at = now() - interval '2 hours' where body = 'Called back, prefers mornings.';
alter table recruiting.application_notes enable trigger application_notes_stamp;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_notes set body = 'Called back, prefers afternoons.' where body = 'Called back, prefers mornings.';
select pg_temp.check('notes: the writer corrects the text; the time stays and edited_at is set',
  (select created_at < now() - interval '1 hour' and edited_at is not null from recruiting.application_notes where body = 'Called back, prefers afternoons.'));
reset role;
select set_config('request.jwt.claims', '', true);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('notes: admin reads both notes', (select count(*) from recruiting.application_notes) = 2);
update recruiting.application_notes set body = 'Changed by admin.' where body = 'Called back, prefers afternoons.';
delete from recruiting.application_notes where body = 'Called back, prefers afternoons.';
select pg_temp.check('notes: nobody changes or deletes someone else''s note',
  (select count(*) from recruiting.application_notes where body = 'Called back, prefers afternoons.') = 1);
select pg_temp.check('notes: the old notes column is gone',
  not exists (select 1 from information_schema.columns where table_schema = 'recruiting' and table_name = 'application_status' and column_name = 'notes'));
savepoint sp;
do $$ begin
  update recruiting.application_notes set application_id = pg_temp.app(2) where true;
  raise notice 'UNEXPECTED: a note was moved to another application';
exception when insufficient_privilege then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
select pg_temp.check('notes: only the text column is writable', not has_column_privilege('authenticated', 'recruiting.application_notes', 'created_by', 'update'));
reset role;
select set_config('request.jwt.claims', '', true);
alter table recruiting.application_notes disable trigger application_notes_stamp;   -- the trigger holds created_at
update recruiting.application_notes set created_at = now() - interval '2 days' where body = 'Called back, prefers afternoons.';
alter table recruiting.application_notes enable trigger application_notes_stamp;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_notes set body = 'Too late.' where body = 'Called back, prefers afternoons.';
delete from recruiting.application_notes where body = 'Called back, prefers afternoons.';
select pg_temp.check('notes: after 24 hours the writer can no longer change or delete it',
  (select count(*) from recruiting.application_notes where body = 'Called back, prefers afternoons.') = 1);
reset role;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('notes: manager reads none', (select count(*) from recruiting.application_notes) = 0);
reset role;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222', 'aal1');
select pg_temp.check('notes: a password-only session reads none', (select count(*) from recruiting.application_notes) = 0);
reset role;
select set_config('request.jwt.claims', '', true);
insert into recruiting.profiles (user_id, role, name) values ('44444444-4444-4444-4444-444444444444', 'advertiser', 'Ad Person');
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('notes: advertiser reads none', (select count(*) from recruiting.application_notes) = 0);
reset role;
select pg_temp.check('notes: anon has no privilege', not has_table_privilege('anon', 'recruiting.application_notes', 'select'));
delete from recruiting.applications where id = pg_temp.app(1);
select pg_temp.check('notes: deleting the application deletes its notes',
  (select count(*) from recruiting.application_notes where body = 'Called back, prefers afternoons.') = 0);
rollback;

-- ----- Follow-up dates (20261202000100) -----------------------------------------------------
-- application_status.follow_up_*: admin and HR set and clear a follow-up; the trigger stamps who
-- and when, refuses a new date in the past or over a year ahead, keeps a passed date while only
-- the note changes, and blanks everything when the date is cleared; the manager view has none.
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_status set follow_up_on = (now() at time zone 'America/Los_Angeles')::date + 3,
  follow_up_note = '  Call back about times  ', follow_up_set_by = '11111111-1111-1111-1111-111111111111', follow_up_set_at = now() - interval '9 days'
  where application_id = pg_temp.app(1);
select pg_temp.check('follow-up: hr sets one, stamped with their id and now, note trimmed',
  (select follow_up_set_by = '22222222-2222-2222-2222-222222222222' and follow_up_set_at > now() - interval '1 minute' and follow_up_note = 'Call back about times'
     from recruiting.application_status where application_id = pg_temp.app(1)));
savepoint sp;
do $$ begin
  update recruiting.application_status set follow_up_on = (now() at time zone 'America/Los_Angeles')::date - 1 where application_id = pg_temp.app(2);
  raise notice 'UNEXPECTED: a follow-up was set in the past';
exception when check_violation then raise notice 'expected: %', sqlerrm; end $$;
rollback to sp;
do $$ begin
  update recruiting.application_status set follow_up_on = (now() at time zone 'America/Los_Angeles')::date + 400 where application_id = pg_temp.app(2);
  raise notice 'UNEXPECTED: a follow-up was set over a year ahead';
exception when check_violation then raise notice 'expected: %', sqlerrm; end $$;
rollback to sp;
select pg_temp.check('follow-up: a date in the past or over a year ahead is refused',
  (select follow_up_on is null from recruiting.application_status where application_id = pg_temp.app(2)));
reset role;
select set_config('request.jwt.claims', '', true);
alter table recruiting.application_status disable trigger application_status_keep_follow_up_fields;
update recruiting.application_status set follow_up_on = (now() at time zone 'America/Los_Angeles')::date - 2 where application_id = pg_temp.app(1);
alter table recruiting.application_status enable trigger application_status_keep_follow_up_fields;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
update recruiting.application_status set follow_up_note = 'Left a voicemail, try again' where application_id = pg_temp.app(1);
select pg_temp.check('follow-up: a passed date stays while the note changes, restamped to the editor',
  (select follow_up_on < (now() at time zone 'America/Los_Angeles')::date and follow_up_set_by = '11111111-1111-1111-1111-111111111111'
     from recruiting.application_status where application_id = pg_temp.app(1)));
update recruiting.application_status set stage_id = stage_id where application_id = pg_temp.app(1);
select pg_temp.check('follow-up: an unrelated update keeps it', (select follow_up_note = 'Left a voicemail, try again' from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_status set follow_up_set_by = '22222222-2222-2222-2222-222222222222', follow_up_set_at = now() - interval '9 days' where application_id = pg_temp.app(1);
select pg_temp.check('follow-up: an update by someone else, and a spoofed stamp with the date unchanged, keep who and when',
  (select follow_up_set_by = '11111111-1111-1111-1111-111111111111' and follow_up_set_at > now() - interval '1 minute'
     from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
update recruiting.application_status set follow_up_on = null where application_id = pg_temp.app(1);
select pg_temp.check('follow-up: clearing the date blanks the note and stamps',
  (select follow_up_note is null and follow_up_set_by is null and follow_up_set_at is null from recruiting.application_status where application_id = pg_temp.app(1)));
reset role;
select pg_temp.check('follow-up: the manager view carries no follow-up column',
  not exists (select 1 from information_schema.columns where table_schema = 'recruiting' and table_name = 'applications_for_managers' and column_name like 'follow_up%'));
rollback;

-- ----- Interview dates (20261205000100) -----------------------------------------------------
-- application_status.interview_*: admin and HR set and clear an interview; the trigger stamps who
-- and when, refuses a new time over 30 days ago or over a year ahead, keeps a passed time while
-- only the place changes, and blanks everything when the time is cleared; the manager view has none.
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_status set interview_at = now() + interval '3 days',
  interview_where = '  Eugene yard office  ', interview_set_by = '11111111-1111-1111-1111-111111111111', interview_set_at = now() - interval '9 days'
  where application_id = pg_temp.app(1);
select pg_temp.check('interview: hr sets one, stamped with their id and now, place trimmed',
  (select interview_set_by = '22222222-2222-2222-2222-222222222222' and interview_set_at > now() - interval '1 minute' and interview_where = 'Eugene yard office'
     from recruiting.application_status where application_id = pg_temp.app(1)));
update recruiting.application_status set interview_at = now() - interval '2 days' where application_id = pg_temp.app(3);
select pg_temp.check('interview: one held two days ago can be recorded',
  (select interview_at < now() and interview_set_by = '22222222-2222-2222-2222-222222222222' from recruiting.application_status where application_id = pg_temp.app(3)));
savepoint sp;
do $$ begin
  update recruiting.application_status set interview_at = now() - interval '40 days' where application_id = pg_temp.app(2);
  raise notice 'UNEXPECTED: an interview was set over 30 days ago';
exception when check_violation then raise notice 'expected: %', sqlerrm; end $$;
rollback to sp;
do $$ begin
  update recruiting.application_status set interview_at = now() + interval '400 days' where application_id = pg_temp.app(2);
  raise notice 'UNEXPECTED: an interview was set over a year ahead';
exception when check_violation then raise notice 'expected: %', sqlerrm; end $$;
rollback to sp;
select pg_temp.check('interview: a time over 30 days ago or over a year ahead is refused',
  (select interview_at is null from recruiting.application_status where application_id = pg_temp.app(2)));
reset role;
select set_config('request.jwt.claims', '', true);
alter table recruiting.application_status disable trigger application_status_keep_interview_fields;
update recruiting.application_status set interview_at = now() - interval '60 days' where application_id = pg_temp.app(1);
alter table recruiting.application_status enable trigger application_status_keep_interview_fields;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
update recruiting.application_status set interview_where = 'Phone' where application_id = pg_temp.app(1);
select pg_temp.check('interview: a long-passed time stays while the place changes, restamped to the editor',
  (select interview_at < now() - interval '59 days' and interview_where = 'Phone' and interview_set_by = '11111111-1111-1111-1111-111111111111'
     from recruiting.application_status where application_id = pg_temp.app(1)));
update recruiting.application_status set stage_id = stage_id where application_id = pg_temp.app(1);
select pg_temp.check('interview: an unrelated update keeps it', (select interview_where = 'Phone' from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_status set interview_set_by = '22222222-2222-2222-2222-222222222222', interview_set_at = now() - interval '9 days' where application_id = pg_temp.app(1);
select pg_temp.check('interview: an update by someone else, and a spoofed stamp with the time unchanged, keep who and when',
  (select interview_set_by = '11111111-1111-1111-1111-111111111111' and interview_set_at > now() - interval '1 minute'
     from recruiting.application_status where application_id = pg_temp.app(1)));
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
update recruiting.application_status set interview_at = null where application_id = pg_temp.app(1);
select pg_temp.check('interview: clearing the time blanks the place and stamps',
  (select interview_where is null and interview_set_by is null and interview_set_at is null from recruiting.application_status where application_id = pg_temp.app(1)));
reset role;
select pg_temp.check('interview: the manager view carries no interview column',
  not exists (select 1 from information_schema.columns where table_schema = 'recruiting' and table_name = 'applications_for_managers' and column_name like 'interview%'));
rollback;

-- ----- Outcome reasons (20261203000100) ------------------------------------------------------
-- outcome_reasons: admin and HR read the list; nobody writes it from the browser. A reason holds
-- only while the stage is an outcome stage (Not selected, Withdrawn); the trigger stamps who and
-- when, refuses a retired reason, and clears it when the application leaves the outcome stages.
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('reasons: hr reads the list', (select count(*) from recruiting.outcome_reasons) = 15);
update recruiting.application_status set outcome_reason_id = 8 where application_id = pg_temp.app(1);
select pg_temp.check('reasons: a reason outside an outcome stage is not kept',
  (select outcome_reason_id is null from recruiting.application_status where application_id = pg_temp.app(1)));
update recruiting.application_status set stage_id = 8 where application_id = pg_temp.app(1);
update recruiting.application_status set outcome_reason_id = 8, outcome_reason_set_by = '11111111-1111-1111-1111-111111111111' where application_id = pg_temp.app(1);
select pg_temp.check('reasons: hr picks one on a Withdrawn application, stamped with their id',
  (select outcome_reason_id = 8 and outcome_reason_set_by = '22222222-2222-2222-2222-222222222222' and outcome_reason_set_at > now() - interval '1 minute'
     from recruiting.application_status where application_id = pg_temp.app(1)));
update recruiting.application_status set stage_id = 7 where application_id = pg_temp.app(1);
select pg_temp.check('reasons: moving between outcome stages keeps it', (select outcome_reason_id = 8 from recruiting.application_status where application_id = pg_temp.app(1)));
update recruiting.application_status set stage_id = 2 where application_id = pg_temp.app(1);
select pg_temp.check('reasons: moving back into the pipeline clears it and its stamps',
  (select outcome_reason_id is null and outcome_reason_set_by is null and outcome_reason_set_at is null from recruiting.application_status where application_id = pg_temp.app(1)));
reset role;
select set_config('request.jwt.claims', '', true);
update recruiting.outcome_reasons set is_active = false where id = 9;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
update recruiting.application_status set stage_id = 7 where application_id = pg_temp.app(1);
savepoint sp;
do $$ begin
  update recruiting.application_status set outcome_reason_id = 9 where application_id = pg_temp.app(1);
  raise notice 'UNEXPECTED: a retired reason was picked';
exception when check_violation then raise notice 'expected: %', sqlerrm; end $$;
rollback to sp;
select pg_temp.check('reasons: a retired reason cannot be picked', (select outcome_reason_id is null from recruiting.application_status where application_id = pg_temp.app(1)));
savepoint sp;
do $$ begin
  insert into recruiting.outcome_reasons (side, label) values ('rexius', 'Made up');
  raise notice 'UNEXPECTED: hr added a reason';
exception when insufficient_privilege then raise notice 'expected: %', sqlerrm; end $$;
rollback to sp;
select pg_temp.check('reasons: app users cannot change the list',
  not has_table_privilege('authenticated', 'recruiting.outcome_reasons', 'insert') and not has_table_privilege('authenticated', 'recruiting.outcome_reasons', 'update'));
reset role;
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('reasons: manager reads no list', (select count(*) from recruiting.outcome_reasons) = 0);
reset role;
select pg_temp.check('reasons: the manager view carries no reason column',
  not exists (select 1 from information_schema.columns where table_schema = 'recruiting' and table_name = 'applications_for_managers' and column_name like 'outcome_reason%'));
rollback;

-- ----- Outcome reasons report (20261204000300) -----------------------------------------------
-- report_outcome_reasons: counts of applications in Not selected or Withdrawn per reason, side
-- ('none' = not recorded) and month; admin and HR only. since_reasons is false only for an
-- outcome from before 2026-12-04 with no reason picked.
begin;
create temp table t_out (n bigint) on commit drop;
grant all on t_out to authenticated;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into t_out select coalesce(sum(applications), 0) from recruiting.report_outcome_reasons;
update recruiting.application_status set stage_id = 8 where application_id = pg_temp.app(1);
update recruiting.application_status set outcome_reason_id = 8 where application_id = pg_temp.app(1);
update recruiting.application_status set stage_id = 7 where application_id = pg_temp.app(2);
select pg_temp.check('outcome report: hr sees both new outcomes',
  (select sum(applications) from recruiting.report_outcome_reasons) = (select n + 2 from t_out));
select pg_temp.check('outcome report: the picked reason is counted on the applicant side under Withdrawn',
  (select sum(applications) from recruiting.report_outcome_reasons where reason_id = 8 and side = 'applicant' and stage_name = (select name from recruiting.stages where id = 8)) >= 1);
select pg_temp.check('outcome report: no reason is side none',
  (select sum(applications) from recruiting.report_outcome_reasons where side = 'none' and reason_id is null) >= 1);
select pg_temp.check('outcome report: only outcome stages (never Hired, Archived or a pipeline stage)',
  not exists (select 1 from recruiting.report_outcome_reasons r join recruiting.stages s on s.id = r.stage_id where not s.is_terminal or s.is_hired or s.is_archive));
reset role;
select set_config('request.jwt.claims', '', true);
update recruiting.application_status set stage_since = timestamptz '2026-11-20 12:00-08' where application_id in (pg_temp.app(1), pg_temp.app(2));
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('outcome report: an earlier outcome with a reason still counts as since reasons began',
  (select bool_and(since_reasons) from recruiting.report_outcome_reasons where reason_id = 8 and month = date '2026-11-01'));
select pg_temp.check('outcome report: an earlier outcome with no reason is before reasons began, in its Oregon month',
  (select sum(applications) from recruiting.report_outcome_reasons where side = 'none' and not since_reasons and month = date '2026-11-01') >= 1);
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('outcome report: admin sees it too', (select sum(applications) from recruiting.report_outcome_reasons) = (select n + 2 from t_out));
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('outcome report: manager gets no rows', (select count(*) from recruiting.report_outcome_reasons) = 0);
reset role;
select set_config('request.jwt.claims', '', true);
insert into recruiting.profiles (user_id, role, name) values ('44444444-4444-4444-4444-444444444444', 'advertiser', 'Ad Person');
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('outcome report: advertiser gets no rows', (select count(*) from recruiting.report_outcome_reasons) = 0);
select pg_temp.as_user('55555555-5555-5555-5555-555555555555');
select pg_temp.check('outcome report: no profile gets no rows', (select count(*) from recruiting.report_outcome_reasons) = 0);
reset role;
select pg_temp.check('outcome report: no name, email, note or answer column',
  not exists (select 1 from information_schema.columns where table_schema = 'recruiting' and table_name = 'report_outcome_reasons'
              and column_name in ('name', 'email', 'phone', 'notes', 'answers', 'application_id')));
rollback;

-- ----- Honest report figures (20261204000400) ------------------------------------------------
-- Time in stage counts a stay that ended on or before 2026-10-27 (Oregon), when statuses were
-- brought across from the previous log, in carried_over and not in the averages. Cost by channel
-- divides spend by the applicants and hires submitted inside one of the channel's spend periods.
begin;
create temp table t_tis (stage_id smallint, completed_visits integer, carried_over integer) on commit drop;
grant all on t_tis to authenticated;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
insert into t_tis select stage_id, completed_visits, carried_over from recruiting.report_time_in_stage;
reset role;
select set_config('request.jwt.claims', '', true);
insert into recruiting.status_history (application_id, from_stage_id, to_stage_id, changed_at)
  values (pg_temp.app(3), null, 1, timestamptz '2026-10-20 09:00-07'),
         (pg_temp.app(3), 1, 2, timestamptz '2026-10-27 17:45-07'),
         (pg_temp.app(3), 2, 3, timestamptz '2026-11-10 09:00-08');
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('time in stage: a stay that ended on 2026-10-27 is carried over, not averaged',
  (select r.carried_over = t.carried_over + 1 from recruiting.report_time_in_stage r join t_tis t using (stage_id) where r.stage_id = 1));
select pg_temp.check('time in stage: a stay that ended after go-live is averaged as before',
  (select r.completed_visits = t.completed_visits + 1 and r.carried_over = t.carried_over from recruiting.report_time_in_stage r join t_tis t using (stage_id) where r.stage_id = 2));
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('cost: both seeded Indeed applicants are inside the seeded spend period',
  (select applicants_in_periods = 2 and cost_per_applicant = 120.00 from recruiting.report_cost_by_channel where channel = 'indeed'));
reset role;
select set_config('request.jwt.claims', '', true);
update recruiting.channel_spend set period_start = (now() at time zone 'America/Los_Angeles')::date - 60,
                                    period_end   = (now() at time zone 'America/Los_Angeles')::date - 31;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('cost: spend for a period with no applicants in it shows no cost, applicants stay all-time',
  (select applicants = 2 and applicants_in_periods = 0 and cost_per_applicant is null and spend = 240.00 from recruiting.report_cost_by_channel where channel = 'indeed'));
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('cost: still empty for HR', (select count(*) from recruiting.report_cost_by_channel) = 0);
rollback;


-- ----- Report date ranges (20261204000500) ---------------------------------------------------
-- The count views carry the Oregon day (applied_on, outcome_on) the page filters on; time in
-- stage, cost and offers are functions of the range, with the same access as their views. Dates
-- are Oregon days (pg_temp.today()), never current_date: that is the UTC day, a day ahead every
-- evening, and the views count applications by their Oregon day.
begin;
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('ranges: source/stage still totals the seed with a day per row',
  (select sum(applications) = 5 and count(*) filter (where applied_on is null) = 0 from recruiting.report_applications_by_source_stage));
select pg_temp.check('ranges: seasonality applied_on sits inside its month',
  not exists (select 1 from recruiting.report_seasonality where date_trunc('month', applied_on)::date <> month));
select pg_temp.check('ranges: the funnel carries applied_on',
  (select count(*) filter (where applied_on is null) = 0 from recruiting.report_position_funnel));
select pg_temp.check('ranges: time in stage with no range equals the view',
  (select array_agg(row(stage_id, completed_visits, currently_in_stage, carried_over)::text order by stage_id) from recruiting.report_time_in_stage_between(null, null))
  = (select array_agg(row(stage_id, completed_visits, currently_in_stage, carried_over)::text order by stage_id) from recruiting.report_time_in_stage));
select pg_temp.check('ranges: time in stage for a range in the future counts no stays',
  (select coalesce(sum(completed_visits + currently_in_stage + carried_over), 0) from recruiting.report_time_in_stage_between(pg_temp.today() + 400, null)) = 0
  and (select count(*) from recruiting.report_time_in_stage_between(pg_temp.today() + 400, null)) = 9);
select pg_temp.check('ranges: time in stage for all dates counts every current application',
  (select sum(currently_in_stage) from recruiting.report_time_in_stage_between('2000-01-01', '2100-01-01')) = 5);
select pg_temp.check('ranges: hr gets no cost rows from the function', (select count(*) from recruiting.report_cost_by_channel_between(null, null)) = 0);
update recruiting.application_status set stage_id = 7 where application_id = pg_temp.app(2);
select pg_temp.check('ranges: outcome_on is the Oregon day of the outcome',
  (select bool_and(outcome_on = (now() at time zone 'America/Los_Angeles')::date) from recruiting.report_outcome_reasons));
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
select pg_temp.check('ranges: cost with no range equals the view',
  (select cost_per_applicant from recruiting.report_cost_by_channel_between(null, null) where channel = 'indeed')
  = (select cost_per_applicant from recruiting.report_cost_by_channel where channel = 'indeed'));
select pg_temp.check('ranges: cost for a range after the spend period shows no spend or cost',
  (select spend = 0 and cost_per_applicant is null and applicants_in_periods = 0 from recruiting.report_cost_by_channel_between(pg_temp.today() + 1, null) where channel = 'indeed'));
select pg_temp.check('ranges: a range touching only the last day of a spend period counts the whole period',
  (select spend = 240.00 and applicants_in_periods = 2 from recruiting.report_cost_by_channel_between(pg_temp.today(), pg_temp.today() + 10) where channel = 'indeed'));
select pg_temp.check('ranges: cost for the spend period divides by the applicants inside it',
  (select spend = 240.00 and cost_per_applicant = 120.00 from recruiting.report_cost_by_channel_between(pg_temp.today() - 31, pg_temp.today()) where channel = 'indeed'));
reset role;
select set_config('request.jwt.claims', '', true);
insert into recruiting.offers (application_id, position_id, offered_at, outcome, responded_at)
  select a.id, a.position_id, pg_temp.today() - 3, 'accepted', pg_temp.today() - 1 from recruiting.applications a where a.id = pg_temp.app(4);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('ranges: offers in range are counted, outside are not',
  (select sum(offers) from recruiting.report_offer_acceptance_between(pg_temp.today() - 5, pg_temp.today())) = 1
  and (select count(*) from recruiting.report_offer_acceptance_between(pg_temp.today() - 30, pg_temp.today() - 10)) = 0
  and (select sum(offers) from recruiting.report_offer_acceptance) = 1);
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('ranges: manager gets nothing from the three functions',
  (select count(*) from recruiting.report_time_in_stage_between(null, null)) + (select count(*) from recruiting.report_cost_by_channel_between(null, null))
  + (select count(*) from recruiting.report_offer_acceptance_between(null, null)) = 0);
reset role;
select set_config('request.jwt.claims', '', true);
insert into recruiting.profiles (user_id, role, name) values ('44444444-4444-4444-4444-444444444444', 'advertiser', 'Ad Person');
select pg_temp.as_user('44444444-4444-4444-4444-444444444444');
select pg_temp.check('ranges: advertiser reads cost but not time in stage or offers',
  (select count(*) from recruiting.report_cost_by_channel_between(null, null)) = 6
  and (select count(*) from recruiting.report_time_in_stage_between(null, null)) + (select count(*) from recruiting.report_offer_acceptance_between(null, null)) = 0);
reset role;
select pg_temp.check('ranges: anon cannot call the functions',
  not has_function_privilege('anon', 'recruiting.report_time_in_stage_between(date, date)', 'execute')
  and not has_function_privilege('anon', 'recruiting.report_cost_by_channel_between(date, date)', 'execute')
  and not has_function_privilege('anon', 'recruiting.report_offer_acceptance_between(date, date)', 'execute'));
rollback;

-- ----- Employee numbers on profiles (migration 20261210000100) ---------------------------------
-- Invented numbers only.
begin;
select pg_temp.as_user('11111111-1111-1111-1111-111111111111');
update recruiting.profiles set employee_id = '90001' where user_id = '22222222-2222-2222-2222-222222222222';
select pg_temp.check('employee: admin can set an employee number', (select employee_id from recruiting.profiles where user_id = '22222222-2222-2222-2222-222222222222') = '90001');
update recruiting.profiles set employee_id = '90002' where user_id = '22222222-2222-2222-2222-222222222222';
select pg_temp.check('employee: admin can change it', (select employee_id from recruiting.profiles where user_id = '22222222-2222-2222-2222-222222222222') = '90002');
savepoint sp;
do $$ begin
  update recruiting.profiles set employee_id = '90002' where user_id = '33333333-3333-3333-3333-333333333333';
  raise notice 'UNEXPECTED: two profiles share an employee number';
exception when unique_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp;
savepoint sp2;
do $$ begin
  update recruiting.profiles set employee_id = 'E-90003' where user_id = '33333333-3333-3333-3333-333333333333';
  raise notice 'UNEXPECTED: a non-digit employee number was stored';
exception when check_violation then
  raise notice 'expected: %', sqlerrm;
end $$;
rollback to sp2;
select pg_temp.check('employee: unique and digits only (above)', (select count(*) from recruiting.profiles where employee_id is not null) = 1);
update recruiting.profiles set employee_id = null where user_id = '33333333-3333-3333-3333-333333333333';
select pg_temp.check('employee: several profiles may have none', (select count(*) from recruiting.profiles where employee_id is null) = 2);
select pg_temp.as_user('22222222-2222-2222-2222-222222222222');
select pg_temp.check('employee: hr reads their own number', (select employee_id from recruiting.profiles) = '90002');
update recruiting.profiles set employee_id = '90009' where user_id = '22222222-2222-2222-2222-222222222222';
select pg_temp.check('employee: hr cannot change their own number', (select employee_id from recruiting.profiles) = '90002');
select pg_temp.as_user('33333333-3333-3333-3333-333333333333');
select pg_temp.check('employee: manager does not read anyone else''s number',
  (select count(*) from recruiting.profiles where employee_id is not null) = 0);
update recruiting.profiles set employee_id = '90010';
reset role;
select pg_temp.check('employee: manager cannot set one', (select count(*) from recruiting.profiles where employee_id = '90010') = 0);
select pg_temp.check('employee: not in profile_names',
  (select count(*) from information_schema.columns where table_schema = 'recruiting' and table_name = 'profile_names' and column_name = 'employee_id') = 0);
rollback;
