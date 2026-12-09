-- Drops profiles.mfa_required, unused since two-factor sign-in was removed on 2026-12-09
-- (migration 20261211000100, PR 138). It was kept until the page that no longer reads it was
-- published; that page went live with PR 138, and recruiting-users stopped selecting it in the
-- same change. Authenticators in auth.mfa_factors are untouched (shared with the Apparel app).

alter table recruiting.profiles drop column mfa_required;
