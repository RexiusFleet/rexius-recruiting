-- Deleting an application from Jotform too (2026-12-09).
--
-- Admins and HR can delete an application from the tracker (spam, a test, a duplicate) since
-- 2026-12-04; the submission then stays in Jotform and is never imported again. They may now
-- also ask for the submission to leave Jotform: the Edge Function recruiting-jotform-delete
-- deletes it there (it goes to Jotform's Trash, which Jotform empties after 30 days), then
-- deletes the application here as the caller, and stamps the deletion's row with what happened
-- in Jotform. This migration adds the three columns for that stamp. Nothing else changes: who
-- may delete, the before-delete trigger and the daily file purge are as they were.
--
-- The row still holds no name and no contact detail. Only the function writes the stamp
-- (service role); admins read the table, nobody changes it from the browser.
--
-- Apply with npm run db:migrate, deploy recruiting-jotform-delete, then merge the web/ change.

alter table recruiting.deleted_applications
  add column jotform_removed_at timestamptz,
  add column jotform_removed_by uuid,
  add column jotform_removal    text;

alter table recruiting.deleted_applications
  add constraint deleted_applications_jotform_removal_known
    check (jotform_removal is null or jotform_removal in ('deleted', 'already_trashed', 'not_found')),
  add constraint deleted_applications_jotform_removal_whole
    check ((jotform_removed_at is null) = (jotform_removal is null)),
  add constraint deleted_applications_jotform_removal_origin
    check (jotform_removal is null or (origin = 'jotform' and jotform_submission_id is not null));

comment on column recruiting.deleted_applications.jotform_removed_at is
  'When recruiting-jotform-delete removed the submission from Jotform as well, at the request of '
  'whoever deleted the application. Null: the submission was left in Jotform (the usual case).';
comment on column recruiting.deleted_applications.jotform_removed_by is
  'auth.uid() of whoever asked for the removal from Jotform; the same person as deleted_by.';
comment on column recruiting.deleted_applications.jotform_removal is
  'What happened in Jotform: deleted (moved to Jotform''s Trash now), already_trashed (it was in '
  'the Trash already) or not_found (Jotform no longer had it).';

comment on table recruiting.deleted_applications is
  'One row per deleted application, written by the before-delete trigger on applications: its '
  'folder in recruiting-files and the paths its file rows named, so the daily file purge '
  '(recruiting-retention) removes the bytes, which deleting the row alone leaves behind. Since '
  '2026-12-09 also whether the submission was removed from Jotform too (recruiting-jotform-delete). '
  'Holds no name or contact detail. Admins read it; nothing writes it from the browser.';
