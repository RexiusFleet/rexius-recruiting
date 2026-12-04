-- Date filters on the Reports page (2026-12-04).
--
-- The Reports page gets a From / To range. Each report filters on the date that fits it:
--
--   * applications by source and stage, the funnels, seasonality: the day the application was
--     submitted (Oregon). These views gain a last column applied_on and are grouped by it too,
--     so the page drops the rows outside the range and adds up the rest. Every other column
--     keeps its meaning.
--   * outcome reasons: the day the application reached its outcome, new last column outcome_on.
--   * time in stage, cost by channel, offer acceptance: these work out averages, medians and
--     costs, which cannot be added up again after the fact, so each becomes a function taking
--     the range (both ends included, null = open), and the view is that function with no range:
--       report_time_in_stage_between(p_from, p_to)  stays that began in the range
--       report_cost_by_channel_between(p_from, p_to) spend periods that overlap the range (whole
--         periods, as spend by month counts whole months), the applicants and hires inside those
--         periods, and all applicants submitted in the range
--       report_offer_acceptance_between(p_from, p_to) offers made in the range
--     The functions are security definer (an advertiser reads cost but not applications) and
--     return nothing unless the caller may read the report: is_staff() for time in stage and
--     offers, sees_spend() for cost, the same checks as the views.
--   * time to fill, spend by month and the market reports filter on the page, from dates the
--     views already carry.
--
-- Apply with npm run db:migrate before the web/ change merges.

-- ---------------------------------------------------------------------------------------------
-- Application date on the count views
-- ---------------------------------------------------------------------------------------------

create or replace view recruiting.report_applications_by_source_stage
with (security_barrier = true)
as
select
  coalesce(nullif(btrim(a.source), ''), '(blank)') as source,
  recruiting.source_channel(a.source)              as channel,
  s.id                                             as stage_id,
  s.name                                           as stage_name,
  s.sort_order,
  count(*)::integer                                as applications,
  (a.submitted_at at time zone 'America/Los_Angeles')::date as applied_on
from recruiting.applications a
join recruiting.application_status st on st.application_id = a.id
join recruiting.stages s on s.id = st.stage_id
where recruiting.works_on_ads()
group by coalesce(nullif(btrim(a.source), ''), '(blank)'), recruiting.source_channel(a.source),
         s.id, s.name, s.sort_order, (a.submitted_at at time zone 'America/Los_Angeles')::date;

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
  count(*) filter (where (s.is_hired and r.hired) or (not s.is_terminal and r.max_sort_order >= s.sort_order))::integer as applications,
  (a.submitted_at at time zone 'America/Los_Angeles')::date as applied_on
from recruiting.applications a
left join recruiting.positions p on p.id = a.position_id
join reached r on r.application_id = a.id
cross join recruiting.stages s
where recruiting.works_on_ads() and (not s.is_terminal or s.is_hired)
group by a.position_id, p.title, coalesce(p.location, a.location, '(blank)'), p.status,
         coalesce(nullif(btrim(a.source), ''), '(blank)'), recruiting.source_channel(a.source),
         s.id, s.name, s.sort_order, (a.submitted_at at time zone 'America/Los_Angeles')::date;

create or replace view recruiting.report_seasonality
with (security_barrier = true)
as
select
  date_trunc('month', a.submitted_at at time zone 'America/Los_Angeles')::date as month,
  coalesce(a.location, '(blank)')             as location,
  count(*)::integer                           as applications,
  count(*) filter (where s.is_hired)::integer as hired,
  (a.submitted_at at time zone 'America/Los_Angeles')::date as applied_on
from recruiting.applications a
join recruiting.application_status st on st.application_id = a.id
join recruiting.stages s on s.id = st.stage_id
where recruiting.is_staff()
group by 1, 2, 5;

create or replace view recruiting.report_outcome_reasons
with (security_barrier = true)
as
select
  date_trunc('month', st.stage_since at time zone 'America/Los_Angeles')::date as month,
  (   (st.stage_since at time zone 'America/Los_Angeles')::date >= date '2026-12-04'
   or st.outcome_reason_id is not null)                                      as since_reasons,
  s.id                                                                       as stage_id,
  s.name                                                                     as stage_name,
  s.sort_order                                                               as stage_sort,
  coalesce(r.side, 'none')                                                   as side,
  r.id                                                                       as reason_id,
  r.label                                                                    as reason_label,
  r.sort_order                                                               as reason_sort,
  r.is_active                                                                as reason_active,
  a.position_id,
  p.title                                                                    as position_title,
  coalesce(p.location, a.location, '(blank)')                                as location,
  count(*)::integer                                                          as applications,
  (st.stage_since at time zone 'America/Los_Angeles')::date                  as outcome_on
from recruiting.applications a
join recruiting.application_status st on st.application_id = a.id
join recruiting.stages s on s.id = st.stage_id
left join recruiting.outcome_reasons r on r.id = st.outcome_reason_id
left join recruiting.positions p on p.id = a.position_id
where recruiting.is_staff()
  and s.is_terminal and not s.is_hired and not s.is_archive
group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15;

-- ---------------------------------------------------------------------------------------------
-- Time in stage over a range: stays that began between p_from and p_to (Oregon dates)
-- ---------------------------------------------------------------------------------------------

create or replace function recruiting.report_time_in_stage_between(p_from date default null, p_to date default null)
returns table (
  stage_id smallint, stage_name text, sort_order smallint, is_terminal boolean,
  completed_visits integer, avg_days numeric, median_days numeric, currently_in_stage integer,
  avg_days_so_far numeric, carried_over integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with visits as (
    select
      h.application_id,
      h.to_stage_id as stage_id,
      h.changed_at  as entered_at,
      lead(h.changed_at)  over (partition by h.application_id order by h.changed_at, h.id) as left_at,
      lead(h.to_stage_id) over (partition by h.application_id order by h.changed_at, h.id) as next_stage_id
    from recruiting.status_history h
  ),
  counted as (
    select v.*,
           v.left_at is not null
             and (v.left_at at time zone 'America/Los_Angeles')::date <= date '2026-10-27' as carried
    from visits v
    left join recruiting.stages nxt on nxt.id = v.next_stage_id
    where not coalesce(nxt.is_archive, false)
      and (p_from is null or (v.entered_at at time zone 'America/Los_Angeles')::date >= p_from)
      and (p_to   is null or (v.entered_at at time zone 'America/Los_Angeles')::date <= p_to)
  )
  select
    s.id,
    s.name,
    s.sort_order,
    s.is_terminal,
    count(v.application_id) filter (where v.left_at is not null and not v.carried)::integer,
    round((avg(extract(epoch from (v.left_at - v.entered_at)) / 86400)
           filter (where v.left_at is not null and not v.carried))::numeric, 1),
    round((percentile_cont(0.5) within group (order by extract(epoch from (v.left_at - v.entered_at)) / 86400)
           filter (where v.left_at is not null and not v.carried))::numeric, 1),
    count(v.application_id) filter (where v.left_at is null)::integer,
    round((avg(extract(epoch from (now() - v.entered_at)) / 86400)
           filter (where v.left_at is null))::numeric, 1),
    count(v.application_id) filter (where v.carried)::integer
  from recruiting.stages s
  left join counted v on v.stage_id = s.id
  where recruiting.is_staff()
  group by s.id, s.name, s.sort_order, s.is_terminal;
$$;

comment on function recruiting.report_time_in_stage_between(date, date) is
  'Time in stage for the stays that began between p_from and p_to (Oregon dates, both included, '
  'null = open). Same rules as the view report_time_in_stage, which is this with no range. Admin and HR only.';

-- ---------------------------------------------------------------------------------------------
-- Cost by channel over a range
-- ---------------------------------------------------------------------------------------------

create or replace function recruiting.report_cost_by_channel_between(p_from date default null, p_to date default null)
returns table (
  channel recruiting.posting_channel, spend numeric, first_period date, last_period date,
  views bigint, reported_applies bigint, applicants integer, hires integer,
  cost_per_applicant numeric, cost_per_hire numeric, applicants_in_periods integer, hires_in_periods integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with periods as (
    select p.channel, cs.period_start, cs.period_end, cs.spend, cs.views, cs.applies
    from recruiting.channel_spend cs
    join recruiting.postings p on p.id = cs.posting_id
    where (p_from is null or cs.period_end   >= p_from)
      and (p_to   is null or cs.period_start <= p_to)
  ),
  spend as (
    select channel, sum(spend) as spend, sum(views) as views, sum(applies) as reported_applies,
           min(period_start) as first_period, max(period_end) as last_period
    from periods
    group by channel
  ),
  apps as (
    select recruiting.source_channel(a.source) as channel,
           (a.submitted_at at time zone 'America/Los_Angeles')::date as applied_on,
           s.is_hired,
           exists (
             select 1 from periods pe
             where pe.channel = recruiting.source_channel(a.source)
               and (a.submitted_at at time zone 'America/Los_Angeles')::date between pe.period_start and pe.period_end
           ) as inside
    from recruiting.applications a
    join recruiting.application_status st on st.application_id = a.id
    join recruiting.stages s on s.id = st.stage_id
  ),
  counts as (
    select channel,
           count(*) filter (where (p_from is null or applied_on >= p_from) and (p_to is null or applied_on <= p_to))::integer as applicants,
           count(*) filter (where is_hired and (p_from is null or applied_on >= p_from) and (p_to is null or applied_on <= p_to))::integer as hires,
           count(*) filter (where inside)::integer as applicants_in_periods,
           count(*) filter (where inside and is_hired)::integer as hires_in_periods
    from apps
    group by channel
  )
  select
    c.channel,
    coalesce(sp.spend, 0::numeric),
    sp.first_period,
    sp.last_period,
    sp.views::bigint,
    sp.reported_applies::bigint,
    coalesce(ct.applicants, 0),
    coalesce(ct.hires, 0),
    case when coalesce(ct.applicants_in_periods, 0) > 0 and sp.spend is not null
         then round(sp.spend / ct.applicants_in_periods::numeric, 2) end,
    case when coalesce(ct.hires_in_periods, 0) > 0 and sp.spend is not null
         then round(sp.spend / ct.hires_in_periods::numeric, 2) end,
    coalesce(ct.applicants_in_periods, 0),
    coalesce(ct.hires_in_periods, 0)
  from unnest(enum_range(null::recruiting.posting_channel)) c(channel)
  left join spend sp on sp.channel = c.channel
  left join counts ct on ct.channel = c.channel
  where recruiting.sees_spend();
$$;

comment on function recruiting.report_cost_by_channel_between(date, date) is
  'Cost by channel for the spend periods that overlap p_from to p_to (Oregon dates, both '
  'included, null = open; whole periods): spend divided by the applicants and hires inside those periods; '
  'applicants and hires are those submitted in the range. The view report_cost_by_channel is this '
  'with no range. Admins and advertisers only.';

-- ---------------------------------------------------------------------------------------------
-- Offer acceptance over a range: offers made between p_from and p_to
-- ---------------------------------------------------------------------------------------------

create or replace function recruiting.report_offer_acceptance_between(p_from date default null, p_to date default null)
returns table (
  position_id uuid, position_title text, location text, offers integer, accepted integer,
  declined integer, withdrawn integer, pending integer, acceptance_pct numeric,
  avg_days_to_respond numeric, first_offer date, last_offer date
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    o.position_id,
    p.title,
    p.location,
    count(*)::integer,
    count(*) filter (where o.outcome = 'accepted')::integer,
    count(*) filter (where o.outcome = 'declined')::integer,
    count(*) filter (where o.outcome = 'withdrawn')::integer,
    count(*) filter (where o.outcome = 'pending')::integer,
    round(100.0 * count(*) filter (where o.outcome = 'accepted')
          / nullif(count(*) filter (where o.outcome in ('accepted', 'declined')), 0), 1),
    round(avg(o.responded_at - o.offered_at) filter (where o.responded_at is not null)::numeric, 1),
    min(o.offered_at),
    max(o.offered_at)
  from recruiting.offers o
  left join recruiting.positions p on p.id = o.position_id
  where recruiting.is_staff()
    and (p_from is null or o.offered_at >= p_from)
    and (p_to   is null or o.offered_at <= p_to)
  group by o.position_id, p.title, p.location;
$$;

comment on function recruiting.report_offer_acceptance_between(date, date) is
  'Offer acceptance for the offers made between p_from and p_to (both included, null = open). The '
  'view report_offer_acceptance is this with no range. Admin and HR only.';

revoke execute on function recruiting.report_time_in_stage_between(date, date) from public, anon;
revoke execute on function recruiting.report_cost_by_channel_between(date, date) from public, anon;
revoke execute on function recruiting.report_offer_acceptance_between(date, date) from public, anon;
grant execute on function recruiting.report_time_in_stage_between(date, date) to authenticated, service_role;
grant execute on function recruiting.report_cost_by_channel_between(date, date) to authenticated, service_role;
grant execute on function recruiting.report_offer_acceptance_between(date, date) to authenticated, service_role;

-- The views become the functions with no range, so the rules live in one place.
create or replace view recruiting.report_time_in_stage
with (security_barrier = true)
as select * from recruiting.report_time_in_stage_between(null, null);

create or replace view recruiting.report_cost_by_channel
with (security_barrier = true)
as select * from recruiting.report_cost_by_channel_between(null, null);

create or replace view recruiting.report_offer_acceptance
with (security_barrier = true)
as select * from recruiting.report_offer_acceptance_between(null, null);
