-- A market check that compares Rexius' posting with alike ones (2026-12-03).
--
-- Until now a run knew Rexius' title, location and advertised range, compared pay only per
-- hour or per year, counted an employer once per posting, and called a position "below market"
-- only when the top of its range was under the typical starting figure others advertise. From
-- now on recruiting-market-check also reads the position's live rexius.com job page (the careers
-- sync's careers_pages.body_text) and:
--
--   * marks each posting "same", "similar" or "different" from Rexius' job, with what differs,
--     the schedule or home time it states and what it requires;
--   * keeps every pay figure in the unit the posting used (hour, week, year or mile), so a
--     driver's per-mile and weekly pay is compared instead of dropped;
--   * compares pay with the alike jobs, one figure per employer, and stores where Rexius sits
--     in counts (how many top out above Rexius, how many start above it), per mile apart;
--   * "below market" is now: Rexius' top is lower than the median top of employers with alike
--     jobs. Runs from before this change keep the old meaning; their comparison has no "basis";
--   * counts what the postings show a job seeker (pay, a full range, benefits, schedule, a
--     sign-on bonus) beside what Rexius' own posting shows: the new column posting_view.
--
-- All of it stays inside the run's jsonb; one new column, no new policy (the table's select
-- policy covers it; only the function writes runs).

alter table recruiting.market_checks
  add column posting_view jsonb check (posting_view is null or jsonb_typeof(posting_view) = 'object');

comment on column recruiting.market_checks.posting_view is
  'What the postings found show a job seeker, one count per employer, beside Rexius'' own posting: {employers, alike, shows_pay, shows_range, lists_benefits, states_schedule, sign_on, rexius: {url, title, pay: [{min, max, unit}], pay_shown, benefits, schedule, requirements, sign_on} or null}. Null on runs before 2026-12-03.';
comment on column recruiting.market_checks.pay_ranges is
  'Pay figures found: [{employer, title, min, max, unit (hour|week|year|mile; hour|year before 2026-12-03), url, link, alike}]. min null = "up to", max null = "from". Figures as advertised by others, never a Rexius wage.';
comment on column recruiting.market_checks.postings is
  'Competing postings found: [{employer, title, pay_text, pay: [{min, max, unit}], location, posted, url, link, alike (same|similar|different), differences, schedule, requirements, benefits, benefits_text, no_benefits}]. Runs before 2026-12-03 lack pay, alike, differences, schedule and requirements.';
comment on column recruiting.market_checks.comparison is
  'How the position''s advertised range compares with what was found. Since 2026-12-03 (basis set): alike jobs only (basis alike) or, when none shows pay, all (basis all), one figure per employer, in the position''s unit: {unit, position_min, position_max, basis, employers, ranges_compared, market_low_median, market_high_median, starts_counted, tops_counted, tops_above, starts_above, below_market, per_mile: {basis, employers, low_median, high_median, rexius_min, rexius_max, tops_above, starts_above, ...} or null}. Before: {unit, position_min, position_max, market_low_median, market_high_median, ranges_compared}.';
comment on column recruiting.market_checks.below_market is
  'Since 2026-12-03: true when the top of the position''s advertised range is lower than the median top figure of employers with alike jobs; null when no alike job shows pay or the position has no range. Before: the top below the median low end others advertise.';
