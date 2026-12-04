-- Roles, December 2026 (part 2 of 2): who sees costs, what an advertiser may do, and HR deletes.
--
-- Decided 2026-12-04 (CLAUDE.md sections 2 and 7):
--   * admin       everything, including every cost figure.
--   * hr          everything except costs: no ad spend (channel_spend), no spend or cost-per-
--                 applicant/hire report, no Claude usage log (message_translations). HR may now
--                 delete applications (spam, duplicates), which only admins could before. Nobody
--                 deletes a single file row from the browser any more (below).
--   * advertiser  (added by 20261129000100) runs the job ads: reads and writes postings and
--                 their spend, reads the spend, cost, source-by-stage and funnel reports, reads
--                 positions, market checks and documents like a manager, and reads applications
--                 only through applications_for_managers (current_role() is not null), so no
--                 notes, offers, contacts, raw answers or status changes.
--   * manager     unchanged and parked: nobody holds it until Rexius decides who should.
--
-- What Claude costs (the usage line under a summary, the price after a translation, the bulk
-- estimate, market check spending) is hidden from everyone but admins in web/. Those figures sit
-- on rows HR still reads for other reasons (applicant_summaries, market_checks), so for HR this is
-- a display rule, not a database one; message_translations holds nothing but usage, so it becomes
-- admin-only here.
--
-- Deleting an application: Storage keeps a file's bytes when only its row goes, and the browser
-- may not delete resumes or scans. A before-delete trigger therefore records the application's
-- folder and file paths in recruiting.deleted_applications, and the daily file purge
-- (recruiting.request_file_purge() -> Edge Function recruiting-retention) removes those files
-- and stamps the row. A deleted Jotform submission also goes into recruiting.purged_submissions,
-- so neither the webhook nor a backfill brings it back. Jotform keeps the original.
--
-- Apply with npm run db:migrate after 20261129000100, then deploy recruiting-retention and
-- recruiting-users, then merge the web/ change.

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

create or replace function recruiting.role_rank(r recruiting.user_role)
returns smallint
language sql
immutable
set search_path = ''
as $$
  select case r when 'manager' then 1 when 'advertiser' then 1 when 'hr' then 2 when 'admin' then 3 end::smallint;
$$;

comment on function recruiting.role_rank(recruiting.user_role) is
  'manager and advertiser -> 1, hr -> 2, admin -> 3. Used to compare a user''s role with documents.min_role.';

create or replace function recruiting.sees_spend()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(recruiting.current_role() in ('admin', 'advertiser'), false);
$$;

comment on function recruiting.sees_spend() is
  'True for admins and advertisers: the roles that read and enter ad spend and the cost reports (2026-12-04).';

revoke execute on function recruiting.sees_spend() from public;
grant execute on function recruiting.sees_spend() to authenticated, service_role;

create or replace function recruiting.works_on_ads()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(recruiting.current_role() in ('admin', 'hr', 'advertiser'), false);
$$;

comment on function recruiting.works_on_ads() is
  'True for admins, HR and advertisers: the roles that add and change postings and read the '
  'source-by-stage and funnel reports (2026-12-04).';

revoke execute on function recruiting.works_on_ads() from public;
grant execute on function recruiting.works_on_ads() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Ad spend: admins and advertisers only
-- ---------------------------------------------------------------------------------------------

drop policy "channel_spend: staff can read spend" on recruiting.channel_spend;
drop policy "channel_spend: staff can add spend" on recruiting.channel_spend;
drop policy "channel_spend: staff can change spend" on recruiting.channel_spend;
drop policy "channel_spend: staff can remove spend" on recruiting.channel_spend;

create policy "channel_spend: admins and advertisers can read spend"
  on recruiting.channel_spend for select to authenticated
  using (recruiting.sees_spend());
create policy "channel_spend: admins and advertisers can add spend"
  on recruiting.channel_spend for insert to authenticated
  with check (recruiting.sees_spend());
create policy "channel_spend: admins and advertisers can change spend"
  on recruiting.channel_spend for update to authenticated
  using (recruiting.sees_spend()) with check (recruiting.sees_spend());
create policy "channel_spend: admins and advertisers can remove spend"
  on recruiting.channel_spend for delete to authenticated
  using (recruiting.sees_spend());

-- ---------------------------------------------------------------------------------------------
-- Postings: HR keeps them (where a job is advertised is not a cost); advertisers join in
-- ---------------------------------------------------------------------------------------------

drop policy "postings: staff can add postings" on recruiting.postings;
drop policy "postings: staff can change postings" on recruiting.postings;
drop policy "postings: staff can remove postings" on recruiting.postings;

create policy "postings: admins, hr and advertisers can add postings"
  on recruiting.postings for insert to authenticated
  with check (recruiting.works_on_ads());
create policy "postings: admins, hr and advertisers can change postings"
  on recruiting.postings for update to authenticated
  using (recruiting.works_on_ads()) with check (recruiting.works_on_ads());
create policy "postings: admins, hr and advertisers can remove postings"
  on recruiting.postings for delete to authenticated
  using (recruiting.works_on_ads());

-- ---------------------------------------------------------------------------------------------
-- Report views: only the access check changes. Spend and cost for admins and advertisers;
-- source by stage and the funnel also for HR (as before).
-- ---------------------------------------------------------------------------------------------

create or replace view recruiting.report_spend_by_channel_month
with (security_barrier = true)
as
select
  p.channel,
  date_trunc('month', cs.period_start::timestamptz)::date as month,
  count(distinct p.position_id)::integer                  as positions,
  count(distinct cs.posting_id)::integer                  as postings,
  sum(cs.spend)                                           as spend,
  sum(cs.views)::integer                                  as views,
  sum(cs.applies)::integer                                as applies
from recruiting.channel_spend cs
join recruiting.postings p on p.id = cs.posting_id
where recruiting.sees_spend()
group by p.channel, date_trunc('month', cs.period_start::timestamptz)::date;

create or replace view recruiting.report_cost_by_channel
with (security_barrier = true)
as
with spend as (
  select p.channel,
         sum(cs.spend)        as spend,
         sum(cs.views)        as views,
         sum(cs.applies)      as reported_applies,
         min(cs.period_start) as first_period,
         max(cs.period_end)   as last_period
  from recruiting.channel_spend cs
  join recruiting.postings p on p.id = cs.posting_id
  group by p.channel
), apps as (
  select recruiting.source_channel(a.source)            as channel,
         count(*)::integer                              as applicants,
         count(*) filter (where s.is_hired)::integer    as hires
  from recruiting.applications a
  join recruiting.application_status st on st.application_id = a.id
  join recruiting.stages s on s.id = st.stage_id
  group by recruiting.source_channel(a.source)
)
select
  c.channel,
  coalesce(sp.spend, 0::numeric) as spend,
  sp.first_period,
  sp.last_period,
  sp.views,
  sp.reported_applies,
  coalesce(ap.applicants, 0)     as applicants,
  coalesce(ap.hires, 0)          as hires,
  case when coalesce(ap.applicants, 0) > 0 and sp.spend is not null
       then round(sp.spend / ap.applicants::numeric, 2) end as cost_per_applicant,
  case when coalesce(ap.hires, 0) > 0 and sp.spend is not null
       then round(sp.spend / ap.hires::numeric, 2) end      as cost_per_hire
from unnest(enum_range(null::recruiting.posting_channel)) c(channel)
left join spend sp on sp.channel = c.channel
left join apps ap on ap.channel = c.channel
where recruiting.sees_spend();

create or replace view recruiting.report_applications_by_source_stage
with (security_barrier = true)
as
select
  coalesce(nullif(btrim(a.source), ''), '(blank)') as source,
  recruiting.source_channel(a.source)              as channel,
  s.id                                             as stage_id,
  s.name                                           as stage_name,
  s.sort_order,
  count(*)::integer                                as applications
from recruiting.applications a
join recruiting.application_status st on st.application_id = a.id
join recruiting.stages s on s.id = st.stage_id
where recruiting.works_on_ads()
group by coalesce(nullif(btrim(a.source), ''), '(blank)'), recruiting.source_channel(a.source),
         s.id, s.name, s.sort_order;

create or replace view recruiting.report_position_funnel
with (security_barrier = true)
as
with reached as (
  select h.application_id,
         max(s_1.sort_order) as max_sort_order,
         bool_or(s_1.is_hired) as hired
  from recruiting.status_history h
  join recruiting.stages s_1 on s_1.id = h.to_stage_id
  join recruiting.application_status st on st.application_id = h.application_id
  join recruiting.stages cs on cs.id = st.stage_id
  where not s_1.is_terminal or (s_1.is_hired and cs.is_hired)
  group by h.application_id
)
select
  a.position_id,
  p.title                                                 as position_title,
  coalesce(p.location, a.location, '(blank)')             as location,
  p.status                                                as position_status,
  coalesce(nullif(btrim(a.source), ''), '(blank)')        as source,
  recruiting.source_channel(a.source)                     as channel,
  s.id                                                    as stage_id,
  s.name                                                  as stage_name,
  s.sort_order,
  count(*) filter (where (s.is_hired and r.hired) or (not s.is_terminal and r.max_sort_order >= s.sort_order))::integer as applications
from recruiting.applications a
left join recruiting.positions p on p.id = a.position_id
join reached r on r.application_id = a.id
cross join recruiting.stages s
where recruiting.works_on_ads() and (not s.is_terminal or s.is_hired)
group by a.position_id, p.title, coalesce(p.location, a.location, '(blank)'), p.status,
         coalesce(nullif(btrim(a.source), ''), '(blank)'), recruiting.source_channel(a.source),
         s.id, s.name, s.sort_order;

-- ---------------------------------------------------------------------------------------------
-- Claude usage log: admins only
-- ---------------------------------------------------------------------------------------------

drop policy "message_translations: staff can read translation usage" on recruiting.message_translations;
create policy "message_translations: admins can read translation usage"
  on recruiting.message_translations for select to authenticated
  using (recruiting.current_role() = 'admin');

-- ---------------------------------------------------------------------------------------------
-- Deleting applications: admins and HR, with the files cleaned up afterwards
-- ---------------------------------------------------------------------------------------------

drop policy "applications: admins can remove applications" on recruiting.applications;
create policy "applications: staff can remove applications"
  on recruiting.applications for delete to authenticated
  using (recruiting.is_staff());

-- A file row alone may no longer be deleted from the browser (nothing in web/ did it): its bytes
-- would stay in Storage with no purge record. Files go with their application (the cascade runs
-- as the table owner, so it needs no policy) or through recruiting-retention (service role).
drop policy "application_files: admins can remove files" on recruiting.application_files;
revoke delete on recruiting.application_files from authenticated;

grant delete on recruiting.applications to authenticated;

create table recruiting.deleted_applications (
  id                    bigint generated always as identity primary key,
  application_id        uuid not null,
  origin                recruiting.application_origin not null,
  jotform_submission_id text,
  folder                text,
  file_paths            text[] not null default '{}',
  deleted_by            uuid,
  deleted_at            timestamptz not null default now(),
  files_purged_at       timestamptz
);

comment on table recruiting.deleted_applications is
  'One row per deleted application, written by the before-delete trigger on applications: its '
  'folder in recruiting-files and the paths its file rows named, so the daily file purge '
  '(recruiting-retention) removes the bytes, which deleting the row alone leaves behind. Holds no '
  'name or contact detail. Admins read it; nothing writes it from the browser.';
comment on column recruiting.deleted_applications.folder is
  'applications/<jotform form id>/<submission id> or manual/<application id>; null when the ids '
  'were not the plain form expected (then only file_paths are removed).';
comment on column recruiting.deleted_applications.deleted_by is
  'auth.uid() of whoever deleted it; null for a script or the SQL Editor.';
comment on column recruiting.deleted_applications.files_purged_at is
  'Set by recruiting-retention once the folder lists empty.';

create index deleted_applications_unpurged on recruiting.deleted_applications (deleted_at)
  where files_purged_at is null;

alter table recruiting.deleted_applications enable row level security;

create policy "deleted_applications: admins can read deletions"
  on recruiting.deleted_applications for select to authenticated
  using (recruiting.current_role() = 'admin');

revoke all on recruiting.deleted_applications from anon, authenticated;
grant select on recruiting.deleted_applications to authenticated;
grant all on recruiting.deleted_applications to service_role;

create or replace function recruiting.record_deleted_application()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_form text;
  v_folder text;
begin
  if old.origin = 'manual' then
    v_folder := 'manual/' || old.id::text;
  else
    select f.jotform_form_id::text into v_form from recruiting.forms f where f.id = old.form_id;
    if v_form ~ '^\d{6,}$' and coalesce(old.jotform_submission_id, '') ~ '^\d{6,}$' then
      v_folder := 'applications/' || v_form || '/' || old.jotform_submission_id;
    end if;
  end if;

  insert into recruiting.deleted_applications (application_id, origin, jotform_submission_id, folder, file_paths, deleted_by)
  values (
    old.id, old.origin, old.jotform_submission_id, v_folder,
    coalesce((select array_agg(af.storage_path) from recruiting.application_files af
              where af.application_id = old.id and af.storage_path is not null), '{}'),
    auth.uid()
  );

  if old.jotform_submission_id is not null then
    insert into recruiting.purged_submissions (jotform_submission_id, reason)
    values (old.jotform_submission_id, 'Deleted in the tracker')
    on conflict (jotform_submission_id) do nothing;
  end if;

  return old;
end;
$$;

comment on function recruiting.record_deleted_application() is
  'Before delete on applications: records the folder and file paths for the file purge and keeps '
  'a deleted Jotform submission from being imported again (purged_submissions).';

revoke execute on function recruiting.record_deleted_application() from public, anon, authenticated;

create trigger applications_record_deleted
  before delete on recruiting.applications
  for each row execute function recruiting.record_deleted_application();

-- The daily job also runs when deleted applications still have files.
create or replace function recruiting.request_file_purge()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
  if not exists (select 1 from recruiting.applications where contact_purged_at is not null and files_purged_at is null)
     and not exists (select 1 from recruiting.deleted_applications where files_purged_at is null) then
    return null;
  end if;
  select replace(decrypted_secret, 'recruiting-market-check', 'recruiting-retention') into v_url
    from vault.decrypted_secrets where name = 'recruiting_market_check_url' limit 1;
  select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'recruiting_market_check_secret' limit 1;
  if v_url is null or v_secret is null then
    raise warning 'recruiting.request_file_purge: vault secrets recruiting_market_check_url / recruiting_market_check_secret are not set; files not purged';
    return null;
  end if;
  select net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-market-check-secret', v_secret),
    timeout_milliseconds := 15000
  ) into v_request_id;
  return v_request_id;
end;
$$;
