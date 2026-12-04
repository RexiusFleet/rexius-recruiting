-- Roles, December 2026 (part 1 of 2): a fourth role, advertiser.
--
-- Decided 2026-12-04: the person who runs the job ads (Indeed, Craigslist, Google Ads,
-- rexius.com) gets a role of their own. An advertiser enters and reads ad spend and the cost
-- reports, and reads applications the way a manager does (the curated view), without notes or
-- status changes. Migration 20261129000200 writes the policies; this file only adds the enum
-- value, because Postgres does not let a value added in a transaction be used in that same
-- transaction, and npm run db:migrate runs each file in one transaction.

alter type recruiting.user_role add value if not exists 'advertiser';

comment on type recruiting.user_role is
  'admin: everything, including costs. hr: everything except costs (ad spend, cost reports, '
  'Claude costs). advertiser: job ads and their spend, the source and cost reports, and '
  'applications read-only through applications_for_managers. manager: parked until Rexius '
  'decides who gets it; read-only through applications_for_managers.';
