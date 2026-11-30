import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hostOf, isLocalTarget, requireProductionOk } from "./production-guard.mjs";

const guard = fileURLToPath(new URL("./production-guard.mjs", import.meta.url));

test("local addresses are local", () => {
  for (const t of [
    "http://127.0.0.1:54321",
    "http://localhost:54321/rest",
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "postgresql://postgres:postgres@[::1]:54322/postgres",
  ]) assert.equal(isLocalTarget(t), true, t);
});

test("hosted and unreadable addresses are not local", () => {
  for (const t of [
    "https://example.supabase.co",
    "postgresql://postgres.ref:pw@aws-1-us-west-2.pooler.supabase.com:5432/postgres",
    "https://api.jotform.com",
    "http://127.0.0.1.example.com",
    "not a url",
  ]) assert.equal(isLocalTarget(t), false, t);
});

test("the host is read without the credentials", () => {
  assert.equal(hostOf("postgresql://user:secret@db.example.com:5432/postgres"), "db.example.com");
});

test("local targets and empty targets pass without permission", () => {
  assert.deepEqual(requireProductionOk("t", { database: "http://localhost:1", jotform: "" }, { allowed: false }), []);
});

test("a remote target passes when allowed, and is named", () => {
  assert.deepEqual(requireProductionOk("t", { database: "https://example.supabase.co" }, { allowed: true }), [
    "database (example.supabase.co)",
  ]);
});

const run = (env) =>
  spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `import { requireProductionOk } from ${JSON.stringify(guard)};
       process.env.ALLOW_PRODUCTION = "1"; // what a value in .env would do: too late to count
       requireProductionOk("t", { database: "postgresql://u:topsecret@db.example.com/postgres" });
       console.log("ran");`],
    { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" },
  );

test("a remote target is refused without ALLOW_PRODUCTION in the shell, and no secret is printed", () => {
  const r = run({});
  assert.equal(r.status, 3);
  assert.match(r.stderr, /refusing to run/);
  assert.match(r.stderr, /db\.example\.com/);
  assert.doesNotMatch(r.stderr + r.stdout, /topsecret/);
});

test("ALLOW_PRODUCTION=1 in the shell lets it run", () => {
  const r = run({ ALLOW_PRODUCTION: "1" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /ran/);
});
