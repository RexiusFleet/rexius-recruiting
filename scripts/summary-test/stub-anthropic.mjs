#!/usr/bin/env node
// A stand-in for api.anthropic.com so the applicant-summary Edge Function can be tested on the
// local stack end to end (row written, drawer rendering, the manager view's translation) with no
// API key, no cost and no real applicant data leaving the machine. It never calls Anthropic.
//
//   node scripts/summary-test/stub-anthropic.mjs                  # listens on 8788
//   STUB_MODE=refusal node scripts/summary-test/stub-anthropic.mjs
//
// Point the function at it with APPLICANT_SUMMARY_API_BASE=http://host.docker.internal:8788 in
// supabase/functions/.env (the Edge Runtime runs in Docker). README "What Phase 9b created" has
// the full sequence.
//
// POST /v1/messages (with or without ?beta=true) answers in the shape the real API uses:
//   * a summary request (the JSON schema has "overview"): a made-up summary marked "(stub)",
//     a "(stub)" translation for every keyed written answer that looks Spanish, and, when the
//     request carries <other_positions>, entries for the first two positions that are not the
//     one applied for plus three the function must drop: the position applied for, a key that
//     was never sent ("P999") and one with no stated fact;
//   * a translate request (the schema has "translation"): the message marked "(stub)";
//   * a scan read (the schema has "sensitive_visible"; Edge Function recruiting-scan-read, pointed
//     here with SCAN_READ_API_BASE): an invented applicant, "Stub Applicant", with the paper
//     form's own answers (education, two employers and so on), two fields marked unsure, and in
//     the notes a few numbers the function must remove. STUB_READ changes it: sensitive (also
//     reports a Social Security number as visible), licence (a number in the licence class box,
//     which the function must drop and report), unreadable (not an application), partial (only
//     a name and a phone number that is not ten digits).
// STUB_MODE: ok (default), refusal (stop_reason refusal), badjson (text that is not JSON),
// slow (answers after 20 seconds), auth (401, as for a wrong key), ratelimit (429, as when the
// workspace's spend cap is reached).
// STUB_DUMP=<folder>: also write each request body there as request-<n>.json, to read exactly
// what the function sends Claude (system prompt, schema, the application text).

import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const port = Number(process.env.PORT || 8788);
const mode = process.env.STUB_MODE || "ok";
const dump = process.env.STUB_DUMP || "";
const readMode = process.env.STUB_READ || "ok";
if (dump) mkdirSync(dump, { recursive: true });
let n = 0;

const SPANISH = /[áéíóúñ¿¡]|\b(de|del|la|las|el|los|en|y|con|para|una|por|que|años?|temporada|trabajo|cuadrilla|camión|soplador|ayudante|terminó)\b/i;

function userText(body) {
  const m = (body.messages || []).find((x) => x.role === "user");
  if (!m) return "";
  return typeof m.content === "string" ? m.content : (m.content || []).map((b) => b.text || "").join("\n");
}

function systemText(body) {
  return typeof body.system === "string" ? body.system : (body.system || []).map((b) => b.text || "").join("\n");
}

function otherPositions(prompt, system) {
  const keys = [...system.matchAll(/^\[(P\d+)\] Title: /gm)].map((m) => m[1]);
  if (!keys.length) return [];
  const applied = (/position applied for is \[(P\d+)\]/.exec(prompt) || [])[1] || null;
  const others = keys.filter((k) => k !== applied);
  const out = others.slice(0, 2).map((k) => ({ position: k, matches: [`(stub) A stated fact that meets a stated requirement of ${k}.`], not_stated: ["(stub) Does not say whether …"] }));
  if (applied) out.push({ position: applied, matches: ["(stub) the position applied for: the function must drop this"], not_stated: [] });
  out.push({ position: "P999", matches: ["(stub) a key that was never sent: the function must drop this"], not_stated: [] });
  if (others[2]) out.push({ position: others[2], matches: [], not_stated: ["(stub) no stated fact: the function must drop this"] });
  return out;
}

function summaryResult(prompt, system) {
  const translations = [];
  const keyed = /\[([a-z0-9_.]+)\][^:\n]*:\s*([^;\n]*)/g;
  let m;
  while ((m = keyed.exec(prompt)) !== null) {
    const [, key, text] = m;
    if (SPANISH.test(text)) translations.push({ key, english: `(stub translation) ${text.trim()}` });
  }
  const title = (/^Title: (.*)$/m.exec(prompt) || [])[1] || "the position";
  return {
    answer_language: translations.length ? "es" : "en",
    overview: `(stub) Applies for ${title}. This text comes from scripts/summary-test/stub-anthropic.mjs, not from Claude.`,
    experience: ["(stub) One line per related job or skill would appear here."],
    licences: [],
    availability: "(stub) Start date as given in the application.",
    location: "(stub) Where the applicant lives and the location applied to.",
    not_stated: ["(stub) Does not say whether …"],
    check_in_application: [],
    translations,
    other_positions: otherPositions(prompt, system),
  };
}

// What a scan read returns. The files themselves are never looked at.
function readResult(body) {
  const blank = { readable: true, problem: "", name: "", email: "", phone: "", city: "", state: "", location: "", position: "", source: "", source_detail: "", referred_by: "", available_start: "", language: "en", notes: "", unsure: [], sensitive_visible: [] };
  // Every other text field the schema asks for (the paper form's own answers), empty.
  for (const [k, v] of Object.entries(body.output_config?.format?.schema?.properties || {})) if (!(k in blank) && v?.type === "string") blank[k] = "";
  if (readMode === "unreadable") return { ...blank, readable: false, problem: "(stub) The pages are not a job application." };
  if (readMode === "partial") return { ...blank, name: "Stub Applicant", phone: "555-0142", unsure: [{ field: "email", reason: "(stub) the address is smudged" }] };
  const titles = (/Eugene\/Springfield: ([^\n]*)/.exec(userText(body)) || [])[1] || "";
  const soon = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  return {
    ...blank,
    name: "Stub Applicant", email: "stub.applicant@example.com", phone: "(541) 555-0142", city: "Springfield", state: "OR",
    location: "Eugene/Springfield", position: titles.split("; ")[0] || "Yard Associate", source: "Other", source_detail: "(stub) A sign on the truck",
    referred_by: "", available_start: soon, language: "es",
    worked_before: "No", applied_before: "Yes", applied_before_details: "(stub) 2024, Eugene, yard",
    contact_method: "Phone", forklift: "Yes", herbicide_licence: "No", certifications: "(stub) Forklift card",
    over_18: "Yes", right_to_work: "Yes", contact_current_employer: "Unemployed/NA", can_fulfil_duties: "Yes", drug_free_workplace: "Yes",
    licence_class: readMode === "licence" ? "Class B 7654321" : "Class B CDL", education: "High School Diploma", relevant_skills: "(stub) Cargador, riego",
    employer_1_name: "(stub) Jardines del Valle", employer_1_location: "Springfield, OR", employer_1_title: "Ayudante", employer_1_start: "03/2019", employer_1_end: "11/2023",
    employer_1_reason: "(stub) Terminó la temporada", employer_1_responsibilities: "(stub) Corte de césped y riego",
    employer_2_name: "(stub) Valley Bark", employer_2_title: "Driver", employer_2_start: "2016", employer_2_end: "2019",
    notes: "(stub) Disponible lunes a viernes\nThe function must remove these: 123-45-6789, licence 7654321, (541) 555-0199",
    unsure: [{ field: "phone", reason: "(stub) the last digit could be 2 or 7" }, { field: "employer_2_title", reason: "(stub) could be Driver or Diver" }],
    sensitive_visible: readMode === "sensitive" ? ["ssn"] : [],
  };
}

function reply(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json", "request-id": `req_stub_${n}` });
  res.end(JSON.stringify(obj));
}

createServer((req, res) => {
  if (req.method !== "POST" || !/\/v1\/messages(\?|$)/.test(req.url || "")) return reply(res, 404, { type: "error", error: { type: "not_found_error", message: "stub: POST /v1/messages only" } });
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    n++;
    let body;
    try { body = JSON.parse(raw); } catch { return reply(res, 400, { type: "error", error: { type: "invalid_request_error", message: "stub: body is not JSON" } }); }
    if (dump) writeFileSync(join(dump, `request-${n}.json`), JSON.stringify(body, null, 2));
    if (mode === "auth") return reply(res, 401, { type: "error", error: { type: "authentication_error", message: "stub: invalid x-api-key" } });
    if (mode === "ratelimit") return reply(res, 429, { type: "error", error: { type: "rate_limit_error", message: "stub: rate limit" } });
    const props = body.output_config?.format?.schema?.properties || {};
    const prompt = userText(body);
    const isTranslate = "translation" in props;
    const isRead = "sensitive_visible" in props;
    let content, stop_reason = "end_turn", stop_details = null;
    if (mode === "refusal") {
      content = []; stop_reason = "refusal"; stop_details = { type: "refusal", category: "cyber", explanation: null };
    } else if (mode === "badjson") {
      content = [{ type: "text", text: "Here is the summary you asked for." }];
    } else if (isRead) {
      content = [{ type: "text", text: JSON.stringify(readResult(body)) }];
    } else if (isTranslate) {
      const msg = (/<message>\n?([\s\S]*?)\n?<\/message>/.exec(prompt) || [])[1] || "";
      const into = /into Spanish/.test(prompt) ? "ES" : "EN";
      content = [{ type: "text", text: JSON.stringify({ translation: `(stub ${into}) ${msg}` }) }];
    } else {
      content = [{ type: "text", text: JSON.stringify(summaryResult(prompt, systemText(body))) }];
    }
    const message = {
      id: `msg_stub_${n}`, type: "message", role: "assistant", model: body.model || "claude-opus-5-5",
      content, stop_reason, stop_sequence: null, stop_details,
      usage: { input_tokens: Math.ceil(prompt.length / 4) + (isRead ? 9000 : 1800), output_tokens: isTranslate ? 120 : isRead ? 1100 : 900, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    };
    const fileBlocks = isRead ? (body.messages?.[0]?.content || []).filter((b) => b.type === "document" || b.type === "image").length : 0;
    console.log(`${new Date().toISOString()} ${isRead ? `scan read (${fileBlocks} file(s), ${readMode})` : isTranslate ? "translate" : "summary"} request #${n} (${mode}), ${prompt.length} prompt chars`);
    setTimeout(() => reply(res, 200, message), mode === "slow" ? 20000 : 1500);
  });
}).listen(port, () => console.log(`stub Anthropic API on :${port} (mode ${mode})`));
