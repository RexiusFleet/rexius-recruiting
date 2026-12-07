-- Paper applications keep their answers as fields (2026-12-07).
--
-- Until now a paper application typed in by staff (origin = manual) kept everything beyond the
-- contact, position and source columns as one free text, answers.manual_notes. The paper form
-- asks the same questions as the online one, and a scan read can tell them apart, so they are
-- now stored one answer per key, under the names a form's field_map uses: education,
-- worked_before, licence_class, employer_1_name and so on (the list is in
-- supabase/functions/_shared/manual-answers.mjs). manual_notes stays for whatever has no box.
--
-- Nothing new is kept: these are answers the import already keeps from the online forms. No
-- column or table changes; `answers` is where both kinds of application hold them.
--
-- What changes here:
--   * recruiting.manual_field_map(): the field map of a paper application, each key pointing
--     at itself, so anything that reads answers through a field_map reads both kinds the same
--     way. A test compares it with the shared module.
--   * applications_for_managers reads a manual row through that map. Its education,
--     relevant_skills, worked_at_rexius_before, applied_before, employment_history and
--     licence_class were always null for a paper application; now they hold what staff saved.
--     Same columns, same order, same rule for who may read it. The rest of a paper application
--     (forklift, herbicide licence, student, contact preference, certifications) is staff only,
--     exactly as for an online one; manual_notes is still shown.
--
-- Paper applications saved before this keep their notes as they are. Apply with
-- npm run db:migrate before the web/ change merges, and deploy recruiting-scan-read and
-- recruiting-applicant-summary in between.

create or replace function recruiting.manual_field_map()
returns jsonb
language sql
immutable
parallel safe
set search_path = ''
as $$
  select jsonb_build_object(
    'worked_before', 'worked_before',
    'worked_before_details', 'worked_before_details',
    'applied_before', 'applied_before',
    'applied_before_details', 'applied_before_details',
    'contact_method', 'contact_method',
    'forklift', 'forklift',
    'herbicide_licence', 'herbicide_licence',
    'certifications', 'certifications',
    'licence_class', 'licence_class',
    'education', 'education',
    'student', 'student',
    'relevant_skills', 'relevant_skills',
    'other_qualifications', 'other_qualifications',
    'employers', (
      select jsonb_agg(
        jsonb_build_object(
          'name',             'employer_' || n || '_name',
          'location',         'employer_' || n || '_location',
          'title',            'employer_' || n || '_title',
          'start',            'employer_' || n || '_start',
          'end',              'employer_' || n || '_end',
          'reason',           'employer_' || n || '_reason',
          'responsibilities', 'employer_' || n || '_responsibilities'
        ) order by n
      )
      from generate_series(1, 3) as g(n)
    )
  );
$$;

comment on function recruiting.manual_field_map() is
  'The field map of a paper application (origin = manual): its answers are stored under the field map''s own key names, so each key points at itself. Used by applications_for_managers; kept equal to MANUAL_FIELD_MAP in supabase/functions/_shared/manual-answers.mjs.';
revoke all on function recruiting.manual_field_map() from public, anon;
grant execute on function recruiting.manual_field_map() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- applications_for_managers: a manual row is read through manual_field_map()
-- (create or replace: the columns, their order and their types are unchanged)
-- ---------------------------------------------------------------------------------------------

create or replace view recruiting.applications_for_managers
with (security_barrier = true)
as
select
  a.id,
  a.submitted_at,
  a.name,
  a.email,
  a.phone,
  a.city,
  a.state,
  a.location,
  a.position_text,
  a.position_id,
  p.title                           as position_title,
  a.source,
  a.referred_by,
  a.available_start,
  a.has_resume,
  a.language,
  f.label                           as form_label,
  st.stage_id,
  s.name                            as stage_name,
  s.is_terminal                     as stage_is_terminal,
  st.stage_since,
  st.assigned_to,
  a.answers -> (fm.map ->> 'education')         as education,
  a.answers -> (fm.map ->> 'relevant_skills')   as relevant_skills,
  a.answers -> (fm.map ->> 'worked_before')     as worked_at_rexius_before,
  a.answers -> (fm.map ->> 'applied_before')    as applied_before,
  (
    select jsonb_agg(
      jsonb_build_object(
        'employer',         a.answers -> (e ->> 'name'),
        'location',         a.answers -> (e ->> 'location'),
        'title',            a.answers -> (e ->> 'title'),
        'start',            a.answers -> (e ->> 'start'),
        'end',              a.answers -> (e ->> 'end'),
        'reason',           a.answers -> (e ->> 'reason'),
        'responsibilities', a.answers -> (e ->> 'responsibilities')
      ) order by ord
    )
    from jsonb_array_elements(coalesce(fm.map -> 'employers', '[]'::jsonb)) with ordinality as emp(e, ord)
    where a.answers ? (e ->> 'name')
  ) as employment_history,
  (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id',            af.id,
        'storage_path',  af.storage_path,
        'original_name', af.original_name,
        'kind',          af.kind
      ) order by af.kind, af.created_at
    ), '[]'::jsonb)
    from recruiting.application_files af
    where af.application_id = a.id
  ) as files,
  (
    select hs.id
    from recruiting.status_history h
    join recruiting.stages hs on hs.id = h.to_stage_id
    where h.application_id = a.id
      and (not hs.is_terminal or hs.is_hired)
    order by hs.sort_order desc
    limit 1
  ) as furthest_stage_id,
  a.origin,
  a.entered_by,
  a.entered_at,
  a.answers ->> 'manual_notes'      as manual_notes,
  a.answers -> (fm.map ->> 'licence_class')     as licence_class,
  a.contact_purged_at,
  a.files_purged_at,
  (
    select jsonb_agg(
      jsonb_build_object('key', t ->> 'key', 'label', t ->> 'label', 'original', t ->> 'original', 'english', t ->> 'english')
      order by ord
    )
    from (
      select sm.translations
      from recruiting.applicant_summaries sm
      where sm.application_id = a.id and sm.finished_at is not null and sm.error is null
      order by sm.created_at desc
      limit 1
    ) latest
    cross join lateral jsonb_array_elements(latest.translations) with ordinality as tr(t, ord)
    where coalesce((t ->> 'manager')::boolean, false)
  ) as translation,
  st.is_lead
from recruiting.applications a
left join recruiting.forms f on f.id = a.form_id
cross join lateral (
  select case when a.origin = 'manual' then recruiting.manual_field_map() else f.field_map end as map
) fm
join recruiting.application_status st on st.application_id = a.id
join recruiting.stages s on s.id = st.stage_id
left join recruiting.positions p on p.id = a.position_id
where recruiting.current_role() is not null;

comment on view recruiting.applications_for_managers is
  'Curated applications for hiring managers: contact, position, availability, education, '
  'employment history, driver licence class, files (storage paths for signed URLs: resumes, '
  'portfolios and the scan of a manual entry), stage, assignee, the furthest stage reached (for '
  'funnels), origin and who entered a manual row, and the English translation of the answers '
  'listed here when a summary has translated them. A manual row (a paper application typed in '
  'by staff) is read through manual_field_map(), so it shows the same answers as an online one, '
  'plus manual_notes. No notes, tags, raw answers, offers, '
  'referrals, contact log or summary. contact_purged_at and files_purged_at are set once the '
  'six-month retention has removed email and phone, then the files. is_lead says staff flagged the applicant as a good lead to follow up later (the reason and '
  'dates are not here). Any user with a profile may read it; managers have nothing else.';

grant select on recruiting.applications_for_managers to authenticated, service_role;
