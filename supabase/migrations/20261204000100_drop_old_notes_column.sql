-- Drop the old notes column (2026-12-04).
--
-- Notes became a log in recruiting.application_notes on 2026-12-04 (migration 20261201000100).
-- That migration carried the old single box over, emptied application_status.notes and held it
-- empty with the check application_status_notes_retired, so the page published before it would
-- get an error instead of saving text nobody would see. The published page has not read or
-- written the column since PR 96, and no view, function or Edge Function uses it, so it goes.
--
-- Apply with npm run db:migrate. Nothing to deploy; the page is unaffected.

do $$
begin
  if exists (select 1 from recruiting.application_status where notes is not null) then
    raise exception 'application_status.notes still holds text; move it to application_notes first';
  end if;
end $$;

alter table recruiting.application_status drop constraint if exists application_status_notes_retired;
alter table recruiting.application_status drop column if exists notes;
