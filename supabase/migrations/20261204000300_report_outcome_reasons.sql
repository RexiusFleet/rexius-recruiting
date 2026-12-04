-- Outcome reasons report (2026-12-04).
--
-- Why applications ended without a hire, from the reasons staff pick in the drawer since
-- 20261203000100. One row per outcome stage (Not selected, Withdrawn), reason, month, position
-- and location with a count; the Reports page pivots it. Counts only: no names, notes or
-- anything else from the application.
--
--   * Outcome stage: terminal, not hired, not archive, the same test the keep_outcome_reason
--     trigger uses. Applications in any other stage are not in the view.
--   * side: 'rexius' or 'applicant' from the reason, 'none' when no reason was picked (the
--     reason is optional, so "Not recorded" is a real bucket, not missing data).
--   * month: the Oregon month of application_status.stage_since, the time the application
--     entered its current outcome stage.
--   * since_reasons: true when the outcome happened on or after 2026-12-04 (Oregon), the day
--     reasons could first be picked, or a reason has been picked anyway. Outcomes before then
--     could not have a reason, so the page leaves them out unless asked; counting them would
--     make "Not recorded" look like staff skipping the box.
--   * A retired reason (is_active = false) keeps its own row and label.
--
-- Admin and HR only (recruiting.is_staff()), like the other reports that are not about ads:
-- advertisers, managers and users without a profile get no rows. security_barrier, owner's
-- privileges, `where` is the access check, as for every report_* view.

create view recruiting.report_outcome_reasons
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
  count(*)::integer                                                          as applications
from recruiting.applications a
join recruiting.application_status st on st.application_id = a.id
join recruiting.stages s on s.id = st.stage_id
left join recruiting.outcome_reasons r on r.id = st.outcome_reason_id
left join recruiting.positions p on p.id = a.position_id
where recruiting.is_staff()
  and s.is_terminal and not s.is_hired and not s.is_archive
group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13;

comment on view recruiting.report_outcome_reasons is
  'Applications in an outcome stage (Not selected, Withdrawn) per reason, side (rexius, applicant, none = not recorded), '
  'Oregon month of the outcome, position and location. since_reasons: on or after 2026-12-04, when reasons began, or a '
  'reason was picked. Admin and HR only.';

grant select on recruiting.report_outcome_reasons to authenticated, service_role;
