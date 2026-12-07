-- Stage colours stored per stage (2026-12-06).
--
-- The tracker coloured a stage by its place in the list: the first stage by sort_order got the
-- first colour, the second the second, and so on. Adding a stage or reordering them therefore
-- changed the colour of every stage after it. Each stage now carries its own colour key.
--
-- The column holds a key, not a colour value: the colours themselves live in web/styles.css as
-- --s-<key>, with separate light and dark values, and belong to the tracker's look. The nine
-- keys are the nine colours the stylesheet has; a tenth needs a new --s-<key> in the stylesheet
-- and this check constraint widened in the same change.
--
-- The nine seeded stages (ids 1 to 9) get the key of the colour they show today, so nothing
-- changes on screen. Checked against the hosted rows on 2026-12-06: ids 1 to 9 are still in
-- sort_order 10 to 90, the order the old position rule coloured them by. A stage added later
-- without a key gets 'x' (the neutral brown Withdrawn uses) until someone chooses one; there is
-- no stage editor in the tracker, so the key is set in SQL:
--   update recruiting.stages set color_key = 'int' where name = 'Background check';
--
-- Apply with npm run db:migrate before the web/ change merges. The published page reads stages
-- with an explicit column list, so it is unaffected until then.

alter table recruiting.stages
  add column color_key text not null default 'x'
    constraint stages_color_key_check
    check (color_key in ('new', 'rev', 'sent', 'int', 'offer', 'hired', 'no', 'x', 'arch'));

comment on column recruiting.stages.color_key is
  'Which stage colour the tracker shows: the stylesheet variable --s-<key> in web/styles.css '
  '(light and dark values live there). Stays with the stage when sort_order changes. Several '
  'stages may share a key. Default x (neutral) for a stage nobody has chosen a colour for.';

update recruiting.stages s
set color_key = k.key
from (values
  (1, 'new'), (2, 'rev'), (3, 'sent'), (4, 'int'), (5, 'offer'),
  (6, 'hired'), (7, 'no'), (8, 'x'), (9, 'arch')
) as k (id, key)
where s.id = k.id;
