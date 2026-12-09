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

// One refusal for every failure (no profile, no role, a bad employee number, a temporary password,
// a refused or failed Rexius reply, a bad code, an error here), so the answer never tells anyone
// which employee numbers exist (agreed with the Apparel app, 2026-12-10). The server log names
// the reason; it never holds the code, the token or the number.
export const NO_ACCESS = "You don't have access to Rexius Recruiter.";
export const REFUSAL = { status: 403, body: { error: NO_ACCESS } };

// Browsers may call this only from the tracker's own site, and from localhost while developing.
// Other callers are not browsers and ignore CORS; this is a second fence, not the lock.
export const SITE_ORIGIN = "https://rexiusfleet.github.io";
export function corsOrigin(origin) {
  if (typeof origin !== "string") return null;
  if (origin === SITE_ORIGIN) return origin;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$/.test(origin) ? origin : null;
}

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
 *   loginOf(userId)         -> {email, app_metadata} | null
 *   magicLink(email)        -> {hash, type} from generateLink (type: its verification_type), or null
 * Never creates a login or a profile. Returns {status, body, outcome}: every failure is REFUSAL;
 * `outcome` is what may be logged: the reason and the employee number (not secret), never the
 * code or the token.
 */
export async function signIn(body, deps) {
  const refuse = (outcome) => ({ ...REFUSAL, outcome });
  const code = body && typeof body === "object" ? body.code : undefined;
  if (!isCode(code)) return refuse("bad_code");

  const ex = await exchangeCode(code, deps);
  if (!ex.ok) return refuse(ex.reason);

  const p = await deps.findProfile(ex.employeeId);
  const tag = (why) => refuse(`${why} (employee ${ex.employeeId})`);
  if (!p) return tag("no_profile");
  if (!ROLES.includes(p.role)) return tag("no_role");
  if (p.must_change_password) return tag("temp_password");

  const login = await deps.loginOf(p.user_id);
  if (!login || typeof login.email !== "string" || !login.email) return refuse("no_email");
  // The login must carry the same number, stamped by recruiting-users when an admin set it, so a
  // number typed straight into the profiles table never lets anyone in. No stamp: refused.
  const tagged = login.app_metadata ? login.app_metadata.rexius_emp_id : undefined;
  if (tagged === undefined || tagged === null || tagged === "") return refuse("no_stamp");
  if (String(tagged) !== ex.employeeId) return refuse("stamp_mismatch");

  const link = await deps.magicLink(login.email);
  if (!link || typeof link.hash !== "string" || !link.hash) return refuse("no_link");
  const type = typeof link.type === "string" && link.type ? link.type : "magiclink";
  return { status: 200, body: { token_hash: link.hash, type }, outcome: `signed in (${p.role}, employee ${ex.employeeId})` };
}
