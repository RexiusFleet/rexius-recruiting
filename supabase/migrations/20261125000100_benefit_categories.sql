-- More benefit categories for the market check (2026-12-03).
--
-- Postings near Rexius often offer a sign-on bonus, a referral bonus or an employee discount,
-- and the twelve categories from 20261117000100 had nowhere to put them. Three keys join the
-- list staff tick for a position:
--
--   * signing_bonus   a hiring or sign-on bonus
--   * referral_bonus  a bonus for referring someone who is hired
--   * discount        an employee discount
--
-- "bonus" stays the performance or annual bonus and profit sharing.
--
-- A posting that says it offers no benefits is now told apart from one that shows none: the
-- function stores "no_benefits": true on such a posting inside market_checks.postings (jsonb,
-- no column needed). That is a fact about the other employer, never something staff tick, so
-- it is not a category here.
--
-- No new table, column or policy.

alter table recruiting.positions drop constraint positions_benefits_check;
alter table recruiting.positions add constraint positions_benefits_check
  check (benefits <@ array['health','dental','vision','retirement','retirement_match','pto','holidays',
                           'bonus','signing_bonus','referral_bonus','year_round','training','gear',
                           'discount','life_disability']::text[]);

comment on column recruiting.positions.benefits is
  'Benefit categories Rexius offers for this role, for the market check''s comparison: health, dental, vision, retirement, retirement_match, pto, holidays, bonus, signing_bonus, referral_bonus, year_round, training, gear, discount, life_disability. Empty: not filled in, nothing is compared.';
