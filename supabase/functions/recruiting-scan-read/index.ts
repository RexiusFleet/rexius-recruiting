// Rexius Recruiter: reading a paper application's scan (2026-12-07).
//
// HR types paper applications into the tracker with the scan attached (CLAUDE.md section 2,
// `applications.origin = 'manual'`). "Read the scan" in the Add application form sends the scan
// here; Claude reads it and the answer fills the form's boxes. Staff check every box against the
// paper and save as before. This function saves nothing about the applicant: the scan is held
// only for the length of the request, and what was read goes back to the browser and nowhere
// else. The scan itself is stored when staff save the application, by the browser, as before.
//
// This is the one place where Claude receives an applicant's name and contact details: reading
// them is the point (decided 2026-12-07; CLAUDE.md section 5). Claude also sees anything else
// visible on the pages, so the form has staff confirm they blacked out Social Security and
// licence numbers and dates of birth first, and Claude reports the kind of number it can still
// see (never the number) so the form can stop the scan being stored as it is. Resumes are not
// sent. The rules for what comes back are in ../_shared/scan-read.mjs (npm run scan-read:test).
//
// Request:  POST /functions/v1/recruiting-scan-read
//           Authorization: Bearer <the user's Supabase JWT>  (admin or hr with a two-factor
//           (aal2) session, checked through recruiting.current_role() like every table policy)
//   {"files": [{"type": "application/pdf" | "image/jpeg" | "image/png" | "image/webp", "data": "<base64>"}]}
//   At most 10 files and 20 MB together; an image at most 7 MB (the browser shrinks photos).
// The gateway's JWT check is off (`verify_jwt = false`), as for the applicant summary; the
// function checks the caller itself.
// Response: JSON, always.
//   200 {readable: true, fields: {name, email, phone, city, state, location, position, source,
//        source_detail, referred_by, available_start, notes}, language, unsure: [{field, reason}],
//        sensitive: ["ssn" | "licence_number" | "date_of_birth" | "bank"], position_id}
//       position_id is the tracker's own match of the position as written at the location read
//       (recruiting.match_position, the import's rule), or null. Admins also get cost_usd, model.
//   200 {readable: false, problem, sensitive}  the pages are not an application or cannot be read.
//   400 bad body or files, 401 no credentials, 403 not staff, 405 not POST, 413 too large,
//   502 Claude could not read it (declined, cut off, API error), 503 secrets not configured.
//
// One recruiting.scan_reads row per read (usage only: counts, tokens, cost, error), written with
// the service role. Logs carry counts and outcomes only, never anything read from a scan.
//
// Environment (Edge Function secrets, never in code or config):
//   ANTHROPIC_API_KEY_RECRUITING   required; the Claude Console key from the `recruiting`
//                                  workspace. The function never reads ANTHROPIC_API_KEY.
//   SCAN_READ_MODEL                optional; default claude-opus-5-5
//   SCAN_READ_EFFORT               optional; low, medium (default) or high
//   SCAN_READ_API_BASE             optional, local testing only: the base URL of
//                                  scripts/summary-test/stub-anthropic.mjs
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY   injected by Supabase

import Anthropic from "npm:@anthropic-ai/sdk@1.3.0";
import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import { checkFiles, MAX_TOTAL_BYTES, parseRead, READ_SCHEMA, SYSTEM_PROMPT, userText } from "../_shared/scan-read.mjs";

const FUNCTION = "recruiting-scan-read";
const DEFAULT_MODEL = "claude-opus-5-5";
// The browser is waiting and the gateway gives up at 150 seconds: one try of at most 100
// seconds, one quick retry for a refused connection or an overloaded API, 125 seconds in all.
const TRY_MS = 100 * 1000;
const ALL_MS = 125 * 1000;
// Base64 is a third larger than the files, plus the JSON around it.
const MAX_BODY_BYTES = Math.ceil(MAX_TOTAL_BYTES * 1.34) + 64 * 1024;

// List prices per million tokens (2026-11), for cost_usd; the same table as the applicant
// summary's. A model missing here (a fallback to something unexpected) stores cost_usd null.
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-fable-5-1": { input: 10, output: 50 },
};

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

type Json = Record<string, unknown>;

function json(status: number, body: Json): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
}

/**
 * Reads and drops what is left of the request body, at most `max` bytes, before a refusal goes
 * back. On the hosted project a response sent while a body of 1 MB or more is still arriving
 * unread never reaches the caller (a gateway error or a request that hangs for a minute; seen
 * 2026-12-07), so every refusal that comes before the body has been read drains it first.
 * Nothing is kept in memory. A body past `max` is not read to the end, so its sender gets no
 * answer; the Add application form never sends one (it checks the size before it asks).
 */
async function discardBody(req: Request, max: number): Promise<void> {
  if (!req.body || req.bodyUsed) return;
  try {
    const reader = req.body.getReader();
    let seen = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += value?.byteLength ?? 0;
      if (seen > max) { await reader.cancel(); break; }
    }
  } catch { /* the connection went away; there is nobody to answer */ }
}

function env(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v && v.trim() ? v.trim() : undefined;
}

/** Today in Oregon, as YYYY-MM-DD. */
function oregonToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function cost(model: string, input: number, output: number): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return Math.round(((input * p.input + output * p.output) / 1e6) * 10000) / 10000;
}

function apiErrorText(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "Anthropic rejected the API key (ANTHROPIC_API_KEY_RECRUITING).";
  if (err instanceof Anthropic.RateLimitError) return "Anthropic rate limit or spend cap reached; try again later.";
  if (err instanceof Anthropic.APIUserAbortError || err instanceof Anthropic.APIConnectionTimeoutError) return "Reading took too long; try again, or with fewer pages.";
  if (err instanceof Anthropic.APIError) return `Anthropic API error ${err.status ?? ""}: ${err.message}`.slice(0, 500);
  return `Read failed: ${(err as Error).message}`.slice(0, 500);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  // A refusal before the body is read: drain the body, then answer.
  const refuse = async (status: number, body: Json): Promise<Response> => { await discardBody(req, MAX_BODY_BYTES); return json(status, body); };

  const supabaseUrl = env("SUPABASE_URL");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = env("SUPABASE_ANON_KEY");
  const apiKey = env("ANTHROPIC_API_KEY_RECRUITING");
  if (!supabaseUrl || !serviceKey || !anonKey) return refuse(503, { error: "function not configured (Supabase environment)" });
  if (!apiKey) return refuse(503, { error: "function not configured (ANTHROPIC_API_KEY_RECRUITING)" });

  // 1. Who is calling: admin or hr with a two-factor session, nobody else. Checked before the
  //    body is read into memory, so nobody else can make the function hold a large upload.
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return refuse(401, { error: "sign in first" });
  const asUser = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const who = await asUser.auth.getUser(token);
  if (who.error || !who.data.user) return refuse(401, { error: "invalid session" });
  const role = await asUser.schema("recruiting").rpc("current_role");
  if (role.error) { console.error(`[${FUNCTION}] current_role: ${role.error.message}`); return refuse(500, { error: "could not check your role" }); }
  if (role.data !== "admin" && role.data !== "hr") return refuse(403, { error: "only HR and admins can read a scan" });
  const requestedBy = who.data.user.id;
  const isAdmin = role.data === "admin";

  // 2. The files.
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return refuse(413, { error: `the scan is too large to read (over ${Math.round(MAX_TOTAL_BYTES / 1048576)} MB); type the application in instead` });
  let body: Json;
  try { body = await req.json(); } catch { return json(400, { error: "body must be JSON" }); }
  const checked = checkFiles(body?.files);
  if ("error" in checked) return json(400, { error: checked.error });
  body = {}; // let go of the request's copy of the files

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } }).schema("recruiting");
  const model = env("SCAN_READ_MODEL") ?? DEFAULT_MODEL;
  const wanted = env("SCAN_READ_EFFORT");
  const effort = wanted === "low" || wanted === "high" ? wanted : "medium";
  const client = new Anthropic({ apiKey, baseURL: env("SCAN_READ_API_BASE") ?? "https://api.anthropic.com", maxRetries: 1, timeout: TRY_MS });

  // 3. Position titles, to help with the handwriting. A failure here only loses that help.
  const pos = await db.from("positions").select("title, location").in("status", ["open", "closed"]);
  if (pos.error) console.error(`[${FUNCTION}] select positions: ${pos.error.message}`);
  const today = oregonToday();

  // 4. The read.
  let served = model;
  let inputTokens = 0, outputTokens = 0;
  let error: string | null = null;
  let parsed: ReturnType<typeof parseRead> = null;
  try {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 12000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      messages: [{
        role: "user",
        // The files first, then the request (the documented order for documents).
        content: [...(checked.blocks as Anthropic.Beta.BetaContentBlockParam[]), { type: "text", text: userText(today, pos.data ?? []) }],
      }],
      output_config: { effort, format: { type: "json_schema", schema: READ_SCHEMA } },
    }, { signal: AbortSignal.timeout(ALL_MS) });
    served = response.model || model;
    const u = response.usage;
    inputTokens = (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0);
    outputTokens = u?.output_tokens ?? 0;
    if (response.stop_reason === "refusal") error = "Claude declined to read this scan.";
    else if (response.stop_reason === "max_tokens") error = "The reading was cut off; try with fewer pages.";
    else {
      const text = response.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
      parsed = parseRead(text, today);
      if (!parsed) error = "Claude's answer was not the expected JSON.";
    }
  } catch (err) {
    error = apiErrorText(err);
  }

  // 5. The tracker's own match of the position, by the import's rule.
  let positionId: string | null = null;
  if (parsed?.readable && parsed.fields.position && parsed.fields.location) {
    const m = await db.rpc("match_position", { p_text: parsed.fields.position, p_location: parsed.fields.location });
    if (m.error) console.error(`[${FUNCTION}] match_position: ${m.error.message}`);
    else positionId = typeof m.data === "string" ? m.data : null;
  }

  // 6. Usage, never content.
  const costUsd = cost(served, inputTokens, outputTokens);
  const log = await db.from("scan_reads").insert({
    requested_by: requestedBy, files: checked.count, bytes_in: checked.bytes,
    fields_filled: parsed?.readable ? parsed.filled : parsed ? 0 : null,
    fields_unsure: parsed?.readable ? parsed.unsure.length : parsed ? 0 : null,
    sensitive_seen: !!parsed?.sensitive.length,
    model: served, input_tokens: inputTokens, output_tokens: outputTokens, cost_usd: costUsd,
    error: error ?? (parsed && !parsed.readable ? "not readable as an application" : null),
  });
  if (log.error) console.error(`[${FUNCTION}] insert scan_reads: ${log.error.message}`);
  console.log(`[${FUNCTION}] ${checked.count} file(s), ${checked.bytes} bytes: ${error ? "failed" : parsed?.readable ? `${parsed.filled} field(s), ${parsed.unsure.length} unsure` : "not readable"}${parsed?.sensitive.length ? ", sensitive number visible" : ""}, ${inputTokens}/${outputTokens} tokens by ${served}`);

  if (error || !parsed) return json(502, { error: error ?? "the scan could not be read" });
  const usage = isAdmin ? { cost_usd: costUsd, model: served } : {};
  if (!parsed.readable) return json(200, { readable: false, problem: parsed.problem, sensitive: parsed.sensitive, ...usage });
  return json(200, { readable: true, fields: parsed.fields, language: parsed.language, unsure: parsed.unsure, sensitive: parsed.sensitive, position_id: positionId, ...usage });
});
