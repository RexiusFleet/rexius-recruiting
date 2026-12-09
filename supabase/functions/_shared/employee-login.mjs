// Which login an employee number belongs to (2026-12-10), for recruiting-users. Pure functions, so
// npm run rexius-signin:test can check them without a database.
//
// auth.users is shared with the Apparel app, and one person has one login across both apps. A
// login carries its employee number as a stamp, app_metadata.rexius_emp_id, written only by the
// apps' own server functions; the Rexius sign-in lets someone in only when the stamp equals the
// Rexius EmpID. Rules (the same as Apparel's):
//   adding someone with a number:
//     (a) the login carrying the number; else
//     (b) the login with that email if it carries no stamp, which is then stamped; else
//     (c) a new login, created already stamped.
//     Refused: two logins carry the number; (a) and (b) are different logins; (a) exists with
//     another email and (b) finds nothing; (b) carries another number.
//   setting or changing a number on an existing tracker user: their login gets the stamp, unless
//     another login carries that number. A login the tracker did not make that already carries
//     another number is refused (its stamp may be the Apparel app's). A stamp never moves from
//     one login to another, and nothing else on a login is changed.

export const STAMP_KEY = "rexius_emp_id";

/** The stamp on a login (a supabase-js User or {app_metadata}), as a string, or null. */
export function stampOf(user) {
  const v = user && user.app_metadata ? user.app_metadata[STAMP_KEY] : undefined;
  return v === undefined || v === null || v === "" ? null : String(v);
}

/** app_metadata with the stamp added, keeping every other key. */
export function withStamp(user, emp) {
  return { ...((user && user.app_metadata) || {}), [STAMP_KEY]: emp };
}

const TWO = (emp) => `Two logins carry employee number ${emp}. Sort that out in Supabase before using this number.`;

/**
 * Adding someone. stamped: logins carrying `emp`; byEmail: the login with that email, or null.
 * Returns {use, stamp} (use that login; stamp it when stamp is true), {create: true}, or {refuse}.
 */
export function pickLoginForNew(emp, email, stamped, byEmail) {
  if (stamped.length > 1) return { refuse: TWO(emp) };
  const a = stamped[0] || null;
  if (a) {
    if (!byEmail) return { refuse: `Employee number ${emp} already belongs to a login with another email address. Use that email, or check the number.` };
    if (byEmail.id !== a.id) return { refuse: `Employee number ${emp} belongs to a different login than ${email}. Check the number and the email.` };
    return { use: a, stamp: false };
  }
  if (byEmail) {
    const other = stampOf(byEmail);
    if (other && other !== emp) return { refuse: `${email} already carries employee number ${other}. Check the number.` };
    return { use: byEmail, stamp: other !== emp };
  }
  return { create: true };
}

/**
 * Setting `emp` on an existing tracker user's login. stamped: logins carrying `emp`.
 * Returns {stamp: boolean} or {refuse}.
 */
export function checkStampForExisting(emp, login, stamped, madeByTracker) {
  if (stamped.length > 1) return { refuse: TWO(emp) };
  if (stamped[0] && stamped[0].id !== login.id) return { refuse: `Employee number ${emp} already belongs to another login.` };
  const current = stampOf(login);
  if (current === emp) return { stamp: false };
  if (current && !madeByTracker) return { refuse: `This login already carries employee number ${current} (it may come from another Rexius app), so the tracker will not change it.` };
  return { stamp: true };
}
