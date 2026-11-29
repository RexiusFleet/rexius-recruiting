# Rexius employee app integration readiness

This is a source-based inventory for the planned move to sign-in through the
Rexius employee app. It does not approve a design, change production access,
or authorize work in the employee app. The company employee app is named in
the product roadmap as the intended source of users and roles. Its design,
delivery date, owner, and interfaces are not recorded in this repository.

## Current boundary

Rexius Recruiter owns the `recruiting` schema, the `recruiting-files`
bucket, and functions prefixed `recruiting-`. It shares the Supabase project
with Rexius Apparel by design. Its data and ordinary application access are
separated by schema-specific grants, row-level security, curated views, and
Storage policies.

The tracker currently creates and manages its own users through
`recruiting-users`. A usable role comes from `recruiting.profiles`:
`admin`, `hr`, or `manager`. The current role function also requires a
non-temporary password and second-factor assurance, unless an admin has
temporarily switched the second-factor requirement off for that profile.

The shared Supabase project still has project-wide boundaries. Its
administrators, service-role credential, Auth settings, backups, and bill
cover both Rexius applications. This document does not change those
boundaries.

## What the employee app would need to provide

These are transition requirements to design and approve. They are not
implemented contracts.

| Need | Current tracker dependency | Decision still needed |
| --- | --- | --- |
| Stable person identity | A profile currently links one Supabase Auth user to a role | Canonical employee identifier and how it maps to a Supabase user |
| Active employment and offboarding | An admin creates or removes a profile | Authoritative employment status, propagation timing, and emergency access removal |
| Recruiter entitlement | `admin`, `hr`, and `manager` drive database access | Which employee-app roles or permissions grant each tracker role |
| Second-factor assurance | `current_role()` requires AAL2 except for the testing exception | Required assurance level and how the employee app conveys it |
| Manager scope | Managers currently see every application | Location, assignment, or other scope source and how database policies enforce it |
| User administration | `recruiting-users` creates tracker-managed logins | Whether the employee app replaces, limits, or retires this function |

## Safe transition sequence

1. Record the approved employee identifier, entitlement vocabulary, and
   assurance requirement in both applications.
2. Build a migration path that links existing profiles to the approved
   identifier without changing access until the link is verified.
3. Keep the current database roles as the enforcement source during a
   temporary bridge, with an explicit process for reconciling a changed or
   removed employee entitlement.
4. Exercise the bridge with invented accounts and the local policy suite.
5. Move one controlled group only after the employee-app contract, hosted
   Auth settings, and rollback path are approved.
6. Remove the temporary password and per-person MFA exception only after the
   replacement assurance path is operating.

## Guardrails for future work

- A migration must preserve the boundary between `recruiting` and
  `apparel`. It must not change project-wide Auth, service-role, backup, or
  API settings as a side effect.
- Database policies remain the access control. A page or employee-app screen
  does not replace row-level security or curated manager views.
- Tests use invented people and applications. Employee identifiers, applicant
  information, and authentication artifacts do not belong in this repository.
- A change to manager scope, retention, applicant export, AI summaries, or
  employment data needs the relevant HR, IT, and product approval before it is
  built.
