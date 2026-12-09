# web

The frontend (Phases 6 and 7). Plain HTML, CSS and JavaScript; no build step. Pages are picked by the URL hash: `#/applications`, `#/positions`, `#/documents`, `#/reports`.

| File | What it is |
| --- | --- |
| `index.html` | Sign-in, no-access and tracker views; loads `@supabase/supabase-js` 2.118.0 and jsPDF 4.2.1 from pinned jsDelivr URLs with integrity hashes; carries the page's Content-Security-Policy (`npm run csp:check`) |
| `styles.css` | Tokens and layout from `reference/prototype-tracker.html`, light and dark |
| `theme.js` | Light / dark toggle (System, Light, Dark; System is the default). Remembered per browser as `rr.theme` in localStorage; an inline script in `index.html`'s `<head>` applies it before first paint. Generated PDFs stay light |
| `app.js` | Auth (sign-in, invite and password-reset links, forgot-password), role gate, hash routing between pages, data loading, pipeline, filters, table, drawer (with offers and referrals for staff), writes, CSV export, and the Add application form (admin and hr) for paper applications, which uploads scans to `manual/<application id>/` in the bucket; exposes `window.RR` for the page scripts |
| `application-pdf.js` | Lays out the "Download application (PDF)" document from the model `app.js` builds for the signed-in role, with jsPDF; the file is named `<Last>-<First>-application.pdf` and nothing is stored |
| `positions.js` | Positions page: list, funnel, drift check against the forms' dropdowns, the rexius.com careers page box (last sync, its changes, pages to tie to a position), aliases and unmatched texts, postings and channel spend (Phase 7) |
| `documents.js` | Document library: uploads under `documents/` in the private bucket, inline text templates, `min_role` (Phase 7) |
| `reports.js` | Reports page over the `report_*` views with CSV export (Phase 7) |
| `users.js` | Users page, admins only: invite with a role, change role or name, re-send an invite, temporary passwords, employee numbers, remove access, all through the Edge Function `recruiting-users` |
| `update-check.js` | Update prompt: compares the page's deployed version with `version.json` when the app comes back to the front, on focus and every five minutes, and shows a bar with Restart when a newer deploy is live. Off in a local copy (version `dev`) |
| `assets/` | Approved Rexius logo files: `rexius-mark.png` (green square mark, header and favicon sizes), `rexius-logo.webp` (dark wordmark, light mode) and `rexius-logo-white.webp` (white wordmark, dark mode) |
| `config.js` | Supabase URL and publishable key. Committed with the local stack's values; `.github/workflows/pages.yml` overwrites it with the hosted project's at deploy time (README step 13) |

Run from the repo root with `npx serve web` and open http://localhost:3000. The README at the root
lists the local test users. Only the project URL and the public key belong in this folder.
