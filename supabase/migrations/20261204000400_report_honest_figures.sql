-- Reports that said more than the data could (2026-12-04).
--
-- 1. Time in stage left out the stays that ended on the evening the tracker went live.
--    On 2026-10-27 (Oregon) the statuses of the applications already in hand were brought across
--    from the previous log in one sitting: 130 moves by one person in nine minutes, 98 of them to
--    Not selected. Those stays measure how long an application waited for the tracker to exist,
--    not how long review took, and they were three quarters of every completed stay. A stay that
--    ended on or before 2026-10-27 (Oregon) is now counted in carried_over, not in the averages.
--    The columns before carried_over are unchanged.
--
-- 2. Cost by channel divided all spend ever entered by every applicant ever recorded, whatever
--    the dates. Spend for a month before records start (2026-10-01) was divided by applicants who
--    are not in the tracker, and a month with spend entered was mixed with months without. The
--    cost columns now divide by the applicants and hires submitted inside one of that channel's
--    spend periods (Oregon dates, both ends included); applicants and hires stay the all-time
--    counts, and the in-period counts are new columns at the end. Access unchanged (sees_spend).
--
-- Apply with npm run db:migrate before the web/ change merges; the published page reads the new
-- columns by name and shows nothing for them until then.

create or replace view recruiting.report_time_in_stage
with (security_barrier = true)
as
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
)
select
  s.id         as stage_id,
  s.name       as stage_name,
  s.sort_order,
  s.is_terminal,
  count(v.application_id) filter (where v.left_at is not null and not v.carried)::integer as completed_visits,
  round((avg(extract(epoch from (v.left_at - v.entered_at)) / 86400)
         filter (where v.left_at is not null and not v.carried))::numeric, 1)             as avg_days,
  round((percentile_cont(0.5) within group (order by extract(epoch from (v.left_at - v.entered_at)) / 86400)
         filter (where v.left_at is not null and not v.carried))::numeric, 1)             as median_days,
  count(v.application_id) filter (where v.left_at is null)::integer                       as currently_in_stage,
  round((avg(extract(epoch from (now() - v.entered_at)) / 86400)
         filter (where v.left_at is null))::numeric, 1)                                   as avg_days_so_far,
  count(v.application_id) filter (where v.carried)::integer                               as carried_over
from recruiting.stages s
left join counted v on v.stage_id = s.id
where recruiting.is_staff()
group by s.id, s.name, s.sort_order, s.is_terminal;

comment on view recruiting.report_time_in_stage is
  'Per stage: how many applications have left it and how long they stayed (average and median '
  'days), plus how many are in it now and for how long so far. From status_history; a stay that '
  'ended by archiving is left out, and a stay that ended on or before 2026-10-27 (Oregon), when '
  'statuses were brought across from the previous log, is counted in carried_over instead. Staff only.';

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
  select recruiting.source_channel(a.source) as channel,
         count(*)::integer                           as applicants,
         count(*) filter (where s.is_hired)::integer as hires,
         count(*) filter (where ip.inside)::integer  as applicants_in_periods,
         count(*) filter (where ip.inside and s.is_hired)::integer as hires_in_periods
  from recruiting.applications a
  join recruiting.application_status st on st.application_id = a.id
  join recruiting.stages s on s.id = st.stage_id
  cross join lateral (
    select exists (
      select 1
      from recruiting.channel_spend cs
      join recruiting.postings p on p.id = cs.posting_id
      where p.channel = recruiting.source_channel(a.source)
        and (a.submitted_at at time zone 'America/Los_Angeles')::date between cs.period_start and cs.period_end
    ) as inside
  ) ip
  group by recruiting.source_channel(a.source)
)
select
  c.channel,
  coalesce(sp.spend, 0::numeric)  as spend,
  sp.first_period,
  sp.last_period,
  sp.views,
  sp.reported_applies,
  coalesce(ap.applicants, 0)      as applicants,
  coalesce(ap.hires, 0)           as hires,
  case when coalesce(ap.applicants_in_periods, 0) > 0 and sp.spend is not null
       then round(sp.spend / ap.applicants_in_periods::numeric, 2) end as cost_per_applicant,
  case when coalesce(ap.hires_in_periods, 0) > 0 and sp.spend is not null
       then round(sp.spend / ap.hires_in_periods::numeric, 2) end      as cost_per_hire,
  coalesce(ap.applicants_in_periods, 0) as applicants_in_periods,
  coalesce(ap.hires_in_periods, 0)      as hires_in_periods
from unnest(enum_range(null::recruiting.posting_channel)) c(channel)
left join spend sp on sp.channel = c.channel
left join apps ap on ap.channel = c.channel
where recruiting.sees_spend();

comment on view recruiting.report_cost_by_channel is
  'Per channel: total hand-entered spend, applicants whose source maps to the channel (all time) '
  'and hires among them, and spend divided by the applicants and hires submitted inside one of '
  'that channel''s spend periods (Oregon dates). A channel with no spend rows shows null costs. '
  'Admins and advertisers only.';
