// Sign-in through the Rexius company app (2026-12-10): the part of recruiting-rexius-signin that
// can be tested without Deno, a database or the network (npm run rexius-signin:test).
//
// The Rexius app opens the tracker with ?code=<one-time code>. The page sends that code here; the
// server, not the browser, exchanges it at the Rexius auth API, reads the employee number from the
// reply, finds the tracker profile with that number, and hands back a one-time magic-link token
// for that person's own login. Nothing from the Rexius reply is kept: its token, its refresh code
// and its projectKey are dropped as soon as the reply is read, the name is never read, and only the
// employee number is used, for the lookup.
//
// The Rexius reply, which other apps also read and so cannot change shape:
//   {"success":1,"message":"","employee":"{\"EmpID\":\"10091\",\"Name\":\"...\"}",
//    "token":"…","code":"…","projectKey":"…"}
// `employee` is JSON inside a JSON string, so it is parsed twice.

export const ENDPOINT = "https://app.rexius.com/API/authAPI.php";
export const ROLES = ["admin", "hr", "advertiser", "manager"];
export const TIMEOUT_MS = 10000;

export const MESSAGES = {
  bad_code: "This sign-in link is not complete. Open Recruiter again from the Rexius app, or sign in below.",
  refused: "Rexius sign-in failed or expired. Open Recruiter again from the Rexius app, or sign in below.",
  unreachable: "The Rexius app could not be reached. Try again in a minute, or sign in below.",
  no_access: "You don't have access to Rexius Recruiter.",
  temp_password: "Your Recruiter login still has a temporary password from an admin. Sign in with it below once to choose your own password, then the Rexius app will work too.",
  failed: "Could not sign you in. Try again, or sign in below.",
};
const STATUS = { bad_code: 400, refused: 401, unreachable: 502, no_access: 403, temp_password: 409, failed: 500 };

/** A code as the Rexius app hands it over: printable, URL-safe-ish, of a sane length. */
export function isCode(v) {
  return typeof v === "string" && v.length >= 8 && v.length <= 512 && /^[A-Za-z0-9._~+\/=-]+$/.test(v);
}

/** An employee number: digits only, as recruiting.profiles.employee_id stores it. */
export function isEmployeeId(v) {
  return typeof v === "string" && /^[0-9]{1,12}$/.test(v);
}

/**
 * Read the employee number out of a Rexius reply body (text). Returns the digits, or null when the
 * reply is not a success or carries no usable number. Nothing else in the reply is looked at
 * beyond `success` and `employee`.
 */
export function employeeIdFrom(text) {
  let body;
  try { body = JSON.parse(text); } catch { return null; }
  if (!body || typeof body !== "object" || Number(body.success) !== 1) return null;
  let emp = body.employee;
  if (typeof emp === "string") { try { emp = JSON.parse(emp); } catch { return null; } }
  if (!emp || typeof emp !== "object" || Array.isArray(emp)) return null;
  const id = typeof emp.EmpID === "number" && Number.isSafeInteger(emp.EmpID) && emp.EmpID >= 0 ? String(emp.EmpID)
    : typeof emp.EmpID === "string" ? emp.EmpID.trim() : "";
  return isEmployeeId(id) ? id : null;
}

/**
 * Exchange a one-time code at the Rexius auth API, server to server.
 * Returns {ok: true, employeeId} or {ok: false, reason: "refused" | "unreachable"}.
 */
export async function exchangeCode(code, { endpoint = ENDPOINT, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  let res, text;
  try {
    res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "X-Auth-Code": code, Accept: "application/json" },
      redirect: "error",           // the code goes to this address only
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (res.status >= 500) return { ok: false, reason: "unreachable" };
  const employeeId = res.ok ? employeeIdFrom(text) : null;
  text = null;                     // drop the reply (token, refresh code, projectKey) here
  return employeeId ? { ok: true, employeeId } : { ok: false, reason: "refused" };
}

/**
 * The whole sign-in, with the database and auth calls passed in so tests can stand in for them:
 *   findProfile(employeeId) -> {user_id, role, must_change_password} | null
 *   emailOf(userId)         -> the login's email | null
 *   magicLink(email)        -> a hashed token for verifyOtp({token_hash, type: "magiclink"}) | null
 * Never creates a login or a profile. Returns {status, body, outcome}; `outcome` is what may be
 * logged (no code, no token, no employee number).
 */
export async function signIn(body, deps) {
  const refuse = (reason) => ({ status: STATUS[reason], body: { error: MESSAGES[reason], reason }, outcome: reason });
  const code = body && typeof body === "object" ? body.code : undefined;
  if (!isCode(code)) return refuse("bad_code");

  const ex = await exchangeCode(code, deps);
  if (!ex.ok) return refuse(ex.reason);

  const p = await deps.findProfile(ex.employeeId);
  if (!p || !ROLES.includes(p.role)) return refuse("no_access");
  if (p.must_change_password) return refuse("temp_password");

  const email = await deps.emailOf(p.user_id);
  if (!email) return refuse("failed");
  const tokenHash = await deps.magicLink(email);
  if (!tokenHash) return refuse("failed");
  return { status: 200, body: { token_hash: tokenHash, type: "magiclink" }, outcome: `signed in (${p.role})` };
}
