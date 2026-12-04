-- Notes as a log (2026-12-04).
--
-- Until now an application had one notes box (application_status.notes) that the whole of HR
-- wrote in: no author, no date, and two people typing at once had to be stopped from replacing
-- each other's text. Notes are now entries in recruiting.application_notes, one row per note,
-- stamped with who wrote it and when. The writer can correct or delete their own note for 24
-- hours (typos, wrong applicant); after that it stands. Nobody changes someone else's note.
--
-- What was in the old box is carried over as one entry per application, marked carried_over,
-- dated when the status row was last saved and with no author (the old box never recorded who
-- wrote it). The old column is then emptied and held empty by a check, so the page published
-- before this change, which still writes it, gets an error instead of saving text nobody would
-- see. A later migration can drop the column once nothing reads it.
--
-- Same visibility as the old notes: admin and HR only (is_staff()); advertisers and managers
-- never see them, and no view or report carries them. Notes go with the application when it is
-- deleted (on delete cascade). The six-month contact purge leaves them, as it left the old box.
--
-- Apply with npm run db:migrate before the web/ change merges.

create table recruiting.application_notes (
  id             bigint generated always as identity primary key,
  application_id uuid not null references recruiting.applications (id) on delete cascade,
  body           text not null check (length(btrim(body)) > 0 and length(body) <= 20000),
  created_by     uuid references auth.users (id) on delete set null,
  author_name    text,
  created_at     timestamptz not null default now(),
  edited_at      timestamptz,
  carried_over   boolean not null default false
);

comment on table recruiting.application_notes is
  'HR and admin notes on an application, one row per note (since 2026-12-04; replaces application_status.notes). '
  'Author and time are stamped by the trigger application_notes_stamp; the writer may change or delete a note for 24 hours.';
comment on column recruiting.application_notes.author_name is
  'The writer''s name when the note was written, so the log reads right after a user is removed.';
comment on column recruiting.application_notes.edited_at is 'Set when the writer corrected the text; null if never changed.';
comment on column recruiting.application_notes.carried_over is
  'True for the text moved over from the old single notes box; its author is unknown and created_at is when that box was last saved.';

create index application_notes_application_idx on recruiting.application_notes (application_id, created_at desc);
create index application_notes_created_at_idx on recruiting.application_notes (created_at);

create or replace function recruiting.application_notes_stamp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- From the browser the author and time are always the session's; the migration and the
    -- service role (no auth.uid()) may set them, for carried-over text.
    if auth.uid() is not null then
      new.created_by := auth.uid();
      new.author_name := (select p.name from recruiting.profiles p where p.user_id = auth.uid());
      new.created_at := now();
      new.edited_at := null;
      new.carried_over := false;
    end if;
    return new;
  end if;
  -- Update: only the text changes.
  new.application_id := old.application_id;
  new.created_by := old.created_by;
  new.author_name := old.author_name;
  new.created_at := old.created_at;
  new.carried_over := old.carried_over;
  new.edited_at := case when new.body is distinct from old.body then now() else old.edited_at end;
  return new;
end $$;

comment on function recruiting.application_notes_stamp() is
  'Trigger: stamps the author and time of a note written from the browser, and lets an update change the text only.';
revoke execute on function recruiting.application_notes_stamp() from public;

create trigger application_notes_stamp
  before insert or update on recruiting.application_notes
  for each row execute function recruiting.application_notes_stamp();

alter table recruiting.application_notes enable row level security;

create policy "application_notes: staff read notes"
  on recruiting.application_notes for select to authenticated
  using (recruiting.is_staff());

create policy "application_notes: staff add notes"
  on recruiting.application_notes for insert to authenticated
  with check (recruiting.is_staff());

create policy "application_notes: writer corrects own note for 24 hours"
  on recruiting.application_notes for update to authenticated
  using (recruiting.is_staff() and created_by = auth.uid() and created_at > now() - interval '24 hours')
  with check (recruiting.is_staff() and created_by = auth.uid());

create policy "application_notes: writer deletes own note for 24 hours"
  on recruiting.application_notes for delete to authenticated
  using (recruiting.is_staff() and created_by = auth.uid() and created_at > now() - interval '24 hours');

revoke all on recruiting.application_notes from anon, authenticated;
grant select, insert, delete on recruiting.application_notes to authenticated;
grant update (body) on recruiting.application_notes to authenticated;
grant all on recruiting.application_notes to service_role;

-- Carry the old box over, then empty it without touching updated_at (which the live list and
-- the notes' own dates read).
insert into recruiting.application_notes (application_id, body, created_by, author_name, created_at, carried_over)
select st.application_id, btrim(st.notes), null, null, st.updated_at, true
  from recruiting.application_status st
 where st.notes is not null and btrim(st.notes) <> '';

alter table recruiting.application_status disable trigger application_status_set_updated_at;
update recruiting.application_status set notes = null where notes is not null;
alter table recruiting.application_status enable trigger application_status_set_updated_at;

alter table recruiting.application_status
  add constraint application_status_notes_retired check (notes is null);
comment on column recruiting.application_status.notes is
  'Retired 2026-12-04: notes are rows in recruiting.application_notes. Always null; to be dropped.';
