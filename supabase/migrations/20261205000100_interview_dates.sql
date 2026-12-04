-- Interview dates (2026-12-04).
--
-- Interview times lived in notes, so nobody could see the week's interviews at a glance. An
-- application can now carry one interview: a date and time and, optionally, where (an address,
-- "phone", "Bend yard"). The tracker shows it in the drawer, marks upcoming interviews in the
-- list, filters "Interviews this week" and sorts by interview time. Clear removes it.
--
-- The columns sit on application_status, so they are admin and HR only like the rest of that
-- row; the manager view does not carry them (managers are parked; what they see is decided
-- later). The trigger keep_interview_fields stamps who set the interview and when, refuses a
-- new time more than 30 days ago (recording one already held is fine) or more than a year
-- ahead, and blanks the place and stamps when the time is cleared. Nothing happens on its own
-- when an interview comes: no email, no invitation, no stage change.
--
-- Apply with npm run db:migrate before the web/ change merges. The published page reads the
-- status row with an explicit column list, so it is unaffected until then.

alter table recruiting.application_status
  add column interview_at     timestamptz,
  add column interview_where  text check (char_length(interview_where) <= 120),
  add column interview_set_by uuid references auth.users (id) on delete set null,
  add column interview_set_at timestamptz;

comment on column recruiting.application_status.interview_at is
  'When the interview is (or was). Null = none set. A new time cannot be more than 30 days ago or more than a year ahead.';
comment on column recruiting.application_status.interview_where is
  'Where, or how (phone, video), at most 120 characters. Optional; null when interview_at is null.';
comment on column recruiting.application_status.interview_set_by is 'Who last set or changed the interview. Stamped by trigger from the session.';
comment on column recruiting.application_status.interview_set_at is 'When the interview was last set or changed. Stamped by trigger.';

create index application_status_interview_idx
  on recruiting.application_status (interview_at) where interview_at is not null;

create or replace function recruiting.keep_interview_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.interview_at is null then
    new.interview_where := null; new.interview_set_by := null; new.interview_set_at := null;
    return new;
  end if;

  new.interview_where := nullif(btrim(new.interview_where), '');
  if tg_op = 'UPDATE'
     and new.interview_at is not distinct from old.interview_at
     and new.interview_where is not distinct from old.interview_where then
    new.interview_set_by := old.interview_set_by;
    new.interview_set_at := old.interview_set_at;
    return new;
  end if;

  -- A time already set may stay as it is while the place changes; a new time is checked.
  if tg_op = 'INSERT' or new.interview_at is distinct from old.interview_at then
    if new.interview_at < now() - interval '30 days' then
      raise exception 'an interview time can be at most 30 days ago' using errcode = 'check_violation';
    end if;
    if new.interview_at > now() + interval '1 year' then
      raise exception 'an interview time can be at most a year ahead' using errcode = 'check_violation';
    end if;
  end if;
  new.interview_set_by := auth.uid();
  new.interview_set_at := now();
  return new;
end $$;

comment on function recruiting.keep_interview_fields() is
  'Before insert or update on application_status: stamps who and when an interview was set, refuses a new time over 30 days ago or over a year ahead, and blanks the interview columns when the time is cleared.';
revoke execute on function recruiting.keep_interview_fields() from public;

create trigger application_status_keep_interview_fields
  before insert or update on recruiting.application_status
  for each row execute function recruiting.keep_interview_fields();
