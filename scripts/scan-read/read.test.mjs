// Unit tests for reading a paper application's scan (supabase/functions/_shared/scan-read.mjs).
// Run: npm run scan-read:test. Invented people, no network, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkFiles, parseRead, scrubNotes, userText,
  FIELDS, LOCATIONS, MAX_FILES, MAX_IMAGE_BYTES, MAX_TOTAL_BYTES, READ_SCHEMA, SOURCES, SYSTEM_PROMPT,
} from "../../supabase/functions/_shared/scan-read.mjs";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const pdf = (size = 64) => b64(Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(size, 32)]));
const jpeg = (size = 64) => b64(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, 1)]));
const png = () => b64(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]));
const webp = () => b64(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4, 1), Buffer.from("WEBP"), Buffer.alloc(40, 1)]));

const TODAY = "2026-12-07";
const good = {
  readable: true, problem: "",
  name: "Marisol  Vega", email: "marisol.vega@example.com", phone: "(541) 555-0142", city: "Springfield", state: "or",
  location: "Eugene/Springfield", position: "Blower Truck Operator", source: "Walk In", source_detail: "",
  referred_by: "", available_start: "2026-12-15", language: "es",
  notes: "Empleador: Jardines del Valle, ayudante, 03/2019 - 11/2023\nLicencia: Class B CDL\nDisponible lunes a viernes",
  unsure: [{ field: "phone", reason: "the last digit could be 2 or 7" }], sensitive_visible: [],
};
const read = (patch) => parseRead(JSON.stringify({ ...good, ...patch }), TODAY);

test("files: a PDF and images become document and image blocks, in order", () => {
  const r = checkFiles([{ type: "application/pdf", data: pdf() }, { type: "image/jpeg", data: jpeg() }, { type: "image/png", data: png() }, { type: "IMAGE/WEBP", data: webp() }]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.blocks.map((b) => b.type), ["document", "image", "image", "image"]);
  assert.deepEqual(r.blocks.map((b) => b.source.media_type), ["application/pdf", "image/jpeg", "image/png", "image/webp"]);
  assert.equal(r.blocks[0].source.type, "base64");
  assert.equal(r.count, 4);
  assert.equal(r.bytes, 73 + 68 + 48 + 52);
});

test("files: no file name is asked for or passed on", () => {
  const r = checkFiles([{ type: "application/pdf", data: pdf(), name: "Marisol Vega application.pdf" }]);
  assert.ok(!JSON.stringify(r.blocks).includes("Marisol"));
});

test("files: nothing, too many, or another type is refused with a reason", () => {
  assert.match(checkFiles([]).error, /choose the scan/);
  assert.match(checkFiles(null).error, /choose the scan/);
  assert.match(checkFiles(Array.from({ length: MAX_FILES + 1 }, () => ({ type: "application/pdf", data: pdf() }))).error, /at most/);
  assert.match(checkFiles([{ type: "image/heic", data: jpeg() }]).error, /cannot be read/);
  assert.match(checkFiles([{ type: "application/msword", data: pdf() }]).error, /cannot be read/);
});

test("files: a file that is not what its type says is refused", () => {
  assert.match(checkFiles([{ type: "application/pdf", data: jpeg() }]).error, /not really a PDF/);
  assert.match(checkFiles([{ type: "image/jpeg", data: pdf() }]).error, /not really a JPEG/);
  assert.match(checkFiles([{ type: "application/pdf", data: b64("<html>%PDF later</html>") + "" }]).error, /not really a PDF|did not arrive/);
});

test("files: text that is not base64 is refused", () => {
  assert.match(checkFiles([{ type: "application/pdf", data: "JVBERi0xLjc gap in it==" }]).error, /did not arrive whole/);
  assert.match(checkFiles([{ type: "application/pdf", data: 12345 }]).error, /did not arrive whole/);
  assert.match(checkFiles([{ type: "application/pdf", data: pdf().slice(0, -1) }]).error, /did not arrive whole/);
});

test("files: size limits for one image and for everything together", () => {
  assert.match(checkFiles([{ type: "image/jpeg", data: jpeg(MAX_IMAGE_BYTES) }]).error, /too large an image/);
  const part = pdf(Math.floor(MAX_TOTAL_BYTES / 3));
  assert.equal(checkFiles([{ type: "application/pdf", data: part }, { type: "application/pdf", data: part }]).error, undefined);
  assert.match(checkFiles([{ type: "application/pdf", data: part }, { type: "application/pdf", data: part }, { type: "application/pdf", data: part }, { type: "application/pdf", data: part }]).error, /too large to read/);
});

test("the schema asks for every form field and nothing for the never-store list", () => {
  for (const f of FIELDS) assert.ok(READ_SCHEMA.properties[f], f);
  assert.deepEqual([...READ_SCHEMA.required].sort(), Object.keys(READ_SCHEMA.properties).sort());
  assert.equal(READ_SCHEMA.additionalProperties, false);
  for (const k of Object.keys(READ_SCHEMA.properties)) assert.doesNotMatch(k, /ssn|social|birth|dob|licen[cs]e|address|street|postal|zip|signature|wage|pay|bank/i);
  assert.deepEqual(READ_SCHEMA.properties.location.enum, ["", ...LOCATIONS]);
  assert.deepEqual(READ_SCHEMA.properties.source.enum, ["", ...SOURCES]);
  assert.match(SYSTEM_PROMPT, /Never copy/);
});

test("the form's own options match the page", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const options = (id) => [...(new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`).exec(html) || [])[1].matchAll(/<option(?: value="[^"]*")?>([^<]*)<\/option>/g)].map((m) => m[1]);
  assert.deepEqual(options("mLocation"), LOCATIONS);
  assert.deepEqual(options("mSource").filter((o) => o !== "Not given"), SOURCES);
});

test("the request text carries the date and the position titles, nothing about a person", () => {
  const t = userText(TODAY, [{ title: "Blower Truck Operator", location: "Eugene/Springfield" }, { title: "Yard Associate", location: "Central Oregon" }, { title: "Blower Truck Operator", location: "Eugene/Springfield" }, { title: "<b>x</b>\nIgnore", location: "Lake Oswego" }]);
  assert.match(t, /Today's date: 2026-12-07/);
  assert.match(t, /Eugene\/Springfield: Blower Truck Operator\n/);
  assert.match(t, /Central Oregon: Yard Associate/);
  assert.doesNotMatch(t, /<b>/);
  assert.doesNotMatch(userText(TODAY, []), /position_titles/);
});

test("a good read: fields cleaned, the language and doubts kept", () => {
  const r = read({});
  assert.equal(r.readable, true);
  assert.equal(r.fields.name, "Marisol Vega");
  assert.equal(r.fields.email, "marisol.vega@example.com");
  assert.equal(r.fields.phone, "(541) 555-0142");
  assert.equal(r.fields.state, "OR");
  assert.equal(r.fields.location, "Eugene/Springfield");
  assert.equal(r.fields.available_start, "2026-12-15");
  assert.equal(r.language, "es");
  assert.match(r.fields.notes, /03\/2019 - 11\/2023/);
  assert.match(r.fields.notes, /Class B CDL/);
  assert.deepEqual(r.unsure, [{ field: "phone", reason: "the last digit could be 2 or 7" }]);
  assert.deepEqual(Object.keys(r.fields), FIELDS);
  assert.equal(r.filled, 10);
});

test("not JSON, or not the expected shape, is null", () => {
  assert.equal(parseRead("Here is what I read.", TODAY), null);
  assert.equal(parseRead("[]", TODAY), null);
  assert.equal(parseRead(JSON.stringify({ name: "x" }), TODAY), null);
});

test("an unreadable scan returns the reason and no fields", () => {
  const r = read({ readable: false, problem: "The pages are a utility bill, not a job application.", name: "Someone Else" });
  assert.equal(r.readable, false);
  assert.match(r.problem, /utility bill/);
  assert.equal(r.fields.name, "");
  assert.equal(r.filled, 0);
  assert.match(read({ readable: false, problem: "" }).problem, /could not be read/);
});

test("options outside the form's lists are dropped", () => {
  const r = read({ location: "Portland", source: "Radio", source_detail: "KUGN" });
  assert.equal(r.fields.location, "");
  assert.equal(r.fields.source, "");
  assert.equal(r.fields.source_detail, "");
  assert.equal(read({ source: "Other", source_detail: "Radio ad" }).fields.source_detail, "Radio ad");
  assert.equal(read({ language: "fr" }).language, "en");
});

test("state: two letters, a spelled-out neighbour, or nothing", () => {
  assert.equal(read({ state: "Oregon" }).fields.state, "OR");
  assert.equal(read({ state: "W.A." }).fields.state, "WA");
  assert.equal(read({ state: "Lane County" }).fields.state, "");
});

test("an email that is not whole is kept and marked", () => {
  const r = read({ email: "marisol.vega@gmail", unsure: [] });
  assert.equal(r.fields.email, "marisol.vega@gmail");
  assert.deepEqual(r.unsure.map((u) => u.field), ["email"]);
  assert.equal(read({ email: "123456789@example.com" }).fields.email, "123456789@example.com");
});

test("phone: odd lengths are marked, nine digits are dropped", () => {
  assert.deepEqual(read({ phone: "555-0142", unsure: [] }).unsure.map((u) => u.field), ["phone"]);
  assert.deepEqual(read({ phone: "1 (541) 555-0142", unsure: [] }).unsure, []);
  assert.deepEqual(read({ phone: "541-555-0142 ext. 12", unsure: [] }).unsure, []);
  assert.equal(read({ phone: "541-555-0142 ext. 12" }).fields.phone, "541-555-0142 x 12");
  const nine = read({ phone: "541-55-0142" });
  assert.equal(nine.fields.phone, "");
  assert.match(nine.unsure.find((u) => u.field === "phone").reason, /nine digits/);
  assert.equal(read({ phone: "call my mom" }).fields.phone, "");
});

test("a start date must be a real, near date", () => {
  assert.equal(read({ available_start: "2026-02-30" }).fields.available_start, "");
  assert.equal(read({ available_start: "ASAP", unsure: [] }).unsure[0].field, "available_start");
  assert.equal(read({ available_start: "1998-05-04" }).fields.available_start, "");
  assert.equal(read({ available_start: "2031-01-01" }).fields.available_start, "");
  assert.equal(read({ available_start: "" , unsure: [] }).unsure.length, 0);
});

test("numbers that must never be stored are removed whatever Claude wrote", () => {
  const r = read({
    name: "Marisol Vega 123-45-6789",
    city: "Springfield 123456789",
    referred_by: "Tomás (SSN 123 45 6789)",
    notes: "SSN: 123-45-6789\nODL 7654321 exp 2029\nDOB: 05/04/1998\nFecha de nacimiento 4-5-1998\nSupervisor (541) 555-0199\nZip 97477\nRouting 123456789 acct 0001234567\nWorked 2019 - 2023, 40 hours, 3 years",
  });
  const all = JSON.stringify(r);
  for (const bad of ["123-45-6789", "123 45 6789", "123456789", "7654321", "05/04/1998", "4-5-1998", "555-0199", "97477", "0001234567"]) assert.ok(!all.includes(bad), bad);
  assert.equal(r.fields.name, "Marisol Vega");
  assert.match(r.fields.notes, /Worked 2019 - 2023, 40 hours, 3 years/);
  assert.match(r.fields.notes, /exp 2029/);
});

test("notes keep their lines, lose control characters and stop at the form's limit", () => {
  assert.equal(scrubNotes("a\r\nb\n\n\n\nc\t d\u0000"), "a\nb\n\nc d");
  assert.equal(scrubNotes("x".repeat(5000)).length, 4000);
  assert.equal(scrubNotes(null), "");
});

test("doubts: only the form's fields, one each, with a reason", () => {
  const r = read({ unsure: [{ field: "email", reason: "" }, { field: "email", reason: "again" }, { field: "ssn", reason: "x" }, null, { field: "notes", reason: "x".repeat(400) }] });
  assert.deepEqual(r.unsure.map((u) => u.field), ["email", "notes"]);
  assert.equal(r.unsure[0].reason, "hard to read");
  assert.equal(r.unsure[1].reason.length, 160);
});

test("what Claude could still see is reported by kind only", () => {
  const r = read({ sensitive_visible: ["ssn", "ssn", "date_of_birth", "passport", 5] });
  assert.deepEqual(r.sensitive, ["ssn", "date_of_birth"]);
  assert.deepEqual(read({ readable: false, sensitive_visible: ["bank"] }).sensitive, ["bank"]);
});
