-- A delete in Jotform through its API is permanent (2026-12-09, correction).
--
-- Migration 20261209000100 described jotform_removal = 'deleted' as "moved to Jotform's Trash".
-- That is what Jotform does with a delete made by hand in its Inbox or Tables. A delete through
-- Jotform's API, which is what recruiting-jotform-delete makes, skips the Trash: after the first
-- real deletes on 2026-12-09 the API answered 404 for each submission and listed nothing as
-- trashed, and Jotform support says the same. So a row stamped 'deleted' means the submission
-- no longer exists anywhere.
--
-- Comments only: no column, constraint, policy or data changes.

comment on column recruiting.deleted_applications.jotform_removal is
  'What happened in Jotform: deleted (deleted through Jotform''s API now, which is permanent: '
  'it does not go to Jotform''s Trash and cannot be restored), already_trashed (someone had put '
  'it in Jotform''s Trash by hand; left there, where Jotform removes it after 30 days) or '
  'not_found (Jotform no longer had it).';

comment on column recruiting.deleted_applications.jotform_removed_at is
  'When recruiting-jotform-delete removed the submission from Jotform as well, at the request of '
  'whoever deleted the application. Null: the submission was left in Jotform (the usual case). '
  'With jotform_removal = ''deleted'' no copy of the submission remains anywhere.';
