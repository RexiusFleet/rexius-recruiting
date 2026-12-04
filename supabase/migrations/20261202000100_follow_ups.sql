-- Follow-up dates (2026-12-04).
--
-- "Call back Friday", "check after the job fair": promises HR makes about an application lived
-- only in a note or someone's memory. An application can now carry one follow-up: a date and,
-- optionally, what to do. The tracker marks applications whose follow-up date has come, counts
-- them under "Follow-ups due" in the filter rail and can sort by the date. Done clears it.
--
-- The columns sit on application_status, so they are admin and HR only like the rest of that
-- row; the manager view does not carry them. The trigger keep_follow_up_fields stamps who set the
-- follow-up and when, refuses a new date in the past or more than a year ahead, and blanks the
-- note and stamps when the date is cleared. Nothing happens on its own when a date comes: no
-- email, no stage change.
--
-- Separate from a good lead's "revisit around" date, which belongs to the lead flag.
--
-- Apply with npm run db:migrate before the web/ change merges. The published page reads the
-- status row with an explicit column list, so it is unaffected until then.

alter table recruiting.application_status
  add column follow_up_on     date,
  add column follow_up_note   text check (char_length(follow_up_note) <= 300),
  add column follow_up_set_by uuid references auth.users (id) on delete set null,
  add column follow_up_set_at timestamptz;

comment on column recruiting.application_status.follow_up_on is
  'Day (Oregon time) staff mean to follow up on this application. Null = no follow-up. A new date cannot be in the past or more than a year ahead.';
comment on column recruiting.application_status.follow_up_note is
  'What to do on the follow-up date (at most 300 characters). Optional; null when follow_up_on is null.';
comment on column recruiting.application_status.follow_up_set_by is 'Who last set or changed the follow-up. Stamped by trigger from the session.';
comment on column recruiting.application_status.follow_up_set_at is 'When the follow-up was last set or changed. Stamped by trigger.';

create index application_status_follow_up_idx
  on recruiting.application_status (follow_up_on) where follow_up_on is not null;

create or replace function recruiting.keep_follow_up_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_changed boolean;
begin
  if new.follow_up_on is null then
    new.follow_up_note := null; new.follow_up_set_by := null; new.follow_up_set_at := null;
    return new;
  end if;

  new.follow_up_note := nullif(btrim(new.follow_up_note), '');
  v_changed := tg_op = 'INSERT'
    or new.follow_up_on is distinct from old.follow_up_on
    or new.follow_up_note is distinct from old.follow_up_note;

  if not v_changed then
    new.follow_up_set_by := old.follow_up_set_by;
    new.follow_up_set_at := old.follow_up_set_at;
    return new;
  end if;

  -- A date that is already set may stay as it is while the note changes; a new date must be
  -- today or later.
  if (tg_op = 'INSERT' or new.follow_up_on is distinct from old.follow_up_on) then
    if new.follow_up_on < v_today then
      raise exception 'a follow-up date cannot be in the past' using errcode = 'check_violation';
    end if;
    if new.follow_up_on > v_today + interval '1 year' then
      raise exception 'a follow-up date can be at most a year ahead' using errcode = 'check_violation';
    end if;
  end if;
  new.follow_up_set_by := auth.uid();
  new.follow_up_set_at := now();
  return new;
end $$;

comment on function recruiting.keep_follow_up_fields() is
  'Before insert or update on application_status: stamps who and when a follow-up was set, refuses a new date in the past or over a year ahead, and blanks the follow-up columns when the date is cleared.';
revoke execute on function recruiting.keep_follow_up_fields() from public;

create trigger application_status_keep_follow_up_fields
  before insert or update on recruiting.application_status
  for each row execute function recruiting.keep_follow_up_fields();
