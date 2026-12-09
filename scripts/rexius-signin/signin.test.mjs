// Unit tests for sign-in through the Rexius company app (supabase/functions/_shared/rexius-signin.mjs).
// Run: npm run rexius-signin:test. A stand-in for the Rexius auth API, invented codes and employee
// numbers, no network, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkStampForExisting, pickLoginForNew, stampOf, withStamp } from "../../supabase/functions/_shared/employee-login.mjs";
import { corsOrigin, employeeIdFrom, ENDPOINT, exchangeCode, isCode, NO_ACCESS, REFUSAL, signIn } from "../../supabase/functions/_shared/rexius-signin.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CODE = "test-code-0123456789";
const SECRET_BITS = ["tok.en.value", "refresh-code-value", "project-key-value"];

/** The Rexius reply shape: `employee` is JSON inside a string. */
const reply = (emp, over = {}) => JSON.stringify({
  success: 1, message: "", employee: JSON.stringify(emp),
  token: SECRET_BITS[0], code: SECRET_BITS[1], projectKey: SECRET_BITS[2], ...over,
});

/** A stand-in for fetch that answers once and records what it was sent. */
function rexius(status, text) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return { status, ok: status >= 200 && status < 300, text: async () => text }; };
  return { calls, fetchImpl };
}

/** Database and auth stand-ins: profiles by employee number, logins by user id. */
function world({ profiles = {}, emails = {}, meta = {}, linkFails = false } = {}) {
  const asked = { profiles: [], emails: [], links: [] };
  return {
    asked,
    findProfile: async (id) => { asked.profiles.push(id); return profiles[id] ?? null; },
    loginOf: async (uid) => { asked.emails.push(uid); return uid in emails || uid in meta ? { email: emails[uid] ?? null, app_metadata: meta[uid] ?? {} } : null; },
    magicLink: async (email) => { asked.links.push(email); return linkFails ? null : { hash: "hashed-" + email, type: "magiclink" }; },
  };
}
const HR = { user_id: "00000000-0000-0000-0000-0000000000a1", role: "hr", must_change_password: false };
const STAMPED = { [HR.user_id]: { rexius_emp_id: "90001" } };
const people = () => world({ profiles: { "90001": HR }, emails: { [HR.user_id]: "hr.person@example.com" }, meta: STAMPED });

test("codes: printable, sane length", () => {
  assert.ok(isCode(CODE));
  for (const bad of [undefined, null, 12345678, "", "short", "has space in it", "x".repeat(513), "semi;colon-code", "<script>code"]) assert.equal(isCode(bad), false, String(bad));
});

test("employee number: parsed twice, digits only", () => {
  assert.equal(employeeIdFrom(reply({ EmpID: "90001", Name: "Test Person" })), "90001");
  assert.equal(employeeIdFrom(reply({ EmpID: 90001 })), "90001");
  assert.equal(employeeIdFrom(reply({ EmpID: " 90001 " })), "90001");
  // employee already an object (not the documented shape) still reads
  assert.equal(employeeIdFrom(JSON.stringify({ success: 1, employee: { EmpID: "90001" } })), "90001");
  for (const bad of [
    reply({ EmpID: "E90001" }), reply({ EmpID: "9000-1" }), reply({ EmpID: "" }), reply({ EmpID: -5 }), reply({ EmpID: 1.5 }),
    reply({ Name: "No Number" }), reply({ EmpID: "1".repeat(13) }),
    reply({ EmpID: "90001" }, { success: 0 }), reply({ EmpID: "90001" }, { success: "0" }),
    JSON.stringify({ success: 1, employee: "not json" }), JSON.stringify({ success: 1, employee: "[1,2]" }),
    JSON.stringify({ success: 1 }), "not json at all", "null", "",
  ]) assert.equal(employeeIdFrom(bad), null, bad);
});

test("exchange: posts the code server to server in X-Auth-Code, follows no redirect", async () => {
  const r = rexius(200, reply({ EmpID: "90001" }));
  assert.deepEqual(await exchangeCode(CODE, { fetchImpl: r.fetchImpl }), { ok: true, employeeId: "90001" });
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, ENDPOINT);
  assert.equal(r.calls[0].init.method, "POST");
  assert.equal(r.calls[0].init.headers["X-Auth-Code"], CODE);
  assert.equal(r.calls[0].init.redirect, "error");
  assert.ok(!("X-Auth-Refresh" in r.calls[0].init.headers));
});

test("exchange: refusals and outages", async () => {
  assert.deepEqual(await exchangeCode(CODE, rexius(200, reply({ EmpID: "90001" }, { success: 0 }))), { ok: false, reason: "refused" });
  assert.deepEqual(await exchangeCode(CODE, rexius(401, reply({ EmpID: "90001" }))), { ok: false, reason: "refused" });
  assert.deepEqual(await exchangeCode(CODE, rexius(200, "<html>login</html>")), { ok: false, reason: "refused" });
  assert.deepEqual(await exchangeCode(CODE, rexius(503, "down")), { ok: false, reason: "unreachable" });
  const throws = { fetchImpl: async () => { throw new TypeError("network"); } };
  assert.deepEqual(await exchangeCode(CODE, throws), { ok: false, reason: "unreachable" });
});

test("sign-in: a known employee gets a magic-link token for their own login", async () => {
  const w = people();
  const r = await signIn({ code: CODE }, { ...w, ...rexius(200, reply({ EmpID: "90001", Name: "Test Person" })) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { token_hash: "hashed-hr.person@example.com", type: "magiclink" });
  assert.deepEqual(w.asked, { profiles: ["90001"], emails: [HR.user_id], links: ["hr.person@example.com"] });
});

/** Every failure must look the same from outside. */
function assertRefused(r, outcome) {
  assert.equal(r.status, REFUSAL.status);
  assert.deepEqual(r.body, { error: NO_ACCESS });
  assert.equal(r.body.error, "You don't have access to Rexius Recruiter.");
  if (outcome) assert.equal(r.outcome, outcome);
}

test("sign-in: anyone not added is refused, and nothing is created", async () => {
  const w = people();
  assertRefused(await signIn({ code: CODE }, { ...w, ...rexius(200, reply({ EmpID: "90099" })) }), "no_profile (employee 90099)");
  assert.deepEqual(w.asked.links, []);
  const odd = world({ profiles: { "90001": { ...HR, role: "owner" } }, emails: { [HR.user_id]: "x@example.com" } });
  assertRefused(await signIn({ code: CODE }, { ...odd, ...rexius(200, reply({ EmpID: "90001" })) }), "no_role (employee 90001)");
});

test("sign-in: one refusal for every failure", async () => {
  const ok = () => rexius(200, reply({ EmpID: "90001" }));
  assertRefused(await signIn({ code: CODE }, { ...people(), ...rexius(200, reply({ EmpID: "E-1" })) }), "refused");
  assertRefused(await signIn({ code: CODE }, { ...people(), ...rexius(200, reply({ EmpID: "90001" }, { success: 0 })) }), "refused");
  assertRefused(await signIn({ code: CODE }, { ...people(), ...rexius(502, "") }), "unreachable");
  const temp = world({ profiles: { "90001": { ...HR, must_change_password: true } }, emails: { [HR.user_id]: "x@example.com" } });
  assertRefused(await signIn({ code: CODE }, { ...temp, ...ok() }), "temp_password (employee 90001)");
  assert.deepEqual(temp.asked.links, []);
  const noLogin = world({ profiles: { "90001": HR } });
  assertRefused(await signIn({ code: CODE }, { ...noLogin, ...ok() }), "no_email");
  const noEmail = world({ profiles: { "90001": HR }, meta: { [HR.user_id]: {} } });
  assertRefused(await signIn({ code: CODE }, { ...noEmail, ...ok() }), "no_email");
  assert.deepEqual(noEmail.asked.links, []);
  const noLink = world({ profiles: { "90001": HR }, emails: { [HR.user_id]: "x@example.com" }, meta: STAMPED, linkFails: true });
  assertRefused(await signIn({ code: CODE }, { ...noLink, ...ok() }), "no_link");
});

test("sign-in: no stamp on the login, no entry (a number typed into the table is not enough)", async () => {
  const bare = world({ profiles: { "90001": HR }, emails: { [HR.user_id]: "x@example.com" } });
  assertRefused(await signIn({ code: CODE }, { ...bare, ...rexius(200, reply({ EmpID: "90001" })) }), "no_stamp");
  assert.deepEqual(bare.asked.links, []);
  const empty = world({ profiles: { "90001": HR }, emails: { [HR.user_id]: "x@example.com" }, meta: { [HR.user_id]: { rexius_emp_id: "" } } });
  assertRefused(await signIn({ code: CODE }, { ...empty, ...rexius(200, reply({ EmpID: "90001" })) }), "no_stamp");
});

test("sign-in: the verify type comes from generateLink, magiclink when it says nothing", async () => {
  const typed = { ...people(), magicLink: async () => ({ hash: "h1", type: "email" }) };
  assert.deepEqual((await signIn({ code: CODE }, { ...typed, ...rexius(200, reply({ EmpID: "90001" })) })).body, { token_hash: "h1", type: "email" });
  const untyped = { ...people(), magicLink: async () => ({ hash: "h2" }) };
  assert.deepEqual((await signIn({ code: CODE }, { ...untyped, ...rexius(200, reply({ EmpID: "90001" })) })).body, { token_hash: "h2", type: "magiclink" });
});

test("sign-in: a login tagged with an employee number must carry this one", async () => {
  const ok = () => rexius(200, reply({ EmpID: "90001" }));
  const other = world({ profiles: { "90001": HR }, emails: { [HR.user_id]: "x@example.com" }, meta: { [HR.user_id]: { rexius_emp_id: "90002" } } });
  assertRefused(await signIn({ code: CODE }, { ...other, ...ok() }), "stamp_mismatch");
  assert.deepEqual(other.asked.links, []);
  for (const tag of ["90001", 90001]) {
    const same = world({ profiles: { "90001": HR }, emails: { [HR.user_id]: "x@example.com" }, meta: { [HR.user_id]: { rexius_emp_id: tag } } });
    assert.equal((await signIn({ code: CODE }, { ...same, ...ok() })).status, 200);
  }
});

test("sign-in: a bad code never reaches Rexius", async () => {
  for (const body of [null, {}, { code: "" }, { code: "bad code" }, "just a string"]) {
    const r = rexius(200, reply({ EmpID: "90001" }));
    assertRefused(await signIn(body, { ...people(), ...r }), "bad_code");
    assert.equal(r.calls.length, 0);
  }
});

test("CORS: the tracker's site and localhost only", () => {
  assert.equal(corsOrigin("https://rexiusfleet.github.io"), "https://rexiusfleet.github.io");
  for (const o of ["http://localhost:3000", "http://127.0.0.1:3001", "http://localhost"]) assert.equal(corsOrigin(o), o);
  for (const o of [null, undefined, "", "null", "https://example.com", "https://rexiusfleet.github.io.example.com", "http://rexiusfleet.github.io",
    "https://evil.github.io", "http://localhost.example.com", "https://localhost:3000"]) assert.equal(corsOrigin(o), null, String(o));
  const src = readFileSync(join(repoRoot, "supabase/functions/recruiting-rexius-signin/index.ts"), "utf8");
  assert.doesNotMatch(src, /"access-control-allow-origin":\s*"\*"/);
});

test("sign-in: nothing from the Rexius reply or the code comes back or is logged", async () => {
  const r = await signIn({ code: CODE }, { ...people(), ...rexius(200, reply({ EmpID: "90001", Name: "Test Person" })) });
  const out = JSON.stringify(r.body) + " " + r.outcome;
  for (const s of [...SECRET_BITS, CODE, "Test Person"]) assert.ok(!out.includes(s), s);
  assert.ok(!JSON.stringify(r.body).includes("90001"), "the number is not sent back");
  assert.equal(r.outcome, "signed in (hr, employee 90001)");   // the number may be logged
  // the function logs only `outcome`, and stores nothing: no insert, update or upsert in it
  const src = readFileSync(join(repoRoot, "supabase/functions/recruiting-rexius-signin/index.ts"), "utf8");
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete)\(/);
  assert.doesNotMatch(src, /createUser|inviteUserByEmail/);
  const logs = src.match(/console\.(log|error)\([^;]*;/g) ?? [];
  for (const l of logs) assert.doesNotMatch(l, /code|token|employee|body/i, l);
});

test("the page no longer calls the Rexius app itself", () => {
  const app = readFileSync(join(repoRoot, "web/app.js"), "utf8");
  const html = readFileSync(join(repoRoot, "web/index.html"), "utf8");
  assert.doesNotMatch(app, /app\.rexius\.com|X-Auth-|accessToken:/);
  assert.match(app, /recruiting-rexius-signin/);
  assert.match(app, /verifyOtp\(\{ token_hash: hash, type: \(r\.data && r\.data\.type\) \|\| "magiclink" \}\)/);
  assert.doesNotMatch(html.match(/connect-src[^;]*/)[0], /app\.rexius\.com/);
});

// ----- Which login an employee number belongs to (recruiting-users) ------------------------------
const L = (id, email, stamp) => ({ id, email, app_metadata: stamp === undefined ? { provider: "email" } : { provider: "email", rexius_emp_id: stamp } });

test("stamp helpers keep every other app_metadata key", () => {
  assert.equal(stampOf(L("u1", "a@x", "90001")), "90001");
  assert.equal(stampOf({ app_metadata: { rexius_emp_id: 90001 } }), "90001");
  assert.equal(stampOf(L("u1", "a@x")), null);
  assert.equal(stampOf(null), null);
  assert.deepEqual(withStamp(L("u1", "a@x"), "90001"), { provider: "email", rexius_emp_id: "90001" });
});

test("adding: (a) stamped login, (b) unstamped login by email, (c) new", () => {
  const a = L("u1", "a@x", "90001");
  assert.deepEqual(pickLoginForNew("90001", "a@x", [a], a), { use: a, stamp: false });
  const b = L("u2", "b@x");
  assert.deepEqual(pickLoginForNew("90001", "b@x", [], b), { use: b, stamp: true });
  const bSame = L("u2", "b@x", "90001");
  assert.deepEqual(pickLoginForNew("90001", "b@x", [], bSame), { use: bSame, stamp: false });
  assert.deepEqual(pickLoginForNew("90001", "new@x", [], null), { create: true });
});

test("adding: refusals, and a stamp never moves", () => {
  const a = L("u1", "a@x", "90001"), b = L("u2", "b@x");
  assert.ok(pickLoginForNew("90001", "a@x", [a, L("u3", "c@x", "90001")], a).refuse, "two logins carry it");
  assert.ok(pickLoginForNew("90001", "b@x", [a], b).refuse, "(a) and (b) differ");
  assert.ok(pickLoginForNew("90001", "new@x", [a], null).refuse, "(a) has another email, (b) finds nothing");
  assert.ok(pickLoginForNew("90001", "b@x", [], L("u2", "b@x", "90002")).refuse, "(b) carries another number");
});

test("editing: stamp the user's own login unless the number is elsewhere", () => {
  const me = L("u1", "a@x");
  assert.deepEqual(checkStampForExisting("90001", me, [], false), { stamp: true });
  assert.deepEqual(checkStampForExisting("90001", L("u1", "a@x", "90001"), [L("u1", "a@x", "90001")], false), { stamp: false });
  assert.ok(checkStampForExisting("90001", me, [L("u9", "z@x", "90001")], true).refuse, "never move a stamp");
  assert.ok(checkStampForExisting("90001", me, [L("u8", "y@x", "90001"), L("u9", "z@x", "90001")], true).refuse);
  // a login carrying another number: the tracker may correct its own logins, not another app's
  assert.deepEqual(checkStampForExisting("90001", L("u1", "a@x", "90002"), [], true), { stamp: true });
  assert.ok(checkStampForExisting("90001", L("u1", "a@x", "90002"), [], false).refuse);
});

test("recruiting-users stamps through the shared rules and changes nothing else on a login", () => {
  const src = readFileSync(join(repoRoot, "supabase/functions/recruiting-users/index.ts"), "utf8");
  assert.match(src, /from "\.\.\/_shared\/employee-login\.mjs"/);
  assert.match(src, /rpc\("auth_user_ids_by_employee"/);
  // the only updateUserById outside password handling writes app_metadata through withStamp
  const stampCalls = src.match(/updateUserById\([^)]*app_metadata[^)]*\)/g) ?? [];
  assert.equal(stampCalls.length, 1);
  assert.match(stampCalls[0], /withStamp\(user, emp\)/);
});
