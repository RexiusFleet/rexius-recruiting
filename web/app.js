/* Rexius Recruiter tracker (Phase 6; Phase 7 adds pages and the shared RR API).
 * Plain JS on supabase-js v2. Everything lives in schema `recruiting`; row-level security
 * decides what each role may read and write, so this file only has to pick the right source:
 *   admin / hr  -> applications (+ application_status, application_files, forms, positions)
 *   manager     -> applications_for_managers (curated view; no notes, tags, offers, contacts,
 *                  raw answers; the good-lead flag without its reason) and their own manager_feedback rows
 *   advertiser  -> the same curated view, read only (2026-12-04); also postings, ad spend and the
 *                  source and cost reports. Ad spend and cost figures are for admins and
 *                  advertisers (seesSpend); what Claude costs is for admins only (seesAiCost).
 *   no profile  -> the "no access" screen
 * This file owns sign-in, the Applications page and the drawer. positions.js, documents.js and
 * reports.js register the other pages through window.RR (bottom of this file) and get the
 * client, helpers and loaded reference data from it. Pages are picked by the URL hash:
 * #/applications, #/positions[/id], #/documents[/id], #/reports[/key].
 */
(function () {
  "use strict";

  var CFG = window.RECRUITER_CONFIG || {};
  if (!window.supabase || !CFG.supabaseUrl || !CFG.supabaseKey) {
    document.body.textContent = "config.js is missing the Supabase URL or key, or supabase-js did not load.";
    return;
  }
  // Invite and password-reset emails (Phase 8) open this page with the session in the URL hash
  // (#access_token=...&type=invite|recovery). supabase-js reads and clears that hash when the
  // client is created, so the link type is noted first; onSession then asks for a password
  // before showing the app. A failed link arrives as #error=...&error_description=... instead.
  var AUTH_LINK = (function () {
    var h = location.hash || "";
    var t = /[#&]type=(invite|recovery|magiclink|signup|email_change)(?=&|$)/.exec(h);
    var e = /[#&]error_description=([^&]*)/.exec(h);
    var link = { type: t ? t[1] : "", error: e ? decodeURIComponent(e[1].replace(/\+/g, " ")) : "" };
    if (link.error) history.replaceState(null, "", location.pathname + location.search);
    return link;
  })();
  // A link an admin copied from the Users page (no email) opens this page with #invite=<token
  // hash>. It is redeemed only when the person clicks Continue, so a mail or chat link scanner that
  // opens the link cannot use it up. The hash is cleared at once so the token stays out of history.
  var INVITE_TOKEN = (function () {
    var m = /^#invite=([^&]+)/.exec(location.hash || "");
    if (!m) return "";
    history.replaceState(null, "", location.pathname + location.search);
    try { return decodeURIComponent(m[1]); } catch (e) { return ""; }
  })();
  // Rexius App SSO: consume the URL code before Supabase Auth sees it as a PKCE code.
  // Native invite/recovery links keep their existing priority and handling.
  var launchUrl = new URL(location.href);
  var rexiusCode = !INVITE_TOKEN && !AUTH_LINK.type && !AUTH_LINK.error &&
    !/(?:^#|&)access_token=/.test(location.hash) ? launchUrl.searchParams.get("code") : null;
  if (rexiusCode !== null) {
    launchUrl.searchParams.delete("code");
    history.replaceState(null, "", launchUrl.pathname + launchUrl.search + launchUrl.hash);
  }
  var nativeLink = !!(INVITE_TOKEN || AUTH_LINK.type || AUTH_LINK.error || /(?:^#|&)access_token=/.test(location.hash));
  var passwordSb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { db: { schema: "recruiting" } });
  var authMode = "pending", externalSb = null, nativeRequiresLogin = false;
  var RX_KEY = "rx_external_auth_recruiter", RX_NOTICE = "rr.rexius.signin.notice";
  var RX_ENDPOINT = "https://app.rexius.com/API/authAPI.php";
  var RX_PROJECT = "https://hibjqcgitqtgmkurghlw.supabase.co";
  var rx = { state: null, session: null, own: null, refreshAt: 0, pending: null, timer: null, generation: 0, persisted: false };

  // Other page modules capture RR.sb synchronously. Keep that reference stable; route every
  // data/storage/function call to the selected client instead of capturing a stale client.
  // Rexius codes are NOT GoTrue refresh tokens and must never be passed to setSession().
  var sb = new Proxy({}, {
    get: function (_, key) {
      if (authMode === "failed") throw new Error("Sign-in ended. Reload Recruiter.");
      if (authMode === "external" && key === "auth") {
        // Compatibility for modules that only read session/user. No native Auth mutations.
        return {
          getSession: async function () { await rxToken(); return { data: { session: rx.session }, error: null }; },
          getUser: async function () { await rxToken(); return { data: { user: rx.session.user }, error: null }; }
        };
      }
      var client = authMode === "external" ? externalSb : passwordSb;
      var value = client[key];
      return typeof value === "function" ? value.bind(client) : value;
    }
  });

  function rxRead() {
    try { return JSON.parse(localStorage.getItem(RX_KEY) || "null"); } catch (_) { return null; }
  }
  function rxSave(value) {
    rx.state = value;
    try { localStorage.setItem(RX_KEY, JSON.stringify(value)); rx.persisted = true; } catch (_) { rx.persisted = false; }
  }
  function rxClear() {
    ++rx.generation;
    clearTimeout(rx.timer);
    var saved = rxRead();
    // An older tab must not remove a newer, different login.
    if (!rx.state || !saved || saved.flow === rx.state.flow) {
      try { localStorage.removeItem(RX_KEY); } catch (_) {}
    }
    rx.state = rx.session = rx.own = rx.pending = null;
    rx.timer = null; rx.refreshAt = 0; rx.persisted = false;
  }
  function rxClaims(token) {
    var p = token.split(".");
    if (p.length !== 3) throw new Error("Rexius returned an invalid token.");
    var b = p[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(b + "=".repeat((4 - b.length % 4) % 4)));
  }
  function rxCheckProfile(own, claims) {
    if (!own || !["admin", "hr", "advertiser", "manager"].includes(own.role))
      throw new Error("This account has not been given a role in Rexius Recruiter.");
    // Preserve Recruiter's native password and MFA gates. Never fabricate an aal2 claim,
    // change mfa_required, or treat an employee ID as proof of MFA.
    if (own.must_change_password !== false)
      throw new Error("Sign in with your Recruiter password to complete account setup.");
    if (own.mfa_required !== false && claims.aal !== "aal2")
      throw new Error("Recruiter requires two-factor sign-in. Use your Recruiter password and authenticator below.");
  }
  async function rxExchange(code, refresh) {
    var generation = rx.generation, prior = rx.state, priorOwn = rx.own;
    if (CFG.supabaseUrl.replace(/\/$/, "") !== RX_PROJECT)
      throw new Error("Rexius automatic sign-in requires the hosted Supabase project.");
    var response = await fetch(RX_ENDPOINT, {
      method: "POST", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
      headers: refresh ? { "X-Auth-Refresh": code } : { "X-Auth-Code": code }
    });
    var j = await response.json();
    if (!response.ok || Number(j.success) !== 1 || typeof j.token !== "string" || !j.token || typeof j.code !== "string" || !j.code)
      throw new Error("Rexius sign-in failed or expired. Reopen Recruiter from Rexius App or sign in below.");
    if (generation !== rx.generation) throw new Error("Sign-in was cancelled.");
    var headers = { apikey: CFG.supabaseKey, Authorization: "Bearer " + j.token };
    var userResponse = await fetch(RX_PROJECT + "/auth/v1/user", {
      method: "GET", headers: headers, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer"
    });
    if (!userResponse.ok) throw new Error("The Rexius token is not valid for the Recruiter Supabase project.");
    var user = await userResponse.json();
    // The server validated the JWT above. Only then read the signed subject, assurance and expiry.
    var claims = rxClaims(j.token), expires = Number(claims.exp) * 1000;
    if (!user.id || claims.sub !== user.id || claims.role !== "authenticated" ||
        (refresh && (!prior || prior.userId !== user.id)) || !Number.isFinite(expires) || expires <= Date.now() + 5000)
      throw new Error("Rexius returned an invalid, expired or different account token.");
    var query = new URL(RX_PROJECT + "/rest/v1/profiles");
    query.searchParams.set("select", "user_id,role,name,location,mfa_required,must_change_password,temp_password_expires_at");
    query.searchParams.set("user_id", "eq." + user.id);
    var profileResponse = await fetch(query.toString(), {
      method: "GET", headers: Object.assign({}, headers, { "Accept-Profile": "recruiting" }),
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer"
    });
    if (!profileResponse.ok) throw new Error("Could not verify Recruiter access. Sign in below.");
    var rows = await profileResponse.json();
    var own = Array.isArray(rows) && rows.length === 1 && rows[0].user_id === user.id ? rows[0] : null;
    rxCheckProfile(own, claims);
    // Role changes need a clean reload instead of keeping an older role's cached applicant data.
    if (priorOwn && priorOwn.role !== own.role) throw new Error("Your Recruiter role changed. Sign in again.");
    if (generation !== rx.generation) throw new Error("Sign-in was cancelled.");
    var saved = rxRead();
    if (refresh && rx.persisted && (!saved || saved.flow !== prior.flow || saved.code !== code))
      throw new Error("This Rexius sign-in was replaced or signed out in another tab.");
    rxSave({ code: j.code, userId: user.id, project: RX_PROJECT,
      flow: refresh ? prior.flow : (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random()) });
    rx.own = own;
    rx.session = { user: user, access_token: j.token, expires_at: Math.floor(expires / 1000), token_type: "bearer" };
    rx.refreshAt = Math.min(Date.now() + 40 * 60000, expires - Math.min(60000, (expires - Date.now()) / 2));
    return rx.session;
  }
  function rxSchedule() {
    clearTimeout(rx.timer);
    if (authMode === "external") rx.timer = setTimeout(function () { rxRefresh().catch(rxFailed); }, Math.max(0, rx.refreshAt - Date.now()));
  }
  function rxLocked(run) {
    return navigator.locks && navigator.locks.request ? navigator.locks.request(RX_KEY, run) : run();
  }
  function rxRefresh() {
    if (rx.pending) return rx.pending;
    var generation = rx.generation;
    var task = rxLocked(async function () {
      if (generation !== rx.generation || !rx.state) throw new Error("Rexius sign-in ended.");
      var saved = rxRead();
      if (rx.persisted) {
        if (!saved || saved.flow !== rx.state.flow || saved.userId !== rx.state.userId || saved.project !== RX_PROJECT || !saved.code)
          throw new Error("Rexius sign-in was replaced or signed out in another tab.");
        rx.state = saved;
      }
      var next = await rxExchange(rx.state.code, true);
      if (authMode === "external") { session = next; rxSchedule(); }
      return next;
    });
    rx.pending = task;
    task.then(function () { if (rx.pending === task) rx.pending = null; }, function () { if (rx.pending === task) rx.pending = null; });
    return task;
  }
  async function rxToken() {
    if (authMode !== "external" || !rx.session) throw new Error("Rexius sign-in ended.");
    try {
      if (Date.now() >= rx.refreshAt) await rxRefresh();
      if (authMode !== "external" || !rx.session) throw new Error("Rexius sign-in ended.");
      return rx.session.access_token;
    } catch (e) { rxFailed(e); throw e; }
  }
  function rxLoginError(message) {
    $("loginError").textContent = message;
    $("loginBtn").disabled = false;
  }
  function rxFailed(error) {
    if (authMode === "native") {
      show("loginView"); rxLoginError(error && error.message || "Could not sign in."); return;
    }
    if (authMode !== "external" && authMode !== "pending") return;
    var active = authMode === "external";
    var message = error && error.message || "Rexius sign-in ended. Sign in again.";
    rxClear(); authMode = active ? "failed" : "native";
    session = null; profile = null; role = null; staff = seesSpend = adsWork = seesAiCost = false;
    show("loginView"); resetData();
    if (active) {
      // Reload to remove applicant data and cancel any in-flight work from the expired identity.
      // The one-shot notice also prevents a different cached native session from opening.
      try { sessionStorage.setItem(RX_NOTICE, message); location.reload(); return; } catch (_) {}
      $("loginBtn").disabled = true;
      $("loginError").textContent = message + " Reload this page to sign in again.";
    } else {
      booted = false; nativeRequiresLogin = true; $("loginBtn").disabled = true;
      // Do not let a native refresh event revive a different pre-existing account.
      Promise.resolve().then(function () { return passwordSb.auth.signOut({ scope: "local" }); })
        .catch(function () {}).finally(function () { booted = true; rxLoginError(message); });
    }
  }
  function rxSecurityNav() {
    var nav = document.querySelector('#nav a[data-page="security"]');
    if (nav) nav.hidden = authMode === "external";
  }


  var PAGE = 1000;              // PostgREST max rows per request (config.toml max_rows)
  var SHOW_STEP = 100;          // "Show more" step (the prototype used 250; 100 keeps the scroll short, 2026-10-30)
  var SIGNED_URL_SECONDS = 300; // resumes open through short-lived signed URLs
  var BUCKET = "recruiting-files";
  // Each stage stores which colour it shows (stages.color_key); the colours are --s-<key> in
  // styles.css. A key the stylesheet does not have, or none, shows the neutral --s-x.
  var STAGE_COLOR_KEYS = ["new", "rev", "sent", "int", "offer", "hired", "no", "x", "arch"];
  // What a paper application (origin = manual) stores in `answers`: the questions the paper form
  // shares with the online one, under the field map's own key names, so the drawer, the PDF, the
  // manager view and the summary read it like an online application. The list lives in
  // supabase/functions/_shared/manual-answers.mjs; npm run scan-read:test compares the two.
  // Each row: key in `answers`, the Add application form's box, what a scan read calls it, and
  // the question as "All answers" shows it.
  var MANUAL_BOXES = [
    ["worked_before", "mWorkedBefore", "worked for Rexius before", "Have you ever worked for Rexius or its affiliates before?"],
    ["worked_before_details", "mWorkedDetails", "earlier Rexius work", "If yes, dates of employment, location and job title"],
    ["applied_before", "mAppliedBefore", "applied before", "Have you ever applied for work with Rexius or its affiliates before?"],
    ["applied_before_details", "mAppliedDetails", "earlier application", "If yes, date, location and job applied for"],
    ["contact_method", "mContact", "preferred contact", "Preferred Contact Method"],
    ["over_18", "mOver18", "at least 18", "Are you at least 18 years of age?"],
    ["right_to_work", "mRightToWork", "right to work", "Can you, upon hiring, provide appropriate identification documenting and verifying your identity and your legal right to work in the USA?"],
    ["forklift", "mForklift", "forklift", "Do you have forklift experience?"],
    ["herbicide_licence", "mHerbicide", "herbicide licence", "Do you have a valid Herbicide Spray Applicators License, or a valid Apprentice Herbicide Spray Applicators License?"],
    ["certifications", "mCerts", "licences and certifications", "Currently valid motor vehicle or operator licenses and trade or craft certifications"],
    ["licence_class", "mLicence", "licence class", "Class or Type of License"],
    ["education", "mEducation", "education", "Highest level of education"],
    ["student", "mStudent", "student", "Student, or no job experience to enter"],
    ["relevant_skills", "mSkills", "skills", "Relevant skills or experiences"],
    ["contact_current_employer", "mContactEmployer", "contact current employer", "If presently employed, may we contact your current employer to verify employment?"],
    ["other_qualifications", "mOtherQual", "other qualifications", "Other special qualifications related to this job or this company"],
    ["can_fulfil_duties", "mDuties", "can do the duties", "Can you fulfill the job duties and responsibilities of the position(s) for which you are applying as they have been described to you through our written job description(s), with or without a reasonable accommodation?"],
    ["drug_free_workplace", "mDrugFree", "drug-free workplace", "If employed, do you agree to abide by the Rexius Drug-Free and Alcohol-Free workplace standards?"]
  ];
  // The five yes-or-no answers only HR and admins read, as on an online application, where they
  // are raw answers outside the field map. Kept out of the field map here too: they show under
  // "Full application" and the PDF's "Other answers", never in the manager view or a summary.
  var MANUAL_STAFF_KEYS = ["over_18", "right_to_work", "contact_current_employer", "can_fulfil_duties", "drug_free_workplace"];
  var MANUAL_EMPLOYERS = 3;
  // Each row: the part's name in a field map, the end of its box's id, its label in the form, the question as "All answers" shows it, its longest length.
  var MANUAL_EMPLOYER_PARTS = [
    ["name", "Name", "Employer", "Name of Employer", 200],
    ["location", "Location", "Town", "Location", 200],
    ["title", "Title", "Job title", "Your Job Title", 200],
    ["start", "Start", "Started (MM/YYYY)", "Start Date", 40],
    ["end", "End", "Ended (MM/YYYY)", "End Date", 40],
    ["reason", "Reason", "Reason for leaving", "Reason for leaving", 300],
    ["responsibilities", "Role", "Role and responsibilities", "Role and responsibilities", 1000]
  ];
  function employerKey(n, part) { return "employer_" + n + "_" + part; }
  function employerBox(n, suffix) { return "mEmp" + n + suffix; }
  // Every stored key in the paper form's order, the label "All answers" gives it, and the field map.
  var MANUAL_KEYS = [], MANUAL_ANSWER_LABELS = {}, MANUAL_FIELD_MAP = { employers: [] };
  (function () {
    function add(key, label) { MANUAL_KEYS.push(key); MANUAL_ANSWER_LABELS[key] = label; }
    MANUAL_BOXES.forEach(function (b) {
      if (b[0] === "other_qualifications") {
        for (var n = 1; n <= MANUAL_EMPLOYERS; n++) {
          var e = {};
          MANUAL_EMPLOYER_PARTS.forEach(function (p) { e[p[0]] = employerKey(n, p[0]); add(e[p[0]], "Employer " + n + ": " + p[3]); });
          MANUAL_FIELD_MAP.employers.push(e);
        }
      }
      add(b[0], b[3]); if (MANUAL_STAFF_KEYS.indexOf(b[0]) < 0) MANUAL_FIELD_MAP[b[0]] = b[0];
    });
    add("manual_notes", "Anything else on the paper form");
  })();
  var SKIP_TYPES = { control_text: 1, control_head: 1, control_button: 1, control_divider: 1, control_pagebreak: 1, control_collapse: 1, control_signature: 1 };

  // ---------- State ----------
  var session = null, profile = null, role = null, staff = false;
  // Role flags (2026-12-04). staff: admin or hr. seesSpend: admin or advertiser (ad spend, cost
  // reports). adsWork: admin, hr or advertiser (postings, the Reports page). seesAiCost: admin.
  var seesSpend = false, adsWork = false, seesAiCost = false;
  var ROLE_NAMES = { admin: "Admin", hr: "HR", advertiser: "Advertiser", manager: "Manager" };
  var stages = [], stageById = {};
  var reasons = [], reasonById = {};   // outcome reasons (admin and HR; migration 20261203000100)
  var archiveId = null;       // id of the stage with is_archive set; its applications are hidden from the list until asked for
  var forms = [], formById = {}, formByLabel = {};
  var positions = [], positionById = {};
  var profileNames = {};      // user_id -> name, for history and feedback
  var pages = {};             // page name -> { show(param), hide() }, registered by the page scripts
  var currentPage = null;
  var drawerKind = null;      // "app" (applicant) or "custom" (a page's own drawer)
  var apps = [], appById = {};
  var filters = emptyFilters();
  var sort = { key: "date", dir: "desc" };
  var selectedId = null;
  var shown = SHOW_STEP;
  var picked = Object.create(null);  // application ids ticked for a bulk stage change (staff)
  var lastLoaded = null;
  var loading = false;
  // Typing kept across drawer redraws (2026-12-04): another save for the same application (a
  // follow-up set by "Called, no answer", a reason, an interview) redraws the drawer. An open
  // contact form and a note being corrected are put back as they were, focus included when the
  // cursor was in them. Kept in this tab only, until saved or cancelled.
  var contactDrafts = {};   // application id -> { kind, dir, when, prefilled, summary }
  var noteEdits = {};       // note id -> text of a note being corrected
  // After the redrawn drawer is on the page: only when focus fell to the page (the box the cursor
  // was in was removed), never taking it from somewhere the user has since clicked.
  function refocus(box) {
    setTimeout(function () {
      if (!box.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
      box.focus(); try { box.setSelectionRange(box.value.length, box.value.length); } catch (e) {}
    }, 0);
  }
  var noteDrafts = {};   // application id -> text typed in the note box and not added yet
  var writeChain = {};

  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function emptyFilters() { return { q: "", forms: {}, locs: {}, pos: {}, src: {}, sent: {}, tags: {}, reason: {}, stages: {}, from: "", to: "", resumeOnly: false, dupOnly: false, leadOnly: false, waitOnly: false, followOnly: false, noAnswerOnly: false, interviewOnly: false, showArchived: false }; }

  // ---------- Text helpers ----------
  function toText(v) {
    if (v == null) return "";
    if (Array.isArray(v)) return v.map(toText).filter(Boolean).join(", ");
    if (typeof v === "object") {
      if (v.full) return v.full;
      if (v.first !== undefined || v.last !== undefined) return [v.first, v.middle, v.last].map(function (s) { return (s || "").trim(); }).filter(Boolean).join(" ");
      if (v.datetime) return String(v.datetime).slice(0, 10);
      if (v.year !== undefined && v.month !== undefined) return [v.year, pad(v.month), pad(v.day)].join("-");
      if (v.addr_line1 !== undefined) return [v.addr_line1, v.addr_line2, v.city, v.state, v.postal].map(function (s) { return (s || "").trim(); }).filter(Boolean).join(", ");
      return Object.keys(v).map(function (k) { return typeof v[k] === "string" ? v[k] : ""; }).filter(Boolean).join(" ");
    }
    return String(v);
  }
  function pad(n) { return String(n || "").padStart(2, "0"); }
  function firstLang(s) { s = (s || "").trim(); var i = s.indexOf("/"); if (i > 0) s = s.slice(0, i).trim(); return s; }
  function digits(s) { return (s || "").replace(/\D+/g, ""); }
  // Same rules as normalizeEmail / normalizePhone in scripts/backfill/lib/clean.mjs, so a manual
  // entry lands in the same duplicate group as the applicant's Jotform submissions.
  function normalizeEmail(v) { if (typeof v !== "string") return null; v = v.trim().toLowerCase(); return v.indexOf("@") >= 0 ? v : null; }
  function normalizePhone(v) { var d = digits(String(v || "")); return d.length >= 10 ? d.slice(-10) : null; }
  // Same as storageSafeName in clean.mjs: an ASCII object key Storage accepts.
  function storageSafeName(name, index) {
    var cleaned = String(name || "").normalize("NFKD").replace(/[^\x20-\x7E]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_").replace(/^[_.]+/, "").slice(0, 120);
    var base = cleaned || "file";
    return index > 0 ? index + "_" + base : base;
  }
  function ymd(d) { if (!d) return ""; return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  // The Oregon calendar date of an instant, whatever zone this device is set to. Applied-on dates,
  // the date filter and the opening an application counts towards are Oregon business dates (the
  // database works them out in America/Los_Angeles), so a laptop on Eastern time must agree.
  var OREGON_DAY = (function () { try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }); } catch (e) { return null; } })();
  function oregonYmd(d) {
    if (!d) return "";
    if (!OREGON_DAY) return ymd(d);
    var p = {}; OREGON_DAY.formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
    return p.year + "-" + p.month + "-" + p.day;
  }
  // A link the tracker will put in an href: web addresses only (plus mailto: and tel: where asked
  // for). Anything else, a javascript: address above all, comes back empty and is shown as text.
  function safeHref(url, alsoContact) {
    var u = String(url || "").trim();
    if (alsoContact && /^(mailto|tel):/i.test(u)) return u;
    try { var x = new URL(u); return x.protocol === "https:" || x.protocol === "http:" ? x.href : ""; } catch (e) { return ""; }
  }
  // Rows that open a drawer on click also open from the keyboard: Tab to the row, Enter or Space.
  function rowOpens(tr, open, label) {
    tr.tabIndex = 0; if (label) tr.setAttribute("aria-label", label);
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", function (e) {
      if (e.target !== tr || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault(); open();
    });
  }
  function fmtDate(d) { if (!d) return "—"; return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" }); }
  function fmtDateTime(d) { if (!d) return "—"; return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }); }
  function fmtDay(s) { if (!s) return ""; var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); if (!m) return s; return fmtDate(new Date(+m[1], +m[2] - 1, +m[3])); }
  function relTime(d) { var s = Math.round((Date.now() - d.getTime()) / 1000); if (s < 60) return "just now"; if (s < 3600) return Math.round(s / 60) + " min ago"; if (s < 86400) return Math.round(s / 3600) + " h ago"; return fmtDate(d); }
  function fileName(p) { try { var s = decodeURIComponent(String(p).split("?")[0]); return s.slice(s.lastIndexOf("/") + 1) || "file"; } catch (e) { return "file"; } }
  function errText(e) { if (!e) return "unknown error"; return e.message || e.error_description || e.details || String(e); }
  function one(x) { return Array.isArray(x) ? x[0] || null : x || null; }

  function shortFormLabel(f) {
    if (!f) return "";
    if (f.default_location === "CAS" || /CAS/.test(f.label)) return "CAS";
    if (f.language === "es") return "Spanish";
    return "English";
  }
  function stageColor(stageId) { var s = stageById[stageId]; if (!s) return "var(--s-x)"; return "var(--s-" + (STAGE_COLOR_KEYS.indexOf(s.color_key) >= 0 ? s.color_key : "x") + ")"; }
  function stageName(stageId) { var s = stageById[stageId]; return s ? s.name : "Unknown stage"; }
  function stageIndex(stageId) { var s = stageById[stageId]; return s ? s.index : 999; }

  // ---------- Notices ----------
  function notice(text, btnLabel, onClick) {
    $("noticeText").textContent = text;
    var b = $("noticeBtn");
    if (btnLabel) { b.textContent = btnLabel; b.hidden = false; b.onclick = onClick; } else { b.hidden = true; b.onclick = null; }
    $("notice").hidden = false;
  }
  function clearNotice() { $("notice").hidden = true; }
  function setSaving(t) { var e = $("savingNote"); if (e) e.textContent = t; }

  // ---------- Views ----------
  function show(view) {
    ["loginView", "acceptView", "setPasswordView", "mfaEnrollView", "mfaChallengeView", "noAccessView", "appView"].forEach(function (id) { $(id).hidden = id !== view; });
    if (view !== "appView") { hideDrawer(); currentPage = null; }
  }

  // ---------- Pages and routing ----------
  // #/<page>[/<param>]. Unknown pages and pages the role may not use fall back to applications.
  function parseHash() {
    var h = location.hash.replace(/^#\/?/, "");
    var i = h.indexOf("/");
    return { name: (i < 0 ? h : h.slice(0, i)) || "applications", param: i < 0 ? "" : decodeURIComponent(h.slice(i + 1)) };
  }
  function route() {
    // A sign-in link pasted into a tab that already shows the tracker only changes the hash:
    // reload so the boot code above picks it up.
    if (/^#invite=/.test(location.hash)) { location.reload(); return; }
    if ($("appView").hidden) return;
    var r = parseHash();
    if (!pages[r.name] || (r.name === "security" && authMode === "external") || (r.name === "reports" && !adsWork) || (r.name === "users" && role !== "admin")) { if (location.hash && location.hash !== "#/applications") { location.hash = "#/applications"; return; } r = { name: "applications", param: "" }; }
    if (currentPage && currentPage !== r.name) { hideDrawer(); if (pages[currentPage].hide) pages[currentPage].hide(); }
    var changed = currentPage !== r.name;
    currentPage = r.name;
    document.body.dataset.page = r.name;
    document.querySelectorAll(".page").forEach(function (p) { p.hidden = p.id !== "page-" + r.name; });
    document.querySelectorAll("#nav a").forEach(function (a) { a.classList.toggle("on", a.dataset.page === r.name); a.setAttribute("aria-current", a.dataset.page === r.name ? "page" : "false"); });
    pages[r.name].show(r.param, changed);
  }
  // Routes at once; the hashchange event that follows re-runs route() as a no-op.
  function go(hash) { if (location.hash !== hash) location.hash = hash; route(); }
  function registerPage(name, handlers) { pages[name] = handlers; }
  function setHeader(title, meta) { $("pageTitle").textContent = title; if (meta != null) $("meta").textContent = meta; }

  // ---------- Auth ----------
  async function signIn(email, password) {
    if (authMode !== "native") return;
    rxClear();
    $("loginError").textContent = ""; $("loginNote").textContent = "";
    $("loginBtn").disabled = true;
    var res = await sb.auth.signInWithPassword({ email: email, password: password });
    $("loginBtn").disabled = false;
    if (res.error) { $("loginError").textContent = res.error.message === "Invalid login credentials" ? "Wrong email or password." : res.error.message; return; }
    $("loginPassword").value = "";
    if (nativeRequiresLogin) {
      nativeRequiresLogin = false;
      await onSession(res.data.session);
    }
  }
  // Sign out everywhere; if the server cannot be reached, at least forget the session on this
  // device (a failed sign-out used to leave it in the browser while the sign-in screen showed).
  // Then reload, so nothing about any applicant is left in the page or its memory.
  async function signOut() {
    var wasExternal = authMode === "external";
    rxClear();
    if (wasExternal) {
      authMode = "failed";
      session = null; profile = null; role = null; staff = seesSpend = adsWork = seesAiCost = false;
      show("loginView"); resetData();
      // Local logout: no native session or Rexius refresh code is sent to GoTrue.
      try { sessionStorage.setItem(RX_NOTICE, "Signed out of Rexius Recruiter."); } catch (_) {}
      try { await passwordSb.auth.signOut({ scope: "local" }); } catch (_) {}
      location.hash = ""; location.reload(); return;
    }
    var r = null;
    try { r = await sb.auth.signOut(); } catch (e) { r = { error: e }; }
    if (r && r.error) { try { await sb.auth.signOut({ scope: "local" }); } catch (e) { /* cleared below */ } }
    try {
      Object.keys(localStorage).forEach(function (k) { if (/^sb-.*-auth-token/.test(k)) localStorage.removeItem(k); });
    } catch (e) { /* storage unavailable */ }
    resetData();
    location.hash = "";
    location.reload();
  }
  // "Forgot your password?": Supabase emails a link back to this page with type=recovery.
  async function forgotPassword() {
    var email = $("loginEmail").value.trim();
    $("loginError").textContent = ""; $("loginNote").textContent = "";
    if (!email) { $("loginError").textContent = "Enter your email first, then click the link."; return; }
    $("forgotBtn").disabled = true;
    var res = await sb.auth.resetPasswordForEmail(email, { redirectTo: pageUrl() });
    $("forgotBtn").disabled = false;
    if (res.error) { $("loginError").textContent = res.error.message; return; }
    $("loginNote").textContent = "If " + email + " has an account, a password-reset link is on its way. The link opens this page.";
  }
  // The page's own address without hash or query: what invite and reset links must come back to
  // (it has to be on the redirect allow list in Supabase Auth; README step 6).
  function pageUrl() { return location.origin + location.pathname; }
  // Copied invite link: sign out whoever was signed in on this browser, redeem the token, then
  // continue exactly as an emailed invite does (choose a password, set up an authenticator).
  async function acceptInvite() {
    $("acceptError").textContent = "";
    $("acceptBtn").disabled = true;
    await sb.auth.signOut({ scope: "local" });
    var res = await sb.auth.verifyOtp({ token_hash: INVITE_TOKEN, type: "invite" });
    $("acceptBtn").disabled = false;
    if (res.error || !res.data || !res.data.session) {
      $("acceptError").textContent = "This link did not work" + (res.error ? " (" + res.error.message + ")" : "") + ". It works once and expires after a while; ask an admin for a new one. If you already set up your account, sign in instead.";
      return;
    }
    INVITE_TOKEN = ""; AUTH_LINK.type = "invite"; booted = true;
    onSession(res.data.session);
  }
  function skipInvite() { INVITE_TOKEN = ""; booted = true; sb.auth.getSession().then(function (r) { onSession(r.data ? r.data.session : null); }); }
  // After an invite or reset link: save the chosen password, then continue as a normal sign-in.
  // tempPasswordMode: the password being replaced is a temporary one an admin handed over.
  var tempPasswordMode = false;
  async function savePassword() {
    var p1 = $("setPassword1").value, p2 = $("setPassword2").value;
    $("setPasswordError").textContent = "";
    if (p1.length < 10) { $("setPasswordError").textContent = "Use at least 10 characters."; return; }
    if (p1 !== p2) { $("setPasswordError").textContent = "The two passwords differ."; return; }
    $("setPasswordBtn").disabled = true;
    if (tempPasswordMode) {
      // Replacing a temporary password goes through the Users function, which sets the new one
      // and clears the mark on the profile; then sign in afresh with it.
      var email = session && session.user.email;
      var fr = await sb.functions.invoke("recruiting-users", { body: { action: "change_password", password: p1 } });
      var msg = "";
      if (fr.error) { msg = errText(fr.error); if (fr.error.context && typeof fr.error.context.json === "function") { try { var j = await fr.error.context.json(); if (j && j.error) msg = j.error; } catch (e) {} } }
      if (msg) { $("setPasswordBtn").disabled = false; $("setPasswordError").textContent = msg; return; }
      var again = await sb.auth.signInWithPassword({ email: email, password: p1 });
      $("setPasswordBtn").disabled = false;
      $("setPassword1").value = ""; $("setPassword2").value = "";
      tempPasswordMode = false;
      if (again.error) { await sb.auth.signOut({ scope: "local" }); show("loginView"); $("loginNote").textContent = "Password saved. Sign in with your new password."; return; }
      onSession(again.data.session);
      return;
    }
    var res = await sb.auth.updateUser({ password: p1 });
    $("setPasswordBtn").disabled = false;
    if (res.error) { $("setPasswordError").textContent = res.error.message; return; }
    $("setPassword1").value = ""; $("setPassword2").value = "";
    AUTH_LINK.type = "";
    onSession(session);
  }
  // ---------- MFA (TOTP) ----------
  // supabase-js 2.118: mfa.enroll returns {id, totp: {qr_code (SVG data URI), secret, uri}};
  // challengeAndVerify does the challenge + verify round trip and stores the aal2 session.
  var enrolFactorId = null;
  async function showEnroll() {
    $("mfaEnrollError").textContent = ""; $("mfaEnrollCode").value = "";
    $("mfaQr").hidden = true; $("mfaQr").removeAttribute("src"); $("mfaSecret").textContent = "…";
    show("mfaEnrollView");
    var have = await sb.auth.mfa.listFactors();
    if (have.data) for (var i = 0; i < (have.data.totp || []).length; i++) if (have.data.totp[i].status === "unverified") await sb.auth.mfa.unenroll({ factorId: have.data.totp[i].id });
    var res = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Rexius Recruiter" });
    if (res.error) { $("mfaEnrollError").textContent = "Could not start two-factor setup: " + res.error.message; return; }
    enrolFactorId = res.data.id;
    $("mfaQr").src = res.data.totp.qr_code; $("mfaQr").hidden = false;
    $("mfaSecret").textContent = res.data.totp.secret;
    $("mfaEnrollCode").focus();
  }
  async function finishEnroll() {
    var code = $("mfaEnrollCode").value.replace(/\s+/g, "");
    $("mfaEnrollError").textContent = "";
    if (!enrolFactorId) { $("mfaEnrollError").textContent = "Setup has not started; sign out and in again."; return; }
    if (!/^\d{6}$/.test(code)) { $("mfaEnrollError").textContent = "Enter the six digits shown in the app."; return; }
    $("mfaEnrollBtn").disabled = true;
    var res = await sb.auth.mfa.challengeAndVerify({ factorId: enrolFactorId, code: code });
    $("mfaEnrollBtn").disabled = false;
    if (res.error) { $("mfaEnrollError").textContent = /invalid|expired/i.test(res.error.message) ? "That code did not match. Wait for the app to show a new one and try again." : res.error.message; return; }
    enrolFactorId = null;
    await continueAfterMfa();
  }
  // More than one verified authenticator (Security page): the user says which device the code
  // is from, because each device has its own secret and a code only verifies against its own.
  var challengeFactors = [];
  async function showChallenge(s) {
    $("mfaChallengeError").textContent = ""; $("mfaChallengeCode").value = "";
    $("mfaChallengeEmail").textContent = s.user.email || s.user.id;
    var sel = $("mfaChallengeFactor"); sel.innerHTML = ""; $("mfaChallengeFactorWrap").hidden = true; challengeFactors = [];
    show("mfaChallengeView");
    var factors = await sb.auth.mfa.listFactors();
    if (factors.data) challengeFactors = (factors.data.totp || []).filter(function (x) { return x.status === "verified"; });
    if (challengeFactors.length > 1) {
      challengeFactors.forEach(function (f) { var o = el("option", null, f.friendly_name || "Authenticator"); o.value = f.id; sel.appendChild(o); });
      var last = null; try { last = localStorage.getItem("rr.mfaFactor"); } catch (e) {}
      if (last && challengeFactors.some(function (f) { return f.id === last; })) sel.value = last;
      $("mfaChallengeFactorWrap").hidden = false;
    }
    $("mfaChallengeCode").focus();
  }
  async function answerChallenge() {
    var code = $("mfaChallengeCode").value.replace(/\s+/g, "");
    $("mfaChallengeError").textContent = "";
    if (!/^\d{6}$/.test(code)) { $("mfaChallengeError").textContent = "Enter the six digits shown in the app."; return; }
    $("mfaChallengeBtn").disabled = true;
    var f = null;
    if (!challengeFactors.length) {
      var factors = await sb.auth.mfa.listFactors();
      challengeFactors = factors.data ? (factors.data.totp || []).filter(function (x) { return x.status === "verified"; }) : [];
      if (factors.error || !challengeFactors.length) { $("mfaChallengeBtn").disabled = false; $("mfaChallengeError").textContent = "No authenticator is set up for this account: " + (factors.error ? factors.error.message : "ask an admin to reset it."); return; }
    }
    var chosen = $("mfaChallengeFactor").value;
    f = challengeFactors.filter(function (x) { return x.id === chosen; })[0] || challengeFactors[0];
    var res = await sb.auth.mfa.challengeAndVerify({ factorId: f.id, code: code });
    $("mfaChallengeBtn").disabled = false;
    if (res.error) { $("mfaChallengeError").textContent = /invalid|expired/i.test(res.error.message) ? "That code did not match" + (challengeFactors.length > 1 ? " the device picked above" : "") + ". Wait for the app to show a new one and try again." : res.error.message; return; }
    try { localStorage.setItem("rr.mfaFactor", f.id); } catch (e) {}
    await continueAfterMfa();
  }
  // The verified session (aal2) is now stored; re-read it and carry on to the profile.
  async function continueAfterMfa() {
    var res = await sb.auth.getSession();
    onSession(res.data ? res.data.session : null);
  }
  function resetData() {
    apps = []; appById = {}; selectedId = null; filters = emptyFilters(); shown = SHOW_STEP; lastLoaded = null; picked = Object.create(null);
    filtersRestored = false; keptNote = false; keptSig = ""; sort = { key: "date", dir: "desc" }; $("sort").value = "date:desc";
    noteDrafts = {}; noteEdits = {}; contactDrafts = {};   // typing is never carried over to another sign-in
    fresh.base = fresh.statusBase = fresh.enteredBase = null; fresh.newCount = fresh.changedCount = 0; showFresh();
    $("rows").innerHTML = ""; $("pipeline").innerHTML = ""; if ($("stagePick")) $("stagePick").hidden = true; $("meta").textContent = "Loading…"; $("showArchived").checked = false; $("leadOnly").checked = false;
    // The next sign-in may be a different role: every page drops what it cached.
    Object.keys(pages).forEach(function (n) { if (pages[n].reset) pages[n].reset(); });
  }

  // Sign-in can report the session twice (the stored one at boot, then SIGNED_IN); run the
  // gate once at a time so enrolment is not started twice.
  var gateRunning = false, gateAgain = null;
  async function onSession(s) {
    if (gateRunning) { gateAgain = s; return; }
    gateRunning = true;
    try { await gate(s); } finally {
      gateRunning = false;
      if (gateAgain !== null) { var n = gateAgain; gateAgain = null; if (!n || !session || n.user.id !== session.user.id) onSession(n); else session = n; }
    }
  }
  async function gate(s) {
    session = s;
    if (!s) {
      profile = null; role = null; staff = false; seesSpend = false; adsWork = false; seesAiCost = false; show("loginView");
      if (AUTH_LINK.error) { $("loginError").textContent = "That link did not work: " + AUTH_LINK.error + ". Ask an admin for a new invite, or use the password link below."; AUTH_LINK.error = ""; }
      return;
    }
    // The person's own profile row is readable before the second factor (migration
    // 20261102000100), and it says how they sign in (migration 20261119000100): whether an
    // authenticator is required, and whether they still hold a temporary password from an admin.
    var res = authMode === "external" ? { data: rx.own, error: null } : await sb.from("profiles").select("user_id, role, name, location, mfa_required, must_change_password, temp_password_expires_at").eq("user_id", s.user.id).maybeSingle();
    // Page published before the migration was applied: carry on as before it (two-factor for all).
    if (res.error && res.error.code === "42703") res = await sb.from("profiles").select("user_id, role, name, location").eq("user_id", s.user.id).maybeSingle();
    if (res.error) { show("loginView"); $("loginError").textContent = "Could not read your profile: " + errText(res.error); return; }
    var own = res.data, needMfa = !own || own.mfa_required !== false;
    if (authMode !== "external") {
    var viaLink = AUTH_LINK.type === "invite" || AUTH_LINK.type === "recovery";
    // Order: password -> code, when an authenticator is required (or to change a password by
    // link, which needs aal2 once a factor exists) -> new password after a link or a temporary
    // password -> enrolment -> the tracker. The database returns nothing until current_role()
    // is satisfied, whatever this page shows.
    var aal = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal.error) { show("loginView"); $("loginError").textContent = "Could not check two-factor status: " + aal.error.message; return; }
    var hasFactor = aal.data.nextLevel === "aal2", verified = aal.data.currentLevel === "aal2";
    if (!verified && hasFactor && (needMfa || viaLink)) { await showChallenge(s); return; }
    if (viaLink) {
      tempPasswordMode = false;
      $("setPasswordEmail").textContent = s.user.email || s.user.id;
      show("setPasswordView");
      return;
    }
    if (!own) { $("noAccessEmail").textContent = s.user.email || s.user.id; show("noAccessView"); return; }
    if (own.must_change_password) {
      if (own.temp_password_expires_at && new Date(own.temp_password_expires_at).getTime() < Date.now()) {
        await sb.auth.signOut({ scope: "local" });
        session = null; show("loginView");
        $("loginError").textContent = "That temporary password has expired. Ask an admin for a new one.";
        return;
      }
      tempPasswordMode = true;
      $("setPasswordEmail").textContent = s.user.email || s.user.id;
      show("setPasswordView");
      return;
    }
    if (needMfa && !verified) { await showEnroll(); return; }
    } // native Supabase Auth gate; the external path was checked in rxExchange()
    rxSecurityNav();
    profile = res.data; role = profile.role; staff = role === "admin" || role === "hr";
    seesSpend = role === "admin" || role === "advertiser"; adsWork = staff || role === "advertiser"; seesAiCost = role === "admin";
    $("who").textContent = profile.name + " · " + (ROLE_NAMES[role] || role);
    document.body.dataset.role = role;
    // Safari ignores display:none on an <option>, so the staff-only sort is disabled as well.
    document.querySelectorAll("#sort option.staff-only").forEach(function (o) { o.disabled = o.hidden = !(role === "admin" || role === "hr"); });
    $("addBtn").hidden = !staff; $("summarizeBtn").hidden = !staff;
    show("appView");
    await loadRefs();
    route();
    await loadApps();
    if (staff) checkRetention().then(checkIntake);
  }
  // The six-month file purge runs from a daily job nobody watches. If applications are overdue
  // for it, say so once per sign-in rather than let files sit past their date unnoticed.
  async function checkRetention() {
    var r = await sb.rpc("retention_backlog");
    if (r.error || !(r.data > 0) || !$("notice").hidden) return;
    notice(r.data + (r.data === 1 ? " application is" : " applications are") + " past the six-month file purge and still " + (r.data === 1 ? "has" : "have") + " files stored. The daily purge job is not getting through; tell an admin (README, \"What the review hardening created\").");
  }

  // The hourly Jotform check (Edge Function recruiting-jotform-check) catches what the webhook
  // misses. Nobody watches its runs, so once per sign-in say so when it has stopped working, when
  // its last run could not import a submission or copy a file, or (admins only) when it had to
  // import applications the webhook never delivered.
  var CHECK_STALE_HOURS = 6;
  async function checkIntake() {
    var r = await sb.from("jotform_check_runs").select("id, ran_at, finished_at, ok, imported, problems").order("ran_at", { ascending: false }).limit(30);
    if (r.error || !r.data || !r.data.length || !$("notice").hidden) return;
    var runs = r.data, readme = " (README, \"What the Jotform check created\").";
    var lastOk = runs.find(function (x) { return x.ok && x.finished_at; });
    var staleBefore = Date.now() - CHECK_STALE_HOURS * 3600000;
    if (!lastOk || new Date(lastOk.ran_at).getTime() < staleBefore) {
      notice("The hourly Jotform check has not had a successful run " + (lastOk ? "since " + fmtDateTime(new Date(lastOk.ran_at)) : "yet") + ", so an application the webhook misses would not be caught. Tell an admin" + readme);
      return;
    }
    var latest = runs.find(function (x) { return x.finished_at; });
    var probs = ((latest && latest.problems) || []).filter(function (p) { return p.kind === "file" || p.kind === "import"; });
    if (probs.length) {
      var files = probs.filter(function (p) { return p.kind === "file"; }), subs = probs.length - files.length;
      var who = [];
      files.forEach(function (p) { var a = appById[p.application_id]; var n = a ? a.name : "an application"; if (who.indexOf(n) < 0) who.push(n); });
      var parts = [];
      if (files.length) parts.push(files.length + (files.length === 1 ? " file" : " files") + " could not be copied from Jotform (" + who.slice(0, 3).join(", ") + (who.length > 3 ? " and others" : "") + ")");
      if (subs) parts.push(subs + (subs === 1 ? " submission" : " submissions") + " could not be imported");
      var first = files.length && appById[files[0].application_id];
      notice(parts.join(" and ") + ". The check tries again every hour; until then the original is in Jotform" + readme, first ? "Open" : null, first ? function () { openApplicant(first.id); } : null);
      return;
    }
    if (role !== "admin") return;
    var dayAgo = Date.now() - 86400000, missed = 0;
    runs.forEach(function (x) { if (new Date(x.ran_at).getTime() >= dayAgo) missed += (x.imported || []).length; });
    if (missed) notice("In the last day the hourly Jotform check imported " + missed + (missed === 1 ? " application" : " applications") + " the webhook never delivered. They are in the list. If this keeps happening, check the webhook settings in Jotform" + readme);
  }

  // ---------- Reference data ----------
  async function loadRefs() {
    var r = await Promise.all([
      sb.from("stages").select("id, name, sort_order, is_terminal, is_hired, is_archive, color_key").order("sort_order"),
      sb.from("forms").select("id, jotform_form_id, label, language, default_location, questions, field_map, is_active, updated_at"),
      sb.from("positions").select(POSITION_COLUMNS).order("location").order("title"),
      // Names and roles only; the profiles table itself (sign-in settings) is for admins.
      sb.from("profile_names").select("user_id, name, role"),
      sb.from("outcome_reasons").select("id, side, label, sort_order, is_active").order("side", { ascending: false }).order("sort_order")
    ]);
    var failed = r.filter(function (x) { return x.error; });
    if (failed.length) notice("Could not load reference data: " + errText(failed[0].error));
    stages = r[0].data || []; stageById = {};
    archiveId = null;
    stages.forEach(function (s, i) { s.index = i; stageById[s.id] = s; if (s.is_archive) archiveId = s.id; });
    forms = r[1].data || []; formById = {}; formByLabel = {};
    forms.forEach(function (f) { f.short = shortFormLabel(f); formById[f.id] = f; formByLabel[f.label] = f; });
    setPositions(r[2].data || []);
    profileNames = {}; (r[3].data || []).forEach(function (p) { profileNames[p.user_id] = p.name; });
    reasons = r[4].data || []; reasonById = {}; reasons.forEach(function (x) { reasonById[x.id] = x; });
  }

  // A position is the role, kept for good; each period it was open is a position_openings row,
  // embedded here newest first. lastOpening is the current one while the position is open.
  var POSITION_COLUMNS = "id, title, location, department, hiring_manager, pay_min, pay_max, pay_unit, status, jotform_option_label, description_doc_id, market_tracking, market_interval_days, market_max_searches, national_max_searches, benefits, benefits_note, created_at, updated_at, " +
    "openings:position_openings(id, opened_at, closed_at, note, opened_by, closed_by)";
  function setPositions(rows) {
    positions = rows; positionById = {};
    positions.forEach(function (p) {
      p.openings = (p.openings || []).sort(function (a, b) { return b.opened_at.localeCompare(a.opened_at); });
      p.lastOpening = p.openings[0] || null;
      positionById[p.id] = p;
    });
  }

  // ---------- Applications ----------
  // Notes are a log since 2026-12-04 (migration 20261201000100): one row per note, author and time
  // stamped by the database; the writer may correct or delete their own for 24 hours.
  var NOTE_COLUMNS = "id, body, created_by, author_name, created_at, edited_at, carried_over";
  var NOTE_EDIT_MS = 24 * 3600 * 1000;
  function noteFrom(n) { return { id: n.id, body: n.body, createdBy: n.created_by, authorName: n.author_name || "", at: new Date(n.created_at), editedAt: n.edited_at ? new Date(n.edited_at) : null, carriedOver: !!n.carried_over }; }
  function sortNotes(list) { return list.sort(function (x, y) { return y.at - x.at || y.id - x.id; }); }
  function notesText(a) {
    // Oldest first for reading top to bottom in a spreadsheet cell.
    return (a.noteLog || []).slice().reverse().map(function (n) { return ymd(n.at) + " " + noteAuthor(n) + ": " + n.body; }).join("\n");
  }
  function noteAuthor(n) { return n.carriedOver ? "Earlier notes" : (n.authorName || profileNames[n.createdBy] || "a removed user"); }
  var LEAD_COLUMNS = "is_lead, lead_reason, lead_revisit_on, lead_keep_until, lead_flagged_by, lead_flagged_at";
  // Follow-up (migration 20261202000100): a date and what to do, admin and HR only. The database
  // stamps who set it and when, and refuses a new date in the past or over a year ahead.
  var FOLLOW_COLUMNS = "follow_up_on, follow_up_note, follow_up_set_by, follow_up_set_at";
  // Interview (migration 20261205000100): a date and time and where, admin and HR only. The
  // database stamps who set it and when, and refuses a new time over 30 days ago or a year ahead.
  var INTERVIEW_COLUMNS = "interview_at, interview_where, interview_set_by, interview_set_at";
  function interviewFrom(st) {
    if (!st || !st.interview_at) return null;
    return { at: new Date(st.interview_at), where: st.interview_where || "", setBy: st.interview_set_by || null, setAt: st.interview_set_at ? new Date(st.interview_set_at) : null };
  }
  // Outcome reason (migration 20261203000100): why an application ended without a hire, only
  // while it is in an outcome stage (terminal, not hired, not Archived). The database clears it
  // when the application moves elsewhere and stamps who picked it.
  var REASON_COLUMNS = "outcome_reason_id, outcome_reason_set_by, outcome_reason_set_at";
  var SIDE_LABEL = { rexius: "Our decision", applicant: "Applicant's decision" };
  function isOutcomeStage(stageId) { var st = stageById[stageId]; return !!(st && st.is_terminal && !st.is_hired && !st.is_archive); }

  function followFrom(st) {
    if (!st || !st.follow_up_on) return null;
    return { on: st.follow_up_on, note: st.follow_up_note || "", setBy: st.follow_up_set_by || null, setAt: st.follow_up_set_at ? new Date(st.follow_up_set_at) : null };
  }
  var STAFF_COLUMNS = "id, jotform_submission_id, form_id, submitted_at, imported_at, name, email, email_norm, phone, phone_norm, contact_purged_at, files_purged_at, city, state, location, position_text, position_id, source, source_detail, referred_by, available_start, has_resume, language, jotform_url, origin, entered_by, entered_at, " +
    "application_status(stage_id, assigned_to, tags, stage_since, updated_at, " + LEAD_COLUMNS + ", " + FOLLOW_COLUMNS + ", " + INTERVIEW_COLUMNS + ", " + REASON_COLUMNS + "), application_files(id, storage_path, original_name, kind), status_history(to_stage_id), " +
    "application_notes(" + NOTE_COLUMNS + "), contacts(at, template_key)";

  // Good lead (migration 20261113000100): a flag beside the stage, with a reason, an optional
  // revisit date and the day the flag stops holding the contact details and files.
  function leadFrom(st) {
    if (!st || !st.is_lead) return null;
    return { reason: st.lead_reason || "", revisitOn: st.lead_revisit_on || "", keepUntil: st.lead_keep_until || "", flaggedBy: st.lead_flagged_by || null, flaggedAt: st.lead_flagged_at ? new Date(st.lead_flagged_at) : null };
  }

  async function fetchAll(table, columns) {
    var out = [], from = 0;
    for (;;) {
      var res = await sb.from(table).select(columns).order("submitted_at", { ascending: false }).order("id").range(from, from + PAGE - 1);
      if (res.error) throw res.error;
      out = out.concat(res.data || []);
      if (currentPage === "applications") $("meta").textContent = "Loading applications… " + out.length.toLocaleString() + " so far";
      if (!res.data || res.data.length < PAGE) break;
      from += PAGE;
    }
    return out;
  }

  function normalizeStaff(row) {
    var st = one(row.application_status) || {};
    var f = formById[row.form_id];
    var when = new Date(row.submitted_at);
    var files = (row.application_files || []).slice().sort(function (a, b) { return (a.kind || "").localeCompare(b.kind || ""); });
    var pos = positionById[row.position_id];
    // Furthest pipeline stage ever reached (Not selected / Withdrawn are not progress): drives funnels.
    var furthest = 0;
    (row.status_history || []).forEach(function (h) { var s = stageById[h.to_stage_id]; if (s && (!s.is_terminal || s.is_hired) && s.sort_order > furthest) furthest = s.sort_order; });
    var manual = row.origin === "manual";
    return finish({
      id: row.id, when: when, dateKey: oregonYmd(when), name: row.name || "(no name)", email: row.email || "", phone: row.phone || "", contactPurged: !!row.contact_purged_at, filesPurged: !!row.files_purged_at,
      emailNorm: row.email_norm || "", phoneNorm: row.phone_norm || "", city: row.city, state: row.state,
      location: row.location || "", positionText: row.position_text || "", positionId: row.position_id, positionTitle: pos ? pos.title : "",
      source: row.source || "", sourceDetail: row.source_detail || "", referredBy: row.referred_by || "", availableStart: row.available_start || "",
      hasResume: !!row.has_resume || files.length > 0, language: row.language, formId: row.form_id, form: manual ? "Manual" : (f ? f.short : ""), formLabel: manual ? "Manual entry" : (f ? f.label : ""),
      origin: row.origin || "jotform", enteredBy: row.entered_by || null, enteredAt: row.entered_at ? new Date(row.entered_at) : null,
      jotformUrl: row.jotform_url || "", submissionId: row.jotform_submission_id,
      stageId: st.stage_id, assignedTo: st.assigned_to || "", noteLog: sortNotes((row.application_notes || []).map(noteFrom)), statusAt: st.updated_at || null, tags: st.tags || [], stageSince: st.stage_since ? new Date(st.stage_since) : null,
      lead: leadFrom(st), followUp: followFrom(st), interview: interviewFrom(st), noAnswer: noAnswerFrom(row.contacts),
      outcomeReasonId: st.outcome_reason_id != null ? st.outcome_reason_id : null, outcomeReasonBy: st.outcome_reason_set_by || null, outcomeReasonAt: st.outcome_reason_set_at ? new Date(st.outcome_reason_set_at) : null,
      furthestSort: furthest,
      files: files
    });
  }
  function normalizeManager(row) {
    var f = formByLabel[row.form_label];
    var when = new Date(row.submitted_at);
    var files = (row.files || []).slice();
    var manual = row.origin === "manual";
    return finish({
      id: row.id, when: when, dateKey: oregonYmd(when), name: row.name || "(no name)", email: row.email || "", phone: row.phone || "", contactPurged: !!row.contact_purged_at, filesPurged: !!row.files_purged_at,
      emailNorm: normalizeEmail(row.email) || "", phoneNorm: normalizePhone(row.phone) || "", city: row.city, state: row.state,
      location: row.location || "", positionText: row.position_text || "", positionId: row.position_id, positionTitle: row.position_title || "",
      source: row.source || "", sourceDetail: "", referredBy: row.referred_by || "", availableStart: row.available_start || "",
      hasResume: !!row.has_resume || files.length > 0, language: row.language, formId: f ? f.id : null, form: manual ? "Manual" : (f ? f.short : row.form_label || ""), formLabel: manual ? "Manual entry" : (row.form_label || ""),
      origin: row.origin || "jotform", enteredBy: row.entered_by || null, enteredAt: row.entered_at ? new Date(row.entered_at) : null,
      jotformUrl: "", submissionId: null,
      stageId: row.stage_id, assignedTo: row.assigned_to || "", notes: "", tags: [], stageSince: row.stage_since ? new Date(row.stage_since) : null,
      lead: row.is_lead ? { reason: "", revisitOn: "", keepUntil: "", flaggedBy: null, flaggedAt: null } : null, // managers get the flag only
      furthestSort: stageById[row.furthest_stage_id] ? stageById[row.furthest_stage_id].sort_order : 0,
      files: files,
      curated: {
        education: toText(row.education), skills: toText(row.relevant_skills), workedBefore: toText(row.worked_at_rexius_before), appliedBefore: toText(row.applied_before), licenceClass: toText(row.licence_class),
        manualNotes: row.manual_notes || "",
        translation: Array.isArray(row.translation) ? row.translation : [],
        employers: (row.employment_history || []).map(function (e) { return { employer: toText(e.employer), location: toText(e.location), title: toText(e.title), start: toText(e.start), end: toText(e.end), reason: toText(e.reason), responsibilities: toText(e.responsibilities) }; })
      }
    });
  }
  function finish(a) {
    a.nameKey = a.name.toLowerCase();
    a.search = [a.name, a.email, a.phone, digits(a.phone), a.positionText, a.positionTitle, a.location, a.source, a.referredBy, a.assignedTo].concat((a.noteLog || []).map(function (n) { return n.body; })).join(" ").toLowerCase();
    return a;
  }

  function buildDupIndex() {
    var index = {};
    apps.forEach(function (a) {
      a.dupKeys = [];
      if (a.emailNorm) a.dupKeys.push("e:" + a.emailNorm);
      if (a.phoneNorm && a.phoneNorm.length >= 7) a.dupKeys.push("p:" + a.phoneNorm);
      a.dupKeys.forEach(function (k) { (index[k] = index[k] || []).push(a.id); });
    });
    apps.forEach(function (a) {
      var others = {};
      a.dupKeys.forEach(function (k) { index[k].forEach(function (id) { if (id !== a.id) others[id] = true; }); });
      a.dups = Object.keys(others).map(function (id) { return appById[id]; }).filter(Boolean).sort(function (x, y) { return y.when - x.when; });
      a.leadDups = a.dups.filter(function (o) { return o.lead && o.when < a.when; }); // earlier applications flagged as a good lead
    });
  }

  async function loadApps() {
    if (loading) return;
    loading = true; clearNotice();
    $("refreshBtn").disabled = true; $("refreshBtn").textContent = "Loading…";
    try {
      var rows = staff ? await fetchAll("applications", STAFF_COLUMNS) : await fetchAll("applications_for_managers", "*");
      apps = rows.map(staff ? normalizeStaff : normalizeManager);
      appById = {}; apps.forEach(function (a) { appById[a.id] = a; });
      buildDupIndex();
      lastLoaded = new Date();
      setFreshBase(rows);
    } catch (e) {
      notice("Could not load applications: " + errText(e), "Try again", loadApps);
    }
    loading = false;
    $("refreshBtn").disabled = false; $("refreshBtn").textContent = "Refresh";
    $("exportBtn").disabled = !apps.length;
    $("skel").hidden = true;
    if (currentPage === "applications") $("meta").textContent = appsMeta();
    if (!filtersRestored) { filtersRestored = true; restoreFilters(); }
    buildFilterOptions();
    render();
    updateMeta();
    if (drawerKind === "app") { if (selectedId && appById[selectedId]) renderDrawer(); else closeDrawer(); }
    if (currentPage && currentPage !== "applications" && pages[currentPage].appsChanged) pages[currentPage].appsChanged();
  }
  // ---------- Live list ----------
  // Once a minute, while the tab is visible, ask how many applications arrived since the list
  // was loaded (and, for admin and HR, how many someone else changed). It only counts: the list
  // itself changes when the user presses Refresh, so nothing moves under their cursor. Two
  // head-only count requests a minute per open tab; no new connection type (the page's
  // Content-Security-Policy allows the Supabase https address only).
  var FRESH_EVERY_MS = 60000;
  var fresh = { base: null, statusBase: null, noteBase: null, enteredBase: null, newCount: 0, changedCount: 0, noteCount: 0, busy: false, last: 0 };
  var baseTitle = document.title;
  function maxOf(values) { var m = null; values.forEach(function (v) { if (v && (!m || v > m)) m = v; }); return m; }
  function setFreshBase(rows) {
    // Database timestamps from the rows themselves, never the device clock.
    if (staff) {
      fresh.base = maxOf(rows.map(function (r) { return r.imported_at; }));
      fresh.statusBase = maxOf(rows.map(function (r) { var st = one(r.application_status); return st && st.updated_at; }));
      fresh.noteBase = maxOf([].concat.apply([], rows.map(function (r) { return (r.application_notes || []).map(function (n) { return n.created_at; }); }))) || fresh.statusBase;
    } else {
      fresh.base = maxOf(rows.map(function (r) { return r.submitted_at; }));
      fresh.enteredBase = maxOf(rows.map(function (r) { return r.entered_at; }));
    }
    fresh.newCount = 0; fresh.changedCount = 0; fresh.noteCount = 0;
    showFresh();
  }
  async function checkFresh(force) {
    if (!session || !role || loading || fresh.busy || !lastLoaded || document.hidden) return;
    if (!force && Date.now() - fresh.last < FRESH_EVERY_MS - 1000) return;
    fresh.busy = true; fresh.last = Date.now();
    try {
      var q;
      if (staff) {
        q = sb.from("applications").select("id", { count: "exact", head: true });
        if (fresh.base) q = q.gt("imported_at", fresh.base);
      } else {
        q = sb.from("applications_for_managers").select("id", { count: "exact", head: true });
        // A paper application carries the date on the paper, which can be older than the newest
        // row, so it counts as new by when it was typed in.
        if (fresh.base) q = q.or("submitted_at.gt." + fresh.base + (fresh.enteredBase ? ",entered_at.gt." + fresh.enteredBase : ""));
      }
      var r = await q;
      if (!r.error && r.count != null) fresh.newCount = fresh.base ? r.count : Math.max(0, r.count - apps.length);
      if (staff && fresh.statusBase) {
        // Changes by someone else: stage, tags, Sent to, good lead (notes are counted below). The insert trigger's
        // first status row has no updated_by, so a new application is not counted twice.
        var c = await sb.from("application_status").select("application_id", { count: "exact", head: true })
          .gt("updated_at", fresh.statusBase).neq("updated_by", session.user.id);
        if (!c.error && c.count != null) fresh.changedCount = c.count;
      }
      if (staff && fresh.noteBase) {
        var n = await sb.from("application_notes").select("id", { count: "exact", head: true })
          .gt("created_at", fresh.noteBase).neq("created_by", session.user.id);
        if (!n.error && n.count != null) fresh.noteCount = n.count;
      }
    } catch (e) { /* offline or signed out: try again next minute */ }
    fresh.busy = false;
    showFresh();
  }
  function showFresh() {
    var box = $("freshNote"); if (!box) return;
    box.textContent = "";
    var parts = [];
    if (fresh.newCount) parts.push(fresh.newCount + (fresh.newCount === 1 ? " new application" : " new applications"));
    if (fresh.changedCount) parts.push(fresh.changedCount + " changed by someone else");
    if (fresh.noteCount) parts.push(fresh.noteCount + (fresh.noteCount === 1 ? " new note" : " new notes") + " by someone else");
    box.hidden = !parts.length;
    document.title = fresh.newCount ? "(" + fresh.newCount + ") " + baseTitle : baseTitle;
    if (!parts.length) return;
    box.appendChild(document.createTextNode(parts.join(" · ") + " since you loaded the list "));
    var b = el("button", "link", "Refresh"); b.type = "button";
    b.addEventListener("click", loadApps);
    box.appendChild(b);
  }

  function appsMeta() {
    if (!apps.length) return lastLoaded ? "No applications found." : "Loading…";
    // Archived applications are not part of the working count; they get their own tail.
    var live = apps.filter(function (a) { return !isArchived(a); }), archived = apps.length - live.length;
    var perForm = {};
    live.forEach(function (a) { perForm[a.form] = (perForm[a.form] || 0) + 1; });
    var parts = Object.keys(perForm).sort(function (a, b) { return perForm[b] - perForm[a]; }).map(function (k) { return perForm[k].toLocaleString() + " " + k; }).join(", ");
    return live.length.toLocaleString() + " applications" + (parts ? " (" + parts + ")" : "") + (archived ? " · " + archived.toLocaleString() + " archived" : "") + " · updated " + (lastLoaded ? relTime(lastLoaded) : "—");
  }
  function updateMeta() {
    if (currentPage !== "applications") return;
    if (!apps.length) { $("meta").textContent = lastLoaded ? "No applications found." : $("meta").textContent; return; }
    $("meta").textContent = appsMeta();
  }

  // ---------- Writes (staff) ----------
  function queue(id, work) {
    var chain = writeChain[id] || Promise.resolve();
    writeChain[id] = chain.then(function () { setSaving("Saving…"); return work(); })
      .then(function (res) {
        if (res && res.error) throw res.error;
        if (res && res.conflict) { setSaving("Not saved"); notice(res.conflict, "Reload", loadApps); return; }
        // An update that matched no row comes back without an error: the application was removed,
        // or this session can no longer write it. That is not "Saved".
        if (res && Array.isArray(res.data) && !res.data.length) throw { message: "nothing was saved. The application may have been removed, or your access has changed." };
        if (res && Array.isArray(res.data) && res.data[0] && res.data[0].updated_at && appById[id]) appById[id].statusAt = res.data[0].updated_at;
        setSaving("Saved");
      })
      .catch(function (e) { setSaving(""); notice("Could not save: " + errText(e), "Reload", loadApps); });
    return writeChain[id];
  }
  var STATUS_BACK = "application_id, updated_at";
  function setStage(id, stageId) {
    var a = appById[id]; if (!a || a.stageId === stageId) return;
    a.stageId = stageId; a.stageSince = new Date();
    if (!isOutcomeStage(stageId) && a.outcomeReasonId != null) { a.outcomeReasonId = null; buildFilterOptions(); }   // the database clears it too
    render(); if (selectedId === id) renderDrawer();
    queue(id, function () { return sb.from("application_status").update({ stage_id: stageId, updated_by: session.user.id }).eq("application_id", id).select(STATUS_BACK); });
  }
  function saveStatusFields(id, patch) {
    var a = appById[id]; if (!a) return;
    if (patch.assigned_to !== undefined) a.assignedTo = patch.assigned_to || "";
    if (patch.tags !== undefined) a.tags = patch.tags;
    patch.updated_by = session.user.id;
    queue(id, function () { return sb.from("application_status").update(patch).eq("application_id", id).select(STATUS_BACK); });
  }
  // Set, change or remove the good-lead flag. The database stamps who and when, defaults and
  // caps the keep-until date and blanks everything when the flag goes off, so the row is read
  // back rather than guessed.
  function saveLead(id, patch) {
    var a = appById[id]; if (!a) return;
    patch.updated_by = session.user.id;
    queue(id, function () {
      return sb.from("application_status").update(patch).eq("application_id", id).select(LEAD_COLUMNS).single().then(function (res) {
        if (!res.error) { a.lead = leadFrom(res.data); buildDupIndex(); render(); if (selectedId === id) renderDrawer(); }
        return res;
      });
    });
  }
  function saveFollowUp(id, patch) {
    var a = appById[id]; if (!a) return;
    patch.updated_by = session.user.id;
    queue(id, function () {
      return sb.from("application_status").update(patch).eq("application_id", id).select(FOLLOW_COLUMNS + ", updated_at").single().then(function (res) {
        if (!res.error) { a.followUp = followFrom(res.data); a.statusAt = res.data.updated_at; render(); if (selectedId === id) renderDrawer(); }
        return res;
      });
    });
  }
  // Follow-up (staff): a button until one is set, then the date and what to do, with Done and
  // Change. Quick picks fill the date; the database checks it again.
  function followControl(a) {
    var box = el("div", "follow-box" + (a.followUp ? " on" : "") + (followDue(a) ? " due" : ""));
    var today = oregonToday();
    var form = el("form", "review"); form.hidden = true;
    form.noValidate = true;   // the submit handler checks the date; the browser's min would refuse an unchanged past date
    var head = el("div", "follow-head");
    var set = el("button", "btn small", "+ Set a follow-up"); set.type = "button";
    set.title = "A day to come back to this application, such as a promised call back";
    function openForm() { form.hidden = false; head.hidden = true; day.focus(); }
    if (a.followUp) {
      var f = a.followUp;
      head.appendChild(el("div", null, followText(f)));
      head.appendChild(el("div", "hint", "Set " + (f.setAt ? fmtDate(f.setAt) : "") + (f.setBy ? " by " + (profileNames[f.setBy] || "a removed user") : "")));
      var acts = el("div", "row");
      var done = el("button", "btn small primary", "Done"); done.type = "button";
      done.title = "Clear the follow-up. Log the call or message in the contact log, or add a note, if it matters later.";
      done.addEventListener("click", function () { saveFollowUp(a.id, { follow_up_on: null }); });
      var change = el("button", "link", "Change"); change.type = "button"; change.addEventListener("click", openForm);
      acts.appendChild(done); acts.appendChild(change); head.appendChild(acts);
    } else {
      set.addEventListener("click", openForm); head.appendChild(set);
    }
    box.appendChild(head);
    function plusDays(n) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today); var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n)); return d.toISOString().slice(0, 10); }
    var row = el("div", "row");
    var ld = el("label", null, "Follow up on"); var day = el("input"); day.type = "date"; day.required = true; day.min = today; day.max = plusDays(365);
    day.value = a.followUp ? a.followUp.on : plusDays(1); ld.appendChild(day); row.appendChild(ld);
    var quick = el("div", "follow-quick");
    [["Tomorrow", 1], ["In a week", 7], ["In two weeks", 14]].forEach(function (q) {
      var b = el("button", "link", q[0]); b.type = "button";
      b.addEventListener("click", function () { day.value = plusDays(q[1]); });
      quick.appendChild(b);
    });
    row.appendChild(quick); form.appendChild(row);
    var ln = el("label", null, "What to do (optional)"); var what = el("input"); what.type = "text"; what.maxLength = 300;
    what.placeholder = "Call back about interview times"; what.value = a.followUp ? a.followUp.note : ""; ln.appendChild(what); form.appendChild(ln);
    var btns = el("div", "row");
    var save = el("button", "btn small primary", "Save follow-up"); save.type = "submit";
    var cancel = el("button", "link", "Cancel"); cancel.type = "button";
    cancel.addEventListener("click", function () { form.hidden = true; head.hidden = false; });
    btns.appendChild(save); btns.appendChild(cancel); form.appendChild(btns);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!day.value) { day.focus(); return; }
      // An unchanged date that has passed may stay (only the note changes); a new one may not.
      if (day.value < today && !(a.followUp && a.followUp.on === day.value)) { notice("A follow-up date cannot be in the past."); return; }
      if (day.value > plusDays(365) && !(a.followUp && a.followUp.on === day.value)) { notice("A follow-up date can be at most a year ahead."); return; }
      saveFollowUp(a.id, { follow_up_on: day.value, follow_up_note: what.value.trim() || null });
    });
    box.appendChild(form);
    return box;
  }
  // ---------- Interview (staff) ----------
  // One interview per application: when and where. The list marks interviews from today to two
  // weeks ahead ("Interview Tue 10:00 AM"); "Interviews this week" is today and the six days after
  // (Oregon calendar); the sort puts upcoming interviews first, soonest on top, then past ones,
  // latest first. Times are entered and shown in this computer's time zone (Oregon for Rexius).
  function oregonDayPlus(n) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(oregonToday()); return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n)).toISOString().slice(0, 10); }
  function interviewDay(a) { return a.interview ? oregonYmd(a.interview.at) : ""; }
  function interviewSoon(a) { var d = interviewDay(a); return !!d && d >= oregonToday() && d <= oregonDayPlus(14); }
  function interviewThisWeek(a) { var d = interviewDay(a); return !!d && d >= oregonToday() && d <= oregonDayPlus(6); }
  function interviewKey(a) {
    if (!a.interview) return Infinity;
    var t = a.interview.at.getTime();
    return interviewDay(a) >= oregonToday() ? t : 1e15 - t;   // upcoming soonest first, then past latest first
  }
  function interviewShort(d) {
    var sameDay = oregonYmd(d) === oregonToday();
    return (sameDay ? "today " : d.toLocaleDateString(undefined, { weekday: "short" }) + " " + (interviewDayGap(d) > 6 ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " : "")) +
      d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  function interviewDayGap(d) { var a = Date.parse(oregonYmd(d)), b = Date.parse(oregonToday()); return Math.round((a - b) / 86400000); }
  function interviewText(iv) {
    var past = iv.at < new Date();
    return (past ? "Interviewed " : "Interview ") + iv.at.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + (iv.where ? " · " + iv.where : "");
  }
  function saveInterview(id, patch) {
    var a = appById[id]; if (!a) return;
    patch.updated_by = session.user.id;
    queue(id, function () {
      return sb.from("application_status").update(patch).eq("application_id", id).select(INTERVIEW_COLUMNS + ", updated_at").single().then(function (res) {
        if (!res.error) { a.interview = interviewFrom(res.data); a.statusAt = res.data.updated_at; render(); if (selectedId === id) renderDrawer(); }
        return res;
      });
    });
  }
  function interviewControl(a) {
    var box = el("div", "follow-box interview-box" + (a.interview ? " on" : ""));
    var form = el("form", "review"); form.hidden = true;
    form.noValidate = true;   // the submit handler checks the date; the browser's min would refuse an unchanged past date
    var head = el("div", "follow-head");
    var set = el("button", "btn small", "+ Set an interview"); set.type = "button";
    set.title = "When and where the interview is. Nothing is sent to the applicant.";
    function openForm() { form.hidden = false; head.hidden = true; when.focus(); }
    if (a.interview) {
      var iv = a.interview;
      head.appendChild(el("div", null, interviewText(iv)));
      head.appendChild(el("div", "hint", "Set " + (iv.setAt ? fmtDate(iv.setAt) : "") + (iv.setBy ? " by " + (profileNames[iv.setBy] || "a removed user") : "")));
      var acts = el("div", "row");
      var change = el("button", "btn small", "Change"); change.type = "button"; change.addEventListener("click", openForm);
      var clear = el("button", "link", "Clear"); clear.type = "button";
      clear.title = "Remove the interview (cancelled, or not needed). Add a note if it matters later.";
      clear.addEventListener("click", function () { saveInterview(a.id, { interview_at: null }); });
      acts.appendChild(change); acts.appendChild(clear); head.appendChild(acts);
    } else {
      set.addEventListener("click", openForm); head.appendChild(set);
    }
    box.appendChild(head);
    function localStamp(d) { var p = function (n) { return String(n).padStart(2, "0"); }; return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()); }
    var row = el("div", "row");
    var lw = el("label", null, "Interview on"); var when = el("input"); when.type = "datetime-local"; when.required = true;
    var lo = new Date(Date.now() - 30 * 86400000), hi = new Date(Date.now() + 365 * 86400000);
    when.min = localStamp(lo); when.max = localStamp(hi);
    if (a.interview) when.value = localStamp(a.interview.at);
    else when.value = workdayAfter(oregonToday(), 1) + "T10:00";   // next weekday, 10 AM
    lw.appendChild(when); row.appendChild(lw);
    var lp = el("label", null, "Where (optional)"); var where = el("input"); where.type = "text"; where.maxLength = 120;
    where.placeholder = "Eugene yard office, phone, video"; where.value = a.interview ? a.interview.where : ""; lp.appendChild(where); row.appendChild(lp);
    form.appendChild(row);
    var err = el("div", "err"); form.appendChild(err);
    var btns = el("div", "row");
    var save = el("button", "btn small primary", "Save interview"); save.type = "submit";
    var cancel = el("button", "link", "Cancel"); cancel.type = "button";
    cancel.addEventListener("click", function () { form.hidden = true; head.hidden = false; err.textContent = ""; });
    btns.appendChild(save); btns.appendChild(cancel); form.appendChild(btns);
    form.addEventListener("submit", function (e) {
      e.preventDefault(); err.textContent = "";
      var at = when.value ? new Date(when.value) : null;   // datetime-local: this computer's time
      if (!at || isNaN(at)) { err.textContent = "Enter the date and time of the interview."; return; }
      var unchanged = a.interview && localStamp(a.interview.at) === when.value;
      if (!unchanged && at < new Date(Date.now() - 30 * 86400000)) { err.textContent = "An interview time can be at most 30 days ago."; return; }
      if (!unchanged && at > new Date(Date.now() + 365 * 86400000)) { err.textContent = "An interview time can be at most a year ahead."; return; }
      saveInterview(a.id, { interview_at: unchanged ? a.interview.at.toISOString() : at.toISOString(), interview_where: where.value.trim() || null });
    });
    box.appendChild(form);
    return box;
  }
  // Last day a lead may be kept: twelve months after the application (the database enforces it).
  function leadCap(a) { var d = new Date(a.when.getTime()); d.setFullYear(d.getFullYear() + 1); return ymd(d); }

  // ---------- Filters ----------
  function uniqCounts(key) {
    var m = Object.create(null);   // keys are applicant-typed text: "constructor" must be just a name
    apps.forEach(function (a) { var v = a[key] || "(blank)"; m[v] = (m[v] || 0) + 1; });
    return Object.keys(m).sort(function (a, b) { return m[b] - m[a] || a.localeCompare(b); }).map(function (k) { return { v: k, n: m[k] }; });
  }
  function checkList(container, items, store) {
    container.innerHTML = "";
    items.forEach(function (it) {
      var lab = el("label", "check");
      var cb = el("input"); cb.type = "checkbox"; cb.checked = !!store[it.v];
      cb.addEventListener("change", function () { if (cb.checked) store[it.v] = true; else delete store[it.v]; shown = SHOW_STEP; render(); });
      lab.appendChild(cb); lab.appendChild(el("span", null, it.v)); lab.appendChild(el("span", "n", String(it.n)));
      container.appendChild(lab);
    });
  }
  function buildFilterOptions() {
    checkList($("f-form"), uniqCounts("form"), filters.forms);
    checkList($("f-loc"), uniqCounts("location"), filters.locs);
    checkList($("f-pos"), uniqCounts("positionText").slice(0, 40), filters.pos);
    checkList($("f-src"), uniqCounts("source").slice(0, 25), filters.src);
    // "Sent to" is typed by hand, so the same person can appear under two spellings; the list
    // shows them as typed. (blank) is the applications not sent to anyone.
    var sent = uniqCounts("assignedTo");
    var anySent = sent.some(function (it) { return it.v !== "(blank)"; });
    $("h-sent").hidden = $("f-sent").hidden = !anySent;
    checkList($("f-sent"), anySent ? sent.slice(0, 30) : [], filters.sent);
    var why = reasonCounts();
    $("h-reason").hidden = $("f-reason").hidden = !why.length;
    checkList($("f-reason"), why, filters.reason);
    var tags = tagCounts();
    $("h-tag").hidden = $("f-tag").hidden = !tags.length;
    checkList($("f-tag"), tags.slice(0, 30), filters.tags);
  }
  // Remember my filters (2026-12-04): the filter rail, stage chips and sort are kept in this
  // browser per user (localStorage "rr.filters.<user id>") and put back at the next sign-in or
  // reload. The search box is not kept, since it can hold an applicant's name, email or phone;
  // the rest are positions, sources, Sent to names, tags, dates and switches. A value that is no
  // longer in the list (a position nobody applies to any more) is dropped rather than left
  // filtering out everything. Clear filters clears what is kept too.
  var filtersRestored = false, keptNote = false, keptSig = "";
  var FILTER_SETS = ["forms", "locs", "pos", "src", "sent", "tags", "reason", "stages"];
  var FILTER_FLAGS = ["resumeOnly", "dupOnly", "leadOnly", "waitOnly", "followOnly", "noAnswerOnly", "interviewOnly", "showArchived"];
  function filtersKey() { return session && session.user ? "rr.filters." + session.user.id : null; }
  function saveFilters() {
    var key = filtersKey(); if (!key || !filtersRestored) return;
    var out = { v: 1, from: filters.from || "", to: filters.to || "", sort: sort.key + ":" + sort.dir };
    FILTER_SETS.forEach(function (k) { out[k] = Object.keys(filters[k]); });
    FILTER_FLAGS.forEach(function (k) { if (filters[k]) out[k] = true; });
    var sig = JSON.stringify(out);
    if (keptNote && !keptSig) keptSig = sig;
    if (keptNote && sig !== keptSig) keptNote = false;   // the user changed something: the hint goes
    try { localStorage.setItem(key, sig); } catch (e) { /* not remembered: private mode or full */ }
  }
  function restoreFilters() {
    var key = filtersKey(), saved = null; if (!key) return;
    try { saved = JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { saved = null; }
    if (!saved || saved.v !== 1) { syncFilterInputs(); return; }
    // What each list offers now; a kept value outside it is dropped.
    var offered = {
      forms: uniqCounts("form"), locs: uniqCounts("location"), pos: uniqCounts("positionText").slice(0, 40), src: uniqCounts("source").slice(0, 25),
      sent: uniqCounts("assignedTo").slice(0, 30), tags: staff ? tagCounts().slice(0, 30) : [], reason: reasonCounts(),
      stages: stages.map(function (st) { return { v: String(st.id) }; })
    };
    FILTER_SETS.forEach(function (k) {
      var ok = Object.create(null); offered[k].forEach(function (it) { ok[it.v] = true; });
      filters[k] = {};
      (Array.isArray(saved[k]) ? saved[k] : []).forEach(function (v) { if (ok[v]) filters[k][k === "stages" ? +v : v] = true; });
    });
    FILTER_FLAGS.forEach(function (k) { filters[k] = !!saved[k] && ((k !== "followOnly" && k !== "noAnswerOnly" && k !== "interviewOnly") || staff); });
    if (filters.showArchived && archiveId === null) filters.showArchived = false;
    var day = /^\d{4}-\d{2}-\d{2}$/;
    filters.from = day.test(saved.from || "") ? saved.from : ""; filters.to = day.test(saved.to || "") ? saved.to : "";
    syncFilterInputs();
    keptNote = !!(filters.from || filters.to) || FILTER_FLAGS.some(function (k) { return filters[k]; }) || FILTER_SETS.some(function (k) { return hasAny(filters[k]); });
    var opt = typeof saved.sort === "string" ? document.querySelector('#sort option[value="' + saved.sort.replace(/[^a-z:]/g, "") + '"]') : null;
    if (opt && !opt.disabled) { $("sort").value = opt.value; var p = opt.value.split(":"); sort = { key: p[0], dir: p[1] }; }
    keptSig = "";   // set by the first save after the restore
  }
  // The boxes outside the option lists follow `filters` (after a restore, or a sign-in as
  // someone else in the same tab).
  function syncFilterInputs() {
    $("q").value = filters.q || ""; $("from").value = filters.from || ""; $("to").value = filters.to || "";
    FILTER_FLAGS.forEach(function (k) { $(k).checked = !!filters[k]; });
  }
  // Outcome reasons in use, as "Our decision: Pay"-style labels; staff only.
  function reasonLabel(a) { var x = a.outcomeReasonId != null ? reasonById[a.outcomeReasonId] : null; return x ? (x.side === "rexius" ? "Ours: " : "Theirs: ") + x.label : ""; }
  function reasonCounts() {
    if (!staff) return [];
    var m = Object.create(null);
    apps.forEach(function (a) { var v = reasonLabel(a); if (v) m[v] = (m[v] || 0) + 1; });
    return Object.keys(m).sort(function (a, b) { return m[b] - m[a] || a.localeCompare(b); }).map(function (k) { return { v: k, n: m[k] }; });
  }
  function tagCounts() {
    var m = Object.create(null);
    apps.forEach(function (a) { (a.tags || []).forEach(function (t) { m[t] = (m[t] || 0) + 1; }); });
    return Object.keys(m).sort(function (a, b) { return m[b] - m[a] || a.localeCompare(b); }).map(function (k) { return { v: k, n: m[k] }; });
  }
  function hasAny(o) { for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) return true; return false; }
  function isArchived(a) { return archiveId !== null && a.stageId === archiveId; }
  // Archived applications stay out of the list, the pipeline bar and the CSV unless "Include
  // archived" is ticked (or the Archived chip is picked, which ticks it).
  // "Good leads" lists every lead whatever its stage, so it lifts the archive rule too.
  function archivedHidden() { return archiveId !== null && !filters.showArchived && !filters.leadOnly; }
  function setShowArchived(on) {
    filters.showArchived = on;
    if (!on && archiveId !== null) delete filters.stages[archiveId];
    $("showArchived").checked = on;
    shown = SHOW_STEP;
  }
  // withArchived: ignore the archive rule, so render() can say how many archived rows the other
  // filters would have matched (a search for a name that only exists in Archived still gets a hint).
  function applyFilters(withArchived) {
    var q = filters.q.trim().toLowerCase();
    var fF = hasAny(filters.forms), fL = hasAny(filters.locs), fP = hasAny(filters.pos), fS = hasAny(filters.src), fSent = hasAny(filters.sent), fTag = hasAny(filters.tags), fWhy = hasAny(filters.reason), fSt = hasAny(filters.stages);
    var hide = !withArchived && archivedHidden();
    return apps.filter(function (a) {
      if (hide && isArchived(a)) return false;
      if (q && a.search.indexOf(q) < 0) return false;
      if (fF && !filters.forms[a.form || "(blank)"]) return false;
      if (fL && !filters.locs[a.location || "(blank)"]) return false;
      if (fP && !filters.pos[a.positionText || "(blank)"]) return false;
      if (fS && !filters.src[a.source || "(blank)"]) return false;
      if (fSent && !filters.sent[a.assignedTo || "(blank)"]) return false;
      if (fTag && !(a.tags || []).some(function (t) { return filters.tags[t]; })) return false;
      if (fWhy && !filters.reason[reasonLabel(a)]) return false;
      if (fSt && !filters.stages[a.stageId]) return false;
      if (filters.from && a.dateKey < filters.from) return false;
      if (filters.to && a.dateKey > filters.to) return false;
      if (filters.resumeOnly && !a.files.length) return false;
      if (filters.dupOnly && !(a.dups && a.dups.length)) return false;
      if (filters.leadOnly && !a.lead) return false;
      if (filters.waitOnly && overdue(a) == null) return false;
      if (filters.followOnly && !followDue(a)) return false;
      if (filters.noAnswerOnly && noAnswerTries(a) < NO_ANSWER_FILTER_MIN) return false;
      if (filters.interviewOnly && !interviewThisWeek(a)) return false;
      return true;
    });
  }
  // The "6 d" day counter beside the name in the list, for applications past their stage limit.
  // Switched off 2026-12-04: it may get in the way for some of the people using the list. Set to
  // true to bring it back. The "Needs attention" filter and the "Waiting longest" sort stay.
  var SHOW_WAIT_BADGE = false;
  // Needs attention: an application still in an open stage (not hired, not a final outcome, not
  // archived) for longer than that stage's limit, counted in whole days since it entered the
  // stage (application_status.stage_since). Limits are by stage name, so an admin renaming a
  // stage falls back to the default; a stage added later gets the default too.
  var WAIT_DAYS = { "applied": 5, "reviewed": 7, "sent to manager": 7, "interview": 7, "offer": 5 };
  var WAIT_DEFAULT = 10;
  function waitLimit(stageId) {
    var s = stageById[stageId];
    if (!s || s.is_terminal || s.is_hired || s.is_archive) return null;
    var d = WAIT_DAYS[String(s.name || "").trim().toLowerCase()];
    return d != null ? d : WAIT_DEFAULT;
  }
  function daysInStage(a) {
    var since = a.stageSince || a.when;
    return since ? Math.floor((Date.now() - since.getTime()) / 86400000) : 0;
  }
  // Days over the limit (0 or more) when the application is waiting too long, else null.
  function overdue(a) {
    var lim = waitLimit(a.stageId);
    if (lim == null) return null;
    var d = daysInStage(a);
    return d > lim ? d - lim : null;
  }
  function waitText(a) {
    var d = daysInStage(a);
    return d + (d === 1 ? " day" : " days") + " in " + stageName(a.stageId) + " (limit " + waitLimit(a.stageId) + ")";
  }

  // Leads with a revisit date first (soonest on top), then leads without one, then everyone else.
  // Follow-ups: due on or after their date (Oregon calendar), until someone presses Done.
  function oregonToday() { return oregonYmd(new Date()); }
  function followDue(a) { return !!(a.followUp && a.followUp.on <= oregonToday()); }
  function followText(f) {
    var t = oregonToday(), when = f.on === t ? "Follow up today" : (f.on < t ? "Follow up, due " + fmtDay(f.on) : "Follow up on " + fmtDay(f.on));
    return when + (f.note ? ": " + f.note : "");
  }
  function revisitKey(a) { return a.lead ? (a.lead.revisitOn || "9999") : "~"; }
  function sortRows(rows) {
    var k = sort.key, dir = sort.dir === "asc" ? 1 : -1;
    rows.sort(function (a, b) {
      var r = 0;
      if (k === "date") r = a.when - b.when;
      else if (k === "name") r = a.nameKey.localeCompare(b.nameKey);
      else if (k === "status") { r = stageIndex(a.stageId) - stageIndex(b.stageId); if (!r) r = b.when - a.when; }
      else if (k === "revisit") { r = revisitKey(a).localeCompare(revisitKey(b)); if (!r) r = b.when - a.when; }
      else if (k === "interview") { r = interviewKey(a) - interviewKey(b); if (!r) r = b.when - a.when; }
      else if (k === "follow") { r = (a.followUp ? a.followUp.on : "~").localeCompare(b.followUp ? b.followUp.on : "~"); if (!r) r = b.when - a.when; }
      else if (k === "waiting") { r = (overdue(a) == null ? -1 : daysInStage(a)) - (overdue(b) == null ? -1 : daysInStage(b)); if (!r) r = b.when - a.when; }
      else if (k === "position") { r = (a.positionText || "zz").localeCompare(b.positionText || "zz"); if (!r) r = b.when - a.when; }
      return r * dir;
    });
    return rows;
  }

  // ---------- Rendering ----------
  // The stage boxes a click can pick right now: all of them, except Archived while it is tucked
  // away ("Include archived" unticked). "Select all" picks these; "Clear all" picks none, which
  // is the usual view (no stage picked shows every stage).
  function pickableStages() { var hidden = archivedHidden(); return stages.filter(function (s) { return !(hidden && s.id === archiveId); }); }
  function renderPipeline() {
    var p = $("pipeline"); p.innerHTML = "";
    var pick = $("stagePick");   // absent for a few minutes after a deploy, while an older page is still cached
    if (pick) pick.hidden = !apps.length || !stages.length;
    if (!apps.length || !stages.length) return;
    if (pick) {
      $("stagesNone").disabled = !hasAny(filters.stages);
      $("stagesAll").disabled = pickableStages().every(function (s) { return filters.stages[s.id]; });
    }
    var counts = {}; stages.forEach(function (s) { counts[s.id] = 0; });
    var other = 0;
    apps.forEach(function (a) { if (counts.hasOwnProperty(a.stageId)) counts[a.stageId]++; else other++; });
    var hidden = archivedHidden();
    // The bar shows what the list shows: archived rows would otherwise dwarf the live pipeline.
    var barTotal = hidden ? apps.length - counts[archiveId] : apps.length;
    var bar = el("div", "bar");
    stages.forEach(function (s) {
      if (hidden && s.id === archiveId) return;
      var sp = el("span"); sp.style.width = (barTotal ? 100 * counts[s.id] / barTotal : 0) + "%"; sp.style.background = stageColor(s.id); sp.title = s.name + ": " + counts[s.id]; bar.appendChild(sp);
    });
    p.appendChild(bar);
    var chips = el("div", "chips");
    var any = hasAny(filters.stages);
    stages.forEach(function (s) {
      var tucked = hidden && s.id === archiveId;
      var c = el("button", "chip" + (filters.stages[s.id] ? " on" : (any ? " off" : "")) + (tucked ? " tucked" : ""));
      c.type = "button";
      if (tucked) c.title = "Hidden from the list. Click to show archived applications.";
      var d = el("span", "dot"); d.style.background = stageColor(s.id); c.appendChild(d);
      c.appendChild(el("span", null, s.name + " ")); c.appendChild(el("b", null, counts[s.id].toLocaleString()));
      c.setAttribute("aria-pressed", filters.stages[s.id] ? "true" : "false");
      c.addEventListener("click", function () {
        if (filters.stages[s.id]) delete filters.stages[s.id]; else filters.stages[s.id] = true;
        if (s.id === archiveId && filters.stages[s.id]) setShowArchived(true); // picking Archived means "show me those"
        shown = SHOW_STEP; render();
      });
      chips.appendChild(c);
    });
    if (other) chips.appendChild(el("span", "chip", other + " in a stage that no longer exists"));
    p.appendChild(chips);
  }
  function statusControl(a) {
    if (!staff) {
      var pill = el("span", "status-pill");
      var dot = el("span", "sdot"); dot.style.background = stageColor(a.stageId); pill.appendChild(dot);
      pill.appendChild(el("span", null, stageName(a.stageId)));
      return pill;
    }
    var sel = el("select", "status-select");
    sel.setAttribute("aria-label", "Status for " + a.name);
    stages.forEach(function (s) { var o = el("option", null, s.name); o.value = String(s.id); if (s.id === a.stageId) o.selected = true; sel.appendChild(o); });
    if (!stageById[a.stageId]) { var o = el("option", null, "Unknown stage"); o.value = ""; o.selected = true; sel.appendChild(o); }
    sel.style.borderColor = stageColor(a.stageId);
    sel.addEventListener("click", function (e) { e.stopPropagation(); });
    sel.addEventListener("change", function (e) { e.stopPropagation(); if (sel.value) setStage(a.id, parseInt(sel.value, 10)); });
    return sel;
  }
  // Why it ended (staff): one reason from the list, grouped by whose decision it was. Optional;
  // detail goes in a note. A retired reason still shows on the applications that have it.
  function reasonControl(a) {
    var lab = el("label", null, "Reason");
    var sel = el("select");
    var none = el("option", null, "Not recorded"); none.value = ""; sel.appendChild(none);
    ["rexius", "applicant"].forEach(function (side) {
      var g = el("optgroup"); g.label = SIDE_LABEL[side];
      reasons.filter(function (x) { return x.side === side && (x.is_active || x.id === a.outcomeReasonId); }).forEach(function (x) {
        var o = el("option", null, x.label + (x.is_active ? "" : " (no longer used)")); o.value = String(x.id); g.appendChild(o);
      });
      sel.appendChild(g);
    });
    sel.value = a.outcomeReasonId != null ? String(a.outcomeReasonId) : "";
    sel.addEventListener("change", function () {
      var v = sel.value ? parseInt(sel.value, 10) : null;
      a.outcomeReasonId = v; render();
      queue(a.id, function () {
        return sb.from("application_status").update({ outcome_reason_id: v, updated_by: session.user.id }).eq("application_id", a.id).select(REASON_COLUMNS + ", updated_at").single().then(function (res) {
          if (!res.error) { a.outcomeReasonId = res.data.outcome_reason_id; a.outcomeReasonBy = res.data.outcome_reason_set_by; a.outcomeReasonAt = res.data.outcome_reason_set_at ? new Date(res.data.outcome_reason_set_at) : null; a.statusAt = res.data.updated_at; buildFilterOptions(); render(); if (selectedId === a.id) renderDrawer(); }
          return res;
        });
      });
    });
    lab.appendChild(sel);
    var hint = a.outcomeReasonId != null && a.outcomeReasonBy
      ? "Picked " + (a.outcomeReasonAt ? fmtDate(a.outcomeReasonAt) + " " : "") + "by " + (profileNames[a.outcomeReasonBy] || "a removed user") + ". Details go in a note."
      : "Why it ended, for the reports. Details go in a note.";
    lab.appendChild(el("span", "hint", hint));
    return lab;
  }
  // Small drawn icons (16px, drawn in the text colour) instead of emoji, which look different on every system.
  var ICON_PATHS = {
    file: ["M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z", "M14 3v5h5", "M9 13h6M9 17h6"],
    form: ["M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2", "M9 3h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z", "M8 12h8M8 16h5"],
    scan: ["M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2", "M7 12h10"],
    clip: ["M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9"]
  };
  function icon(name) {
    var NS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "ico"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
    (ICON_PATHS[name] || ICON_PATHS.file).forEach(function (d) { var p = document.createElementNS(NS, "path"); p.setAttribute("d", d); svg.appendChild(p); });
    return svg;
  }
  // A link-style button with an icon and, optionally, text after it.
  function iconButton(name, text) {
    var b = el("button", "link"); b.type = "button";
    b.appendChild(icon(name));
    if (text) b.appendChild(el("span", null, text));
    return b;
  }
  function fileIcon(f) { return f.kind === "resume" ? "file" : f.kind === "scan" ? "scan" : "clip"; }
  function fileLabel(f) { return (f.kind === "scan" ? "Scan: " : "") + (f.original_name || fileName(f.storage_path)); }
  function formTag(a) {
    var t = el("span", "tag" + (a.origin === "manual" ? " manual" : ""), a.form);
    if (a.origin === "manual") t.title = "Typed in from a paper application" + (a.enteredAt ? " on " + fmtDate(a.enteredAt) : "");
    return t;
  }
  function fileButton(f, text) {
    var b = iconButton(fileIcon(f), text);
    if (!text) b.setAttribute("aria-label", fileLabel(f));
    b.title = f.original_name || fileName(f.storage_path);
    b.addEventListener("click", function (e) { e.stopPropagation(); viewFile(f); });
    return b;
  }
  // Files open inside the tracker (file-viewer.js), which has its own Download button. The bytes
  // come through a storage download as the signed-in user, so the same policies apply as for a
  // signed URL and no link to the bucket is handed to the page.
  function viewFile(f) {
    if (!window.RR || !RR.fileViewer) return openFile(f);
    RR.fileViewer.open({ title: fileLabel(f), fileName: f.original_name || fileName(f.storage_path), load: async function () {
      var res = await sb.storage.from(BUCKET).download(f.storage_path);
      if (res.error || !res.data) throw (res.error || new Error("nothing came back"));
      return res.data;
    } });
  }
  // The application PDF in the Files column: built on click from the tracker's data, exactly as
  // the drawer's Download button builds it, and shown in the viewer instead of saved.
  function applicationButton(a) {
    var b = iconButton("form");
    b.title = "Application (PDF)"; b.setAttribute("aria-label", "Application PDF for " + a.name);
    b.addEventListener("click", function (e) { e.stopPropagation(); viewApplication(a.id); });
    return b;
  }
  function viewApplication(id) {
    var a = appById[id]; if (!a) return;
    if (!window.RR || !RR.applicationPdf || !RR.fileViewer) { notice("The PDF module did not load. Reload the page and try again."); return; }
    RR.fileViewer.open({ title: a.name + " · application", fileName: RR.applicationPdf.fileName(a.name), load: async function () {
      var pdf = await RR.applicationPdf.build(await applicationModel(id));
      return pdf.output("blob");
    } });
  }
  // Fallback when the viewer script did not load: the file in a new tab through a signed URL.
  async function openFile(f) {
    // Open the tab first so popup blockers see a user gesture, then point it at the signed URL.
    var w = window.open("about:blank", "_blank");
    var res = await sb.storage.from(BUCKET).createSignedUrl(f.storage_path, SIGNED_URL_SECONDS);
    if (res.error || !res.data) { if (w) w.close(); notice("Could not open " + (f.original_name || "the file") + ": " + errText(res.error)); return; }
    if (w) w.location.href = res.data.signedUrl; else window.location.href = res.data.signedUrl;
  }
  function render() {
    saveFilters();
    var rows = sortRows(applyFilters());
    listOrder = rows.map(function (a) { return a.id; });
    updateNav();
    renderPipeline();
    var tbody = $("rows"); tbody.innerHTML = "";
    var hidden = archivedHidden();
    var archivedTotal = apps.filter(isArchived).length;
    var base = hidden ? apps.length - archivedTotal : apps.length;       // what the list holds with no other filter
    var hiddenMatches = hidden ? applyFilters(true).length - rows.length : 0; // archived rows the other filters would match
    var filtered = rows.length !== base;
    $("archivedN").textContent = archivedTotal ? String(archivedTotal) : "";
    var leadTotal = apps.filter(function (a) { return a.lead; }).length;
    $("leadN").textContent = leadTotal ? String(leadTotal) : "";
    var waitTotal = apps.filter(function (a) { return !isArchived(a) && overdue(a) != null; }).length;
    $("waitN").textContent = waitTotal ? String(waitTotal) : "";
    var followTotal = apps.filter(followDue).length;
    $("followN").textContent = followTotal ? String(followTotal) : "";
    var noAnswerTotal = apps.filter(function (a) { return noAnswerTries(a) >= NO_ANSWER_FILTER_MIN; }).length;
    $("noAnswerN").textContent = noAnswerTotal ? String(noAnswerTotal) : "";
    var interviewTotal = apps.filter(interviewThisWeek).length;
    $("interviewN").textContent = interviewTotal ? String(interviewTotal) : "";
    var count = $("count"); count.textContent = "";
    if (apps.length) {
      count.appendChild(document.createTextNode(filtered ? rows.length.toLocaleString() + " of " + base.toLocaleString() + " applications match" : rows.length.toLocaleString() + " applications"));
      if (keptNote) {
        count.appendChild(document.createTextNode(" · filters kept from your last visit "));
        var clr = el("button", "link", "Clear"); clr.type = "button";
        clr.addEventListener("click", function () { $("clearBtn").click(); });
        count.appendChild(clr);
      }
      if (hiddenMatches) {
        count.appendChild(document.createTextNode(" · " + hiddenMatches.toLocaleString() + " archived hidden "));
        var showBtn = el("button", "link", "Show");
        showBtn.type = "button";
        showBtn.addEventListener("click", function () { setShowArchived(true); render(); });
        count.appendChild(showBtn);
      }
    }
    $("table").hidden = !rows.length;
    $("empty").hidden = !!rows.length || !apps.length;
    var emptyText = filters.q || filtered ? "No applications match these filters. Clear a filter or widen the date range." : "No applications yet.";
    if (hiddenMatches) emptyText = (base ? "No applications match these filters." : "Every application is archived.") + " " + hiddenMatches.toLocaleString() + " archived " + (hiddenMatches === 1 ? "application matches" : "applications match") + ". Tick “Include archived” to see " + (hiddenMatches === 1 ? "it" : "them") + ".";
    $("empty").textContent = emptyText;
    var frag = document.createDocumentFragment();
    var visible = rows.slice(0, shown);
    // Only applications on screen can stay ticked: a filter change or a smaller page drops the
    // rest, so a bulk move never touches a row nobody can see.
    var onScreen = Object.create(null);
    visible.forEach(function (a) { onScreen[a.id] = true; });
    Object.keys(picked).forEach(function (id) { if (!onScreen[id]) delete picked[id]; });
    visible.forEach(function (a) {
      var tr = el("tr", (a.id === selectedId ? "selected" : "") + (picked[a.id] ? " picked" : ""));
      tr.dataset.id = a.id;
      if (staff) {
        var tdC = el("td", "col-sel");
        var cb = el("input"); cb.type = "checkbox"; cb.checked = !!picked[a.id];
        cb.setAttribute("aria-label", "Select " + a.name);
        tdC.addEventListener("click", function (e) { e.stopPropagation(); if (e.target !== cb) cb.click(); });
        cb.addEventListener("change", function () { if (cb.checked) picked[a.id] = true; else delete picked[a.id]; tr.classList.toggle("picked", cb.checked); updateBulk(visible); });
        tdC.appendChild(cb); tr.appendChild(tdC);
      }
      var tdN = el("td", "name");
      tdN.appendChild(document.createTextNode(a.name));
      if (a.dups && a.dups.length) { var dup = el("span", "dup", "×" + (a.dups.length + 1)); dup.title = "Applied " + (a.dups.length + 1) + " times (same email or phone)"; tdN.appendChild(dup); }
      if (a.lead) { var star = el("span", "lead", "★"); star.title = "Good lead" + (a.lead.reason ? ": " + a.lead.reason : "") + (a.lead.revisitOn ? " (revisit " + fmtDay(a.lead.revisitOn) + ")" : ""); star.setAttribute("aria-label", "Good lead"); tdN.appendChild(star); }
      else if (a.leadDups && a.leadDups.length) { var past = el("span", "lead past", "★ earlier lead"); past.title = "An earlier application from this person is flagged as a good lead"; tdN.appendChild(past); }
      if (followDue(a)) { var fu = el("span", "follow", "Follow up"); fu.title = followText(a.followUp); fu.setAttribute("aria-label", followText(a.followUp)); tdN.appendChild(fu); }
      if (interviewSoon(a)) { var iv = el("span", "interview", "Interview " + interviewShort(a.interview.at)); iv.title = interviewText(a.interview); iv.setAttribute("aria-label", interviewText(a.interview)); tdN.appendChild(iv); }
      if (noAnswerTries(a)) { var na = el("span", "tries", noAnswerTries(a) + (noAnswerTries(a) === 1 ? " try" : " tries")); na.title = noAnswerText(a); na.setAttribute("aria-label", noAnswerText(a)); tdN.appendChild(na); }
      if (SHOW_WAIT_BADGE && overdue(a) != null) { var w = el("span", "wait", daysInStage(a) + " d"); w.title = "Needs attention: " + waitText(a); w.setAttribute("aria-label", "Needs attention, " + waitText(a)); tdN.appendChild(w); }
      tdN.appendChild(el("small", null, a.contactPurged ? "contact details removed" : (a.email || a.phone || "")));
      tr.appendChild(tdN);
      var tdD = el("td", "date", fmtDate(a.when)); tdD.title = fmtDateTime(a.when); tr.appendChild(tdD);
      tr.appendChild(el("td", "col-loc", a.location || "—"));
      var tdP = el("td", "pos"); tdP.appendChild(document.createTextNode(a.positionText || "—")); tdP.appendChild(formTag(a)); tr.appendChild(tdP);
      tr.appendChild(el("td", "col-src", a.source || "—"));
      var tdS = el("td", "st"); tdS.appendChild(statusControl(a)); tr.appendChild(tdS);
      var tdA = el("td", "att");
      tdA.appendChild(applicationButton(a));
      a.files.forEach(function (f) { tdA.appendChild(fileButton(f)); });
      tr.appendChild(tdA);
      rowOpens(tr, function () { openDrawer(a.id); }, "Open " + a.name);
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);
    updateBulk(visible);
    var more = $("moreBtn");
    if (rows.length > shown) { more.hidden = false; more.textContent = "Show " + Math.min(SHOW_STEP, rows.length - shown) + " more (" + (rows.length - shown).toLocaleString() + " remaining)"; } else more.hidden = true;
  }

  // ---------- Sent to names ----------
  function squash(v) { return String(v || "").replace(/\s+/g, " ").trim(); }
  // Names typed in "Sent to" across the loaded applications, most used first.
  function sentToNames() {
    var m = Object.create(null);
    apps.forEach(function (a) { var v = squash(a.assignedTo); if (v) m[v] = (m[v] || 0) + 1; });
    return Object.keys(m).sort(function (x, y) { return m[y] - m[x] || x.localeCompare(y); });
  }
  function canonicalSentTo(v, names) {
    v = squash(v); if (!v) return "";
    var hit = (names || sentToNames()).filter(function (n) { return n.toLowerCase() === v.toLowerCase(); })[0];
    return hit || v;
  }

  // ---------- Bulk stage change (staff) ----------
  // Tick applications in the list, pick a stage, Move. One update per 100 applications; the
  // status trigger writes a status_history row for each, as for a change made one at a time.
  function updateBulk(visible) {
    if (!staff) return;
    var ids = Object.keys(picked), n = ids.length;
    $("appBulk").hidden = !n;
    $("appBulkCount").textContent = n + (n === 1 ? " application selected" : " applications selected");
    var all = $("pickAll");
    all.checked = n > 0 && n === visible.length;
    all.indeterminate = n > 0 && n < visible.length;
    var sel = $("appBulkStage"), keep = sel.value;
    if (sel.options.length !== stages.length + 1) {
      sel.innerHTML = "";
      var o0 = el("option", null, "Choose a stage…"); o0.value = ""; sel.appendChild(o0);
      stages.forEach(function (s) { var o = el("option", null, s.name); o.value = String(s.id); sel.appendChild(o); });
      sel.value = keep;
    }
    showBulkReason();
    var dl = $("appBulkTagList");
    if (n && dl.dataset.sig !== String(apps.length) + ":" + tagCounts().length) {
      dl.innerHTML = ""; tagCounts().slice(0, 50).forEach(function (t) { var o = el("option"); o.value = t.v; dl.appendChild(o); });
      dl.dataset.sig = String(apps.length) + ":" + tagCounts().length;
    }
  }
  // Reason with a bulk move (2026-12-04): when the chosen stage is an outcome stage (Not
  // selected, Withdrawn), the bar offers the same reason list as the drawer. The moved
  // applications get it; selected applications already in that stage get it only if they have
  // none, so a reason someone picked one at a time is never replaced. "Not recorded" moves them
  // and leaves reasons as they are. The database checks the reason as for a single change.
  function showBulkReason() {
    var stageId = parseInt($("appBulkStage").value, 10);
    var on = isOutcomeStage(stageId) && reasons.some(function (x) { return x.is_active; });
    $("appBulkReasonBox").hidden = !on;
    var sel = $("appBulkReason");
    var sig = reasons.filter(function (x) { return x.is_active; }).map(function (x) { return x.id + ":" + x.label; }).join("|");
    if (on && sel.dataset.sig !== sig) {
      var keepReason = sel.value; sel.innerHTML = ""; sel.dataset.sig = sig;
      var none = el("option", null, "Not recorded"); none.value = ""; sel.appendChild(none);
      ["rexius", "applicant"].forEach(function (side) {
        var g = el("optgroup"); g.label = SIDE_LABEL[side];
        reasons.filter(function (x) { return x.side === side && x.is_active; }).forEach(function (x) { var o = el("option", null, x.label); o.value = String(x.id); g.appendChild(o); });
        if (g.children.length) sel.appendChild(g);
      });
      sel.value = keepReason;
      if (sel.value !== keepReason) sel.value = "";
    }
    if (!on) sel.value = "";
  }
  function pickAllShown(on) {
    var visible = sortRows(applyFilters()).slice(0, shown);
    picked = Object.create(null);
    if (on) visible.forEach(function (a) { picked[a.id] = true; });
    render();
  }
  async function bulkMove() {
    var stageId = parseInt($("appBulkStage").value, 10);
    if (!stageById[stageId]) { notice("Pick the stage to move the selected applications to."); return; }
    var reasonId = isOutcomeStage(stageId) && $("appBulkReason").value ? parseInt($("appBulkReason").value, 10) : null;
    var reason = reasonId != null ? reasonById[reasonId] : null;
    var all = Object.keys(picked).filter(function (id) { return appById[id]; });
    var ids = all.filter(function (id) { return appById[id].stageId !== stageId; });
    var there = all.filter(function (id) { return appById[id].stageId === stageId; });
    var fill = reason ? there.filter(function (id) { return appById[id].outcomeReasonId == null; }) : [];
    var kept = there.length - fill.length;
    if (!ids.length && !fill.length) { notice("The selected applications are already in " + stageName(stageId) + (reason ? " with a reason" : "") + "."); return; }
    var lines = [];
    if (ids.length) lines.push("Move " + ids.length + (ids.length === 1 ? " application" : " applications") + " to " + stageName(stageId) + (reason ? ", reason \u201c" + reason.label + "\u201d" : "") + "?");
    if (fill.length) lines.push((ids.length ? "Also give " : "Give ") + fill.length + " already in " + stageName(stageId) + " without a reason the reason \u201c" + reason.label + "\u201d" + (ids.length ? "." : "?"));
    if (kept) lines.push(kept + " already there " + (reason ? "with a reason keep theirs." : "stay as they are."));
    if (ids.length) lines.push("\nEach move gets its own line in the stage history. To undo, move them back the same way.");
    if (!confirm(lines.join("\n"))) return;
    var btn = $("appBulkApply"); btn.disabled = true; btn.textContent = "Moving…";
    var moved = 0, given = 0, failed = null;
    async function run(list, patch, onRow) {
      for (var i = 0; i < list.length && !failed; i += 100) {
        // A save still running for one of these (a reason or stage picked in the drawer) goes
        // first, so it cannot land after the bulk change and undo it.
        await Promise.all(list.slice(i, i + 100).map(function (id) { return (writeChain[id] || Promise.resolve()).catch(function () {}); }));
        var r = await sb.from("application_status").update(patch).in("application_id", list.slice(i, i + 100)).select(STATUS_BACK + ", " + REASON_COLUMNS);
        if (r.error) { failed = r.error; break; }
        (r.data || []).forEach(function (row) {
          var a = appById[row.application_id]; if (!a) return;
          a.statusAt = row.updated_at; a.outcomeReasonId = row.outcome_reason_id;
          a.outcomeReasonBy = row.outcome_reason_set_by; a.outcomeReasonAt = row.outcome_reason_set_at ? new Date(row.outcome_reason_set_at) : null;
          onRow(a); delete picked[a.id];
        });
      }
    }
    var movePatch = { stage_id: stageId, updated_by: session.user.id };
    if (reason) movePatch.outcome_reason_id = reasonId;
    await run(ids, movePatch, function (a) { a.stageId = stageId; a.stageSince = new Date(); moved++; });
    if (fill.length) await run(fill, { outcome_reason_id: reasonId, updated_by: session.user.id }, function () { given++; });
    there.forEach(function (id) { if (!fill.length || fill.indexOf(id) < 0) delete picked[id]; });
    btn.disabled = false; btn.textContent = "Move";
    buildFilterOptions(); render(); if (selectedId && appById[selectedId]) renderDrawer();
    var want = ids.length + fill.length, got = moved + given;
    var rq = reason ? "\u201c" + reason.label + "\u201d" : "";
    var said = (moved ? "Moved " + moved + (moved === 1 ? " application" : " applications") + " to " + stageName(stageId) + (reason ? " with the reason " + rq : "") : "") +
      (given ? (moved ? ", and gave it to " + given + " already there" : "Gave " + given + (given === 1 ? " application" : " applications") + " already in " + stageName(stageId) + " the reason " + rq) : "") + ".";
    if (failed) notice(said.replace(/\.$/, "") + ". " + (want - got) + " were not changed: " + errText(failed), "Reload", loadApps);
    else if (got < want) notice(said.replace(/\.$/, "") + ". " + (want - got) + " were not changed; they may have been removed, or your access has changed.", "Reload", loadApps);
    else { picked = Object.create(null); render();
      notice(said); setTimeout(function () { if ($("noticeText").textContent === said) clearNotice(); }, 6000); }
  }

  // Bulk tags (2026-12-04): add one tag to, or remove one tag from, every selected application.
  // A tag is matched without regard to case ("Job fair" and "job fair" are one tag; an added tag
  // takes the spelling already in use), and commas are not allowed, since the drawer's Tags box is
  // comma separated. Each application is its own update, after any save still running for it;
  // applications that already have the tag (or do not, for Remove) are left alone. Admin and HR.
  function cleanTag(v) { return squash(v).replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, 40); }
  async function bulkTag(add) {
    var tag = cleanTag($("appBulkTag").value);
    if (!tag) { notice("Type the tag to " + (add ? "add to" : "remove from") + " the selected applications."); $("appBulkTag").focus(); return; }
    var low = tag.toLowerCase();
    var known = tagCounts().map(function (t) { return t.v; }).filter(function (v) { return v.toLowerCase() === low; })[0];
    if (known) tag = known;   // show and add the spelling already in use
    var all = Object.keys(picked).filter(function (id) { return appById[id]; });
    var todo = all.filter(function (id) { var has = (appById[id].tags || []).some(function (t) { return t.toLowerCase() === low; }); return add ? !has : has; });
    var skip = all.length - todo.length;
    if (!todo.length) { notice(add ? "The selected applications already have the tag \u201c" + tag + "\u201d." : "None of the selected applications has the tag \u201c" + tag + "\u201d."); return; }
    if (!confirm((add ? "Add the tag \u201c" + tag + "\u201d to " : "Remove the tag \u201c" + tag + "\u201d from ") + todo.length + (todo.length === 1 ? " application?" : " applications?") +
      (skip ? "\n" + skip + (add ? (skip === 1 ? " already has it." : " already have it.") : (skip === 1 ? " does not have it." : " do not have it.")) : ""))) return;
    var btns = [$("appBulkTagAdd"), $("appBulkTagRemove")]; btns.forEach(function (b) { b.disabled = true; });
    var done = 0, failed = 0, firstErr = null;
    async function one(id) {
      var a = appById[id]; if (!a) return;
      await (writeChain[id] || Promise.resolve()).catch(function () {});
      var cur = a.tags || [];
      var next = add ? cur.concat([tag]) : cur.filter(function (t) { return t.toLowerCase() !== low; });
      var r = await sb.from("application_status").update({ tags: next, updated_by: session.user.id }).eq("application_id", id).select("tags, updated_at");
      if (r.error || !r.data || !r.data.length) { failed++; if (!firstErr) firstErr = r.error || { message: "nothing was saved; the application may have been removed" }; return; }
      a.tags = r.data[0].tags || []; a.statusAt = r.data[0].updated_at; done++; delete picked[id];
    }
    for (var i = 0; i < todo.length; i += 10) await Promise.all(todo.slice(i, i + 10).map(one));
    btns.forEach(function (b) { b.disabled = false; });
    buildFilterOptions(); render(); if (selectedId && appById[selectedId]) renderDrawer();
    var said = (add ? "Added the tag \u201c" + tag + "\u201d to " : "Removed the tag \u201c" + tag + "\u201d from ") + done + (done === 1 ? " application." : " applications.");
    if (failed) notice(said + " " + failed + " could not be changed: " + errText(firstErr), "Reload", loadApps);
    else { picked = Object.create(null); $("appBulkTag").value = ""; render(); notice(said); setTimeout(function () { if ($("noticeText").textContent === said) clearNotice(); }, 6000); }
  }

  // ---------- Drawer ----------
  function openDrawer(id) {
    var changed = selectedId !== id;
    selectedId = id; drawerKind = "app";
    $("drawer").hidden = false;
    renderDrawer();
    if (changed) $("dBody").scrollTop = 0;
    document.querySelectorAll("#rows tr").forEach(function (tr) { tr.classList.toggle("selected", tr.dataset.id === id); });
    updateNav();
  }
  // Previous / next (2026-12-04): step through the list as it is filtered and sorted, without
  // closing the drawer. The buttons sit in the drawer head; J and K do the same when the cursor
  // is not in a box. Stepping past the rows on screen shows the next 100. An application that
  // is not in the list (opened from another page, or filtered out after opening) has no arrows.
  var listOrder = [];
  function updateNav() {
    var nav = $("dNav"); if (!nav) return;
    var i = drawerKind === "app" && selectedId ? listOrder.indexOf(selectedId) : -1;
    nav.hidden = i < 0 || listOrder.length < 2;
    if (nav.hidden) return;
    $("dPos").textContent = (i + 1).toLocaleString() + " of " + listOrder.length.toLocaleString();
    $("dPrev").disabled = i === 0; $("dNext").disabled = i === listOrder.length - 1;
  }
  function stepDrawer(d) {
    if (drawerKind !== "app" || !selectedId) return;
    var i = listOrder.indexOf(selectedId), j = i + d;
    if (i < 0 || j < 0 || j >= listOrder.length) return;
    if (j >= shown) { shown = Math.ceil((j + 1) / SHOW_STEP) * SHOW_STEP; render(); }
    openDrawer(listOrder[j]);
    var tr = document.querySelector('#rows tr[data-id="' + listOrder[j] + '"]');
    if (tr && tr.scrollIntoView) tr.scrollIntoView({ block: "nearest" });
  }
  // A page's own drawer (position, document): same panel, the page fills the body.
  function showDrawer(title, sub, build) {
    selectedId = null; drawerKind = "custom"; $("dNav").hidden = true;
    $("dName").textContent = title; $("dSub").textContent = sub || "";
    var body = $("dBody"); body.innerHTML = "";
    build(body); body.scrollTop = 0;
    $("drawer").hidden = false;
  }
  // hideDrawer: just hide (page switches, sign-out). closeDrawer: the user closed it, so the
  // page that owns a custom drawer gets to tidy up (clear its selection, reset the hash).
  function hideDrawer() {
    selectedId = null; drawerKind = null; $("drawer").hidden = true; $("dNav").hidden = true;
    document.querySelectorAll("tr.selected").forEach(function (tr) { tr.classList.remove("selected"); });
  }
  function closeDrawer() {
    var wasCustom = drawerKind === "custom";
    hideDrawer();
    if (wasCustom && currentPage && pages[currentPage].drawerClosed) pages[currentPage].drawerClosed();
  }
  // Open an applicant from another page: switch to Applications and show the drawer.
  function openApplicant(id) {
    if (currentPage !== "applications") go("#/applications");
    if (appById[id]) openDrawer(id);
  }
  // One entry per other application: date, position, earlier or later, stage, and for admin and
  // HR the outcome reason, a due follow-up and the latest note. Managers see date, position and
  // stage only, as the curated view allows.
  function otherApplications(a) {
    var box = el("div", "sec others");
    var n = a.dups.length;
    box.appendChild(el("h3", null, (n === 1 ? "Another application" : n + " other applications") + " from this person (same email or phone)"));
    var ul = el("ul", "log");
    a.dups.forEach(function (o) {
      var li = el("li");
      var head = el("div");
      var link = el("a", null, fmtDate(o.when) + " · " + (o.positionText || "no position")); link.href = "#";
      link.addEventListener("click", function (e) { e.preventDefault(); openDrawer(o.id); });
      head.appendChild(link);
      head.appendChild(el("span", "when", " · " + (o.when < a.when ? "earlier" : "later") + (o.location ? " · " + o.location : "")));
      if (o.lead) { var star = el("span", "lead", " ★"); star.title = "Good lead" + (o.lead.reason ? ": " + o.lead.reason : ""); head.appendChild(star); }
      li.appendChild(head);
      var how = stageName(o.stageId);
      if (staff && o.outcomeReasonId != null && reasonById[o.outcomeReasonId]) how += " · " + reasonById[o.outcomeReasonId].label;
      if (o.assignedTo) how += " · sent to " + o.assignedTo;
      if (staff && o.followUp) how += " · " + followText(o.followUp);
      li.appendChild(el("div", "meta", how));
      if (staff && o.noteLog && o.noteLog.length) {
        var last = o.noteLog[0], text = last.body.length > 200 ? last.body.slice(0, 200).trim() + "…" : last.body;
        var q = el("div", "note-body others-note", "“" + text + "”");
        li.appendChild(q);
        li.appendChild(el("div", "when", (last.carriedOver ? "Earlier notes" : "Latest note, " + fmtDate(last.at) + " · " + noteAuthor(last)) + (o.noteLog.length > 1 ? " · " + o.noteLog.length + " notes in all" : "")));
      }
      ul.appendChild(li);
    });
    box.appendChild(ul);
    return box;
  }
  function kv(dl, k, v, link) {
    if (!v) return;
    dl.appendChild(el("dt", null, k));
    var dd = el("dd");
    link = link ? safeHref(link, true) : "";
    if (link) { var a = el("a", null, v); a.href = link; if (/^https?:/.test(link)) { a.target = "_blank"; a.rel = "noopener"; } dd.appendChild(a); } else dd.textContent = v;
    dl.appendChild(dd);
  }
  function section(body, title) { var sec = el("div", "sec"); sec.appendChild(el("h3", null, title)); body.appendChild(sec); return sec; }

  // Staff read the cleaned answers through the form's field_map; managers get the same facts
  // pre-extracted by the view.
  function detailsFromAnswers(a, answers) {
    var f = formById[a.formId]; var fm = a.origin === "manual" ? MANUAL_FIELD_MAP : ((f && f.field_map) || {}); var es = a.language === "es" && a.origin !== "manual";
    var get = function (key) { var q = fm[key]; return q && typeof q === "string" ? answers[q] : undefined; };
    var txt = function (key, lang) { var t = toText(get(key)); return lang && es ? firstLang(t) : t; };
    var employers = (fm.employers || []).map(function (e) {
      return { employer: toText(answers[e.name]), location: toText(answers[e.location]), title: toText(answers[e.title]), start: toText(answers[e.start]), end: toText(answers[e.end]), reason: toText(answers[e.reason]), responsibilities: toText(answers[e.responsibilities]) };
    }).filter(function (e) { return e.employer || e.title; });
    return {
      altPhone: txt("phone_alt"), phoneType: txt("phone_type", true), contactMethod: txt("contact_method", true),
      education: txt("education", true), skills: txt("relevant_skills"), workedBefore: txt("worked_before", true), appliedBefore: txt("applied_before", true),
      student: txt("student", true), forklift: txt("forklift", true), herbicide: txt("herbicide_licence", true), licenceClass: txt("licence_class"), portfolioLink: txt("portfolio_link").trim(),
      manualNotes: typeof answers.manual_notes === "string" ? answers.manual_notes : "",
      certifications: txt("certifications"), workedBeforeDetails: txt("worked_before_details"), appliedBeforeDetails: txt("applied_before_details"), otherQualifications: txt("other_qualifications"),
      employers: employers
    };
  }

  function renderDrawer() {
    var a = appById[selectedId]; if (!a) return;
    $("dName").textContent = a.name;
    var manual = a.origin === "manual";
    $("dSub").textContent = (manual ? "Received " + fmtDate(a.when) + " · Manual entry" : "Applied " + fmtDateTime(a.when) + " · " + a.form + " form") + (a.location ? " · " + a.location : "");
    var body = $("dBody"); body.innerHTML = "";
    if (manual) {
      var badge = el("div", "notice-inline");
      badge.appendChild(formTag(a));
      badge.appendChild(document.createTextNode(" Paper application typed in" + (a.enteredBy ? " by " + (profileNames[a.enteredBy] || "a removed user") : "") + (a.enteredAt ? " on " + fmtDateTime(a.enteredAt) : "") + ". The scan is under Files."));
      body.appendChild(badge);
    }

    // This person applied before and that application is a good lead: say so up front.
    if (!a.lead && a.leadDups && a.leadDups.length) {
      a.leadDups.forEach(function (o) {
        var note = el("div", "notice-inline");
        note.appendChild(el("span", "lead", "★"));
        note.appendChild(document.createTextNode(" Flagged as a good lead on an earlier application: "));
        var open = el("a", null, fmtDate(o.when) + ", " + (o.positionText || "no position")); open.href = "#";
        open.addEventListener("click", function (e) { e.preventDefault(); openDrawer(o.id); });
        note.appendChild(open);
        if (o.lead.reason) note.appendChild(document.createTextNode(". " + o.lead.reason));
        body.appendChild(note);
      });
    }

    // Other applications from the same person (same email or phone), at the top so what happened
    // last time is the first thing read (2026-12-04; before, a plain list near the bottom).
    if (a.dups && a.dups.length) body.appendChild(otherApplications(a));

    // Review / status
    var sec = section(body, staff ? "Review" : "Status");
    var rv = el("div", "review");
    if (staff) {
      var l1 = el("label", null, "Status"); l1.appendChild(statusControl(a)); rv.appendChild(l1);
      if (isOutcomeStage(a.stageId) && reasons.length) rv.appendChild(reasonControl(a));
      rv.appendChild(leadControl(a));
      var l2 = el("label", null, "Sent to / hiring manager"); var inp = el("input"); inp.type = "text"; inp.value = a.assignedTo; inp.placeholder = "Name of the manager you passed this to";
      // Suggest the names already used, and keep one spelling: a name typed with different
      // capitals or spaces is saved as the spelling already in use. A different name that
      // starts like one in use gets a hint, so "Mike" and "Mike R." are noticed before saving.
      var names = sentToNames(), dl = el("datalist"); dl.id = "sentToNames";
      names.forEach(function (n) { var o = el("option"); o.value = n; dl.appendChild(o); });
      inp.setAttribute("list", dl.id); inp.autocomplete = "off";
      var near = el("span", "hint"); near.hidden = true;
      inp.addEventListener("input", function () {
        var v = squash(inp.value), first = v.split(" ")[0].toLowerCase();
        var same = names.filter(function (n) { return n.toLowerCase() === v.toLowerCase(); });
        var like = first.length >= 2 && !same.length ? names.filter(function (n) { return n.toLowerCase().split(" ")[0] === first || n.toLowerCase().indexOf(v.toLowerCase()) === 0; }) : [];
        near.hidden = !like.length;
        near.textContent = like.length ? "Already used: " + like.slice(0, 3).join(", ") + ". Pick it from the list to keep one spelling." : "";
      });
      inp.addEventListener("change", function () {
        var v = canonicalSentTo(inp.value, names); inp.value = v; near.hidden = true;
        saveStatusFields(a.id, { assigned_to: v || null });
      });
      l2.appendChild(inp); l2.appendChild(dl); l2.appendChild(near); rv.appendChild(l2);
      var l4 = el("label", null, "Tags (comma separated)"); var tg = el("input"); tg.type = "text"; tg.value = a.tags.join(", "); tg.placeholder = "spring, bilingual, CDL";
      tg.addEventListener("change", function () { var tags = tg.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean); saveStatusFields(a.id, { tags: tags }); }); l4.appendChild(tg); rv.appendChild(l4);
      rv.appendChild(followControl(a));
      rv.appendChild(interviewControl(a));
      rv.appendChild(notesBlock(a));
      var sv = el("div", "saving"); sv.id = "savingNote"; rv.appendChild(sv);
      var hist = el("ul", "history"); hist.id = "historyList"; hist.appendChild(el("li", null, "Loading history…")); rv.appendChild(hist);
    } else {
      var dl0 = el("dl", "kv");
      var dd = el("dd"); dd.appendChild(statusControl(a)); dl0.appendChild(el("dt", null, "Status")); dl0.appendChild(dd);
      kv(dl0, "Since", a.stageSince ? fmtDateTime(a.stageSince) : "");
      kv(dl0, "Sent to", a.assignedTo);
      kv(dl0, "Good lead", a.lead ? "Yes. HR flagged this applicant to follow up later." : "");
      rv.appendChild(dl0);
    }
    sec.appendChild(rv);

    // Contact log (staff): right under the review, since who was reached and when is what HR
    // checks first (moved up from below Referral, 2026-11-19).
    if (staff) {
      sec = section(body, "Contact log"); sec.id = "contactSec";
      var log = el("ul", "log"); log.id = "contactList"; log.appendChild(el("li", "hint", "Loading…")); sec.appendChild(log);
      sec.appendChild(contactForm(a));
      if (window.RR && RR.summary) RR.summary.translator(sec, a);
    }

    // Files and links: near the top, since the resume and the PDF are what gets sent on
    // (moved up from below Employment history, 2026-11-19).
    filesSection(body, a, manual);

    // Summary by Claude (Phase 9b, summary.js): staff only; managers never see a summary.
    if (staff) {
      sec = section(body, "Summary"); sec.id = "summarySec";
      if (window.RR && RR.summary) RR.summary.render(sec, a);
      else sec.appendChild(el("div", "hint", "The summary module did not load. Reload the page."));
    }

    // Contact
    sec = section(body, "Contact");
    if (a.contactPurged) sec.appendChild(el("p", "hint", "Email and phone were removed after six months (contact-detail retention). The original submission in Jotform still has them."));
    var dl = el("dl", "kv"); dl.id = "contactKv";
    kv(dl, "Email", a.email, a.email ? "mailto:" + a.email : null);
    kv(dl, "Phone", a.phone, a.phone ? "tel:" + digits(a.phone) : null);
    kv(dl, "City", [a.city, a.state].filter(Boolean).join(", "));
    sec.appendChild(dl);

    // Application
    sec = section(body, "Application");
    dl = el("dl", "kv"); dl.id = "applicationKv";
    kv(dl, "Location", a.location); kv(dl, "Position", a.positionText);
    if (a.positionTitle && a.positionTitle !== a.positionText) kv(dl, "Matched opening", a.positionTitle);
    kv(dl, "Heard from", a.source + (a.sourceDetail ? " (" + a.sourceDetail + ")" : "")); kv(dl, "Referred by", a.referredBy);
    kv(dl, "Can start", fmtDay(a.availableStart));
    sec.appendChild(dl);
    if (a.curated) fillDetails(a.curated);

    // Employment history placeholder (filled by fillDetails)
    sec = section(body, "Employment history"); sec.id = "employmentSec";
    sec.appendChild(el("div", "hint", staff ? "Loading…" : "None given."));
    if (a.curated) fillEmployment(a.curated.employers);
    // Managers: the English translation of answers they can already read, when a summary made one.
    if (!staff && a.curated && a.curated.translation && a.curated.translation.length && window.RR && RR.summary) {
      sec = section(body, "English translation");
      RR.summary.managerTranslation(sec, a.curated.translation);
    }

    if (staff) {
      // Offers (never a wage) and referral bonus tracking
      sec = section(body, "Offers"); sec.id = "offersSec";
      sec.appendChild(el("div", "hint", "Loading…"));
      sec = section(body, "Referral"); sec.id = "referralSec";
      sec.appendChild(el("div", "hint", "Loading…"));
      // Manager feedback (read)
      sec = section(body, "Manager feedback"); sec.id = "feedbackSec";
      sec.appendChild(el("div", "hint", "Loading…"));
      // Full application: every answer, open by default; a click on the heading folds it away.
      sec = el("details", "sec fold"); sec.id = "answersSec"; sec.open = true;
      var sum = el("summary"); sum.appendChild(el("h3", null, "Full application")); sum.appendChild(el("span", "fold-count", ""));
      sec.appendChild(sum); body.appendChild(sec);
      sec.appendChild(el("div", "hint", "Loading…"));
      loadStaffDetails(a);
      deleteSection(body, a);
    } else if (role === "manager") {
      sec = section(body, "Your feedback"); sec.id = "feedbackSec";
      sec.appendChild(el("div", "hint", "Loading…"));
      loadManagerFeedback(a);
    }
    body.scrollTop = 0;
  }

  // Delete (admin and HR, 2026-12-04): for spam, tests and duplicates. Status, notes, contacts,
  // offers and files go with it; the database logs the deletion (no name) so the daily purge
  // removes the files from Storage, and a Jotform submission is never imported again. Not for
  // real applicants who were not hired: move those to a stage.
  // Since 2026-12-09 one window does it for one application (from the drawer) or for the ones
  // ticked in the list, and it can delete the submission from Jotform as well (below).
  function deleteSection(body, a) {
    var sec = el("details", "sec fold danger-fold");
    var sum = el("summary"); sum.appendChild(el("h3", null, "Delete")); sec.appendChild(sum); body.appendChild(sec);
    sec.appendChild(el("p", "hint", "For spam, tests and duplicates only. A real applicant who was not picked goes to a stage such as Not selected, so the reports stay right. Deleting removes the application with its status, notes, contact log, offers and files" +
      (a.origin === "manual" ? "." : "; the submission stays in Jotform and will not be imported again" + (role === "admin" ? ", unless you choose to delete it there too." : "."))));
    var b = el("button", "btn small danger", "Delete this application…"); b.type = "button";
    b.addEventListener("click", function () { openDeleteModal([a]); });
    sec.appendChild(b);
  }

  // ---------- Delete window (staff) ----------
  // Lists what is about to go and asks once. Unticked, "Also delete from Jotform" leaves the
  // submission in Jotform (the tracker never imports it again) and the rows are deleted from
  // here, as before. Ticked, the applications that came through Jotform go to the Edge Function
  // recruiting-jotform-delete, which deletes the submission in Jotform first (for good: a
  // delete through Jotform's API skips its Trash) and then the application here; when Jotform refuses,
  // nothing is deleted, here or there. Applications typed in from paper only leave the tracker.
  // The Jotform box is for admins only (2026-12-09: that delete is permanent); HR delete from the
  // tracker alone and are told the submission stays. The function refuses anyone else as well.
  var DELETE_MAX = 50, DELETE_FN = "recruiting-jotform-delete", DELETE_FN_PART = 10;
  var delList = [], delBusy = false;
  function fromJotform(a) { return a.origin !== "manual" && !!a.submissionId; }
  function openDeleteModal(list) {
    if (!staff || !list.length) return;
    if (list.length > DELETE_MAX) { notice("Delete at most " + DELETE_MAX + " applications at a time; " + list.length + " are selected."); return; }
    delList = list.slice(); delBusy = false;
    $("delJotform").checked = false;
    drawDeleteModal("");
    $("delModal").hidden = false;
    $("delCancel").focus();
  }
  function closeDeleteModal() { if (delBusy) return; $("delModal").hidden = true; delList = []; }
  function drawDeleteModal(note) {
    var n = delList.length, jot = delList.filter(fromJotform).length;
    $("delTitle").textContent = n === 1 ? "Delete this application?" : "Delete " + n + " applications?";
    var ul = $("delList"); ul.innerHTML = "";
    delList.forEach(function (a) {
      var li = el("li");
      li.appendChild(el("strong", null, a.name));
      li.appendChild(el("span", "meta", [a.positionTitle || a.positionText, a.location, fmtDate(a.when), stageName(a.stageId), a.origin === "manual" ? "typed in from paper" : ""].filter(Boolean).join(" · ")));
      ul.appendChild(li);
    });
    $("delWhat").textContent = (n === 1 ? "It goes" : "Each one goes") + " with its status, notes, contact log, offers and files. This cannot be undone in the tracker.";
    var box = jot > 0 && role === "admin";
    $("delJotformBox").hidden = !box; $("delJotformHint").hidden = !box;
    $("delJotformStays").hidden = !(jot > 0 && !box);
    $("delJotformHint").classList.toggle("warn", $("delJotform").checked);
    $("delJotformLabel").textContent = jot === n ? "Also delete " + (n === 1 ? "it" : "them") + " from Jotform" : "Also delete from Jotform the " + jot + " that came in through it";
    $("delGo").textContent = n === 1 ? "Delete" : "Delete " + n + " applications";
    $("delNote").textContent = note || ""; $("delNote").hidden = !note;
  }
  function jotformProblem(x) {
    if (x.jotform === "wrong_form") return "left alone, because in Jotform it belongs to a different form than the tracker has it under.";
    if (x.jotform === "deleted" || x.jotform === "already_trashed" || x.jotform === "not_found") return "it left Jotform, but the tracker did not delete it. Delete it here again.";
    return "Jotform did not delete it, so it is still here" + (x.reason ? " (" + x.reason + ")." : ".");
  }
  async function runDelete() {
    if (delBusy || !delList.length) return;
    var list = delList.slice(), withJotform = role === "admin" && !$("delJotformBox").hidden && $("delJotform").checked;
    var jot = withJotform ? list.filter(fromJotform) : [];
    var plain = withJotform ? list.filter(function (a) { return !fromJotform(a); }) : list;
    delBusy = true;
    var go = $("delGo"), controls = [go, $("delCancel"), $("delClose"), $("delJotform")];
    controls.forEach(function (c) { c.disabled = true; });
    var gone = Object.create(null), inJotform = 0, problems = [], stopped = false, done = 0;
    function progress() { go.textContent = list.length === 1 ? "Deleting…" : "Deleting " + done + " of " + list.length + "…"; }
    progress();
    // Jotform first: when Jotform refuses, nothing is deleted anywhere.
    for (var i = 0; i < jot.length && !stopped; i += DELETE_FN_PART) {
      var part = jot.slice(i, i + DELETE_FN_PART);
      var r = await sb.functions.invoke(DELETE_FN, { body: { application_ids: part.map(function (a) { return a.id; }) } });
      var d = r.data;
      if (r.error && r.error.context && typeof r.error.context.json === "function") { try { d = await r.error.context.json(); } catch (e) { d = null; } }
      if (r.error || !d || !Array.isArray(d.results)) {
        stopped = true; problems.push("The tracker could not ask Jotform: " + ((d && d.error) || errText(r.error)) + ".");
        break;
      }
      d.results.forEach(function (x) {
        var a = appById[x.id], who = a ? a.name : "One application";
        if (x.tracker === "deleted") { gone[x.id] = true; inJotform++; }
        else if (x.tracker === "missing") gone[x.id] = true;   // someone else deleted it first
        else if (x.jotform === "refused" && !stopped) {
          stopped = true;
          problems.push(/read but not delete/.test(x.reason || "")
            ? "Jotform refused: the key the tracker holds can read but not delete. An admin needs to store a Jotform key with full access before this works. Until then, untick the box to delete from the tracker only."
            : "Jotform rejected the tracker’s key, so nothing could be deleted there. An admin needs to check the Jotform key. Until then, untick the box to delete from the tracker only.");
        } else if (x.jotform === "limit" && !stopped) { stopped = true; problems.push("Jotform’s daily limit of calls is used up. Try again tomorrow, or untick the box to delete from the tracker only."); }
        else if (x.jotform !== "skipped" && x.jotform !== "refused" && x.jotform !== "limit") problems.push(who + ": " + jotformProblem(x));
      });
      if (d.stopped) stopped = true;
      done += part.length; progress();
    }
    // Then the ones that only leave the tracker.
    for (var k = 0; k < plain.length && !stopped; k += DELETE_MAX) {
      var ids = plain.slice(k, k + DELETE_MAX).map(function (a) { return a.id; });
      var del = await sb.from("applications").delete().in("id", ids).select("id");
      if (del.error) { stopped = true; problems.push("Could not delete from the tracker: " + errText(del.error) + "."); break; }
      (del.data || []).forEach(function (row) { gone[row.id] = true; });
      var left = ids.length - (del.data || []).length;
      if (left) problems.push(left + (left === 1 ? " application was" : " applications were") + " not deleted: the database refused (only admins and HR can delete).");
      done += ids.length; progress();
    }
    var goneIds = Object.keys(gone), n = goneIds.length;
    if (n) {
      apps = apps.filter(function (x) { return !gone[x.id]; });
      goneIds.forEach(function (id) { delete appById[id]; delete picked[id]; });
      if (selectedId && gone[selectedId]) hideDrawer();
      render();
    }
    var said = !n ? "" : (n === 1 ? (list.length === 1 ? list[0].name : "1 application") + " was deleted" : n + " applications were deleted") +
      (!inJotform ? "." : inJotform === n ? ", and " + (n === 1 ? "is" : "are") + " gone from Jotform too." : "; " + inJotform + " of them " + (inJotform === 1 ? "is" : "are") + " gone from Jotform too.");
    delBusy = false; controls.forEach(function (c) { c.disabled = false; });
    delList = list.filter(function (a) { return !gone[a.id]; });
    if (!problems.length) { $("delModal").hidden = true; delList = []; notice(said || "Nothing was deleted."); return; }
    var note = (said || "Nothing was deleted.") + " " + problems.join(" ");
    if (!delList.length) { $("delModal").hidden = true; notice(note); return; }
    drawDeleteModal(note);   // what is left stays listed, with the reason
  }

  function filesSection(body, a, manual) {
    var sec = section(body, "Files and links");
    var links = el("div", "links");
    a.files.forEach(function (f) { links.appendChild(fileButton(f, fileLabel(f))); });
    if (!a.files.length) links.appendChild(el("div", "meta", a.filesPurged ? "Files were removed after six months (retention). The original submission in Jotform still has them." : manual ? "No scan or resume attached." : "No resume uploaded."));
    var pl = el("span"); pl.id = "portfolioLink"; links.appendChild(pl);
    if (safeHref(a.jotformUrl)) { var jl = el("a", null, "Open in Jotform inbox"); jl.href = a.jotformUrl; jl.target = "_blank"; jl.rel = "noopener"; links.appendChild(jl); }
    sec.appendChild(links);
    var dlWrap = el("div", "links");
    var dl2 = el("button", "btn small", "Download application (PDF)"); dl2.type = "button";
    dl2.title = "A printable copy of this application built from the tracker's data, named " + (window.RR && RR.applicationPdf ? RR.applicationPdf.fileName(a.name) : "Last-First-application.pdf") + ". Send it to the hiring manager with the resume.";
    dl2.addEventListener("click", function () { downloadApplication(a.id, dl2); });
    dlWrap.appendChild(dl2);
    sec.appendChild(dlWrap);
    return sec;
  }

  // Good lead (staff): a button until flagged, then the reason and dates with Save and Remove.
  function leadControl(a) {
    var box = el("div", "lead-box" + (a.lead ? " on" : ""));
    var today = ymd(new Date()), cap = leadCap(a);
    if (!a.lead && cap < today) { box.appendChild(el("div", "hint", "This application is more than twelve months old, so it cannot be kept as a good lead.")); return box; }
    var form = el("form", "review");
    var head = el("div", "lead-head");
    if (a.lead) {
      head.appendChild(el("span", "lead", "★"));
      head.appendChild(document.createTextNode(" Good lead" + (a.lead.flaggedAt ? " · flagged " + fmtDate(a.lead.flaggedAt) : "") + (a.lead.flaggedBy ? " by " + (profileNames[a.lead.flaggedBy] || "a removed user") : "")));
    } else {
      var flag = el("button", "btn small", "☆ Flag as a good lead"); flag.type = "button";
      flag.title = "Someone worth calling back later, whatever happened with this application";
      flag.addEventListener("click", function () { form.hidden = false; flag.hidden = true; reason.focus(); });
      head.appendChild(flag);
      form.hidden = true;
    }
    box.appendChild(head);
    var lr = el("label", null, "Why they are worth following up (HR and admin only)"); var reason = el("textarea"); reason.required = true; reason.maxLength = 500; reason.style.minHeight = "48px";
    reason.value = a.lead ? a.lead.reason : ""; reason.placeholder = "Experienced crew lead; no opening until spring"; lr.appendChild(reason); form.appendChild(lr);
    var row = el("div", "row");
    var keepMin = a.lead && a.lead.keepUntil && a.lead.keepUntil < today ? a.lead.keepUntil : today;
    var lv = el("label", null, "Revisit around (optional)"); var revisit = el("input"); revisit.type = "date"; revisit.value = a.lead ? a.lead.revisitOn : ""; lv.appendChild(revisit); row.appendChild(lv);
    var lk = el("label", null, "Keep contact details until"); var keep = el("input"); keep.type = "date"; keep.required = true; keep.min = keepMin; keep.max = cap; keep.value = a.lead && a.lead.keepUntil ? a.lead.keepUntil : cap; lk.appendChild(keep); row.appendChild(lk);
    form.appendChild(row);
    form.appendChild(el("div", "hint", (a.contactPurged ? "Email and phone were already removed, so the flag only marks the record. " : "A good lead keeps its email, phone and files past the usual six months, until the date above (at most " + fmtDay(cap) + ", twelve months after applying). ") + "After that date the flag clears itself."));
    var btns = el("div", "row");
    var save = el("button", "btn small", a.lead ? "Save" : "Flag as a good lead"); save.type = "submit"; btns.appendChild(save);
    if (a.lead) {
      var rm = el("button", "link", "Remove flag"); rm.type = "button";
      rm.addEventListener("click", function () {
        if (!confirm("Remove the good-lead flag from " + a.name + "? The reason is deleted, and the six-month retention applies to the contact details and files again.")) return;
        saveLead(a.id, { is_lead: false });
      });
      btns.appendChild(rm);
    } else {
      var cancel = el("button", "link", "Cancel"); cancel.type = "button";
      cancel.addEventListener("click", function () { form.hidden = true; head.firstChild.hidden = false; });
      btns.appendChild(cancel);
    }
    form.appendChild(btns);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var why = reason.value.trim(); if (!why) { reason.focus(); return; }
      saveLead(a.id, { is_lead: true, lead_reason: why, lead_revisit_on: revisit.value || null, lead_keep_until: keep.value || null });
    });
    box.appendChild(form);
    return box;
  }

  function fillDetails(d) {
    var c = $("contactKv"), ap = $("applicationKv"); if (!c || !ap) return;
    kv(c, "Alternate phone", d.altPhone, d.altPhone ? "tel:" + digits(d.altPhone) : null);
    kv(c, "Phone type", d.phoneType);
    kv(c, "Prefers", d.contactMethod);
    kv(ap, "Education", d.education); kv(ap, "Worked here before", d.workedBefore); kv(ap, "Earlier Rexius work", d.workedBeforeDetails); kv(ap, "Applied before", d.appliedBefore); kv(ap, "Earlier application", d.appliedBeforeDetails);
    kv(ap, "Student", d.student); kv(ap, "Forklift", d.forklift); kv(ap, "Herbicide licence", d.herbicide); kv(ap, "Driver licence class", d.licenceClass);
    kv(ap, "Skills", d.skills);
    kv(ap, "Licences and certifications", d.certifications); kv(ap, "Other qualifications", d.otherQualifications);
    kv(ap, "Notes from the paper form", d.manualNotes);
    var pl = $("portfolioLink");
    if (pl && d.portfolioLink) { var link = el("a", null, "Portfolio link"); link.href = /^https?:/.test(d.portfolioLink) ? d.portfolioLink : "https://" + d.portfolioLink; link.target = "_blank"; link.rel = "noopener"; pl.appendChild(link); }
  }
  function fillEmployment(employers) {
    var sec = $("employmentSec"); if (!sec) return;
    sec.querySelectorAll(".hint, .jobs").forEach(function (n) { n.remove(); });
    employers = (employers || []).filter(function (e) { return e.employer || e.title; });
    if (!employers.length) { sec.appendChild(el("div", "hint", "None given.")); return; }
    var wrap = el("div", "jobs");
    employers.forEach(function (e) {
      var j = el("div", "job");
      j.appendChild(el("div", null, [e.title, e.employer].filter(Boolean).join(" at ")));
      var when = [e.start, e.end || "present"].filter(Boolean).join(" – ");
      j.appendChild(el("div", "meta", [e.location, when].filter(Boolean).join(" · ")));
      if (e.responsibilities) j.appendChild(el("div", "resp", e.responsibilities));
      if (e.reason) j.appendChild(el("div", "meta", "Left: " + e.reason));
      wrap.appendChild(j);
    });
    sec.appendChild(wrap);
  }

  async function loadStaffDetails(a) {
    var id = a.id;
    var r = await Promise.all([
      sb.from("applications").select("answers").eq("id", id).single(),
      sb.from("status_history").select("id, from_stage_id, to_stage_id, changed_by, changed_at").eq("application_id", id).order("changed_at", { ascending: false }),
      sb.from("contacts").select(CONTACT_COLS).eq("application_id", id).order("at", { ascending: false }),
      sb.from("manager_feedback").select("id, manager_user_id, verdict, note, at").eq("application_id", id).order("at", { ascending: false }),
      sb.from("offers").select(OFFER_COLS).eq("application_id", id).order("offered_at", { ascending: false }),
      sb.from("referrals").select("id, application_id, referrer_name, referrer_employee, hired, bonus_paid_at, notes").eq("application_id", id).maybeSingle()
    ]);
    if (selectedId !== id) return; // user moved on
    var answers = (r[0].data && r[0].data.answers) || {};
    if (r[0].error) notice("Could not load the full application: " + errText(r[0].error));
    var d = detailsFromAnswers(a, answers);
    fillDetails(d); fillEmployment(d.employers);
    renderHistory(r[1].data || [], r[1].error);
    renderContacts(r[2].data || [], r[2].error);
    renderFeedbackList(r[3].data || [], r[3].error);
    renderOffers(a, r[4].data || [], r[4].error);
    renderReferral(a, r[5].data || null, r[5].error);
    renderAnswers(a, answers);
  }

  // ---------- Offers (staff). No pay field exists and none may be added (CLAUDE.md section 5). ----------
  var OFFER_COLS = "id, position_id, offered_at, outcome, responded_at, notes, created_by, created_at";
  var OUTCOME_LABEL = { pending: "Pending", accepted: "Accepted", declined: "Declined", withdrawn: "Withdrawn" };
  function positionSelect(selectedId, allowNone) {
    var sel = el("select");
    if (allowNone) { var o0 = el("option", null, "No position"); o0.value = ""; sel.appendChild(o0); }
    var groups = {};
    positions.forEach(function (p) { (groups[p.location] = groups[p.location] || []).push(p); });
    Object.keys(groups).sort().forEach(function (loc) {
      var og = el("optgroup"); og.label = loc;
      groups[loc].forEach(function (p) { var o = el("option", null, p.title + (p.status !== "open" ? " (" + p.status + ")" : "")); o.value = p.id; if (p.id === selectedId) o.selected = true; og.appendChild(o); });
      sel.appendChild(og);
    });
    return sel;
  }
  async function reloadOffers(a) {
    var r = await sb.from("offers").select(OFFER_COLS).eq("application_id", a.id).order("offered_at", { ascending: false });
    if (selectedId === a.id) renderOffers(a, r.data || [], r.error);
  }
  function renderOffers(a, rows, error) {
    var sec = $("offersSec"); if (!sec) return;
    sec.querySelectorAll(".hint, .log, .review").forEach(function (n) { n.remove(); });
    if (error) { sec.appendChild(el("div", "hint", "Could not load offers: " + errText(error))); return; }
    if (!rows.length) sec.appendChild(el("div", "hint", "No offer recorded. Offers never store a wage; put pay in the position's advertised range."));
    else {
      var ul = el("ul", "log");
      rows.forEach(function (o) {
        var li = el("li");
        var p = positionById[o.position_id];
        li.appendChild(el("div", "when", "Offered " + fmtDay(o.offered_at) + (p ? " · " + p.title + ", " + p.location : "") + (o.created_by && profileNames[o.created_by] ? " · by " + profileNames[o.created_by] : "")));
        var row = el("div", "row");
        var outcome = el("select", "small");
        Object.keys(OUTCOME_LABEL).forEach(function (k) { var opt = el("option", null, OUTCOME_LABEL[k]); opt.value = k; if (o.outcome === k) opt.selected = true; outcome.appendChild(opt); });
        var resp = el("input"); resp.type = "date"; resp.value = o.responded_at || ""; resp.title = "Responded on";
        var save = async function () {
          var patch = { outcome: outcome.value, responded_at: resp.value || null };
          if (patch.outcome !== "pending" && !patch.responded_at) { patch.responded_at = ymd(new Date()); resp.value = patch.responded_at; }
          var r = await sb.from("offers").update(patch).eq("id", o.id);
          if (r.error) { notice("Could not save the offer: " + errText(r.error)); return; }
          o.outcome = patch.outcome; o.responded_at = patch.responded_at;
        };
        outcome.addEventListener("change", save); resp.addEventListener("change", save);
        row.appendChild(outcome); row.appendChild(resp);
        var del = el("button", "link", "Remove"); del.type = "button";
        del.addEventListener("click", async function () {
          if (!confirm("Remove this offer record?")) return;
          var r = await sb.from("offers").delete().eq("id", o.id);
          if (r.error) { notice("Could not remove the offer: " + errText(r.error)); return; }
          reloadOffers(a);
        });
        row.appendChild(del);
        li.appendChild(row);
        if (o.notes) li.appendChild(el("div", "meta", o.notes));
        ul.appendChild(li);
      });
      sec.appendChild(ul);
    }
    var form = el("form", "review");
    var r1 = el("div", "row");
    var ld = el("label", null, "Offered on"); var dt = el("input"); dt.type = "date"; dt.value = ymd(new Date()); dt.required = true; ld.appendChild(dt); r1.appendChild(ld);
    var lp = el("label", null, "Position"); var ps = positionSelect(a.positionId, true); lp.appendChild(ps); r1.appendChild(lp);
    form.appendChild(r1);
    var r2 = el("div", "row");
    var lo = el("label", null, "Outcome"); var oc = el("select"); Object.keys(OUTCOME_LABEL).forEach(function (k) { var opt = el("option", null, OUTCOME_LABEL[k]); opt.value = k; oc.appendChild(opt); }); lo.appendChild(oc); r2.appendChild(lo);
    var lr = el("label", null, "Responded on"); var rd = el("input"); rd.type = "date"; lr.appendChild(rd); r2.appendChild(lr);
    form.appendChild(r2);
    var ln = el("label", null, "Notes (no pay figures)"); var nt = el("textarea"); nt.style.minHeight = "48px"; nt.placeholder = "Start date discussed, conditions, who made the offer"; ln.appendChild(nt); form.appendChild(ln);
    var btn = el("button", "btn small", "Record offer"); btn.type = "submit"; form.appendChild(btn);
    form.addEventListener("submit", async function (e) {
      e.preventDefault(); btn.disabled = true;
      var payload = { application_id: a.id, position_id: ps.value || null, offered_at: dt.value, outcome: oc.value, responded_at: rd.value || null, notes: nt.value.trim() || null, created_by: session.user.id };
      if (payload.outcome !== "pending" && !payload.responded_at) payload.responded_at = ymd(new Date());
      var r = await sb.from("offers").insert(payload);
      btn.disabled = false;
      if (r.error) { notice("Could not record the offer: " + errText(r.error)); return; }
      reloadOffers(a);
    });
    sec.appendChild(form);
  }

  // ---------- Referral (staff): one row per application ----------
  function renderReferral(a, row, error) {
    var sec = $("referralSec"); if (!sec) return;
    sec.querySelectorAll(".hint, .review").forEach(function (n) { n.remove(); });
    if (error) { sec.appendChild(el("div", "hint", "Could not load the referral: " + errText(error))); return; }
    if (!row && !a.referredBy && a.source.toLowerCase().indexOf("refer") < 0) {
      var hint = el("div", "hint", "Not a referral. ");
      var add = el("button", "link", "Record one anyway"); add.type = "button"; add.addEventListener("click", function () { renderReferralForm(a, null, sec, hint); }); hint.appendChild(add);
      sec.appendChild(hint); return;
    }
    renderReferralForm(a, row, sec, null);
  }
  function renderReferralForm(a, row, sec, replace) {
    if (replace) replace.remove();
    var form = el("form", "review");
    var r1 = el("div", "row");
    var l1 = el("label", null, "Referred by (as written)"); var name = el("input"); name.type = "text"; name.required = true; name.value = row ? row.referrer_name : (a.referredBy || ""); l1.appendChild(name); r1.appendChild(l1);
    var l2 = el("label", null, "Matched employee"); var emp = el("input"); emp.type = "text"; emp.placeholder = "Employee name as on payroll"; emp.value = row ? (row.referrer_employee || "") : ""; l2.appendChild(emp); r1.appendChild(l2);
    form.appendChild(r1);
    var r2 = el("div", "row");
    var l3 = el("label", "check"); var hired = el("input"); hired.type = "checkbox"; hired.checked = !!(row && row.hired); l3.appendChild(hired); l3.appendChild(document.createTextNode(" Hired")); r2.appendChild(l3);
    var l4 = el("label", null, "Bonus paid on"); var paid = el("input"); paid.type = "date"; paid.value = row ? (row.bonus_paid_at || "") : ""; l4.appendChild(paid); r2.appendChild(l4);
    form.appendChild(r2);
    var l5 = el("label", null, "Notes"); var nt = el("textarea"); nt.style.minHeight = "40px"; nt.value = row ? (row.notes || "") : ""; l5.appendChild(nt); form.appendChild(l5);
    var btns = el("div", "row");
    var btn = el("button", "btn small", row ? "Save referral" : "Record referral"); btn.type = "submit"; btns.appendChild(btn);
    var st = el("span", "saving"); btns.appendChild(st);
    if (row) { var del = el("button", "link", "Remove"); del.type = "button"; del.addEventListener("click", async function () { if (!confirm("Remove the referral record?")) return; var r = await sb.from("referrals").delete().eq("id", row.id); if (r.error) { notice("Could not remove: " + errText(r.error)); return; } renderReferral(a, null, null); }); btns.appendChild(del); }
    form.appendChild(btns);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      if (paid.value && !hired.checked) { st.textContent = "Tick Hired before recording a bonus payment."; return; }
      btn.disabled = true; st.textContent = "Saving…";
      var payload = { application_id: a.id, referrer_name: name.value.trim(), referrer_employee: emp.value.trim() || null, hired: hired.checked, bonus_paid_at: paid.value || null, notes: nt.value.trim() || null };
      var r = row ? await sb.from("referrals").update(payload).eq("id", row.id).select().single() : await sb.from("referrals").insert(payload).select().single();
      btn.disabled = false;
      if (r.error) { st.textContent = ""; notice("Could not save the referral: " + errText(r.error)); return; }
      row = r.data; btn.textContent = "Save referral"; st.textContent = "Saved";
      if (!form.querySelector("button.link")) { var del2 = el("button", "link", "Remove"); del2.type = "button"; del2.addEventListener("click", async function () { if (!confirm("Remove the referral record?")) return; var rr = await sb.from("referrals").delete().eq("id", row.id); if (rr.error) { notice("Could not remove: " + errText(rr.error)); return; } renderReferral(a, null, null); }); btns.appendChild(del2); }
    });
    sec.appendChild(form);
  }
  function renderHistory(rows, error) {
    var ul = $("historyList"); if (!ul) return; ul.innerHTML = "";
    if (error) { ul.appendChild(el("li", null, "Could not load history: " + errText(error))); return; }
    if (!rows.length) { ul.appendChild(el("li", null, "No stage changes yet.")); return; }
    rows.forEach(function (h) {
      var who = h.changed_by ? (profileNames[h.changed_by] || "a removed user") : "import";
      var what = h.from_stage_id ? stageName(h.from_stage_id) + " → " + stageName(h.to_stage_id) : "Applied";
      ul.appendChild(el("li", null, fmtDateTime(new Date(h.changed_at)) + " — " + what + " · " + who));
    });
  }
  var CONTACT_COLS = "id, kind, direction, summary, template_key, by_name, at, logged_at";
  var KIND_LABEL = { email: "Email", call: "Call", text: "Text", in_person: "In person" };
  // Notes (admin and HR, a log since 2026-12-04): a box to add one, then the notes, newest first.
  // A note the user wrote in the last 24 hours has Edit and Delete; the database holds the same
  // rule, so a page left open longer gets a plain refusal. Text typed and not added is kept per
  // application while the page is open, so closing the drawer or moving on loses nothing.
  var NOTE_REFUSED = "Only the person who wrote a note can change or delete it, and only for 24 hours after writing it.";
  function canChangeNote(n) { return session && n.createdBy === session.user.id && !n.carriedOver && Date.now() - n.at.getTime() < NOTE_EDIT_MS; }
  function notesBlock(a) {
    var wrap = el("div", "notes");
    var lab = el("label", null, "Notes (HR and admin only)");
    var ta = el("textarea"); ta.maxLength = 4000; ta.placeholder = "Interview impressions, follow-ups, anything worth remembering";
    ta.value = noteDrafts[a.id] || "";
    lab.appendChild(ta); wrap.appendChild(lab);
    var acts = el("div", "note-acts");
    var add = el("button", "btn small primary", "Add note"); add.type = "button";
    var hint = el("span", "hint", "");
    acts.appendChild(add); acts.appendChild(hint); wrap.appendChild(acts);
    var ul = el("ul", "log notes-log"); wrap.appendChild(ul);
    function showHint() {
      add.disabled = !ta.value.trim();
      hint.textContent = ta.value.trim() ? "Not added yet. Ctrl+Enter or Add note saves it." : "";
    }
    ta.addEventListener("input", function () { if (ta.value) noteDrafts[a.id] = ta.value; else delete noteDrafts[a.id]; showHint(); });
    ta.addEventListener("keydown", function (e) { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
    add.addEventListener("click", save);
    async function save() {
      var body = ta.value.trim(); if (!body || add.disabled) return;
      add.disabled = true; hint.textContent = "Saving…";
      // The draft is taken now, so a drawer redrawn while the note saves (another save finishing)
      // shows an empty box rather than the same text waiting to be added a second time.
      delete noteDrafts[a.id];
      var res = await sb.from("application_notes").insert({ application_id: a.id, body: body }).select(NOTE_COLUMNS).single();
      if (res.error) {
        if (!noteDrafts[a.id]) noteDrafts[a.id] = body;
        if (wrap.isConnected) showHint(); else if (selectedId === a.id) renderDrawer();
        notice("Could not add the note: " + errText(res.error)); return;
      }
      a.noteLog = sortNotes((a.noteLog || []).concat([noteFrom(res.data)])); finish(a);
      if (selectedId !== a.id) return;
      if (wrap.isConnected) { ta.value = ""; showHint(); draw(); }
      else renderDrawer();   // the drawer was redrawn meanwhile: show the note in the new one
    }
    function draw() {
      ul.innerHTML = "";
      if (!a.noteLog || !a.noteLog.length) { ul.appendChild(el("li", "hint", "No notes yet.")); return; }
      a.noteLog.forEach(function (n) {
        var li = el("li");
        var when = n.carriedOver ? "Earlier notes, last saved " + fmtDateTime(n.at) : fmtDateTime(n.at) + " · " + noteAuthor(n) + (n.editedAt ? " · edited" : "");
        var head = el("div", "when", when);
        var text = el("div", "note-body", n.body);
        li.appendChild(head); li.appendChild(text);
        if (canChangeNote(n)) {
          var ed = el("button", "link", "Edit"), del = el("button", "link", "Delete"); ed.type = del.type = "button";
          head.appendChild(document.createTextNode(" · ")); head.appendChild(ed);
          head.appendChild(document.createTextNode(" · ")); head.appendChild(del);
          ed.addEventListener("click", function () { editNote(li, text, n); });
          if (noteEdits[n.id] != null) editNote(li, text, n);   // a correction in progress before a redraw
          del.addEventListener("click", async function () {
            if (!confirm("Delete this note? It cannot be brought back.")) return;
            var r = await sb.from("application_notes").delete().eq("id", n.id).select("id");
            if (r.error) { notice("Could not delete the note: " + errText(r.error)); return; }
            if (!r.data || !r.data.length) { notice("The note was not deleted. " + NOTE_REFUSED); return; }
            a.noteLog = a.noteLog.filter(function (x) { return x.id !== n.id; }); finish(a); draw();
          });
        }
        ul.appendChild(li);
      });
    }
    function editNote(li, text, n) {
      var restoring = noteEdits[n.id] != null;
      var box = el("textarea"); box.maxLength = 4000; box.value = restoring ? noteEdits[n.id] : n.body;
      if (!restoring) noteEdits[n.id] = box.value;
      box.addEventListener("input", function () { noteEdits[n.id] = box.value; });
      var row = el("div", "note-acts");
      var ok = el("button", "btn small primary", "Save"), no = el("button", "btn small", "Cancel"); ok.type = no.type = "button";
      row.appendChild(no); row.appendChild(ok);
      text.replaceWith(box); li.appendChild(row);
      if (restoring) refocus(box); else box.focus();
      no.addEventListener("click", function () { delete noteEdits[n.id]; draw(); });
      ok.addEventListener("click", async function () {
        var body = box.value.trim(); if (!body) return;
        if (body === n.body) { delete noteEdits[n.id]; draw(); return; }
        ok.disabled = true;
        var r = await sb.from("application_notes").update({ body: body }).eq("id", n.id).select(NOTE_COLUMNS);
        ok.disabled = false;
        if (r.error) { notice("Could not save the note: " + errText(r.error)); return; }
        if (!r.data || !r.data.length) { delete noteEdits[n.id]; notice("The note was not changed. " + NOTE_REFUSED); draw(); return; }
        delete noteEdits[n.id];
        var fresh1 = noteFrom(r.data[0]);
        a.noteLog = sortNotes(a.noteLog.map(function (x) { return x.id === n.id ? fresh1 : x; })); finish(a); draw();
      });
    }
    showHint(); draw();
    return wrap;
  }
  var shownContacts = { id: null, rows: [] };   // the open application's log, for the no-answer count
  function renderContacts(rows, error) {
    var ul = $("contactList"); if (!ul) return; ul.innerHTML = "";
    shownContacts = { id: error ? null : selectedId, rows: error ? [] : rows };
    var cur = !error && appById[selectedId];
    if (cur) {
      var was = cur.noAnswer ? cur.noAnswer.n : 0; cur.noAnswer = noAnswerFrom(rows);
      if ((cur.noAnswer ? cur.noAnswer.n : 0) !== was) render();
    }
    if (error) { ul.appendChild(el("li", "hint", "Could not load the contact log: " + errText(error))); return; }
    if (!rows.length) { ul.appendChild(el("li", "hint", "No contact logged yet.")); return; }
    rows.forEach(function (c) {
      var li = el("li");
      // A backdated entry (logged more than a day after it happened) says when it was written.
      var at = new Date(c.at), logged = c.logged_at ? new Date(c.logged_at) : null;
      var late = logged && logged - at > 24 * 3600 * 1000 ? " · logged " + fmtDate(logged) : "";
      li.appendChild(el("div", "when", fmtDateTime(at) + " · " + (KIND_LABEL[c.kind] || c.kind) + ", " + c.direction + (c.by_name ? " · " + c.by_name : "") + late));
      li.appendChild(el("div", null, c.summary));
      ul.appendChild(li);
    });
  }
  // The log form stays folded behind "Log a contact" so the section reads as the log itself; it
  // opens in place, and folds again after a save or Cancel (2026-11-19).
  function contactForm(a) {
    var wrap = el("div", "contact-add");
    var open = el("button", "btn small", "+ Log a contact"); open.type = "button";
    var form = el("form", "review"); form.hidden = true;
    var row = el("div", "row");
    var lk = el("label", null, "Kind"); var kind = el("select");
    Object.keys(KIND_LABEL).forEach(function (k) { var o = el("option", null, KIND_LABEL[k]); o.value = k; kind.appendChild(o); }); lk.appendChild(kind); row.appendChild(lk);
    var ld = el("label", null, "Direction"); var dir = el("select");
    [["outbound", "We reached out"], ["inbound", "They reached out"]].forEach(function (p) { var o = el("option", null, p[1]); o.value = p[0]; dir.appendChild(o); }); ld.appendChild(dir); row.appendChild(ld);
    form.appendChild(row);
    // When it happened: filled in with now each time the form opens; change it for a contact
    // logged after the fact. The database refuses a future time (migration 20261118000100).
    var lw = el("label", null, "When"); var when = el("input"); when.type = "datetime-local"; when.required = true; lw.appendChild(when); form.appendChild(lw);
    var werr = el("div", "err"); form.appendChild(werr);
    var ls = el("label", null, "What happened"); var sum = el("textarea"); sum.required = true; sum.placeholder = "Left a voicemail about interview times"; sum.style.minHeight = "56px"; ls.appendChild(sum); form.appendChild(ls);
    var acts = el("div", "contact-acts");
    var cancel = el("button", "btn small", "Cancel"); cancel.type = "button";
    var btn = el("button", "btn small primary", "Log contact"); btn.type = "submit";
    acts.appendChild(cancel); acts.appendChild(btn); form.appendChild(acts);
    // Start from a message template (contact-templates.js); its id goes in template_key.
    var tmpl = window.RR && RR.contactTemplates ? RR.contactTemplates.attach(form, { app: a, myName: profile && profile.name, summary: sum, kind: kind }) : null;
    function localStamp(d) { var p = function (n) { return String(n).padStart(2, "0"); }; return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()); }
    var prefilled = "";
    function keep() { contactDrafts[a.id] = { kind: kind.value, dir: dir.value, when: when.value, prefilled: prefilled, summary: sum.value }; }
    function fold(show, draft) {
      form.hidden = !show; open.hidden = show; werr.textContent = "";
      // max is the end of today so a form left open a while is not refused by its own limit; the
      // check on save (and the database) catch a later time today.
      if (show) {
        var now = localStamp(new Date()); when.max = now.slice(0, 10) + "T23:59";
        if (tmpl) tmpl.opened();
        if (draft) { kind.value = draft.kind; dir.value = draft.dir; when.value = draft.when; prefilled = draft.prefilled; sum.value = draft.summary; refocus(sum); }
        else { when.value = prefilled = now; sum.focus(); }
        keep();
      } else { delete contactDrafts[a.id]; if (tmpl) tmpl.reset(); }
    }
    [kind, dir, when].forEach(function (f) { f.addEventListener("change", keep); });
    sum.addEventListener("input", keep);
    open.addEventListener("click", function () { fold(true); });
    cancel.addEventListener("click", function () { sum.value = ""; fold(false); });
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var summary = sum.value.trim(); if (!summary) return;
      // datetime-local has no zone: "YYYY-MM-DDTHH:MM" parses as this computer's local time.
      // Left at the time filled in when the form opened: use the moment of saving, to the second,
      // so the entry sorts after a "Called, no answer" logged a few seconds earlier.
      var at = !when.value || when.value === prefilled ? new Date() : new Date(when.value);
      werr.textContent = "";
      if (isNaN(at)) { werr.textContent = "Enter the date and time of the contact."; return; }
      if (at - Date.now() > 5 * 60 * 1000) { werr.textContent = "A contact cannot be in the future."; return; }
      btn.disabled = true;
      // Taken now, so a drawer redrawn while this saves does not offer the same contact again.
      var draft = contactDrafts[a.id]; delete contactDrafts[a.id];
      var res = await sb.from("contacts").insert({ application_id: a.id, kind: kind.value, direction: dir.value, summary: summary, template_key: tmpl ? tmpl.templateKey() : null, at: at.toISOString(), by_user_id: session.user.id, by_name: profile.name }).select(CONTACT_COLS);
      btn.disabled = false;
      if (res.error) {
        if (draft && !contactDrafts[a.id]) contactDrafts[a.id] = draft;
        if (!wrap.isConnected && selectedId === a.id) renderDrawer();
        notice("Could not log the contact: " + errText(res.error)); return;
      }
      sum.value = ""; fold(false);
      reloadContacts(a);   // checks the drawer still shows this application when the read returns
    });
    open.addEventListener("click", function () { quick.hidden = true; });
    cancel.addEventListener("click", function () { quick.hidden = false; });
    form.addEventListener("submit", function () { quick.hidden = false; });
    var quick = noAnswerControl(a);
    var top = el("div", "contact-top"); top.appendChild(open); top.appendChild(quick);
    wrap.appendChild(top); wrap.appendChild(form);
    if (contactDrafts[a.id]) { quick.hidden = true; fold(true, contactDrafts[a.id]); }   // open before a redraw
    return wrap;
  }

  // Called, no answer (2026-12-04): the commonest call HR makes, in one click. It logs an
  // outbound call dated now ("Called, no answer", with the try number when there were earlier
  // ones) and sets the application's follow-up to try again, replacing any follow-up already
  // set. "Then try again" picks the gap; a day that lands on a weekend moves to Monday. Undo
  // removes that log entry and puts the earlier follow-up back. Nothing else changes: the stage
  // stays where it is, even after several tries.
  var NO_ANSWER_KEY = "no_answer";
  // No-answer count (2026-12-04): "Called, no answer" entries since the last other contact
  // (a call that got through, an email, a reply), so a contact that reached the applicant starts
  // the count again. The list shows it as "2 tries" and the filter "No answer, 2+ tries" finds
  // them, only while the application is in an open stage: once it is closed or archived the
  // tries no longer need anyone. Read from the contact log, admin and HR only.
  var NO_ANSWER_FILTER_MIN = 2;
  function noAnswerFrom(contacts) {
    var rows = (contacts || []).slice().sort(function (x, y) { return x.at < y.at ? 1 : x.at > y.at ? -1 : 0; });
    var n = 0, last = null;
    for (var i = 0; i < rows.length && rows[i].template_key === NO_ANSWER_KEY; i++) { n++; if (!last) last = new Date(rows[i].at); }
    return n ? { n: n, last: last } : null;
  }
  function noAnswerTries(a) {
    if (!a.noAnswer) return 0;
    var st = stageById[a.stageId];
    return st && !st.is_terminal && !st.is_archive ? a.noAnswer.n : 0;
  }
  function noAnswerText(a) {
    var n = a.noAnswer ? a.noAnswer.n : 0;
    return n + (n === 1 ? " call" : " calls") + " with no answer since the last contact" + (a.noAnswer && a.noAnswer.last ? ", latest " + fmtDate(a.noAnswer.last) : "");
  }
  var NO_ANSWER_GAPS = [["tomorrow", 1], ["in 2 days", 2], ["in a week", 7], ["no follow-up", 0]];
  function workdayAfter(ymdText, n) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymdText);
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
    var dow = d.getUTCDay(); if (dow === 6) d.setUTCDate(d.getUTCDate() + 2); else if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  function ordinal(n) { var t = n % 100, u = n % 10; return n + (t >= 11 && t <= 13 ? "th" : u === 1 ? "st" : u === 2 ? "nd" : u === 3 ? "rd" : "th"); }
  function noAnswerControl(a) {
    var box = el("div", "no-answer");
    var btn = el("button", "btn small", "Called, no answer"); btn.type = "button";
    btn.title = "Log a call with no answer, dated now, and set a follow-up to try again";
    var lg = el("label", "inline", "then try again "); var gap = el("select");
    NO_ANSWER_GAPS.forEach(function (g) { var o = el("option", null, g[0]); o.value = String(g[1]); gap.appendChild(o); });
    gap.value = "2"; lg.appendChild(gap);
    box.appendChild(btn); box.appendChild(lg);
    btn.addEventListener("click", async function () {
      // Tries since the last other contact, the same count as the list's badge; from the drawer's
      // log when it is loaded, otherwise from what the list loaded.
      var since = shownContacts.id === a.id ? noAnswerFrom(shownContacts.rows) : a.noAnswer;
      var tries = (since ? since.n : 0) + 1;
      var days = +gap.value, today = oregonToday();
      var nextOn = days ? workdayAfter(today, days) : null;
      var prev = a.followUp ? { on: a.followUp.on, note: a.followUp.note } : null;
      btn.disabled = true;
      var ins = await sb.from("contacts").insert({ application_id: a.id, kind: "call", direction: "outbound", summary: "Called, no answer" + (tries > 1 ? " (" + ordinal(tries) + " try)." : "."), template_key: NO_ANSWER_KEY, at: new Date().toISOString(), by_user_id: session.user.id, by_name: profile.name }).select("id").single();
      btn.disabled = false;
      if (ins.error) { notice("Could not log the call: " + errText(ins.error)); return; }
      var contactId = ins.data.id;
      if (nextOn) saveFollowUp(a.id, { follow_up_on: nextOn, follow_up_note: "Call again: no answer on " + fmtDay(today) + (tries > 1 ? " (" + ordinal(tries) + " try)" : "") });
      if (selectedId === a.id) reloadContacts(a);
      notice("Logged a call with no answer for " + a.name + (tries > 1 ? " (" + ordinal(tries) + " try)." : ".") +
        (nextOn ? " Follow up on " + fmtDay(nextOn) + "." : "") + (tries >= 3 ? " Moving it to Not selected or Withdrawn is up to you; the reason \u201cCould not be reached\u201d fits." : ""),
        "Undo", async function () {
          clearNotice();
          var del = await sb.from("contacts").delete().eq("id", contactId).select("id");
          if (del.error || !del.data || !del.data.length) { notice("Could not undo the call: " + (del.error ? errText(del.error) : "it was already removed.")); return; }
          if (nextOn) {
            if (prev && prev.on >= oregonToday()) saveFollowUp(a.id, { follow_up_on: prev.on, follow_up_note: prev.note || null });
            else saveFollowUp(a.id, { follow_up_on: null });
          }
          if (selectedId === a.id) reloadContacts(a);
          if (prev && prev.on < oregonToday() && nextOn) notice("Undone. The earlier follow-up (due " + fmtDay(prev.on) + ") could not be put back because its day has passed; set a new one if it is still needed.");
        });
    });
    return box;
  }
  async function reloadContacts(a) {
    var r = await sb.from("contacts").select(CONTACT_COLS).eq("application_id", a.id).order("at", { ascending: false });
    if (selectedId === a.id) renderContacts(r.data || [], r.error);
  }
  var VERDICT_LABEL = { interested: "Interested", pass: "Pass", undecided: "Undecided" };
  function renderFeedbackList(rows, error) {
    var sec = $("feedbackSec"); if (!sec) return;
    sec.querySelectorAll(".hint, .log").forEach(function (n) { n.remove(); });
    if (error) { sec.appendChild(el("div", "hint", "Could not load feedback: " + errText(error))); return; }
    if (!rows.length) { sec.appendChild(el("div", "hint", "No manager has left feedback.")); return; }
    var ul = el("ul", "log");
    rows.forEach(function (f) {
      var li = el("li");
      li.appendChild(el("div", "when", fmtDateTime(new Date(f.at)) + " · " + (profileNames[f.manager_user_id] || "a removed user")));
      li.appendChild(el("div", null, (VERDICT_LABEL[f.verdict] || f.verdict) + (f.note ? " — " + f.note : "")));
      ul.appendChild(li);
    });
    sec.appendChild(ul);
  }
  async function loadManagerFeedback(a) {
    var res = await sb.from("manager_feedback").select("id, verdict, note, at").eq("application_id", a.id).eq("manager_user_id", session.user.id).order("at", { ascending: false }).limit(1);
    if (selectedId !== a.id) return;
    var sec = $("feedbackSec"); if (!sec) return;
    sec.querySelectorAll(".hint, .review").forEach(function (n) { n.remove(); });
    if (res.error) { sec.appendChild(el("div", "hint", "Could not load your feedback: " + errText(res.error))); return; }
    var existing = (res.data || [])[0] || null;
    var form = el("form", "review");
    var lv = el("label", null, "Verdict"); var sel = el("select");
    var o0 = el("option", null, "Choose…"); o0.value = ""; sel.appendChild(o0);
    Object.keys(VERDICT_LABEL).forEach(function (k) { var o = el("option", null, VERDICT_LABEL[k]); o.value = k; if (existing && existing.verdict === k) o.selected = true; sel.appendChild(o); });
    lv.appendChild(sel); form.appendChild(lv);
    var ln = el("label", null, "Note for HR"); var ta = el("textarea"); ta.value = existing ? (existing.note || "") : ""; ta.placeholder = "Anything HR should know before the next step"; ln.appendChild(ta); form.appendChild(ln);
    var btn = el("button", "btn small", existing ? "Update feedback" : "Save feedback"); btn.type = "submit"; form.appendChild(btn);
    var st = el("div", "saving"); form.appendChild(st);
    if (existing) st.textContent = "Last saved " + fmtDateTime(new Date(existing.at));
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      if (!sel.value) { st.textContent = "Pick a verdict first."; return; }
      btn.disabled = true; st.textContent = "Saving…";
      var payload = { verdict: sel.value, note: ta.value.trim() || null, at: new Date().toISOString() };
      var r = existing
        ? await sb.from("manager_feedback").update(payload).eq("id", existing.id).select("id, verdict, note, at").single()
        : await sb.from("manager_feedback").insert(Object.assign({ application_id: a.id, manager_user_id: session.user.id }, payload)).select("id, verdict, note, at").single();
      btn.disabled = false;
      if (r.error) { st.textContent = ""; notice("Could not save your feedback: " + errText(r.error)); return; }
      existing = r.data; btn.textContent = "Update feedback"; st.textContent = "Saved " + fmtDateTime(new Date(existing.at));
    });
    sec.appendChild(form);
  }
  // Every cleaned answer as { id, q, a } in form order, labelled with the question text. Skips
  // layout questions, signatures (never imported anyway) and anything in `exclude`. The importer
  // already dropped the never-import questions (CLAUDE.md section 5); the field_map's
  // `never_import` list is applied again here so a row written by another path cannot leak them.
  function answerItems(a, answers, exclude) {
    var f = formById[a.formId]; var qs = (f && f.questions) || {};
    var never = {}; (((f && f.field_map) || {}).never_import || []).forEach(function (q) { never[String(q)] = true; });
    var ids = Object.keys(answers);
    var order = function (q) { if (qs[q]) return parseInt(qs[q].order, 10); var i = MANUAL_KEYS.indexOf(q); return i < 0 ? 9999 : i; };
    ids.sort(function (x, y) { return order(x) - order(y); });
    var out = [];
    ids.forEach(function (q) {
      var meta = qs[q]; var type = meta ? meta.type : "";
      if (SKIP_TYPES[type] || never[q] || (exclude && exclude[q])) return;
      var v = answers[q], txt;
      if (type === "control_fileupload" || (Array.isArray(v) && v.every(function (u) { return /^https?:\/\//.test(String(u)); }))) txt = (Array.isArray(v) ? v : [v]).filter(Boolean).map(fileName).join(", ");
      else txt = toText(v);
      if (!txt) return;
      var label = meta ? (a.language === "es" ? firstLang(meta.text) : meta.text) : (MANUAL_ANSWER_LABELS[q] || "Question " + q);
      label = label.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      out.push({ id: q, q: label.length > 140 ? label.slice(0, 137) + "…" : label, qFull: label, a: txt });
    });
    return out;
  }
  function renderAnswers(a, answers) {
    var sec = $("answersSec"); if (!sec) return;
    sec.querySelectorAll(".hint, .answers").forEach(function (n) { n.remove(); });
    var wrap = el("div", "answers");
    var items = answerItems(a, answers);
    items.forEach(function (it) { var box = el("div"); box.appendChild(el("div", "q", it.q)); box.appendChild(el("div", "a", it.a)); wrap.appendChild(box); });
    if (!items.length) wrap.appendChild(el("div", "hint", "No answers to show."));
    sec.appendChild(wrap);
    var cnt = sec.querySelector(".fold-count"); if (cnt) cnt.textContent = items.length ? items.length + (items.length === 1 ? " answer" : " answers") : "";
  }

  // ---------- Application PDF ----------
  // The document model for application-pdf.js: exactly what this role's drawer shows, and nothing
  // from the staff-only sections (status, notes, tags, offers, referral, contact log, feedback).
  // Staff build it from the cleaned `answers` through the form's field_map; managers from the
  // curated view's columns, which is all they can read. Jotform's own PDF is not used because it
  // renders the driver licence, signature and initials fields that are never stored here.
  // Dates in the PDF always carry the year: the file outlives the screen it was made from.
  function fullDate(d) { return d ? d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }) : ""; }
  function fullDay(s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ""); return m ? fullDate(new Date(+m[1], +m[2] - 1, +m[3])) : (s || ""); }
  async function applicationModel(id) {
    var a = appById[id]; if (!a) throw new Error("Application not loaded");
    var answers = {}, d;
    if (staff) {
      var r = await sb.from("applications").select("answers").eq("id", id).single();
      if (r.error) throw r.error;
      answers = (r.data && r.data.answers) || {};
      d = detailsFromAnswers(a, answers);
    } else d = a.curated || { employers: [] };
    var manual = a.origin === "manual";
    var sections = [];
    sections.push({ title: "Contact", rows: [
      ["Email", a.contactPurged ? "removed after six months" : a.email], ["Phone", a.contactPurged ? "removed after six months" : a.phone], ["Alternate phone", d.altPhone], ["Phone type", d.phoneType], ["Prefers", d.contactMethod],
      ["City", [a.city, a.state].filter(Boolean).join(", ")]
    ] });
    sections.push({ title: "Application", rows: [
      ["Position", a.positionText],
      ["Matched opening", a.positionTitle && a.positionTitle !== a.positionText ? a.positionTitle : ""],
      ["Location", a.location], ["Form", a.formLabel],
      ["Heard from", a.source + (a.sourceDetail ? " (" + a.sourceDetail + ")" : "")], ["Referred by", a.referredBy],
      ["Can start", fullDay(a.availableStart)], ["Education", d.education], ["Worked at Rexius before", d.workedBefore], ["Earlier Rexius work", d.workedBeforeDetails],
      ["Applied before", d.appliedBefore], ["Earlier application", d.appliedBeforeDetails],
      ["Student", d.student], ["Forklift experience", d.forklift], ["Herbicide licence", d.herbicide], ["Driver licence class", d.licenceClass], ["Skills", d.skills],
      ["Licences and certifications", d.certifications], ["Other qualifications", d.otherQualifications],
      ["Portfolio link", d.portfolioLink], ["Notes from the paper form", d.manualNotes]
    ] });
    sections.push({ title: "Employment history", jobs: (d.employers || []).slice() });
    var translated = staff ? (window.RR && RR.summary ? await RR.summary.latestTranslations(id) : []) : ((a.curated && a.curated.translation) || []);
    if (translated.length) sections.push({ title: "English translation (by Claude)", items: translated.map(function (t) { return { q: t.label || t.key, a: (t.english || "") + (t.original ? "\nOriginal: " + t.original : "") }; }) });
    var fileNames = a.files.map(fileLabel);
    sections.push({ title: "Files", text: fileNames.length ? "Sent separately from the tracker: " + fileNames.join("; ") + "." : a.filesPurged ? "Removed after six months (retention)." : "" });
    if (staff) {
      // Everything else the applicant answered, minus the questions already shown above. For a
      // paper application that is the form's yes-or-no answers, which are in no field map.
      var f = formById[a.formId]; var fm = manual ? MANUAL_FIELD_MAP : ((f && f.field_map) || {}); var used = {};
      if (manual) used.manual_notes = true;
      Object.keys(fm).forEach(function (k) {
        var v = fm[k];
        if (typeof v === "string") used[v] = true;
        else if (Array.isArray(v)) v.forEach(function (e) { if (e && typeof e === "object") Object.keys(e).forEach(function (kk) { used[String(e[kk])] = true; }); });
        else if (v && typeof v === "object") Object.keys(v).forEach(function (kk) { if (typeof v[kk] === "string") used[v[kk]] = true; });
      });
      sections.push({ title: "Other answers", items: answerItems(a, answers, used).map(function (it) { return { q: it.qFull, a: it.a }; }) });
    }
    return {
      name: a.name,
      subtitle: (manual ? "Paper application received " + fullDate(a.when) : "Applied " + fullDate(a.when) + " through the " + (a.formLabel || a.form) + " form") + (a.location ? " · " + a.location : ""),
      byline: "Rexius Recruiter · prepared by " + (profile ? profile.name : "") + " on " + fmtDateTime(new Date()),
      sections: sections,
      note: "This copy was generated from Rexius Recruiter. Driver licence details, signatures and initials are not stored in the tracker and do not appear here; " + (a.jotformUrl ? "HR can see the original submission in Jotform." : "the paper original is with HR.")
    };
  }
  async function downloadApplication(id, btn) {
    if (!window.RR || !RR.applicationPdf) { notice("The PDF module did not load. Reload the page and try again."); return; }
    var was = btn ? btn.textContent : ""; if (btn) { btn.disabled = true; btn.textContent = "Preparing PDF…"; }
    try { await RR.applicationPdf.download(await applicationModel(id)); }
    catch (e) { notice("Could not build the application PDF: " + errText(e)); }
    if (btn) { btn.disabled = false; btn.textContent = was; }
  }

  // ---------- Export ----------
  // A cell that begins with = + - @ or a tab/CR would be run as a formula by Excel and Sheets
  // (CSV injection: applicants type these fields). Prefix it with an apostrophe so it stays text;
  // a plain number such as -5 is left alone.
  function csvCell(v) {
    v = v == null ? "" : String(v);
    if (/^[\s]*[=+\-@\t\r]/.test(v) && !/^\s*-?\d+(\.\d+)?\s*$/.test(v)) v = "'" + v;
    return /[",\n\r]/.test(v) ? "\"" + v.replace(/"/g, "\"\"") + "\"" : v;
  }
  function downloadCsv(name, head, rows) {
    var lines = [head.map(csvCell).join(",")];
    rows.forEach(function (r) { lines.push(r.map(csvCell).join(",")); });
    var blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = el("a"); link.href = url; link.download = name + "-" + ymd(new Date()) + ".csv";
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function exportCsv() {
    var rows = sortRows(applyFilters());
    var head = ["Name", "Email", "Phone", "City", "State", "Applied", "Form", "Origin", "Entered by", "Location", "Position", "Matched opening", "Heard from", "Referred by", "Can start", "Status", "In stage since", "Sent to", "Resume", "Files", "Good lead"];
    if (staff) head = head.concat(["Tags", "Notes", "Jotform link", "Lead reason", "Lead revisit", "Lead kept until", "Follow up on", "Follow-up", "Outcome reason", "Calls, no answer", "Interview", "Interview where"]);
    var lines = [head.join(",")];
    rows.forEach(function (a) {
      var cells = [a.name, a.email, a.phone, a.city, a.state, a.dateKey, a.form, a.origin, a.enteredBy ? (profileNames[a.enteredBy] || "removed user") : "", a.location, a.positionText, a.positionTitle, a.source + (a.sourceDetail ? " (" + a.sourceDetail + ")" : ""), a.referredBy, a.availableStart,
        stageName(a.stageId), a.stageSince ? ymd(a.stageSince) : "", a.assignedTo, a.files.some(function (f) { return f.kind === "resume"; }) ? "yes" : "no", a.files.map(fileLabel).join("; "), a.lead ? "yes" : ""];
      if (staff) cells = cells.concat([a.tags.join("; "), notesText(a), a.jotformUrl, a.lead ? a.lead.reason : "", a.lead ? a.lead.revisitOn : "", a.lead ? a.lead.keepUntil : "", a.followUp ? a.followUp.on : "", a.followUp ? a.followUp.note : "", reasonLabel(a), a.noAnswer ? String(a.noAnswer.n) : "", a.interview ? oregonYmd(a.interview.at) + " " + a.interview.at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "", a.interview ? a.interview.where : ""]);
      lines.push(cells.map(csvCell).join(","));
    });
    var blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = el("a"); link.href = url; link.download = "rexius-applicants-" + ymd(new Date()) + ".csv";
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // ---------- Manual entry (staff): a paper application typed in, with its scan ----------
  // One applications row (origin = manual, no Jotform ids; the trigger stamps entered_by/entered_at
  // and creates the status row), then each file goes to manual/<application id>/<name> in the
  // bucket with an application_files row of kind scan or resume. The stored scan is a file only:
  // nothing is read out of it afterwards. Before saving, staff may have Claude read the chosen
  // scan to fill the boxes ("Reading the scan" below); what they save is what they checked.
  var OTHER_POSITION = "__other__";
  // The three employer blocks of the paper form, built once. Each is folded until it is wanted.
  function buildEmployerBoxes() {
    var host = $("mEmployers"); if (!host || host.firstChild) return;
    for (var n = 1; n <= MANUAL_EMPLOYERS; n++) {
      var d = el("details"); d.id = "mEmp" + n;
      d.appendChild(el("summary", null, "Employer " + n));
      var grid = el("div", "form-grid");
      MANUAL_EMPLOYER_PARTS.forEach(function (p) {
        var wide = p[0] === "title" || p[0] === "reason" || p[0] === "responsibilities";
        var label = el("label", wide ? "span2" : null, p[2] + " ");
        var box = el(p[0] === "responsibilities" ? "textarea" : "input");
        if (box.tagName === "INPUT") box.type = "text"; else box.className = "short";
        box.id = employerBox(n, p[1]); box.maxLength = p[4];
        label.appendChild(box); grid.appendChild(label);
      });
      d.appendChild(grid); host.appendChild(d);
    }
  }
  // Every box that feeds `answers`, as [key, box id, what a read calls it].
  function manualAnswerBoxes() {
    var out = MANUAL_BOXES.map(function (b) { return [b[0], b[1], b[2]]; });
    for (var n = 1; n <= MANUAL_EMPLOYERS; n++) MANUAL_EMPLOYER_PARTS.forEach(function (p) { out.push([employerKey(n, p[0]), employerBox(n, p[1]), "employer " + n]); });
    return out;
  }
  function openAddModal() {
    buildEmployerBoxes();
    var f = $("addForm"); f.reset();
    for (var n = 1; n <= MANUAL_EMPLOYERS; n++) $("mEmp" + n).open = n === 1;
    $("mState").value = "OR"; $("mReceived").value = ymd(new Date()); $("mReceived").max = ymd(new Date());
    $("addError").textContent = ""; $("mEmailDup").textContent = ""; $("mPhoneDup").textContent = "";
    fillPositionOptions();
    resetScanRead();
    $("addModal").hidden = false;
    $("mScan").focus();
  }
  function closeAddModal() { $("addModal").hidden = true; readRun++; readBusy = false; }
  function fillPositionOptions() {
    var loc = $("mLocation").value, sel = $("mPosition"), prev = sel.value; sel.innerHTML = "";
    var o0 = el("option", null, "Not given"); o0.value = ""; sel.appendChild(o0);
    var open = Object.keys(positionById).map(function (id) { return positionById[id]; })
      .filter(function (p) { return p.status === "open" && p.location === loc; })
      .sort(function (a, b) { return a.title.localeCompare(b.title); });
    open.forEach(function (p) { var o = el("option", null, p.title); o.value = p.id; sel.appendChild(o); });
    var oo = el("option", null, open.length ? "Other / not listed (type it)" : "Type the position"); oo.value = OTHER_POSITION; sel.appendChild(oo);
    sel.value = prev && sel.querySelector("option[value=\"" + prev + "\"]") ? prev : "";
    togglePositionOther();
  }
  function togglePositionOther() { var other = $("mPosition").value === OTHER_POSITION; $("mPositionOtherWrap").hidden = !other; if (!other) $("mPositionOther").value = ""; }
  function dupHint(elId, key) {
    var hits = key ? apps.filter(function (a) { return a.dupKeys && a.dupKeys.indexOf(key) >= 0; }).sort(function (x, y) { return y.when - x.when; }) : [];
    $(elId).textContent = hits.length ? "Already applied: " + hits.slice(0, 3).map(function (a) { return a.name + ", " + fmtDate(a.when); }).join("; ") + (hits.length > 3 ? " and " + (hits.length - 3) + " more" : "") : "";
  }
  function dateAtNoon(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0) : null; }

  // ---------- Reading the scan (staff): Claude fills the boxes, staff check and save ----------
  // The chosen scan goes to the Edge Function recruiting-scan-read (photos shrunk here first) and
  // the answer fills the boxes the person has not typed in. Nothing is saved by a read. Boxes a
  // read filled are marked until the person changes them; a box Claude was unsure of says why.
  // If Claude could still see a number that should have been blacked out, saving waits until the
  // scan is replaced or the person says it is not one.
  var READ_FN = "recruiting-scan-read";
  var READ_TYPES = { "application/pdf": 1, "image/jpeg": 1, "image/png": 1, "image/webp": 1 };
  var READ_MAX_FILES = 10, READ_MAX_BYTES = 20 * 1024 * 1024, READ_IMAGE_EDGE = 2000;
  var READ_HELP = "Claude reads the scan and fills in the boxes below. You check them against the paper and save.";
  var SENSITIVE_WORDS = { ssn: "a Social Security number", licence_number: "a driver licence number", date_of_birth: "a date of birth", bank: "a bank account number" };
  var readRun = 0, readBusy = false; // readRun moves on when the form opens or closes or the scan changes: a late answer is dropped
  var touched = {};                  // boxes the person changed since the form opened; a read leaves those alone
  var sensitiveSeen = null;          // what Claude could still read on the chosen scan, or null

  function readType(f) {
    var t = (f.type || "").toLowerCase();
    if (t) return t;
    var ext = (/\.([a-z0-9]+)$/i.exec(f.name || "") || [])[1]; ext = ext ? ext.toLowerCase() : "";
    return ext === "pdf" ? "application/pdf" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "";
  }
  function clearMark(id) {
    var input = $(id), label = input && input.closest("label"); if (!label) return;
    label.classList.remove("scan-ok", "scan-unsure");
    var m = label.querySelector(".scan-mark"); if (m) m.remove();
  }
  function markField(id, text, unsure) {
    var input = $(id), label = input && input.closest("label"); if (!label) return;
    clearMark(id);
    label.classList.add(unsure ? "scan-unsure" : "scan-ok");
    label.appendChild(el("span", "scan-mark" + (unsure ? " unsure" : ""), text));
  }
  function updateReadButton() {
    var b = $("mRead");
    b.disabled = readBusy || !($("mScan").files || []).length || !$("mBlackedOut").checked;
    b.textContent = readBusy ? "Reading…" : "Read the scan";
  }
  function showSensitive(kinds) {
    var box = $("mReadWarn"); box.textContent = "";
    sensitiveSeen = kinds && kinds.length ? kinds : null;
    box.hidden = !sensitiveSeen;
    if (!sensitiveSeen) return;
    var words = sensitiveSeen.map(function (k) { return SENSITIVE_WORDS[k] || "a number that should be blacked out"; });
    box.appendChild(document.createTextNode("This scan still shows " + words.join(" and ") + ". Black it out, scan the page again and choose the new file. The application cannot be saved with this scan."));
    var b = el("button", "linkbtn", "It does not; keep this scan"); b.type = "button";
    b.addEventListener("click", function () { showSensitive(null); $("addError").textContent = ""; });
    box.appendChild(b);
  }
  function resetScanRead() {
    readRun++; readBusy = false; touched = {};
    document.querySelectorAll("#addForm .scan-mark").forEach(function (n) { n.remove(); });
    document.querySelectorAll("#addForm .scan-ok, #addForm .scan-unsure").forEach(function (n) { n.classList.remove("scan-ok", "scan-unsure"); });
    $("mReadStatus").textContent = READ_HELP;
    showSensitive(null);
    updateReadButton();
  }
  function blobBase64(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { var s = String(fr.result); resolve(s.slice(s.indexOf(",") + 1)); };
      fr.onerror = function () { reject(fr.error || new Error("the file could not be opened")); };
      fr.readAsDataURL(blob);
    });
  }
  // A photo from a phone is far larger than reading needs: redraw it at most 2,000 pixels on its
  // long side as a JPEG, the right way up. The stored scan is still the original file.
  async function shrinkImage(file) {
    var bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    var scale = Math.min(1, READ_IMAGE_EDGE / Math.max(bmp.width, bmp.height));
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
    var ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    var blob = await new Promise(function (resolve) { c.toBlob(resolve, "image/jpeg", 0.85); });
    if (!blob) throw new Error("the image could not be prepared");
    return blob;
  }

  async function readScan() {
    var status = $("mReadStatus");
    var files = Array.prototype.slice.call($("mScan").files || []);
    if (readBusy || !files.length || !$("mBlackedOut").checked) return;
    if (files.length > READ_MAX_FILES) { status.textContent = "At most " + READ_MAX_FILES + " files can be read at once. Scan the application as one PDF, or type it in."; return; }
    var odd = files.filter(function (f) { return !READ_TYPES[readType(f)]; });
    if (odd.length) { status.textContent = "Cannot read " + odd.map(function (f) { return f.name; }).join(", ") + ": only PDFs and JPEG, PNG or WebP images can be read. Type the application in instead; the file is still attached when you save."; return; }
    var run = ++readRun; readBusy = true; updateReadButton();
    status.textContent = "Reading the scan. This can take up to a minute.";
    try {
      var parts = [], total = 0;
      for (var i = 0; i < files.length; i++) {
        var type = readType(files[i]), blob = files[i];
        if (type !== "application/pdf") {
          try { blob = await shrinkImage(files[i]); type = "image/jpeg"; }
          catch (e) { if (run === readRun) status.textContent = "Could not open " + files[i].name + " as an image. Type the application in instead."; return; }
        }
        total += blob.size;
        if (total > READ_MAX_BYTES) { if (run === readRun) status.textContent = "The scan is too large to read (over 20 MB). Type the application in instead; the scan is still attached when you save."; return; }
        parts.push({ type: type, data: await blobBase64(blob) });
        if (run !== readRun) return;
      }
      var r = await sb.functions.invoke(READ_FN, { body: { files: parts } });
      var d = r.data || null;
      if (r.error && r.error.context && typeof r.error.context.json === "function") { try { d = await r.error.context.json(); } catch (e2) { d = null; } }
      if (run !== readRun) return; // the form was closed or the scan changed while Claude was reading
      if (r.error || !d) { status.textContent = "Could not read the scan: " + ((d && d.error) || errText(r.error)) + " You can still type the application in."; return; }
      showSensitive(d.sensitive);
      var price = seesAiCost && d.cost_usd != null ? " This read cost " + (d.cost_usd < 0.01 ? "under a cent" : "about $" + Number(d.cost_usd).toFixed(2)) + "." : "";
      if (!d.readable) { status.textContent = "Claude could not read this as a job application: " + (d.problem || "no reason given") + " Type it in instead." + price; return; }
      status.textContent = applyRead(d) + price;
    } catch (e3) {
      if (run === readRun) status.textContent = "Could not read the scan: " + errText(e3) + " You can still type the application in.";
    } finally {
      if (run === readRun) readBusy = false;
      updateReadButton();
    }
  }

  // Puts a read into the form and returns the sentence for the status line.
  function applyRead(d) {
    var f = d.fields || {}, why = {}, filled = 0, doubts = 0, kept = [];
    (d.unsure || []).forEach(function (u) { why[u.field] = u.reason; });
    function mark(id, field) {
      if (why[field]) { doubts++; markField(id, "Check this: " + why[field], true); }
      else markField(id, "From the scan. Check it.", false);
    }
    // True when the person has put something in this box themselves.
    function theirs(id) { return !!touched[id] && !!$(id).value.trim(); }
    function keep(name) { if (kept.indexOf(name) < 0) kept.push(name); }
    // A mark on a box inside a folded employer block opens the block.
    function show(id) { var d = $(id).closest("details"); if (d) d.open = true; }
    function put(id, field, name) {
      var v = f[field] || "";
      if (!v) { if (why[field] && !theirs(id)) { doubts++; markField(id, "Could not be read: " + why[field], true); show(id); } return; }
      if (theirs(id)) { keep(name); return; }
      $(id).value = v;
      if ($(id).value !== v) { $(id).value = ""; return; } // a list without this option: leave it for the person
      filled++; mark(id, field); show(id);
    }
    put("mName", "name", "name"); put("mEmail", "email", "email"); put("mPhone", "phone", "phone");
    put("mCity", "city", "city"); put("mState", "state", "state");
    put("mReferredBy", "referred_by", "referred by"); put("mStart", "available_start", "start date"); put("mNotes", "notes", "notes");
    manualAnswerBoxes().forEach(function (b) { put(b[1], b[0], b[2]); });

    if (!touched.mLocation) {
      if (f.location) { $("mLocation").value = f.location; fillPositionOptions(); filled++; mark("mLocation", "location"); }
      else markField("mLocation", "Not on the scan. Choose the location.", true);
    } else if (f.location && f.location !== $("mLocation").value) kept.push("location");

    if (f.position) {
      if ((touched.mPosition && $("mPosition").value) || theirs("mPositionOther")) kept.push("position");
      else {
        var sel = $("mPosition"), want = f.position.toLowerCase(), pick = "";
        Array.prototype.forEach.call(sel.options, function (o) {
          if (!o.value || o.value === OTHER_POSITION) return;
          if (o.value === d.position_id || (!pick && o.textContent.trim().toLowerCase() === want)) pick = o.value;
        });
        sel.value = pick || OTHER_POSITION; togglePositionOther();
        if (pick) mark("mPosition", "position");
        else { $("mPositionOther").value = f.position; clearMark("mPosition"); mark("mPositionOther", "position"); }
        filled++;
      }
    } else if (why.position && !touched.mPosition) { doubts++; markField("mPosition", "Could not be read: " + why.position, true); }

    if (f.source) {
      if (touched.mSource && $("mSource").value) kept.push("source");
      else {
        $("mSource").value = f.source; $("mSourceDetailWrap").hidden = f.source !== "Other"; filled++; mark("mSource", "source");
        if (f.source === "Other" && f.source_detail && !theirs("mSourceDetail")) { $("mSourceDetail").value = f.source_detail; mark("mSourceDetail", "source_detail"); }
      }
    }
    if (!touched.mLanguage && (d.language === "es" || d.language === "en")) $("mLanguage").value = d.language;

    var ek = normalizeEmail($("mEmail").value), pk = normalizePhone($("mPhone").value);
    dupHint("mEmailDup", ek ? "e:" + ek : null); dupHint("mPhoneDup", pk ? "p:" + pk : null);

    if (!filled && kept.length) return "Nothing was changed: the boxes Claude could read were already typed in (" + kept.join(", ") + ").";
    if (!filled) return "Claude found nothing on the scan to fill in. Type the application in instead.";
    return "Filled " + filled + (filled === 1 ? " box" : " boxes") + " from the scan" + (doubts ? "; " + doubts + (doubts === 1 ? " needs" : " need") + " a closer look" : "") +
      ". Check each one against the paper before you save." + (kept.length ? " Left as you typed: " + kept.join(", ") + "." : "");
  }

  async function saveManualApplication() {
    var errBox = $("addError"); errBox.textContent = "";
    if (sensitiveSeen) { errBox.textContent = "This scan still shows a number that must be blacked out (see the note under the scan). Choose a blacked-out scan first."; $("mScan").focus(); return; }
    var name = $("mName").value.trim();
    if (!name) { errBox.textContent = "The applicant's name is required."; $("mName").focus(); return; }
    var received = $("mReceived").value, today = ymd(new Date());
    if (!received) { errBox.textContent = "Enter the date the application was received."; return; }
    if (received > today) { errBox.textContent = "The received date cannot be in the future."; return; }
    var posSel = $("mPosition").value, positionId = null, positionText = null;
    if (posSel === OTHER_POSITION) { positionText = $("mPositionOther").value.trim() || null; }
    else if (posSel) { positionId = posSel; positionText = positionById[posSel] ? positionById[posSel].title : null; }
    var source = $("mSource").value || null;
    var email = $("mEmail").value.trim() || null, phone = $("mPhone").value.trim() || null;
    var notes = $("mNotes").value.trim();
    // The licence box takes a class or type. The import drops anything there that looks like a
    // number (five digits in a row); here the person is asked to take it out.
    if (/\d{5,}/.test($("mLicence").value)) { errBox.textContent = "The licence box takes the class or type only (for example Class A CDL), never the licence number. Take the number out."; $("mLicence").focus(); return; }
    var answers = {};
    manualAnswerBoxes().forEach(function (b) { var v = $(b[1]).value.trim(); if (v) answers[b[0]] = v; });
    if (notes) answers.manual_notes = notes;
    var scans = Array.prototype.slice.call($("mScan").files || []);
    var resume = ($("mResume").files || [])[0] || null;
    var files = scans.map(function (f) { return { file: f, kind: "scan" }; });
    if (resume) files.push({ file: resume, kind: "resume" });
    var tooBig = files.filter(function (x) { return x.file.size > 25 * 1024 * 1024; });
    if (tooBig.length) { errBox.textContent = "Each file must be under 25 MB: " + tooBig.map(function (x) { return x.file.name; }).join(", "); return; }

    var row = {
      origin: "manual", submitted_at: (received === today ? new Date() : dateAtNoon(received)).toISOString(),
      name: name, email: email, email_norm: normalizeEmail(email), phone: phone, phone_norm: normalizePhone(phone),
      city: $("mCity").value.trim() || null, state: $("mState").value.trim().toUpperCase() || null,
      location: $("mLocation").value, position_text: positionText, position_id: positionId,
      source: source, source_detail: source === "Other" ? ($("mSourceDetail").value.trim() || null) : null,
      referred_by: $("mReferredBy").value.trim() || null, available_start: $("mStart").value || null,
      language: $("mLanguage").value, has_resume: false,
      answers: answers
    };
    var btn = $("addSave"); btn.disabled = true; btn.textContent = "Saving…";
    var ins = await sb.from("applications").insert(row).select("id").single();
    if (ins.error) { btn.disabled = false; btn.textContent = "Save application"; errBox.textContent = "Could not save: " + errText(ins.error); return; }
    var id = ins.data.id, failed = [], hasResume = false, used = {};
    for (var i = 0; i < files.length; i++) {
      var x = files[i];
      var base = storageSafeName(x.file.name, 0), n = used[base] || 0; used[base] = n + 1;
      var path = "manual/" + id + "/" + storageSafeName(x.file.name, n);
      btn.textContent = "Uploading " + (i + 1) + " of " + files.length + "…";
      var up = await sb.storage.from(BUCKET).upload(path, x.file, { contentType: x.file.type || "application/octet-stream", upsert: false });
      if (up.error) { failed.push(x.file.name + " (" + errText(up.error) + ")"); continue; }
      var fr = await sb.from("application_files").insert({ application_id: id, storage_path: path, original_name: x.file.name, kind: x.kind, content_type: x.file.type || null, size_bytes: x.file.size });
      if (fr.error) { failed.push(x.file.name + " (" + errText(fr.error) + ")"); continue; }
      if (x.kind === "resume") hasResume = true;
    }
    if (hasResume) { var upd = await sb.from("applications").update({ has_resume: true }).eq("id", id); if (upd.error) failed.push("resume flag (" + errText(upd.error) + ")"); }
    btn.disabled = false; btn.textContent = "Save application";
    closeAddModal();
    if (failed.length) notice("Saved " + name + ", but could not attach: " + failed.join("; ") + ". Open the application and try again later, or keep the paper copy.");
    await loadApps();
    if (appById[id]) openDrawer(id);
  }

  // ---------- Wiring ----------
  $("addBtn").addEventListener("click", openAddModal);
  $("addClose").addEventListener("click", closeAddModal);
  $("addCancel").addEventListener("click", closeAddModal);
  $("addModal").addEventListener("click", function (e) { if (e.target === $("addModal")) closeAddModal(); });
  $("addForm").addEventListener("submit", function (e) { e.preventDefault(); saveManualApplication(); });
  // A box the person changes is theirs: a later read leaves it alone and its mark goes.
  ["input", "change"].forEach(function (type) {
    $("addForm").addEventListener(type, function (e) {
      var id = e.target && e.target.id; if (!id || id === "mScan" || id === "mBlackedOut" || id === "mResume") return;
      touched[id] = true; clearMark(id);
    });
  });
  // A different scan has not been confirmed or read: the tick and any warning start over.
  $("mScan").addEventListener("change", function () {
    readRun++; readBusy = false; $("mBlackedOut").checked = false; showSensitive(null); $("addError").textContent = "";
    $("mReadStatus").textContent = READ_HELP; updateReadButton();
  });
  $("mBlackedOut").addEventListener("change", updateReadButton);
  $("mRead").addEventListener("click", readScan);
  $("mLocation").addEventListener("change", fillPositionOptions);
  $("mPosition").addEventListener("change", togglePositionOther);
  $("mSource").addEventListener("change", function () { $("mSourceDetailWrap").hidden = this.value !== "Other"; });
  $("mEmail").addEventListener("input", function () { var k = normalizeEmail(this.value); dupHint("mEmailDup", k ? "e:" + k : null); });
  $("mPhone").addEventListener("input", function () { var k = normalizePhone(this.value); dupHint("mPhoneDup", k ? "p:" + k : null); });
  $("loginForm").addEventListener("submit", function (e) { e.preventDefault(); signIn($("loginEmail").value.trim(), $("loginPassword").value); });
  $("forgotBtn").addEventListener("click", forgotPassword);
  // Testing window (2026-11-19): the tracker sends no email unless config.js says emailSignIn,
  // so a forgotten password is replaced by an admin (Users -> Temporary password).
  $("forgotBtn").parentNode.hidden = !CFG.emailSignIn; $("forgotOff").hidden = !!CFG.emailSignIn;
  $("setPasswordForm").addEventListener("submit", function (e) { e.preventDefault(); savePassword(); });
  $("acceptForm").addEventListener("submit", function (e) { e.preventDefault(); acceptInvite(); });
  $("acceptSkip").addEventListener("click", skipInvite);
  $("signOutBtn").addEventListener("click", signOut);
  $("noAccessSignOut").addEventListener("click", signOut);
  $("mfaEnrollForm").addEventListener("submit", function (e) { e.preventDefault(); finishEnroll(); });
  $("mfaEnrollSignOut").addEventListener("click", signOut);
  $("mfaChallengeForm").addEventListener("submit", function (e) { e.preventDefault(); answerChallenge(); });
  $("mfaChallengeSignOut").addEventListener("click", signOut);
  $("q").addEventListener("input", function () { filters.q = this.value; shown = SHOW_STEP; render(); });
  $("from").addEventListener("change", function () { filters.from = this.value; render(); });
  $("to").addEventListener("change", function () { filters.to = this.value; render(); });
  $("resumeOnly").addEventListener("change", function () { filters.resumeOnly = this.checked; render(); });
  $("dupOnly").addEventListener("change", function () { filters.dupOnly = this.checked; render(); });
  $("leadOnly").addEventListener("change", function () { filters.leadOnly = this.checked; shown = SHOW_STEP; render(); });
  $("waitOnly").addEventListener("change", function () { filters.waitOnly = this.checked; shown = SHOW_STEP; render(); });
  $("followOnly").addEventListener("change", function () { filters.followOnly = this.checked; shown = SHOW_STEP; render(); });
  $("noAnswerOnly").addEventListener("change", function () { filters.noAnswerOnly = this.checked; shown = SHOW_STEP; render(); });
  $("interviewOnly").addEventListener("change", function () { filters.interviewOnly = this.checked; shown = SHOW_STEP; render(); });
  $("showArchived").addEventListener("change", function () { setShowArchived(this.checked); render(); });
  $("sort").addEventListener("change", function () { var p = this.value.split(":"); sort = { key: p[0], dir: p[1] }; render(); });
  if ($("stagePick")) {
    $("stagesAll").addEventListener("click", function () {
      pickableStages().forEach(function (s) { filters.stages[s.id] = true; });
      shown = SHOW_STEP; render(); $("stagesNone").focus();
    });
    $("stagesNone").addEventListener("click", function () { filters.stages = {}; shown = SHOW_STEP; render(); $("stagesAll").focus(); });
  }
  $("clearBtn").addEventListener("click", function () {
    filters = emptyFilters();
    $("q").value = ""; $("from").value = ""; $("to").value = ""; $("resumeOnly").checked = false; $("dupOnly").checked = false; $("leadOnly").checked = false; $("waitOnly").checked = false; $("followOnly").checked = false; $("noAnswerOnly").checked = false; $("interviewOnly").checked = false; $("showArchived").checked = false;
    buildFilterOptions(); shown = SHOW_STEP; render();
  });
  $("moreBtn").addEventListener("click", function () { shown += SHOW_STEP; render(); });
  $("pickAll").addEventListener("change", function () { pickAllShown(this.checked); });
  $("appBulkClear").addEventListener("click", function () { pickAllShown(false); });
  $("appBulkDelete").addEventListener("click", function () { openDeleteModal(sortRows(applyFilters()).filter(function (a) { return picked[a.id]; })); });
  $("delGo").addEventListener("click", runDelete);
  $("delJotform").addEventListener("change", function () { $("delJotformHint").classList.toggle("warn", this.checked); });
  $("delCancel").addEventListener("click", closeDeleteModal);
  $("delClose").addEventListener("click", closeDeleteModal);
  $("delModal").addEventListener("click", function (e) { if (e.target === $("delModal")) closeDeleteModal(); });
  $("appBulkApply").addEventListener("click", bulkMove);
  $("appBulkStage").addEventListener("change", showBulkReason);
  $("appBulkTagAdd").addEventListener("click", function () { bulkTag(true); });
  $("appBulkTagRemove").addEventListener("click", function () { bulkTag(false); });
  $("appBulkTag").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); bulkTag(true); } });
  $("toggleFilters").addEventListener("click", function () { $("filters").classList.toggle("open"); });
  // Header "More" menu. Only narrow screens show the toggle (styles.css); wide screens show the items as plain buttons.
  var moreMenu = $("moreMenu"), menuBtn = $("menuBtn");
  function setMenu(open) { moreMenu.classList.toggle("open", open); menuBtn.setAttribute("aria-expanded", open ? "true" : "false"); }
  menuBtn.addEventListener("click", function (e) { e.stopPropagation(); setMenu(!moreMenu.classList.contains("open")); });
  $("moreItems").addEventListener("click", function (e) { if (e.target.closest("button")) setMenu(false); });
  document.addEventListener("click", function (e) { if (!moreMenu.contains(e.target)) setMenu(false); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && moreMenu.classList.contains("open")) { setMenu(false); menuBtn.focus(); } });
  $("dClose").addEventListener("click", closeDrawer);
  $("dPrev").addEventListener("click", function () { stepDrawer(-1); });
  $("dNext").addEventListener("click", function () { stepDrawer(1); });
  document.addEventListener("keydown", function (e) {
    if ((e.key !== "j" && e.key !== "k") || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if ($("drawer").hidden || drawerKind !== "app") return;
    var t = e.target, tag = t && t.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (t && t.isContentEditable)) return;
    if (document.querySelector(".modal:not([hidden])")) return;
    e.preventDefault(); stepDrawer(e.key === "j" ? 1 : -1);
  });
  document.addEventListener("keydown", function (e) { if (e.key !== "Escape") return; if (!$("delModal").hidden) closeDeleteModal(); else if (!$("linkModal").hidden) { $("linkModal").hidden = true; if ($("linkText")) $("linkText").value = ""; } else if (!$("inviteModal").hidden) $("inviteModal").hidden = true; else if (!$("addModal").hidden) closeAddModal(); else if (!$("drawer").hidden) closeDrawer(); });
  $("refreshBtn").addEventListener("click", loadApps);
  // Summarize shown (summary.js): the filtered applications without a summary yet, 25 a click.
  $("summarizeBtn").addEventListener("click", function () {
    if (staff && window.RR && RR.summary) RR.summary.bulk(sortRows(applyFilters()), $("summarizeBtn"));
  });
  $("exportBtn").addEventListener("click", exportCsv);
  setInterval(updateMeta, 60000);
  setInterval(function () { checkFresh(false); }, FRESH_EVERY_MS);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) checkFresh(false); });
  window.addEventListener("hashchange", route);
  registerPage("applications", {
    show: function () { setHeader("Rexius Applicants", appsMeta()); },
    hide: function () {}
  });

  // ---------- Shared API for the page scripts (positions.js, documents.js, reports.js) ----------
  window.RR = {
    sb: sb, $: $, el: el, BUCKET: BUCKET, SIGNED_URL_SECONDS: SIGNED_URL_SECONDS,
    externalAuth: function () { return authMode === "external"; },
    fmtDate: fmtDate, fmtDay: fmtDay, fmtDateTime: fmtDateTime, ymd: ymd, oregonYmd: oregonYmd, safeHref: safeHref, rowOpens: rowOpens, relTime: relTime, errText: errText, fileName: fileName,
    notice: notice, clearNotice: clearNotice, downloadCsv: downloadCsv, csvCell: csvCell,
    registerPage: registerPage, go: go, setHeader: setHeader, showDrawer: showDrawer, closeDrawer: closeDrawer, openApplicant: openApplicant,
    section: section, kv: kv, stageColor: stageColor, icon: icon, iconButton: iconButton, stageName: stageName, positionSelect: positionSelect,
    state: function () { return { session: session, profile: profile, role: role, staff: staff, seesSpend: seesSpend, adsWork: adsWork, seesAiCost: seesAiCost, stages: stages, stageById: stageById, forms: forms, formById: formById, positions: positions, positionById: positionById, profileNames: profileNames, apps: apps, appById: appById, lastLoaded: lastLoaded }; },
    // Re-read positions (after an edit on the Positions page) and refresh the applications' matched titles.
    reloadPositions: async function () {
      var r = await sb.from("positions").select(POSITION_COLUMNS).order("location").order("title");
      if (r.error) { notice("Could not reload positions: " + errText(r.error)); return positions; }
      setPositions(r.data || []);
      apps.forEach(function (a) { var p = positionById[a.positionId]; a.positionTitle = p ? p.title : ""; });
      return positions;
    },
    reloadApps: loadApps,
    applicationModel: applicationModel, downloadApplication: downloadApplication, viewApplication: viewApplication
  };

  // ---------- Boot ----------
  // Keep existing native invite/password/recovery flows. An explicit Rexius launch never
  // silently falls back to another cached user's native session if the exchange fails.
  var booted = false;
  passwordSb.auth.onAuthStateChange(function (event, s) {
    if (!booted || nativeRequiresLogin || authMode !== "native") return;
    // Exit the Auth callback before making other Supabase requests.
    setTimeout(function () {
      if (!booted || nativeRequiresLogin || authMode !== "native") return;
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") {
        if (!s || !session || s.user.id !== session.user.id) onSession(s); else session = s;
      } else if (event === "PASSWORD_RECOVERY" && s) {
        session = s; AUTH_LINK.type = "recovery"; onSession(s);
      } else if (s && event !== "INITIAL_SESSION") session = s;
    }, 0);
  });
  async function startAuth() {
    var noticeText = "";
    try { noticeText = sessionStorage.getItem(RX_NOTICE) || ""; sessionStorage.removeItem(RX_NOTICE); } catch (_) {}
    var saved = rxRead();
    if (nativeLink) { rxClear(); }
    else if (rexiusCode !== null || (!noticeText && saved && saved.project === RX_PROJECT && saved.code && saved.userId && saved.flow)) {
      try {
        if (rexiusCode !== null) {
          await rxLocked(async function () { rxClear(); await rxExchange(rexiusCode, false); });
        } else {
          rx.state = saved; rx.persisted = true; await rxRefresh();
        }
        externalSb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
          db: { schema: "recruiting" }, accessToken: rxToken
        });
        authMode = "external"; booted = true; rxSchedule();
        await onSession(rx.session);
        return;
      } catch (e) { rxFailed(e); return; }
    }
    authMode = "native";
    if (noticeText && !nativeLink) {
      nativeRequiresLogin = true;
      // Clear a cached native login before allowing a deliberate manual sign-in.
      try { await passwordSb.auth.signOut({ scope: "local" }); } catch (_) {}
      booted = true; await onSession(null); rxLoginError(noticeText); return;
    }
    var res = await passwordSb.auth.getSession();
    if (INVITE_TOKEN) { show("acceptView"); return; }
    booted = true;
    await onSession(res.data ? res.data.session : null);
  }
  window.addEventListener("storage", function (e) {
    if (authMode !== "external" || (e.key !== RX_KEY && e.key !== null) || !rx.persisted) return;
    var saved = rxRead();
    if (!saved || !rx.state || saved.flow !== rx.state.flow || saved.userId !== rx.state.userId)
      rxFailed(new Error("Rexius sign-in ended in another tab. Sign in again."));
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && authMode === "external" && Date.now() >= rx.refreshAt) rxRefresh().catch(rxFailed);
  });
  // All sibling scripts must have a chance to register their pages before the initial gate.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { startAuth().catch(rxFailed); }, { once: true });
  else setTimeout(function () { startAuth().catch(rxFailed); }, 0);
})();
