/* Positions page (Phase 7). Lists and edits recruiting.positions, shows applicants per position
 * and a funnel, flags drift between open positions and the application forms' live dropdowns in
 * Jotform (as a to-do list of dropdown changes to make there by hand), shows what the daily rexius.com careers page sync changed and what it needs staff to
 * decide, manages position aliases (so applications match), and, for staff, postings, channel
 * spend (per posting, or a month of every paid posting at once), and opening or closing several positions at once from the list.
 * A position is the role, kept for good: each period it was open is an opening, and each change
 * of the advertised range is logged in its pay history (both written by database triggers).
 * Managers get the same page read-only (no spend; RLS returns nothing for them anyway).
 * Since 2026-12-04 ad spend is for admins and advertisers only (st.seesSpend), postings are
 * edited by admins, HR and advertisers (st.adsWork), and the rest stays admin and HR (st.staff);
 * an advertiser otherwise sees the page like a manager.
 * Data: positions and applications come from app.js (window.RR); aliases, postings, spend and
 * the document list are loaded here on first show.
 */
(function () {
  "use strict";
  var RR = window.RR; if (!RR) return;
  var sb = RR.sb, $ = RR.$, el = RR.el;

  var ENGLISH_FORM = "260115636145148";
  var CHANNEL_LABEL = { rexius_com: "rexius.com", indeed: "Indeed", craigslist: "Craigslist", google_ads: "Google Ads", referral: "Referral", other: "Other" };
  var STATUS_LABEL = { draft: "Draft", open: "Open", closed: "Closed" };
  var ROLE_LABEL = { manager: "Managers, HR and admins", hr: "HR and admins", admin: "Admins only" };

  var aliases = [], postings = [], spend = [], docs = [];
  var loaded = false, loading = null;
  var openId = null;            // position id in the drawer, "new" for the add form
  // count: "opening" counts each position's applicants from its latest opening on, "all" since
  // records start; remembered per browser.
  var COUNT_PREF = "rr.positionsCount";
  var filters = { q: "", status: "open", loc: "", count: readCountPref() };
  function readCountPref() { try { return localStorage.getItem(COUNT_PREF) === "all" ? "all" : "opening"; } catch (e) { return "opening"; } }
  var picked = {};              // position id -> true: rows ticked for a bulk status change (staff)

  RR.registerPage("positions", {
    show: show,
    hide: function () {},
    appsChanged: function () { renderAll(); if (openId && openId !== "new" && openId !== "spend") openPosition(openId); },
    drawerClosed: function () { openId = null; stopMarketPoll(); stopNationalPoll(); history.replaceState(null, "", "#/positions"); },
    reset: function () { costs = { market: [], national: [], loaded: false }; aliases = []; postings = []; spend = []; docs = []; loaded = false; openId = null; picked = {}; live = { data: null, error: null, loading: null }; site = { pages: [], runs: [], loaded: false, busy: false }; stopMarketPoll(); stopNationalPoll(); }
  });

  async function show(param) {
    RR.setHeader("Positions", loaded ? metaLine() : "Loading…");
    if (!loaded) await load();
    else await loadDocs();
    renderAll();
    refreshDropdowns(false);
    loadCosts();
    if (param === "new") newPosition({});
    else if (param === "spend") openSpend();
    else if (param && RR.state().positionById[param]) openPosition(param);
  }

  async function load() {
    if (loading) return loading;
    loading = (async function () {
      var st = RR.state();
      var q = [
        sb.from("position_aliases").select("id, position_id, alias, location, note, created_at").order("alias"),
        sb.from("postings").select("id, position_id, channel, url, utm_source, utm_campaign, posted_at, ended_at, notes").order("posted_at", { ascending: false }),
        docsQuery()
      ];
      if (st.seesSpend) q.push(sb.from("channel_spend").select("id, posting_id, period_start, period_end, spend, views, applies, notes").order("period_start", { ascending: false }));
      var r = await Promise.all(q);
      var failed = r.filter(function (x) { return x.error; });
      if (failed.length) RR.notice("Could not load positions data: " + RR.errText(failed[0].error));
      aliases = r[0].data || []; postings = r[1].data || []; docs = r[2].data || []; spend = (r[3] && r[3].data) || [];
      await loadSite();
      loaded = true;
    })();
    await loading; loading = null;
  }

  // The document list is read again each time the page is shown, so a description added or
  // changed on the Documents page shows here (and in the description warning) without a reload.
  function docsQuery() { return sb.from("documents").select("id, title, kind, position_id, min_role, storage_path, retired_at").order("title"); }
  async function loadDocs() { var r = await docsQuery(); if (!r.error) docs = r.data || []; }

  // ---------- Derived data ----------
  function funnelStages() { return RR.state().stages.filter(function (s) { return !s.is_terminal || s.is_hired; }); }
  // Applicants an opening counts: submitted on or after the day it opened and before the next
  // opening started (as in the Openings table and report_time_to_fill).
  function openingWindow(p, o) {
    var i = p.openings.indexOf(o), newer = i > 0 ? p.openings[i - 1] : null;
    return { from: o.opened_at, to: newer ? newer.opened_at : null };
  }
  function inWindow(a, w) { return a.dateKey >= w.from && (!w.to || a.dateKey < w.to); }
  function inLatestOpening(a, p) { return !!(p && p.lastOpening) && a.dateKey >= p.lastOpening.opened_at; }
  // Applicant counts and furthest-stage funnel per position. keep(a, p) picks the applications;
  // by default the list's choice (latest opening or all time).
  function statsByPosition(keep) {
    var st = RR.state(), m = {};
    var fs = funnelStages();
    if (keep === undefined) keep = filters.count === "opening" ? inLatestOpening : null;
    st.apps.forEach(function (a) {
      if (!a.positionId) return;
      if (keep && !keep(a, st.positionById[a.positionId])) return;
      var s = m[a.positionId];
      if (!s) { s = m[a.positionId] = { count: 0, last: null, funnel: {} }; fs.forEach(function (f) { s.funnel[f.id] = 0; }); }
      s.count++;
      if (!s.last || a.when > s.last) s.last = a.when;
      fs.forEach(function (f) { if (a.furthestSort >= f.sort_order) s.funnel[f.id]++; });
    });
    return m;
  }
  // CAS applications keep their free-text position as entered (the CAS form has no dropdown
  // and the handful of CAS roles are not tracked as positions), so they are never "unmatched".
  var FREE_TEXT_LOCATION = "CAS";
  function unmatchedGroups() {
    var m = {}, skipped = 0, total = 0, linked = 0, freeText = 0;
    RR.state().apps.forEach(function (a) {
      total++;
      if (a.positionId) { linked++; return; }
      if (a.location === FREE_TEXT_LOCATION) { freeText++; return; }
      var t = (a.positionText || "").trim();
      if (!t || t.toLowerCase() === "any") { skipped++; return; }
      var k = a.location + "\u0000" + t.toLowerCase();
      var g = m[k] || (m[k] = { text: t, location: a.location || "", count: 0 });
      g.count++;
    });
    var groups = Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.count - a.count || a.text.localeCompare(b.text); });
    return { groups: groups, skipped: skipped, total: total, linked: linked, freeText: freeText };
  }
  function labelOf(p) { return (p.jotform_option_label || p.title || "").trim(); }

  // ---------- Form dropdowns vs positions ----------
  // The dropdowns come live from Jotform through the Edge Function recruiting-form-dropdowns, for
  // every active form with a position dropdown per location (the English and Spanish 2026 forms;
  // CAS has a free-text position). The copy in recruiting.forms.questions is only the fallback
  // when Jotform cannot be reached: the hourly Jotform check keeps its wording and order current
  // (since 2026-12-30) but not a dropdown's options, which a submission does not carry, so those
  // go stale as soon as HR edits a dropdown in Jotform.
  var LIVE_MAX_AGE_MS = 60 * 1000;
  var live = { data: null, error: null, loading: null };
  async function refreshDropdowns(force) {
    if (live.loading) return live.loading;
    if (!force && live.data && Date.now() - live.data.at < LIVE_MAX_AGE_MS) return;
    live.loading = (async function () {
      var r = await sb.functions.invoke("recruiting-form-dropdowns", { body: {} });
      var payload = r.data || null;
      if (r.error && r.error.context && typeof r.error.context.json === "function") { try { payload = await r.error.context.json(); } catch (e) { payload = null; } }
      if (r.error || !payload || !Array.isArray(payload.forms)) { live.error = (payload && payload.error) || (r.error ? RR.errText(r.error) : "no answer"); return; }
      live.data = { at: new Date(payload.checked_at).getTime() || Date.now(), forms: payload.forms };
      live.error = null;
    })();
    renderDrift();
    await live.loading;
    live.loading = null;
    renderDrift();
  }
  function cleanOptions(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (s) {
      var o = String(s).trim().replace(/\/\s*$/, "").trim(), k = o.toLowerCase();
      if (!o || k === "any" || seen[k]) return;
      seen[k] = true; out.push(o);
    });
    return out;
  }
  // The forms to compare, as {label, language, dropdowns: {location: [option]}}: live when Jotform
  // answered, else the stored copy.
  function dropdownForms() {
    if (live.data) return live.data.forms;
    return RR.state().forms.filter(function (f) {
      return f.is_active !== false && f.field_map && f.field_map.position && typeof f.field_map.position === "object";
    }).map(function (f) {
      var d = {};
      Object.keys(f.field_map.position).forEach(function (loc) {
        var q = (f.questions || {})[String(f.field_map.position[loc])];
        d[loc] = cleanOptions(Object.keys((q && q.options) || {}));
      });
      return { jotform_form_id: f.jotform_form_id, label: f.label, language: f.language, dropdowns: d };
    });
  }
  // "English form" / "Spanish form", or the form's label when two forms share a language.
  function formNames(forms) {
    var byLang = {}, names = {};
    forms.forEach(function (f) { byLang[f.language] = (byLang[f.language] || 0) + 1; });
    forms.forEach(function (f) {
      names[f.jotform_form_id] = byLang[f.language] > 1 || (f.language !== "en" && f.language !== "es") ? (f.label || f.jotform_form_id)
        : f.language === "es" ? "Spanish form" : "English form";
    });
    return names;
  }
  // The to-do list for Jotform, one entry per form and location dropdown: open roles to add,
  // closed or draft roles to remove, and choices that match no position here (remove them, or add
  // the position). Positions match an option by their form label, else their title. The tracker
  // never edits Jotform; staff make these changes there by hand.
  function byLabel(a, b) { return a.label.localeCompare(b.label); }
  function driftTodo() {
    var st = RR.state(), forms = dropdownForms(), names = formNames(forms), out = [];
    forms.forEach(function (form) {
      var stored = st.forms.filter(function (f) { return f.jotform_form_id === form.jotform_form_id; })[0] || null;
      var lists = [];
      Object.keys(form.dropdowns || {}).sort().forEach(function (loc) {
        var labels = form.dropdowns[loc] || [];
        var atLoc = st.positions.filter(function (p) { return p.location === loc; });
        var open = atLoc.filter(function (p) { return p.status === "open"; });
        var t = { location: loc, question: questionText(stored, loc), add: [], remove: [], unknown: [] };
        labels.forEach(function (l) {
          var lk = l.toLowerCase();
          if (open.some(function (p) { return labelOf(p).toLowerCase() === lk; })) return;
          var other = atLoc.filter(function (p) { return labelOf(p).toLowerCase() === lk; })[0];
          (other ? t.remove : t.unknown).push({ label: l, position: other || null });
        });
        open.forEach(function (p) {
          var lk = labelOf(p).toLowerCase();
          if (!labels.some(function (l) { return l.toLowerCase() === lk; })) t.add.push({ label: labelOf(p), position: p });
        });
        if (t.add.length + t.remove.length + t.unknown.length) { t.add.sort(byLabel); t.remove.sort(byLabel); t.unknown.sort(byLabel); lists.push(t); }
      });
      if (lists.length) out.push({ id: form.jotform_form_id, name: names[form.jotform_form_id], label: form.label, language: form.language, lists: lists });
    });
    // English form first, then Spanish, then any other.
    var LANG_ORDER = { en: 0, es: 1 };
    return out.sort(function (a, b) { return ((a.language in LANG_ORDER) ? LANG_ORDER[a.language] : 2) - ((b.language in LANG_ORDER) ? LANG_ORDER[b.language] : 2) || String(a.label).localeCompare(String(b.label)); });
  }
  // The dropdown's question as the applicant sees it (English part of a bilingual label), from the
  // stored question map, so staff can find it in the Jotform builder.
  function questionText(form, loc) {
    var qid = form && form.field_map && form.field_map.position && form.field_map.position[loc];
    var q = qid != null && form.questions ? form.questions[String(qid)] : null;
    var t = q && q.text ? String(q.text).split(/\/\s/)[0].trim() : "";
    return t;
  }
  function todoCount(todo) { return todo.reduce(function (n, f) { return n + f.lists.reduce(function (m, t) { return m + t.add.length + t.remove.length + t.unknown.length; }, 0); }, 0); }
  function statusWord(p) { return (STATUS_LABEL[p.status] || p.status).toLowerCase(); }
  function todoText(forms) {
    var lines = [];
    forms.forEach(function (f) {
      f.lists.forEach(function (t) {
        lines.push(f.name + (f.label && f.label !== f.name ? " (" + f.label + ")" : "") + ", " + t.location + " position dropdown" + (t.question ? " (“" + t.question + "”)" : "") + ":");
        t.add.forEach(function (x) { lines.push("  Add: " + x.label); });
        t.remove.forEach(function (x) { lines.push("  Remove: " + x.label + " (" + statusWord(x.position) + " in the tracker)"); });
        t.unknown.forEach(function (x) { lines.push("  Check: " + x.label + " (no position with this name in the tracker; remove it, or add the position)"); });
        lines.push("");
      });
    });
    return lines.join("\n").trim() + "\n";
  }
  async function copyPlain(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) { try { await navigator.clipboard.writeText(t); return true; } catch (e) { /* fall through */ } }
    var ta = document.createElement("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
    var ok = false; try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove(); return ok;
  }
  function metaLine() {
    var st = RR.state();
    var open = st.positions.filter(function (p) { return p.status === "open"; }).length;
    var u = unmatchedGroups();
    return open + " open of " + st.positions.length + " positions · " + u.linked.toLocaleString() + " of " + u.total.toLocaleString() + " applications linked" + (u.total ? " (" + Math.round(100 * u.linked / u.total) + "%)" : "");
  }
  function fmtPay(p) {
    if (p.pay_min == null && p.pay_max == null) return "";
    var f = function (n) { return n == null ? "" : "$" + Number(n).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 }); };
    var range = p.pay_min != null && p.pay_max != null && Number(p.pay_min) !== Number(p.pay_max) ? f(p.pay_min) + "–" + f(p.pay_max) : f(p.pay_min != null ? p.pay_min : p.pay_max);
    return range + (p.pay_unit === "hour" ? "/hr" : p.pay_unit === "year" ? "/yr" : "");
  }
  function locations() {
    var m = {};
    RR.state().positions.forEach(function (p) { m[p.location] = true; });
    RR.state().apps.forEach(function (a) { if (a.location) m[a.location] = true; });
    return Object.keys(m).sort();
  }

  // ---------- Rendering ----------
  function renderAll() {
    var st = RR.state();
    RR.setHeader("Positions", metaLine());
    var sel = $("posLoc"), cur = sel.value;
    sel.innerHTML = ""; var o0 = el("option", null, "All locations"); o0.value = ""; sel.appendChild(o0);
    locations().forEach(function (l) { var o = el("option", null, l); o.value = l; sel.appendChild(o); });
    sel.value = cur; filters.loc = sel.value;
    renderDrift();
    renderSite();
    renderTable(statsByPosition());
    renderUnmatched();
    renderCosts();
  }
  function renderDrift() {
    var box = $("posDrift"); box.innerHTML = "";
    // Until Jotform has answered once, show nothing rather than warnings from the stored copy.
    if (!live.data && !live.error) { box.hidden = true; return; }
    var todo = driftTodo(), n = todoCount(todo);
    if (!n && !live.error) { box.hidden = true; return; }
    box.hidden = false;
    var st = RR.state();
    var head = el("div", "drift-head");
    head.appendChild(el("h2", null, n ? "Jotform to-do: " + n + " dropdown change" + (n === 1 ? "" : "s") : "Jotform dropdowns"));
    if (todo.length > 1 || (todo.length && todo[0].lists.length > 1)) head.appendChild(copyBtn("Copy the whole list", function () { return todoText(todo); }));
    box.appendChild(head);
    todo.forEach(function (f) {
      f.lists.forEach(function (t) {
        var sec = el("div", "drift-list");
        var h = el("h3", null, f.name + " · " + t.location);
        sec.appendChild(h);
        if (t.question) sec.appendChild(el("div", "drift-q", "“" + t.question + "”"));
        var ul = el("ul");
        t.add.forEach(function (x) {
          var li = el("li"); li.appendChild(el("b", null, "Add: ")); li.appendChild(document.createTextNode(x.label + " "));
          li.appendChild(el("span", "forms", "(open here, missing from the dropdown) "));
          li.appendChild(linkBtn("Open", function () { openPosition(x.position.id); }));
          ul.appendChild(li);
        });
        t.remove.forEach(function (x) {
          var li = el("li"); li.appendChild(el("b", null, "Remove: ")); li.appendChild(document.createTextNode(x.label + " "));
          li.appendChild(el("span", "forms", "(" + statusWord(x.position) + " here) "));
          li.appendChild(linkBtn("Open", function () { openPosition(x.position.id); }));
          ul.appendChild(li);
        });
        t.unknown.forEach(function (x) {
          var li = el("li"); li.appendChild(el("b", null, "Check: ")); li.appendChild(document.createTextNode(x.label + " "));
          li.appendChild(el("span", "forms", "(no position with this name here: remove it from the dropdown, or add the position) "));
          if (st.staff) li.appendChild(linkBtn("Add position", function () { newPosition({ title: x.label, location: t.location, jotform_option_label: x.label, status: "open" }); }));
          ul.appendChild(li);
        });
        sec.appendChild(ul);
        var acts = el("div", "drift-acts");
        acts.appendChild(copyBtn("Copy", function () { return todoText([{ id: f.id, name: f.name, label: f.label, lists: [t] }]); }));
        var a = el("a", "link", "Edit the form in Jotform"); a.href = "https://www.jotform.com/build/" + encodeURIComponent(f.id); a.target = "_blank"; a.rel = "noopener";
        acts.appendChild(a);
        sec.appendChild(acts);
        box.appendChild(sec);
      });
    });
    var hint = el("p", "hint");
    if (live.error && live.data) {
      // An earlier check worked: keep its answer rather than falling back to the stored copy.
      hint.appendChild(document.createTextNode("Could not check the dropdowns in Jotform again (" + live.error + "). " +
        (n ? "The list above is from the check at " + RR.fmtDateTime(new Date(live.data.at)) + "." : "The check at " + RR.fmtDateTime(new Date(live.data.at)) + " found nothing to change.")));
    } else if (live.error) {
      var english = st.forms.filter(function (f) { return f.jotform_form_id === ENGLISH_FORM; })[0];
      var stored = english && english.updated_at ? " (last changed " + RR.fmtDate(new Date(english.updated_at)) + ")" : "";
      hint.appendChild(document.createTextNode("Could not check the dropdowns in Jotform (" + live.error + "). " +
        (n ? "The list above compares with the copy kept in the tracker" + stored + ", which can be out of date." : "")));
    } else {
      var names = formNames(live.data.forms);
      hint.appendChild(document.createTextNode("Open positions compared with the position dropdowns in Jotform (" + live.data.forms.map(function (f) { return names[f.jotform_form_id]; }).join(" and ") + ", one per location), checked " + RR.fmtDateTime(new Date(live.data.at)) + ". Each form has its own dropdowns, so make each change on every form listed. A choice must match the position's form label (or its title) exactly. The tracker never changes Jotform; if a role is wrong here instead, change its status or form label. "));
    }
    hint.appendChild(linkBtn(live.loading ? "Checking…" : "Check again", function () { refreshDropdowns(true); }));
    box.appendChild(hint);
  }
  function copyBtn(label, text) {
    var b = el("button", "btn small", label); b.type = "button";
    b.addEventListener("click", async function () {
      var ok = await copyPlain(text());
      if (ok) { b.textContent = "Copied"; setTimeout(function () { b.textContent = label; }, 1500); }
      else RR.notice("Could not copy; your browser blocked clipboard access.");
    });
    return b;
  }
  // What Claude costs (prices, tokens, the spending box) is shown to admins only (2026-12-04).
  function aiCost() { return !!RR.state().seesAiCost; }

  // ---------- What the market and national checks cost (admins only) ----------
  // Everyone sees the checks' results; only admins see the spending, worked out from each run's
  // stored tokens and web searches at list price. The runs store input tokens as one total (cache
  // reads included), so this is an upper estimate; the Claude Console bill is the exact figure.
  // List prices per million tokens (2026-12), as in recruiting-applicant-summary; web search is
  // $10 per 1,000 searches. A model missing here is counted as a run without a price.
  var MODEL_PRICES = {
    "claude-opus-5-5": { input: 4, output: 20 }, "claude-opus-5": { input: 5, output: 25 },
    "claude-opus-4-8": { input: 5, output: 25 }, "claude-sonnet-5-5": { input: 2, output: 10 },
    "claude-fable-5-1": { input: 10, output: 50 }, "claude-fable-5-2": { input: 8, output: 40 }
  };
  var SEARCH_PRICE = 0.01;
  var WEEKS_PER_MONTH = 52 / 12;
  var costs = { market: [], national: [], loaded: false };
  function runCost(r) {
    var p = MODEL_PRICES[r.model];
    if (!p) return null;
    return ((r.input_tokens || 0) * p.input + (r.output_tokens || 0) * p.output) / 1e6 + (r.searches || 0) * SEARCH_PRICE;
  }
  function monthStart(d, back) { return new Date(d.getFullYear(), d.getMonth() - (back || 0), 1); }
  async function loadCosts() {
    if (RR.state().role !== "admin") { costs = { market: [], national: [], loaded: false }; renderCosts(); return; }
    var since = monthStart(new Date(), 1).toISOString();
    var cols = "id, position_id, ran_at, input_tokens, output_tokens, searches, model, error";
    var r = await Promise.all([
      sb.from("market_checks").select(cols + ", trigger").gte("ran_at", since).order("ran_at", { ascending: false }).limit(1000),
      sb.from("national_checks").select(cols).gte("ran_at", since).order("ran_at", { ascending: false }).limit(1000)
    ]);
    if (r[0].error || r[1].error) { costs = { market: [], national: [], loaded: false, error: RR.errText(r[0].error || r[1].error) }; renderCosts(); return; }
    costs = { market: r[0].data || [], national: r[1].data || [], loaded: true };
    renderCosts();
  }
  function costSummary(fromIso, toIso) {
    function within(x) { return x.ran_at >= fromIso && (!toIso || x.ran_at < toIso); }
    var out = { runs: 0, dollars: 0, unpriced: 0, market: 0, marketDollars: 0, national: 0, nationalDollars: 0, scheduled: 0, byPosition: {} };
    function add(x, kind) {
      var c = runCost(x); out.runs++; out[kind]++;
      if (kind === "market" && x.trigger === "schedule") out.scheduled++;
      if (c == null) { out.unpriced++; return; }
      out.dollars += c; out[kind + "Dollars"] += c;
      var b = out.byPosition[x.position_id] || (out.byPosition[x.position_id] = { runs: 0, dollars: 0 });
      b.runs++; b.dollars += c;
    }
    costs.market.filter(within).forEach(function (x) { add(x, "market"); });
    costs.national.filter(within).forEach(function (x) { add(x, "national"); });
    return out;
  }
  // What the scheduled market checks come to in a month at today's tracking: each tracked open
  // position's runs per month times its average recent run (or the overall average).
  function scheduledOutlook() {
    var st = RR.state(), tracked = st.positions.filter(function (p) { return p.status === "open" && p.market_tracking; });
    var priced = costs.market.map(runCost).filter(function (c) { return c != null && c > 0; });
    var overall = priced.length ? priced.reduce(function (a, b) { return a + b; }, 0) / priced.length : 0.55;
    var weekly = 0, monthly = 0, dollars = 0;
    tracked.forEach(function (p) {
      var mine = costs.market.filter(function (x) { return x.position_id === p.id; }).map(runCost).filter(function (c) { return c != null && c > 0; });
      var avg = mine.length ? mine.reduce(function (a, b) { return a + b; }, 0) / mine.length : overall;
      var perMonth = p.market_interval_days === 7 ? WEEKS_PER_MONTH : 30.44 / (p.market_interval_days || 30);
      if (p.market_interval_days === 7) weekly++; else monthly++;
      dollars += avg * perMonth;
    });
    return { tracked: tracked.length, weekly: weekly, monthly: monthly, dollars: dollars };
  }
  function renderCosts() {
    var box = $("posCosts");
    if (!box) { box = el("div", "sitebox costbox"); box.id = "posCosts"; var site = $("posSite"); site.parentNode.insertBefore(box, site.nextSibling); }
    box.innerHTML = "";
    if (RR.state().role !== "admin" || (!costs.loaded && !costs.error)) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el("h2", null, "Market check spending (admins only)"));
    if (costs.error) { box.appendChild(el("p", "status", "Could not load the runs: " + costs.error)); return; }
    var now = new Date(), thisStart = monthStart(now, 0), lastStart = monthStart(now, 1);
    var monthName = function (d) { return d.toLocaleDateString(undefined, { month: "long" }); };
    var cur = costSummary(thisStart.toISOString(), null), prev = costSummary(lastStart.toISOString(), thisStart.toISOString());
    function dollars(n) { return "$" + n.toFixed(2); }
    function runs(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }
    var parts = [];
    if (cur.market) parts.push(runs(cur.market, "market check") + " " + dollars(cur.marketDollars) + (cur.scheduled ? ", " + cur.scheduled + " of them scheduled" : ""));
    if (cur.national) parts.push(runs(cur.national, "national check") + " " + dollars(cur.nationalDollars));
    var line = monthName(now) + " so far: " + (cur.runs ? "about " + dollars(cur.dollars) + " (" + parts.join("; ") + ")" : "no runs") +
      ". " + monthName(lastStart) + ": " + (prev.runs ? "about " + dollars(prev.dollars) + " (" + runs(prev.runs, "run") + ")" : "no runs") + ".";
    box.appendChild(el("p", "status", line));
    var o = scheduledOutlook();
    box.appendChild(el("p", "status", o.tracked
      ? "Tracked on a schedule: " + runs(o.tracked, "open position") + " (" + [o.weekly ? o.weekly + " weekly" : "", o.monthly ? o.monthly + " monthly" : ""].filter(Boolean).join(", ") + "), about " + dollars(o.dollars) + " a month at recent run costs. Check now and national checks come on top."
      : "No open position is tracked on a schedule, so checks cost money only when someone runs one."));
    var ids = Object.keys(cur.byPosition);
    if (ids.length) {
      var d = el("details", "cost-detail");
      d.appendChild(el("summary", null, "By position this month"));
      var tbl = el("table", "mini"), tb = el("tbody");
      var th = el("thead"), trh = el("tr"); ["Position", "Runs", "About"].forEach(function (h, i) { trh.appendChild(el("th", i ? "num" : null, h)); }); th.appendChild(trh); tbl.appendChild(th);
      ids.sort(function (a, b) { return cur.byPosition[b].dollars - cur.byPosition[a].dollars; }).forEach(function (id) {
        var p = RR.state().positionById[id], b = cur.byPosition[id], tr = el("tr"), td = el("td");
        if (p) td.appendChild(linkBtn(p.title + " (" + p.location + ")", function () { openPosition(id); })); else td.textContent = "(removed position)";
        tr.appendChild(td); tr.appendChild(el("td", "num", String(b.runs))); tr.appendChild(el("td", "num", dollars(b.dollars)));
        tb.appendChild(tr);
      });
      tbl.appendChild(tb); d.appendChild(tbl); box.appendChild(d);
    }
    box.appendChild(el("p", "hint", "Worked out from each run's tokens and web searches at Claude list prices, so a little above the real bill (cached input costs less). The Claude Console shows the exact amount and the monthly cap." + (cur.unpriced ? " " + runs(cur.unpriced, "run") + " used a model without a price here and " + (cur.unpriced === 1 ? "is" : "are") + " not counted." : "")));
  }

  // ---------- rexius.com careers page ----------
  // The Edge Function recruiting-careers-sync compares the job pages on rexius.com/blogs/careers
  // with the positions every morning: a position closes when its page is taken down, opens when
  // one is published, and takes its pay range from the page. This box shows the last check, what
  // recent checks changed, and what the sync will not decide alone (a new page it cannot tie to
  // a position, a pay line it cannot read). Nothing shows until the tables exist.
  var site = { pages: [], runs: [], loaded: false, busy: false };
  var SITE_CHANGE_DAYS = 14, SITE_CHANGE_MAX = 8;
  async function loadSite() {
    var r = await Promise.all([
      sb.from("careers_pages").select("id, url, title, location, pay_text, pay_problem, pay_applied_text, gone_at, last_seen_at, position_id, ignored, body_text"),
      sb.from("careers_sync_runs").select("id, ran_at, trigger, ok, pages_listed, changes, flags, error").order("ran_at", { ascending: false }).limit(20)
    ]);
    if (r[0].error || r[1].error) { site.loaded = false; return; }
    site.pages = r[0].data || []; site.runs = r[1].data || []; site.loaded = true;
  }
  function sitePageLink(pg) { return extLink(pg.url, pg.title || pg.url.split("/").pop()); }
  function renderSite() {
    var box = $("posSite"); if (!box) return;
    box.innerHTML = "";
    var st = RR.state(), latest = site.runs[0] || null;
    if (!site.loaded || (!latest && !st.staff)) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el("h2", null, "rexius.com careers page"));

    var livePages = site.pages.filter(function (pg) { return !pg.gone_at && !pg.ignored && pg.last_seen_at; });
    var attention = el("ul"), n = 0;
    livePages.filter(function (pg) { return !pg.position_id; }).forEach(function (pg) {
      var li = el("li"); n++;
      li.appendChild(el("b", null, "Job page not tied to a position: "));
      li.appendChild(sitePageLink(pg));
      li.appendChild(document.createTextNode((pg.location ? " (" + pg.location + ")" : " (no single location tag)") + (pg.pay_text ? ", " + pg.pay_text.replace(/[.\s]+$/, "") : "") + ". "));
      if (st.staff) {
        var row = el("span", "row");
        var sel = positionSelectAt(pg.location || "");
        row.appendChild(sel);
        var btn = el("button", "btn small", "Tie to position"); btn.type = "button";
        btn.addEventListener("click", function () { if (!sel.value) { RR.notice("Pick a position first."); return; } btn.disabled = true; setSitePage(pg, { position_id: sel.value }); });
        row.appendChild(btn);
        row.appendChild(linkBtn("Add position", function () { newPosition({ title: pg.title || "", location: pg.location || "", jotform_option_label: pg.title || "", status: "open" }); }));
        row.appendChild(linkBtn("Not a job", function () { setSitePage(pg, { ignored: true }); }));
        li.appendChild(row);
      }
      attention.appendChild(li);
    });
    livePages.filter(function (pg) { return pg.position_id && pg.pay_problem && pg.pay_text !== pg.pay_applied_text; }).forEach(function (pg) {
      var li = el("li"), p = st.positionById[pg.position_id]; n++;
      li.appendChild(el("b", null, "Pay line not understood: "));
      li.appendChild(sitePageLink(pg));
      li.appendChild(document.createTextNode(" says \u201c" + pg.pay_text + "\u201d (" + pg.pay_problem + "). " + (p ? "The position keeps " + (fmtPay(p) || "no range") + "; set it by hand or reword the page. " : "")));
      if (p) li.appendChild(linkBtn("Open", function () { openPosition(p.id); }));
      attention.appendChild(li);
    });
    if (latest && latest.ok) (latest.flags || []).forEach(function (f) {
      var li = el("li"), p = f.position_id ? st.positionById[f.position_id] : null;
      if (f.kind === "not_listed") li.appendChild(document.createTextNode("A job page left the careers list but still opens: "));
      else if (f.kind === "unreachable") li.appendChild(document.createTextNode("A job page left the careers list and could not be checked, so nothing was changed: "));
      else if (f.kind === "pay_conflict") li.appendChild(document.createTextNode("Two live pages for " + (f.title || "one position") + " show different pay, so the range was left alone. "));
      else if (f.kind === "tags_unavailable") li.appendChild(document.createTextNode("The location lists on the site could not be read; new pages will be placed at the next check."));
      else return;
      if (f.url) li.appendChild(extLink(f.url, f.title || f.url.split("/").pop()));
      if (p) { li.appendChild(document.createTextNode(" ")); li.appendChild(linkBtn("Open", function () { openPosition(p.id); })); }
      attention.appendChild(li); n++;
    });

    var status = el("p", "status");
    if (!latest) status.textContent = "The careers page has not been checked yet.";
    else if (!latest.ok && !(latest.changes || []).length) status.textContent = "The check on " + RR.fmtDateTime(new Date(latest.ran_at)) + " changed nothing: " + (latest.error || "it failed") + ".";
    else {
      var tied = livePages.filter(function (pg) { return pg.position_id; }).length;
      status.textContent = "Checked " + RR.fmtDateTime(new Date(latest.ran_at)) + ": " + livePages.length + " job page" + (livePages.length === 1 ? "" : "s") + " up, " + (tied === livePages.length ? "all" : tied) + " tied to positions." + (latest.ok ? "" : " Some changes could not be saved and will be retried.");
    }
    box.appendChild(status);
    if (n) box.appendChild(attention);
    box.classList.toggle("warn", n > 0 || !!(latest && !latest.ok));

    var since = Date.now() - SITE_CHANGE_DAYS * 86400000, recent = [];
    site.runs.forEach(function (run) {
      if (new Date(run.ran_at).getTime() < since) return;
      (run.changes || []).forEach(function (c) { if (c.kind === "pay" || c.kind === "closed" || c.kind === "opened") recent.push({ at: run.ran_at, c: c }); });
    });
    if (recent.length) {
      box.appendChild(el("h3", null, "Changed by the sync in the last " + SITE_CHANGE_DAYS + " days"));
      var ul = el("ul", "changes");
      recent.slice(0, SITE_CHANGE_MAX).forEach(function (x) {
        var c = x.c, li = el("li");
        var what = c.kind === "pay" ? "pay " + c.from + " \u2192 " + c.to : c.kind === "closed" ? "closed, its job page was taken down" : "opened, its job page was published";
        li.appendChild(document.createTextNode(RR.fmtDate(new Date(x.at)) + " \u00b7 " + c.title + " (" + c.location + "): " + what + ". "));
        if (st.positionById[c.position_id]) li.appendChild(linkBtn("Open", function () { openPosition(c.position_id); }));
        ul.appendChild(li);
      });
      if (recent.length > SITE_CHANGE_MAX) ul.appendChild(el("li", "more", "and " + (recent.length - SITE_CHANGE_MAX) + " more"));
      box.appendChild(ul);
    }

    var hint = el("p", "hint", "Checked every morning. A position closes when its job page is taken down, opens when one is published, and takes its pay range from the page\u2019s Pay line. A position you open or close by hand stays that way until the site changes, and positions that never had a page are left alone.");
    if (st.staff) hint.appendChild(linkBtn(site.busy ? "Checking\u2026" : "Check now", function () { if (!site.busy) checkSiteNow(); }));
    box.appendChild(hint);
  }
  async function setSitePage(pg, patch) {
    var r = await sb.from("careers_pages").update(patch).eq("id", pg.id);
    if (r.error) { RR.notice("Could not save: " + RR.errText(r.error)); renderSite(); return; }
    await loadSite(); renderSite();
    var p = patch.position_id ? RR.state().positionById[patch.position_id] : null;
    if (p) RR.notice("Tied to " + p.title + ". The next check adds its rexius.com posting and pay." + (p.status !== "open" ? " The position is " + STATUS_LABEL[p.status].toLowerCase() + " while its page is up: set it to Open if it is hiring." : ""));
  }
  async function checkSiteNow() {
    site.busy = true; renderSite();
    var r = await sb.functions.invoke("recruiting-careers-sync", { body: {} });
    var payload = r.data || null;
    if (r.error && r.error.context && typeof r.error.context.json === "function") { try { payload = await r.error.context.json(); } catch (e) { payload = null; } }
    site.busy = false;
    if (r.error || !payload) { RR.notice("Could not check the careers page: " + ((payload && payload.error) || (r.error ? RR.errText(r.error) : "no answer"))); renderSite(); return; }
    var made = (payload.changes || []).filter(function (c) { return c.kind === "pay" || c.kind === "closed" || c.kind === "opened"; }).length;
    RR.notice(payload.ok ? "Careers page checked: " + (made ? made + " change" + (made === 1 ? "" : "s") + " made." : "nothing to change.") : "Careers page check: " + (payload.error || "it failed") + ".");
    loaded = false;
    await Promise.all([load(), RR.reloadPositions()]);
    renderAll();
    if (openId === "spend") openSpend();
    else if (openId && openId !== "new") openPosition(openId);
  }

  function linkBtn(label, onClick) { var b = el("button", "link", label); b.type = "button"; b.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); onClick(); }); return b; }

  function filteredPositions() {
    var q = filters.q.trim().toLowerCase();
    return RR.state().positions.filter(function (p) {
      if (filters.status && p.status !== filters.status) return false;
      if (filters.loc && p.location !== filters.loc) return false;
      if (q && [p.title, p.department, p.hiring_manager, p.jotform_option_label, p.location].join(" ").toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function funnelCells(stats) {
    var wrap = el("div", "funnel");
    var fs = funnelStages();
    var base = stats ? stats.count : 0;
    fs.forEach(function (s) {
      var n = stats ? stats.funnel[s.id] : 0;
      var c = el("span", "fcell" + (n ? "" : " zero"), String(n));
      c.style.setProperty("--c", RR.stageColor(s.id));
      c.title = s.name + ": " + n + (base ? " (" + Math.round(100 * n / base) + "%)" : "");
      wrap.appendChild(c);
    });
    return wrap;
  }
  function renderTable(stats) {
    var st = RR.state();
    var rows = filteredPositions();
    var tbody = $("posRows"); tbody.innerHTML = "";
    $("posTable").hidden = !rows.length;
    $("posEmpty").hidden = !!rows.length;
    $("posEmpty").textContent = st.positions.length ? "No positions match. Change the status or location filter." : "No positions yet.";
    rows.sort(function (a, b) { return a.location.localeCompare(b.location) || a.title.localeCompare(b.title); });
    // Ticks only count for rows on screen: a filter change drops the ones it hides.
    var shown = {}; rows.forEach(function (p) { shown[p.id] = true; });
    Object.keys(picked).forEach(function (id) { if (!shown[id]) delete picked[id]; });
    rows.forEach(function (p) {
      var tr = el("tr", (p.id === openId ? "selected" : "") + (picked[p.id] ? " picked" : "")); tr.dataset.id = p.id;
      var s = stats[p.id];
      if (st.staff) tr.appendChild(pickCell(p, tr, rows));
      var tdT = el("td", "name"); tdT.appendChild(document.createTextNode(p.title));
      if (p.jotform_option_label && p.jotform_option_label !== p.title) tdT.appendChild(el("small", null, "Form label: " + p.jotform_option_label));
      tr.appendChild(tdT);
      tr.appendChild(el("td", "ploc", p.location));
      var tdS = el("td", "st"); tdS.appendChild(statusPill(p.status)); tr.appendChild(tdS);
      tr.appendChild(el("td", "col-dept", p.department || "—"));
      tr.appendChild(el("td", "col-mgr", p.hiring_manager || "—"));
      tr.appendChild(el("td", "col-pay", fmtPay(p) || "—"));
      var lo = p.lastOpening;
      var tdO = el("td", "col-open date", lo ? RR.fmtDay(lo.opened_at) : "—");
      if (lo) tdO.title = (lo.closed_at ? "Closed " + RR.fmtDay(lo.closed_at) : "Open now") + (p.openings.length > 1 ? " · " + p.openings.length + " openings" : "");
      tr.appendChild(tdO);
      var noOpening = filters.count === "opening" && !lo;
      var tdN = el("td", "num", noOpening ? "—" : s ? s.count.toLocaleString() : "0");
      tdN.title = noOpening ? "No opening recorded" : (filters.count === "opening" ? "Since this opening started on " + RR.fmtDay(lo.opened_at) : "Since records start") + (s && s.last ? " · latest " + RR.fmtDate(s.last) : "");
      tr.appendChild(tdN);
      var tdF = el("td", "col-funnel"); tdF.appendChild(funnelCells(s)); tr.appendChild(tdF);
      RR.rowOpens(tr, function () { openPosition(p.id); }, "Open " + p.title + ", " + p.location);
      tbody.appendChild(tr);
    });
    var th = $("posCountTh"); if (th) th.title = filters.count === "opening" ? "Applicants since each position's latest opening started" : "Applicants since records start";
    renderBulk(rows);
  }
  function statusPill(status) { var sp = el("span", "status-pill st-" + status, STATUS_LABEL[status] || status); return sp; }

  // ---------- Ticking rows and changing their status together (staff) ----------
  // The tick box sits in its own cell so a click on it, or beside it, never opens the drawer.
  function pickCell(p, tr, rows) {
    var td = el("td", "col-sel");
    var cb = el("input"); cb.type = "checkbox"; cb.checked = !!picked[p.id];
    cb.setAttribute("aria-label", "Select " + p.title + ", " + p.location);
    cb.addEventListener("click", function (e) { e.stopPropagation(); });
    cb.addEventListener("change", function () {
      if (cb.checked) picked[p.id] = true; else delete picked[p.id];
      tr.classList.toggle("picked", cb.checked);
      renderBulk(rows);
    });
    td.addEventListener("click", function (e) { e.stopPropagation(); if (e.target === td) cb.click(); });
    td.appendChild(cb);
    return td;
  }
  function pickedPositions() {
    var byId = RR.state().positionById;
    return Object.keys(picked).map(function (id) { return byId[id]; }).filter(Boolean);
  }
  function renderBulk(rows) {
    var bar = $("posBulk"), all = $("posSelAll");
    if (!RR.state().staff) { bar.hidden = true; return; }
    var ps = pickedPositions(), n = ps.length;
    all.checked = n > 0 && n === rows.length;
    all.indeterminate = n > 0 && n < rows.length;
    bar.hidden = !n;
    if (!n) return;
    $("posBulkCount").textContent = n + " selected";
    $("posBulkOpen").disabled = ps.every(function (p) { return p.status === "open"; });
    $("posBulkClose").disabled = ps.every(function (p) { return p.status === "closed"; });
  }
  function bulkConfirmText(ps, status) {
    var names = ps.map(function (p) { return "• " + p.title + " (" + p.location + ")"; });
    var list = names.slice(0, 15).join("\n") + (names.length > 15 ? "\n… and " + (names.length - 15) + " more" : "");
    var what = ps.length === 1 ? "this position" : "these " + ps.length + " positions";
    if (status === "closed") {
      return "Close " + what + "?\n\n" + list + "\n\n" +
        "Each current opening ends today. Applicants, notes, postings, pay and market history stay with the position; set it to Open again next season and a new opening starts.\n\n" +
        "Take them off the position dropdowns in Jotform too (English and Spanish forms). The warning on this page lists any still there.";
    }
    var tracked = ps.filter(function (p) { return p.market_tracking; }).length;
    return "Open " + what + "?\n\n" + list + "\n\n" +
      "Each starts a new opening today." +
      (tracked ? " " + tracked + (tracked === 1 ? " has" : " have") + " market tracking on, so a market check runs for " + (tracked === 1 ? "it" : "each") + " now, unless one ran in the last day" + (aiCost() ? " (about $0.50 a run)" : "") + "." : "") +
      "\n\nAdd them to the position dropdowns in Jotform too (English and Spanish forms) if they are not there.";
  }
  async function bulkSetStatus(status) {
    var ps = pickedPositions().filter(function (p) { return p.status !== status; });
    if (!ps.length) return;
    if (!confirm(bulkConfirmText(ps, status))) return;
    var ids = ps.map(function (p) { return p.id; });
    var btns = [$("posBulkOpen"), $("posBulkClose")];
    btns.forEach(function (b) { b.disabled = true; });
    $("posBulkCount").textContent = (status === "closed" ? "Closing " : "Opening ") + ids.length + "…";
    // One update for all of them: the openings and market-check triggers run per row, and if any
    // row is refused none changes.
    var r = await sb.from("positions").update({ status: status }).in("id", ids).select("id");
    if (r.error) { RR.notice("Could not change the status: " + RR.errText(r.error)); renderBulk(filteredPositions()); return; }
    var done = (r.data || []).length;
    picked = {};
    await afterPositionChange(false);
    if (openId && openId !== "new" && ids.indexOf(openId) >= 0) openPosition(openId);
    RR.notice((status === "closed" ? "Closed " : "Opened ") + done + " position" + (done === 1 ? "" : "s") + "." +
      (done < ids.length ? " " + (ids.length - done) + " could not be changed." : ""));
  }

  function renderUnmatched() {
    var st = RR.state();
    var u = unmatchedGroups();
    var pct = u.total ? Math.round(100 * u.linked / u.total) : 0;
    $("posMatchRate").textContent = u.linked.toLocaleString() + " of " + u.total.toLocaleString() + " applications are linked to a position (" + pct + "%). " + u.skipped.toLocaleString() + " answered “Any” or left it blank and cannot be linked." + (u.freeText ? " " + u.freeText.toLocaleString() + " CAS application" + (u.freeText === 1 ? " keeps" : "s keep") + " the position as typed." : "");
    var tbody = $("unmatchedRows"); tbody.innerHTML = "";
    $("unmatchedTable").hidden = !u.groups.length;
    $("unmatchedHint").textContent = u.groups.length
      ? (st.staff ? "Pick the position each text means and link it: an alias is saved and every application with that text at that location is linked now and in future imports. Or add it as a new position." : "HR links these to positions.")
      : (u.total ? "Every application with a position answer is linked." : "");
    u.groups.forEach(function (g) {
      var tr = el("tr");
      tr.appendChild(el("td", "name", g.text));
      tr.appendChild(el("td", null, g.location || "—"));
      tr.appendChild(el("td", "num", g.count.toLocaleString()));
      var td = el("td", "staff-only");
      if (st.staff) {
        var row = el("div", "row");
        var sel = positionSelectAt(g.location);
        row.appendChild(sel);
        var btn = el("button", "btn small", "Link"); btn.type = "button";
        btn.addEventListener("click", async function () {
          if (!sel.value) { RR.notice("Pick a position first."); return; }
          btn.disabled = true;
          var ok = await addAlias(sel.value, g.text, g.location, "Linked from the unmatched list");
          btn.disabled = false;
          if (ok) await RR.reloadApps();
        });
        row.appendChild(btn);
        row.appendChild(linkBtn("New position", function () { newPosition({ title: g.text, location: g.location, jotform_option_label: g.text, status: "closed" }); }));
        td.appendChild(row);
      }
      tr.appendChild(td);
      tbody.appendChild(tr);
    });
  }
  function positionSelectAt(loc) {
    var sel = el("select");
    var o0 = el("option", null, "Choose a position…"); o0.value = ""; sel.appendChild(o0);
    var ps = RR.state().positions.slice().sort(function (a, b) { return (a.location === loc ? 0 : 1) - (b.location === loc ? 0 : 1) || a.location.localeCompare(b.location) || a.title.localeCompare(b.title); });
    var lastLoc = null, og = null;
    ps.forEach(function (p) {
      if (p.location !== lastLoc) { og = el("optgroup"); og.label = p.location; sel.appendChild(og); lastLoc = p.location; }
      var o = el("option", null, p.title + (p.status !== "open" ? " (" + p.status + ")" : "")); o.value = p.id; og.appendChild(o);
    });
    return sel;
  }

  // ---------- Writes ----------
  async function addAlias(positionId, text, location, note) {
    var r = await sb.from("position_aliases").insert({ position_id: positionId, alias: text, location: location, note: note || null, created_by: RR.state().session.user.id }).select("id, position_id, alias, location, note, created_at").single();
    if (r.error) { RR.notice("Could not add the alias: " + RR.errText(r.error)); return false; }
    aliases.push(r.data);
    return true;
  }
  async function relinkAll() {
    var btn = $("posRelinkBtn"); btn.disabled = true; btn.textContent = "Re-linking…";
    var r = await sb.rpc("relink_applications", { p_all: false });
    btn.disabled = false; btn.textContent = "Re-link applications";
    if (r.error) { RR.notice("Re-link failed: " + RR.errText(r.error)); return; }
    RR.notice((r.data || 0) + " application" + (r.data === 1 ? "" : "s") + " newly linked to a position.");
    if (r.data) await RR.reloadApps();
  }

  // ---------- Drawer: one position ----------
  function newPosition(prefill) {
    openId = "new";
    history.replaceState(null, "", "#/positions/new");
    RR.showDrawer("New position", prefill.location || "", function (body) {
      body.appendChild(positionForm(Object.assign({ status: "open", location: filters.loc || "" }, prefill), true));
    });
  }
  function openPosition(id) {
    var st = RR.state(); var p = st.positionById[id]; if (!p) return;
    openId = id;
    history.replaceState(null, "", "#/positions/" + id);
    document.querySelectorAll("#posRows tr").forEach(function (tr) { tr.classList.toggle("selected", tr.dataset.id === id); });
    var stats = statsByPosition(null)[id];   // all time, whatever the list counts
    RR.showDrawer(p.title, p.location + " · " + (STATUS_LABEL[p.status] || p.status) + (stats ? " · " + stats.count.toLocaleString() + " applicant" + (stats.count === 1 ? "" : "s") : " · no applicants"), function (body) {
      var sec;
      // Details (edit for staff, read for managers)
      sec = RR.section(body, st.staff ? "Details" : "Position");
      if (st.staff) sec.appendChild(positionForm(p, false));
      else {
        var dl = el("dl", "kv");
        RR.kv(dl, "Department", p.department); RR.kv(dl, "Hiring manager", p.hiring_manager); RR.kv(dl, "Pay range", fmtPay(p));
        RR.kv(dl, "Form label", p.jotform_option_label);
        var d = docById(p.description_doc_id); if (d) { RR.kv(dl, "Description", d.title); }
        sec.appendChild(dl);
      }
      // Openings and pay history: the position's record across seasons
      sec = RR.section(body, "Openings");
      renderOpenings(sec, p);
      sec = RR.section(body, "Pay history");
      renderPayHistory(sec, p);
      // Funnel
      sec = RR.section(body, "Funnel (furthest stage reached)");
      renderFunnel(sec, p);
      // Aliases, folded: the closed line counts them
      sec = foldSection(body, "Also matches (aliases)", "aliases", p.id);
      renderAliases(sec, p);
      // Postings and spend, folded: the closed line names the channels and the spend
      sec = foldSection(body, "Postings" + (st.seesSpend ? " and spend" : ""), "postings", p.id);
      renderPostings(sec, p);
      // Market check (Phase 9a), folded: the closed line shows the latest run
      sec = foldSection(body, "Market check", "market", p.id);
      renderMarket(sec, p);
      // National market check with cost-of-living adjustment, folded the same way
      sec = foldSection(body, "National market check", "national", p.id);
      renderNational(sec, p);
      // Applications whose summary lists this position among the others they relate to (staff)
      if (st.staff) {
        sec = foldSection(body, "Other applications that relate to this role", "suggested", p.id);
        renderSuggested(sec, p);
      }
      // Applicants
      sec = RR.section(body, "Applicants");
      renderApplicants(sec, p);
    });
  }
  function docById(id) { return docs.filter(function (d) { return d.id === id; })[0] || null; }
  // What applicant summaries and market checks can read for this position's description, said
  // only when something is missing. Both read a library document's typed text only; a file is
  // invisible to them. The applicant summary then falls back to the text of a rexius.com job page
  // linked to the position (careers_pages.body_text); the market checks get the title only.
  function descriptionGap(p, docId) {
    var d = docById(docId);
    if (d && !d.storage_path) return "";
    var page = site.pages.some(function (pg) { return pg.position_id === p.id && !pg.ignored && pg.body_text && pg.body_text.trim(); });
    var what = d ? "This description is a file, which applicant summaries and market checks can’t read. "
                 : "No job description is linked. ";
    var then = page ? "Summaries use the rexius.com job page’s text instead; market checks get the title only."
                    : "Summaries and market checks get the title only.";
    var fix = d ? " To fix it, open the document and choose “Type or paste the text”." : " Add one under Documents as typed text, then pick it here.";
    return what + then + fix;
  }

  // Folded sections: aliases, postings and the market and national checks are long and rarely
  // needed at a glance, so they start closed with a one-line summary beside the title. Whether one
  // is open is kept while the same position stays in the drawer (a redraw after a save or a
  // refresh keeps it) and forgotten for the next position.
  var folds = { id: null, open: {} };
  function foldSection(body, title, key, positionId) {
    if (folds.id !== positionId) folds = { id: positionId, open: {} };
    var sec = el("details", "sec fold"); sec.open = !!folds.open[key];
    var sm = el("summary");
    sm.appendChild(el("span", "fold-title", title));
    sm.appendChild(el("span", "fold-meta", "Loading…"));
    sec.appendChild(sm);
    sec.addEventListener("toggle", function () { folds.open[key] = sec.open; });
    body.appendChild(sec);
    return sec;
  }
  // Sets the closed line of the fold that holds `node`; `flag` is a warning tag kept visible.
  function setFoldLine(node, text, flag) {
    var sec = node.closest("details.fold"); if (!sec) return;
    var m = sec.querySelector(".fold-meta"); m.textContent = text;
    if (flag) m.appendChild(el("span", "tag warn", flag));
  }
  // A market or national check's closed line: the latest run, with a below-market flag kept
  // visible so it is not hidden by the fold.
  function setFoldMeta(box, latest, running, outcome) {
    setFoldLine(box,
      !latest ? "Not run yet" : running ? "Running… started " + RR.relTime(new Date(latest.ran_at)) : "Last run " + RR.fmtDateTime(new Date(latest.ran_at)) + " · " + outcome,
      latest && !running ? runFlag(latest) : null);
  }
  // The flag a run raises: for market checks since 2026-12-03 the verdict ("Below market" or
  // "Mixed", which weighs per-mile pay too); for earlier runs and national checks, below_market.
  function runFlag(c) {
    var pm = RR.marketReport && RR.marketReport.payModel ? RR.marketReport.payModel(c) : null;
    if (pm) return pm.verdict.tone === "warn" ? pm.verdict.chip : null;
    return c.below_market ? "Below market" : null;
  }
  // Postings' closed line: the channels, whether they are still up and, for admins and the advertiser, the spend.
  function postingsLine(positionId) {
    var mine = postings.filter(function (x) { return x.position_id === positionId; });
    if (!mine.length) return "Not posted anywhere yet";
    var today = RR.ymd(new Date()), n = mine.length;
    var up = mine.filter(function (x) { return !x.ended_at || x.ended_at >= today; }).length;
    var channels = [];
    mine.forEach(function (x) { var c = CHANNEL_LABEL[x.channel] || x.channel; if (channels.indexOf(c) < 0) channels.push(c); });
    var state = up === n ? (n === 1 ? "still up" : "all " + n + " still up") : up === 0 ? (n === 1 ? "ended" : "all " + n + " ended") : up + " of " + n + " still up";
    var line = channels.join(", ") + " · " + state;
    if (RR.state().seesSpend) {
      var ids = mine.map(function (x) { return x.id; });
      var total = spend.filter(function (s) { return ids.indexOf(s.posting_id) >= 0; }).reduce(function (t, s) { return t + Number(s.spend || 0); }, 0);
      line += " · " + (total ? "$" + total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " spent" : "no spend entered");
    }
    return line;
  }

  function positionForm(p, isNew) {
    var st = RR.state();
    var form = el("form", "review");
    var f = {};
    function field(label, key, type, attrs) {
      var l = el("label", null, label); var i = el("input"); i.type = type || "text"; i.value = p[key] == null ? "" : String(p[key]);
      if (attrs) Object.keys(attrs).forEach(function (k) { i[k] = attrs[k]; });
      l.appendChild(i); f[key] = i; return l;
    }
    function select(label, key, options, allowBlank) {
      var l = el("label", null, label); var s = el("select");
      if (allowBlank) { var o0 = el("option", null, allowBlank === true ? "—" : allowBlank); o0.value = ""; s.appendChild(o0); }
      options.forEach(function (o) { var opt = el("option", null, o[1]); opt.value = o[0]; if (String(p[key] || "") === o[0]) opt.selected = true; s.appendChild(opt); });
      l.appendChild(s); f[key] = s; return l;
    }
    form.appendChild(field("Title", "title", "text", { required: true, placeholder: "As it will appear on the careers page" }));
    var r1 = el("div", "row");
    var ll = el("label", null, "Location"); var loc = el("input"); loc.type = "text"; loc.required = true; loc.value = p.location || ""; loc.setAttribute("list", "posLocList");
    var dl = el("datalist"); dl.id = "posLocList"; locations().forEach(function (l) { var o = el("option"); o.value = l; dl.appendChild(o); }); ll.appendChild(loc); ll.appendChild(dl); f.location = loc; r1.appendChild(ll);
    r1.appendChild(select("Status", "status", [["draft", "Draft"], ["open", "Open"], ["closed", "Closed"]]));
    form.appendChild(r1);
    form.appendChild(el("div", "hint", "Open starts an opening and Closed ends it; the position keeps its applicants, postings, pay and market history from one season to the next. Correct the dates under Openings."));
    var r2 = el("div", "row");
    r2.appendChild(field("Department", "department"));
    r2.appendChild(field("Hiring manager", "hiring_manager"));
    form.appendChild(r2);
    var r3 = el("div", "row");
    r3.appendChild(field("Pay from", "pay_min", "number", { step: "0.01", min: "0" }));
    r3.appendChild(field("Pay to", "pay_max", "number", { step: "0.01", min: "0" }));
    r3.appendChild(select("Per", "pay_unit", [["hour", "Hour"], ["year", "Year"]], true));
    form.appendChild(r3);
    form.appendChild(el("div", "hint", "The advertised range only. An individual's wage is never stored here or anywhere in the app. Every change is kept in the pay history."));
    // Why the range changed: shown once a pay field differs from what is saved, and written to
    // the pay history row the database adds for this save.
    var payNote = field("Why the pay changed (optional)", "pay_note", "text", { placeholder: "For example: raised to fill spring crews" });
    payNote.hidden = true; form.appendChild(payNote);
    function payOf(src) { return [src.pay_min == null || src.pay_min === "" ? null : Number(src.pay_min), src.pay_max == null || src.pay_max === "" ? null : Number(src.pay_max), src.pay_unit || null].join("|"); }
    var savedPay = payOf(p);
    function currentPay() { return payOf({ pay_min: f.pay_min.value, pay_max: f.pay_max.value, pay_unit: f.pay_unit.value }); }
    [f.pay_min, f.pay_max, f.pay_unit].forEach(function (i) { i.addEventListener(i.tagName === "SELECT" ? "change" : "input", function () { payNote.hidden = currentPay() === savedPay; }); });
    form.appendChild(field("Label in the form's dropdown", "jotform_option_label", "text", { placeholder: "Exact option text on the English form (blank: use the title)" }));
    var ld = el("label", null, "Job description (document library)"); var ds = el("select");
    var od = el("option", null, "—"); od.value = ""; ds.appendChild(od);
    // Retired documents are left out unless one is still linked, which then says so.
    docs.filter(function (d) { return (d.kind === "description" && !d.retired_at) || d.id === p.description_doc_id; }).forEach(function (d) { var o = el("option", null, d.title + (d.retired_at ? " (retired)" : "")); o.value = d.id; if (d.id === p.description_doc_id) o.selected = true; ds.appendChild(o); });
    ld.appendChild(ds); f.description_doc_id = ds;
    var descNote = el("div", "hint warn"); ld.appendChild(descNote);
    function syncDescNote() { var t = isNew ? "" : descriptionGap(p, ds.value || null); descNote.textContent = t; descNote.hidden = !t; }
    ds.addEventListener("change", syncDescNote); syncDescNote();
    form.appendChild(ld);
    var btns = el("div", "row");
    var save = el("button", "btn small primary", isNew ? "Add position" : "Save"); save.type = "submit"; btns.appendChild(save);
    var status = el("span", "saving"); btns.appendChild(status);
    if (!isNew) {
      var del = el("button", "link", "Delete position"); del.type = "button";
      del.addEventListener("click", async function () {
        var n = st.apps.filter(function (a) { return a.positionId === p.id; }).length;
        if (!confirm("Delete “" + p.title + "” (" + p.location + ") for good? " + (n ? n + " applications lose their link (they are not deleted). " : "") +
          "Its openings, pay history, market and national checks, postings, spend and aliases are deleted with it.\n\nTo take it off the list until next season, set it to Closed instead.")) return;
        var r = await sb.from("positions").delete().eq("id", p.id);
        if (r.error) { RR.notice("Could not delete: " + RR.errText(r.error)); return; }
        RR.closeDrawer(); await afterPositionChange(true);
      });
      btns.appendChild(del);
    }
    form.appendChild(btns);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var payload = {
        title: f.title.value.trim(), location: f.location.value.trim(), status: f.status.value,
        department: f.department.value.trim() || null, hiring_manager: f.hiring_manager.value.trim() || null,
        pay_min: f.pay_min.value === "" ? null : Number(f.pay_min.value), pay_max: f.pay_max.value === "" ? null : Number(f.pay_max.value), pay_unit: f.pay_unit.value || null,
        jotform_option_label: f.jotform_option_label.value.trim() || null,
        description_doc_id: f.description_doc_id.value || null
      };
      var note = currentPay() !== savedPay ? f.pay_note.value.trim() : "";
      save.disabled = true; status.textContent = "Saving…";
      var r = isNew ? await sb.from("positions").insert(payload).select("id").single() : await sb.from("positions").update(payload).eq("id", p.id).select("id").single();
      save.disabled = false;
      if (r.error) { status.textContent = ""; RR.notice("Could not save the position: " + RR.errText(r.error)); return; }
      status.textContent = "Saved";
      var id = r.data.id;
      if (note) {
        var h = await sb.from("position_pay_history").select("id").eq("position_id", id).order("id", { ascending: false }).limit(1);
        var hr = h.data && h.data[0] ? await sb.from("position_pay_history").update({ note: note }).eq("id", h.data[0].id) : h;
        if (hr.error) RR.notice("The position was saved, but the pay note was not: " + RR.errText(hr.error));
      }
      await afterPositionChange(isNew || payload.jotform_option_label !== p.jotform_option_label || payload.title !== p.title);
      openPosition(id);
    });
    return form;
  }
  // Positions changed: reload them, re-link applications if labels may now match, redraw.
  async function afterPositionChange(relink) {
    await RR.reloadPositions();
    if (relink) { var r = await sb.rpc("relink_applications", { p_all: false }); if (!r.error && r.data) await RR.reloadApps(); }
    renderAll();
  }

  // The drawer's funnel for one opening or all time, with a picker; starts on the list's choice.
  function renderFunnel(sec, p) {
    var box = el("div", "funnel-pick"); sec.appendChild(box);
    var sel = null;
    if (p.openings.length) {
      sel = el("select"); sel.setAttribute("aria-label", "Count applicants for");
      p.openings.forEach(function (o, i) {
        var t = (i === 0 ? "Latest opening, " : "Opening, ") + RR.fmtDay(o.opened_at) + (o.closed_at ? " – " + RR.fmtDay(o.closed_at) : " (open now)");
        var opt = el("option", null, t); opt.value = o.id; sel.appendChild(opt);
      });
      var all = el("option", null, "All time"); all.value = ""; sel.appendChild(all);
      sel.value = filters.count === "opening" ? p.openings[0].id : "";
      box.appendChild(sel);
    }
    var bars = el("div"); box.appendChild(bars);
    var note = el("div", "hint"); box.appendChild(note);
    function draw() {
      var o = sel && sel.value ? p.openings.filter(function (x) { return x.id === sel.value; })[0] : null;
      var w = o ? openingWindow(p, o) : null;
      var stats = statsByPosition(w ? function (a) { return inWindow(a, w); } : null)[p.id];
      bars.innerHTML = ""; bars.appendChild(funnelBars(stats, !!o));
      note.textContent = o ? "Applicants from " + RR.fmtDay(w.from) + (w.to ? " until the next opening on " + RR.fmtDay(w.to) : " on") + "." : "";
      note.hidden = !o;
    }
    if (sel) sel.addEventListener("change", draw);
    draw();
  }
  function funnelBars(stats, forOpening) {
    var wrap = el("div", "bars");
    var fs = funnelStages();
    var base = stats ? stats.count : 0;
    if (!base) { wrap.appendChild(el("div", "hint", forOpening ? "No applications in this opening." : "No applications linked to this position.")); return wrap; }
    fs.forEach(function (s) {
      var n = stats.funnel[s.id];
      var row = el("div", "barrow");
      row.appendChild(el("span", "barlabel", s.name));
      var track = el("span", "track"); var fill = el("span", "fill"); fill.style.width = (100 * n / base) + "%"; fill.style.background = RR.stageColor(s.id); track.appendChild(fill); row.appendChild(track);
      row.appendChild(el("span", "barnum", n.toLocaleString() + (s.sort_order > fs[0].sort_order ? " (" + Math.round(100 * n / base) + "%)" : "")));
      wrap.appendChild(row);
    });
    return wrap;
  }

  function renderAliases(sec, p) {
    var st = RR.state();
    sec.querySelectorAll(".log, .review, .hint").forEach(function (n) { n.remove(); });
    var mine = aliases.filter(function (a) { return a.position_id === p.id; });
    var shown = mine.slice(0, 2).map(function (a) { return "“" + a.alias + "”"; }).join(", ") + (mine.length > 2 ? " and " + (mine.length - 2) + " more" : "");
    setFoldLine(sec, mine.length ? shown : "None; matches the form label or the title");
    if (!mine.length) sec.appendChild(el("div", "hint", "No aliases. Applications match this position when their position text equals the form label or the title at " + p.location + "."));
    else {
      var ul = el("ul", "log");
      mine.forEach(function (a) {
        var li = el("li");
        li.appendChild(document.createTextNode("“" + a.alias + "” at " + a.location));
        if (a.note) li.appendChild(el("span", "meta", " · " + a.note));
        if (st.staff) { var del = linkBtn("Remove", async function () {
          var r = await sb.from("position_aliases").delete().eq("id", a.id);
          if (r.error) { RR.notice("Could not remove the alias: " + RR.errText(r.error)); return; }
          aliases = aliases.filter(function (x) { return x.id !== a.id; }); renderAliases(sec, p);
        }); del.style.marginLeft = "8px"; li.appendChild(del); }
        ul.appendChild(li);
      });
      sec.appendChild(ul);
    }
    if (!st.staff) return;
    var form = el("form", "review");
    var row = el("div", "row");
    var la = el("label", null, "Text applicants chose or typed"); var txt = el("input"); txt.type = "text"; txt.required = true; txt.placeholder = "Landscape Material Blower Truck Crew Member"; la.appendChild(txt); row.appendChild(la);
    var ll = el("label", null, "At location"); var loc = el("input"); loc.type = "text"; loc.required = true; loc.value = p.location; loc.setAttribute("list", "posLocList2");
    var dl = el("datalist"); dl.id = "posLocList2"; locations().forEach(function (l) { var o = el("option"); o.value = l; dl.appendChild(o); }); ll.appendChild(loc); ll.appendChild(dl); row.appendChild(ll);
    form.appendChild(row);
    var btn = el("button", "btn small", "Add alias"); btn.type = "submit"; form.appendChild(btn);
    form.addEventListener("submit", async function (e) {
      e.preventDefault(); btn.disabled = true;
      var ok = await addAlias(p.id, txt.value.trim(), loc.value.trim(), null);
      btn.disabled = false;
      if (ok) { txt.value = ""; renderAliases(sec, p); await RR.reloadApps(); }
    });
    sec.appendChild(form);
  }

  function renderPostings(sec, p) {
    var st = RR.state();
    sec.querySelectorAll(".postings, .hint, .btn").forEach(function (n) { n.remove(); });
    var mine = postings.filter(function (x) { return x.position_id === p.id; });
    var wrap = el("div", "postings");
    if (!mine.length) wrap.appendChild(el("div", "hint", "Not posted anywhere yet."));
    mine.forEach(function (po) { wrap.appendChild(st.adsWork ? postingForm(p, po, sec) : postingView(po)); });
    sec.appendChild(wrap);
    setFoldLine(sec, postingsLine(p.id));
    if (st.adsWork) {
      var add = el("button", "btn small", "Add posting"); add.type = "button";
      add.addEventListener("click", function () { wrap.querySelectorAll(".hint").forEach(function (n) { n.remove(); }); wrap.appendChild(postingForm(p, null, sec)); });
      sec.appendChild(add);
    }
  }
  function postingView(po) {
    var d = el("div", "posting");
    var head = el("div", null, (CHANNEL_LABEL[po.channel] || po.channel) + " · posted " + RR.fmtDay(po.posted_at) + (po.ended_at ? ", ended " + RR.fmtDay(po.ended_at) : ", still up"));
    d.appendChild(head);
    if (RR.safeHref(po.url)) { var a = el("a", null, po.url); a.href = RR.safeHref(po.url); a.target = "_blank"; a.rel = "noopener"; d.appendChild(a); }
    else if (po.url) d.appendChild(el("span", null, po.url));
    if (po.utm_source || po.utm_campaign) d.appendChild(el("div", "meta", "UTM " + [po.utm_source, po.utm_campaign].filter(Boolean).join(" / ")));
    if (po.notes) d.appendChild(el("div", "meta", po.notes));
    return d;
  }
  function postingForm(p, po, sec) {
    var isNew = !po; po = po || { channel: "indeed", posted_at: RR.ymd(new Date()) };
    var form = el("form", "review posting");
    var r1 = el("div", "row");
    var lc = el("label", null, "Channel"); var ch = el("select"); Object.keys(CHANNEL_LABEL).forEach(function (k) { var o = el("option", null, CHANNEL_LABEL[k]); o.value = k; if (po.channel === k) o.selected = true; ch.appendChild(o); }); lc.appendChild(ch); r1.appendChild(lc);
    var lp = el("label", null, "Posted"); var pd = el("input"); pd.type = "date"; pd.required = true; pd.value = po.posted_at || ""; lp.appendChild(pd); r1.appendChild(lp);
    var le = el("label", null, "Ended"); var ed = el("input"); ed.type = "date"; ed.value = po.ended_at || ""; le.appendChild(ed); r1.appendChild(le);
    form.appendChild(r1);
    var lu = el("label", null, "URL"); var url = el("input"); url.type = "url"; url.value = po.url || ""; url.placeholder = "https://www.indeed.com/viewjob?jk=…"; lu.appendChild(url); form.appendChild(lu);
    var r2 = el("div", "row");
    var ls = el("label", null, "utm_source"); var us = el("input"); us.type = "text"; us.value = po.utm_source || ""; ls.appendChild(us); r2.appendChild(ls);
    var lk = el("label", null, "utm_campaign"); var uc = el("input"); uc.type = "text"; uc.value = po.utm_campaign || ""; lk.appendChild(uc); r2.appendChild(lk);
    form.appendChild(r2);
    var ln = el("label", null, "Notes"); var nt = el("input"); nt.type = "text"; nt.value = po.notes || ""; ln.appendChild(nt); form.appendChild(ln);
    var btns = el("div", "row");
    var save = el("button", "btn small", isNew ? "Add posting" : "Save posting"); save.type = "submit"; btns.appendChild(save);
    var status = el("span", "saving"); btns.appendChild(status);
    if (!isNew) btns.appendChild(linkBtn("Remove posting", async function () {
      if (!confirm("Remove this posting and its spend rows?")) return;
      var r = await sb.from("postings").delete().eq("id", po.id);
      if (r.error) { RR.notice("Could not remove the posting: " + RR.errText(r.error)); return; }
      postings = postings.filter(function (x) { return x.id !== po.id; }); spend = spend.filter(function (x) { return x.posting_id !== po.id; });
      renderPostings(sec, p);
    }));
    form.appendChild(btns);
    form.addEventListener("submit", async function (e) {
      e.preventDefault(); save.disabled = true; status.textContent = "Saving…";
      var payload = { position_id: p.id, channel: ch.value, url: url.value.trim() || null, utm_source: us.value.trim() || null, utm_campaign: uc.value.trim() || null, posted_at: pd.value, ended_at: ed.value || null, notes: nt.value.trim() || null };
      var cols = "id, position_id, channel, url, utm_source, utm_campaign, posted_at, ended_at, notes";
      var r = isNew ? await sb.from("postings").insert(payload).select(cols).single() : await sb.from("postings").update(payload).eq("id", po.id).select(cols).single();
      save.disabled = false;
      if (r.error) { status.textContent = ""; RR.notice("Could not save the posting: " + RR.errText(r.error)); return; }
      if (isNew) postings.unshift(r.data); else { var i = postings.findIndex(function (x) { return x.id === po.id; }); if (i >= 0) postings[i] = r.data; }
      renderPostings(sec, p);
    });
    if (isNew) return form;
    var wrap = el("div", "posting-wrap"); wrap.appendChild(form); if (RR.state().seesSpend) wrap.appendChild(spendBlock(po));
    return wrap;
  }
  // ---------- Spend ----------
  // Spend is typed in per posting and period from the channel's own per-job report. A posting's
  // periods may not overlap, so nothing is counted twice; the reports put a row's spend in the
  // month its period starts. "Enter spend" opens a month of every paid posting at once; each
  // posting's own block (in the position drawer) lists, edits and adds any period.
  var PAID_CHANNELS = ["indeed", "craigslist", "google_ads", "other"];
  var SPEND_COLS = "id, posting_id, period_start, period_end, spend, views, applies, notes";
  function money2(n) { return "$" + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function periodText(s) { return RR.fmtDay(s.period_start) + " – " + RR.fmtDay(s.period_end); }
  function numOrNull(v) { v = String(v == null ? "" : v).trim(); return v === "" ? null : Number(v); }
  function spendClash(postingId, start, end, exceptId) {
    return spend.filter(function (s) { return s.posting_id === postingId && s.id !== exceptId && s.period_start <= end && s.period_end >= start; })[0] || null;
  }
  // What is wrong with a spend row before it is saved, or null.
  function spendProblem(postingId, v, exceptId) {
    if (!v.period_start || !v.period_end) return "Enter the period's start and end.";
    if (v.period_end < v.period_start) return "The period ends before it starts.";
    if (v.spend == null) return "Enter the spend (0 if the posting cost nothing that period).";
    if (!(v.spend >= 0) || v.spend > 99999999) return "The spend must be an amount in dollars, 0 or more.";
    if ([v.views, v.applies].some(function (x) { return x != null && !(Number.isInteger(x) && x >= 0); })) return "Views and applies must be whole numbers, 0 or more.";
    var c = spendClash(postingId, v.period_start, v.period_end, exceptId);
    if (c) return "This posting already has spend for " + periodText(c) + ", which overlaps. Change that period instead, so the spend is not counted twice.";
    return null;
  }
  async function saveSpend(postingId, v, id) {
    var payload = { posting_id: postingId, period_start: v.period_start, period_end: v.period_end, spend: v.spend, views: v.views, applies: v.applies };
    var r = id ? await sb.from("channel_spend").update(payload).eq("id", id).select(SPEND_COLS).single()
      : await sb.from("channel_spend").insert(payload).select(SPEND_COLS).single();
    if (!r.error) { spend = spend.filter(function (x) { return x.id !== r.data.id; }); spend.push(r.data); }
    return r;
  }
  async function removeSpend(id) {
    var r = await sb.from("channel_spend").delete().eq("id", id);
    if (!r.error) spend = spend.filter(function (x) { return x.id !== id; });
    return r;
  }
  function spendInput(type, value, label, attrs) {
    var i = el("input"); i.type = type; i.value = value == null ? "" : String(value); i.setAttribute("aria-label", label);
    if (type === "number") { i.min = "0"; i.inputMode = attrs && attrs.money ? "decimal" : "numeric"; i.step = attrs && attrs.money ? "0.01" : "1"; i.placeholder = attrs && attrs.placeholder || ""; }
    else i.title = label;
    return i;
  }
  // Period, spend, views and applies inputs in one row, for adding or editing a period.
  function spendFields(v) {
    var row = el("div", "row spend-add");
    var f = {
      ps: spendInput("date", v.period_start, "Period start"), pe: spendInput("date", v.period_end, "Period end"),
      sp: spendInput("number", v.spend == null ? null : Number(v.spend).toFixed(2), "Spend", { money: true, placeholder: "Spend $" }),
      vw: spendInput("number", v.views, "Views", { placeholder: "Views" }), ap: spendInput("number", v.applies, "Applies", { placeholder: "Applies" })
    };
    [f.ps, f.pe, f.sp, f.vw, f.ap].forEach(function (x) { row.appendChild(x); });
    f.row = row;
    f.values = function () { return { period_start: f.ps.value, period_end: f.pe.value, spend: numOrNull(f.sp.value), views: numOrNull(f.vw.value), applies: numOrNull(f.ap.value) }; };
    return f;
  }
  function spendBlock(po, editId) {
    var box = el("div", "spend");
    function redraw(id) { var nb = spendBlock(po, id); box.replaceWith(nb); setFoldLine(nb, postingsLine(po.position_id)); }
    box.appendChild(el("div", "q", "Spend per period (from the channel's own report for this job)"));
    var rows = spend.filter(function (s) { return s.posting_id === po.id; }).sort(function (a, b) { return b.period_start.localeCompare(a.period_start); });
    var tbl = el("table", "mini");
    var thead = el("thead"); var trh = el("tr"); ["Period", "Spend", "Views", "Applies", ""].forEach(function (h, i) { trh.appendChild(el("th", i >= 1 && i <= 3 ? "num" : null, h)); }); thead.appendChild(trh); tbl.appendChild(thead);
    var tbody = el("tbody");
    if (!rows.length) { var tr0 = el("tr"); var td0 = el("td", "hint", "No spend entered."); td0.colSpan = 5; tr0.appendChild(td0); tbody.appendChild(tr0); }
    rows.forEach(function (s) {
      var tr = el("tr");
      if (s.id === editId) {
        var td = el("td"); td.colSpan = 5;
        var f = spendFields(s);
        var save = el("button", "btn small", "Save"); save.type = "button";
        save.addEventListener("click", async function () {
          var v = f.values(), problem = spendProblem(po.id, v, s.id);
          if (problem) { RR.notice(problem); return; }
          save.disabled = true;
          var r = await saveSpend(po.id, v, s.id);
          save.disabled = false;
          if (r.error) { RR.notice("Could not save the spend: " + RR.errText(r.error)); return; }
          redraw(null);
        });
        f.row.appendChild(save);
        f.row.appendChild(linkBtn("Cancel", function () { redraw(null); }));
        td.appendChild(f.row); tr.appendChild(td); tbody.appendChild(tr);
        return;
      }
      tr.appendChild(el("td", null, periodText(s)));
      tr.appendChild(el("td", "num", money2(s.spend)));
      tr.appendChild(el("td", "num", s.views == null ? "—" : Number(s.views).toLocaleString()));
      tr.appendChild(el("td", "num", s.applies == null ? "—" : Number(s.applies).toLocaleString()));
      var tdA = el("td", "acts");
      tdA.appendChild(linkBtn("Edit", function () { redraw(s.id); }));
      tdA.appendChild(linkBtn("Remove", async function () {
        if (!confirm("Remove the spend for " + periodText(s) + " (" + money2(s.spend) + ")?")) return;
        var r = await removeSpend(s.id);
        if (r.error) { RR.notice("Could not remove: " + RR.errText(r.error)); return; }
        redraw(null);
      }));
      tr.appendChild(tdA);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody); box.appendChild(tbl);
    // Add a period: defaults to last month.
    var now = new Date(); var first = new Date(now.getFullYear(), now.getMonth() - 1, 1); var last = new Date(now.getFullYear(), now.getMonth(), 0);
    var add = spendFields({ period_start: RR.ymd(first), period_end: RR.ymd(last) });
    var btn = el("button", "btn small", "Add"); btn.type = "button";
    btn.addEventListener("click", async function () {
      var v = add.values(), problem = spendProblem(po.id, v, null);
      if (problem) { RR.notice(problem); return; }
      btn.disabled = true;
      var r = await saveSpend(po.id, v, null);
      btn.disabled = false;
      if (r.error) { RR.notice("Could not add spend: " + RR.errText(r.error)); return; }
      redraw(null);
    });
    add.row.appendChild(btn);
    box.appendChild(add.row);
    var hint = el("div", "hint", "To enter a month for every posting at once, use ");
    hint.appendChild(linkBtn("Enter spend", function () { openSpend(); }));
    hint.appendChild(document.createTextNode(" above the positions list."));
    box.appendChild(hint);
    return box;
  }

  // ---------- Spend for a month, every paid posting at once ----------
  var spendMonth = null;        // "YYYY-MM" shown in the spend drawer
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function shiftMonth(ym, d) { var dt = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + d, 1); return dt.getFullYear() + "-" + pad2(dt.getMonth() + 1); }
  function monthBounds(ym) { var y = +ym.slice(0, 4), m = +ym.slice(5, 7); return { start: ym + "-01", end: ym + "-" + pad2(new Date(y, m, 0).getDate()) }; }
  function monthName(ym) { return new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }); }
  function openSpend(ym) {
    if (!RR.state().seesSpend) return;
    var thisMonth = RR.ymd(new Date()).slice(0, 7);
    spendMonth = ym || spendMonth || shiftMonth(thisMonth, -1);
    openId = "spend";
    history.replaceState(null, "", "#/positions/spend");
    document.querySelectorAll("#posRows tr.selected").forEach(function (tr) { tr.classList.remove("selected"); });
    RR.showDrawer("Enter spend", "One month at a time, from each channel's own report per job", drawSpendMonth);
  }
  function drawSpendMonth(body) {
    body.innerHTML = "";
    var st = RR.state(), ym = spendMonth, b = monthBounds(ym), thisMonth = RR.ymd(new Date()).slice(0, 7);
    var dirty = false;
    function go(d) {
      if (dirty && !confirm("Leave " + monthName(ym) + " without saving the figures you typed?")) return;
      spendMonth = shiftMonth(ym, d); drawSpendMonth(body);
    }
    var nav = el("div", "row spend-month");
    var prev = el("button", "btn small", "‹ Previous"); prev.type = "button"; prev.addEventListener("click", function () { go(-1); });
    var next = el("button", "btn small", "Next ›"); next.type = "button"; next.disabled = ym >= thisMonth; next.addEventListener("click", function () { go(1); });
    nav.appendChild(prev); nav.appendChild(el("h3", null, monthName(ym))); nav.appendChild(next);
    body.appendChild(nav);

    var live = postings.filter(function (po) { return PAID_CHANNELS.indexOf(po.channel) >= 0 && po.posted_at <= b.end && (!po.ended_at || po.ended_at >= b.start); });
    function pos(po) { return st.positionById[po.position_id] || { title: "(unknown position)", location: "" }; }
    live.sort(function (x, y) { var a = pos(x), c = pos(y); return a.location.localeCompare(c.location) || a.title.localeCompare(c.title) || x.channel.localeCompare(y.channel) || x.posted_at.localeCompare(y.posted_at); });

    body.appendChild(el("p", "hint", "Paid postings (Indeed, Craigslist, Google Ads, Other) that were up during " + monthName(ym) + ". Type each job's spend, and views and applies if the report shows them, then Save. Clearing a row's figures removes them. rexius.com and referral postings cost nothing and are left out."));

    var lines = [];
    if (!live.length) body.appendChild(el("div", "hint", "No paid postings were up during " + monthName(ym) + ". Add one below if a job was advertised."));
    else {
      var tbl = el("table", "mini spend-grid");
      var thead = el("thead"), trh = el("tr");
      ["Position", "Spend $", "Views", "Applies"].forEach(function (h, i) { trh.appendChild(el("th", i ? "num" : null, h)); });
      thead.appendChild(trh); tbl.appendChild(thead);
      var tbody = el("tbody");
      live.forEach(function (po) {
        var p = pos(po), tr = el("tr");
        var td = el("td");
        if (st.positionById[po.position_id]) td.appendChild(linkBtn(p.title, function () { if (!dirty || confirm("Leave without saving the figures you typed?")) openPosition(p.id); }));
        else td.appendChild(document.createTextNode(p.title));
        td.appendChild(el("div", "meta", [p.location, CHANNEL_LABEL[po.channel] || po.channel, "posted " + RR.fmtDay(po.posted_at) + (po.ended_at ? ", ended " + RR.fmtDay(po.ended_at) : "")].filter(Boolean).join(" · ")));
        tr.appendChild(td);
        var exact = spend.filter(function (s) { return s.posting_id === po.id && s.period_start === b.start && s.period_end === b.end; })[0] || null;
        var other = spend.filter(function (s) { return s.posting_id === po.id && s !== exact && s.period_start <= b.end && s.period_end >= b.start; });
        if (other.length) {
          var tdo = el("td", "meta"); tdo.colSpan = 3;
          tdo.appendChild(document.createTextNode("Entered for " + other.map(function (s) { return periodText(s) + ": " + money2(s.spend); }).join("; ") + ", which overlaps this month. Change it on the position. "));
          tr.appendChild(tdo); tbody.appendChild(tr);
          return;
        }
        var sp = spendInput("number", exact ? Number(exact.spend).toFixed(2) : null, "Spend for " + p.title + " on " + (CHANNEL_LABEL[po.channel] || po.channel), { money: true });
        var vw = spendInput("number", exact && exact.views, "Views");
        var ap = spendInput("number", exact && exact.applies, "Applies");
        [sp, vw, ap].forEach(function (i) { var c = el("td", "num"); c.appendChild(i); tr.appendChild(c); i.addEventListener("input", function () { dirty = true; }); });
        lines.push({ po: po, p: p, exact: exact, sp: sp, vw: vw, ap: ap });
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody);
      body.appendChild(tbl);
    }

    var total = spend.filter(function (s) { return s.period_start >= b.start && s.period_start <= b.end; }).reduce(function (t, s) { return t + Number(s.spend || 0); }, 0);
    var totalLine = el("p", "meta", "Entered for " + monthName(ym) + " so far: " + money2(total) + " (counted in the month each period starts).");
    if (lines.length) {
      var btns = el("div", "row spend-save");
      var save = el("button", "btn primary small", "Save " + monthName(ym)); save.type = "button";
      var status = el("span", "saving");
      btns.appendChild(save); btns.appendChild(status);
      body.appendChild(btns);
      save.addEventListener("click", async function () {
        var writes = [], removals = [], problems = [];
        lines.forEach(function (l) {
          var v = { period_start: b.start, period_end: b.end, spend: numOrNull(l.sp.value), views: numOrNull(l.vw.value), applies: numOrNull(l.ap.value) };
          var empty = v.spend == null && v.views == null && v.applies == null;
          if (empty) { if (l.exact) removals.push(l); return; }
          if (l.exact && l.exact.spend != null && Number(l.exact.spend) === v.spend && l.exact.views === v.views && l.exact.applies === v.applies) return;
          var problem = spendProblem(l.po.id, v, l.exact ? l.exact.id : null);
          if (problem) problems.push(l.p.title + " (" + (CHANNEL_LABEL[l.po.channel] || l.po.channel) + "): " + problem);
          else writes.push({ l: l, v: v });
        });
        if (problems.length) { RR.notice(problems[0] + (problems.length > 1 ? " (and " + (problems.length - 1) + " more)" : "")); return; }
        if (!writes.length && !removals.length) { status.textContent = "Nothing changed."; return; }
        if (removals.length && !confirm("Remove the " + monthName(ym) + " spend for " + removals.map(function (l) { return l.p.title + " (" + (CHANNEL_LABEL[l.po.channel] || l.po.channel) + ")"; }).join(", ") + "?")) return;
        save.disabled = true; status.textContent = "Saving…";
        var failed = null, saved = 0, removed = 0;
        for (var i = 0; i < writes.length; i++) {
          var r = await saveSpend(writes[i].l.po.id, writes[i].v, writes[i].l.exact ? writes[i].l.exact.id : null);
          if (r.error) { failed = failed || writes[i].l.p.title + ": " + RR.errText(r.error); } else saved++;
        }
        for (var j = 0; j < removals.length; j++) {
          var rr = await removeSpend(removals[j].exact.id);
          if (rr.error) { failed = failed || removals[j].p.title + ": " + RR.errText(rr.error); } else removed++;
        }
        drawSpendMonth(body);
        var done = [saved ? saved + " saved" : "", removed ? removed + " removed" : ""].filter(Boolean).join(", ");
        RR.notice(failed ? "Some figures were not saved. " + failed + (done ? " (" + done + ")" : "") : monthName(ym) + ": " + done + ".");
      });
    }
    body.appendChild(totalLine);

    // A paid job that is missing here has no posting yet: add one without leaving the drawer.
    var more = el("details", "spend-addpost");
    more.appendChild(el("summary", null, "A job is missing: add a posting"));
    var row = el("div", "row");
    var ps = positionSelectAt("");
    var ch = el("select"); ch.setAttribute("aria-label", "Channel");
    PAID_CHANNELS.forEach(function (k) { var o = el("option", null, CHANNEL_LABEL[k]); o.value = k; ch.appendChild(o); });
    var pd = spendInput("date", b.start, "Posted on");
    var add = el("button", "btn small", "Add posting"); add.type = "button";
    add.addEventListener("click", async function () {
      if (!ps.value) { RR.notice("Pick a position first."); return; }
      if (!pd.value) { RR.notice("Enter the date it was posted."); return; }
      add.disabled = true;
      var r = await sb.from("postings").insert({ position_id: ps.value, channel: ch.value, posted_at: pd.value }).select("id, position_id, channel, url, utm_source, utm_campaign, posted_at, ended_at, notes").single();
      add.disabled = false;
      if (r.error) { RR.notice("Could not add the posting: " + RR.errText(r.error)); return; }
      postings.unshift(r.data);
      if (r.data.posted_at > b.end) RR.notice("Added. It was posted after " + monthName(ym) + ", so it shows in a later month.");
      drawSpendMonth(body);
    });
    [ps, ch, pd, add].forEach(function (x) { row.appendChild(x); });
    more.appendChild(row);
    more.appendChild(el("div", "hint", "Add the job's address and end date on the position, under Postings and spend."));
    body.appendChild(more);
  }

  // ---------- Openings ----------
  // One row per period the position was open, written by a trigger when the status changes.
  // Applications count towards the opening they were submitted in, up to the day the position
  // next opened, and hires are those applicants who reached Hired (as in report_time_to_fill).
  // Staff can correct the dates and add a note; the current opening is closed by closing the
  // position, and the database refuses overlapping openings.
  function daysBetween(fromYmd, toYmd) {
    var a = /^(\d{4})-(\d{2})-(\d{2})/.exec(fromYmd), b = /^(\d{4})-(\d{2})-(\d{2})/.exec(toYmd);
    return Math.round((Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3])) / 86400000);
  }
  function openingStats(p) {
    var st = RR.state();
    var hired = st.stages.filter(function (s) { return s.is_hired; })[0];
    var asc = p.openings.slice().reverse(), out = {};
    asc.forEach(function (o) { out[o.id] = { applicants: 0, hires: 0 }; });
    st.apps.forEach(function (a) {
      if (a.positionId !== p.id) return;
      for (var i = asc.length - 1; i >= 0; i--) {
        if (a.dateKey >= asc[i].opened_at) { var s = out[asc[i].id]; s.applicants++; if (hired && a.furthestSort >= hired.sort_order) s.hires++; return; }
      }
    });
    return out;
  }
  function renderOpenings(sec, p) {
    var st = RR.state();
    sec.querySelectorAll(".openings").forEach(function (n) { n.remove(); });
    var box = el("div", "openings"); sec.appendChild(box);
    if (!p.openings.length) {
      box.appendChild(el("div", "hint", p.status === "draft" ? "A draft. Setting the status to Open starts its first opening."
        : p.status === "open" ? "No opening recorded." : "Not open since the tracker started recording openings. Setting the status to Open starts one."));
      return;
    }
    var stats = openingStats(p), today = RR.ymd(new Date());
    var tbl = el("table", "mini");
    var thead = el("thead"), trh = el("tr");
    ["Opened", "Closed", "Days", "Applicants", "Hired", ""].forEach(function (h, i) { trh.appendChild(el("th", i >= 2 && i <= 4 ? "num" : null, h)); });
    thead.appendChild(trh); tbl.appendChild(thead);
    var tbody = el("tbody");
    p.openings.forEach(function (o) {
      var tr = el("tr"), s = stats[o.id];
      tr.appendChild(el("td", null, RR.fmtDay(o.opened_at)));
      tr.appendChild(el("td", null, o.closed_at ? RR.fmtDay(o.closed_at) : "Open now"));
      tr.appendChild(el("td", "num", o.closed_at ? String(daysBetween(o.opened_at, o.closed_at)) : daysBetween(o.opened_at, today) + " so far"));
      tr.appendChild(el("td", "num", s.applicants.toLocaleString()));
      tr.appendChild(el("td", "num", s.hires.toLocaleString()));
      var td = el("td");
      if (st.staff) td.appendChild(linkBtn("Edit", function () { editOpening(sec, p, o); }));
      tr.appendChild(td);
      tbody.appendChild(tr);
      if (o.note) { var trn = el("tr"); var tdn = el("td", "meta", o.note); tdn.colSpan = 6; trn.appendChild(tdn); tbody.appendChild(trn); }
    });
    tbl.appendChild(tbody); box.appendChild(tbl);
    box.appendChild(el("div", "hint", "Setting the position to Open starts an opening and Closed ends it. Applicants count towards the opening they applied in, up to the day the position next opened."));
  }
  function editOpening(sec, p, o) {
    sec.querySelectorAll(".opening-edit").forEach(function (n) { n.remove(); });
    var form = el("form", "review opening-edit");
    form.appendChild(el("div", "q", "Correct the opening from " + RR.fmtDay(o.opened_at)));
    var row = el("div", "row");
    var lo = el("label", null, "Opened"); var io = el("input"); io.type = "date"; io.required = true; io.value = o.opened_at; lo.appendChild(io); row.appendChild(lo);
    var lc = el("label", null, "Closed"); var ic = el("input"); ic.type = "date"; ic.value = o.closed_at || "";
    if (!o.closed_at) { ic.disabled = true; ic.title = "Set the position to Closed to end the current opening."; }
    lc.appendChild(ic); row.appendChild(lc);
    form.appendChild(row);
    var ln = el("label", null, "Note"); var inote = el("input"); inote.type = "text"; inote.value = o.note || ""; inote.placeholder = "For example: spring crews, or the Bend contract"; ln.appendChild(inote); form.appendChild(ln);
    var btns = el("div", "row");
    var save = el("button", "btn small primary", "Save"); save.type = "submit"; btns.appendChild(save);
    btns.appendChild(linkBtn("Cancel", function () { form.remove(); }));
    form.appendChild(btns);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var patch = { opened_at: io.value, note: inote.value.trim() || null };
      if (o.closed_at) { if (!ic.value) { RR.notice("A past opening needs a closing date."); return; } patch.closed_at = ic.value; }
      save.disabled = true;
      var r = await sb.from("position_openings").update(patch).eq("id", o.id);
      save.disabled = false;
      if (r.error) { RR.notice("Could not save the opening: " + RR.errText(r.error)); return; }
      await RR.reloadPositions(); renderAll();
      if (openId === p.id) openPosition(p.id);
    });
    sec.appendChild(form);
    io.focus();
  }

  // ---------- Pay history ----------
  // An append-only log of the advertised range, written by a trigger on every change of Pay
  // from, Pay to or Per. Only the note saying why can be added or edited.
  async function renderPayHistory(sec, p) {
    var st = RR.state();
    sec.querySelectorAll(".pay-history").forEach(function (n) { n.remove(); });
    var box = el("div", "pay-history"); sec.appendChild(box);
    box.appendChild(el("div", "hint", "Loading…"));
    var r = await sb.from("position_pay_history").select("id, pay_min, pay_max, pay_unit, note, changed_by, changed_at").eq("position_id", p.id).order("id", { ascending: false });
    if (openId !== p.id || !box.isConnected) return;
    box.innerHTML = "";
    if (r.error) { box.appendChild(el("div", "hint", "Could not load the pay history: " + RR.errText(r.error))); return; }
    var rows = r.data || [];
    if (!rows.length) { box.appendChild(el("div", "hint", "No advertised range yet. Every change to the range is recorded here.")); return; }
    var ul = el("ul", "log");
    rows.forEach(function (h, i) {
      var li = el("li"), prev = rows[i + 1];
      li.appendChild(el("b", null, fmtPay(h) || "Range removed"));
      if (prev) li.appendChild(document.createTextNode(" (was " + (fmtPay(prev) || "no range") + ")"));
      var who = h.changed_by ? (st.profileNames[h.changed_by] || "a removed user") : null;
      li.appendChild(el("div", "when", RR.fmtDateTime(new Date(h.changed_at)) + (who ? " · " + who : "")));
      if (h.note) li.appendChild(el("div", null, h.note));
      if (st.staff) li.appendChild(linkBtn(h.note ? "Edit note" : "Add a note", function () { editPayNote(sec, li, p, h); }));
      ul.appendChild(li);
    });
    box.appendChild(ul);
  }
  function editPayNote(sec, li, p, h) {
    var form = el("form", "row");
    var input = el("input"); input.type = "text"; input.value = h.note || ""; input.placeholder = "Why the range changed"; input.setAttribute("aria-label", "Note");
    form.appendChild(input);
    var save = el("button", "btn small", "Save"); save.type = "submit"; form.appendChild(save);
    form.appendChild(linkBtn("Cancel", function () { renderPayHistory(sec, p); }));
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      save.disabled = true;
      var r = await sb.from("position_pay_history").update({ note: input.value.trim() || null }).eq("id", h.id);
      save.disabled = false;
      if (r.error) { RR.notice("Could not save the note: " + RR.errText(r.error)); return; }
      renderPayHistory(sec, p);
    });
    li.querySelectorAll("button.link").forEach(function (b) { b.remove(); });
    li.appendChild(form);
    input.focus();
  }

  // ---------- Market check (Phase 9a) ----------
  // One run = one market_checks row, written by the Edge Function recruiting-market-check:
  // summary and error both null while it runs. The section shows the latest run, the history,
  // and for staff the tracking toggle and the Check now button. The result is a sample from web
  // search results, never a complete count.
  var marketPoll = null;
  var MARKET_COLS = "id, position_id, ran_at, finished_at, trigger, requested_by, summary, pay_ranges, postings, sources, comparison, below_market, benefits, posting_view, input_tokens, output_tokens, searches, model, error";
  var TRIGGER_LABEL = { manual: "Check now", schedule: "scheduled", opened: "opened with tracking on" };
  function stopMarketPoll() { if (marketPoll) { clearTimeout(marketPoll); marketPoll = null; } }
  async function loadMarket(positionId) {
    var r = await sb.from("market_checks").select(MARKET_COLS).eq("position_id", positionId).order("ran_at", { ascending: false }).limit(24);
    if (r.error) { RR.notice("Could not load market checks: " + RR.errText(r.error)); return []; }
    return r.data || [];
  }
  function isRunning(c) { return c.summary == null && c.error == null && (Date.now() - new Date(c.ran_at).getTime()) < 15 * 60 * 1000; }
  // Whole dollars as "$82,000"; cents always two places ("$0.70", "$22.50"), as in market-report.js.
  function money(n) { if (n == null) return "—"; var v = Number(n), whole = Math.abs(v - Math.round(v)) < 0.005; return "$" + v.toLocaleString(undefined, { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }); }
  function unitSuffix(u) { return u === "year" ? "/yr" : u === "week" ? "/wk" : u === "mile" ? "/mile" : "/hr"; }
  // As in market-report.js: min null reads "up to", max null reads "from" ($X+).
  function rangeText(lo, hi, unit) {
    if (lo == null && hi == null) return "—";
    if (lo == null) return "up to " + money(hi) + unitSuffix(unit);
    if (hi == null) return money(lo) + "+" + unitSuffix(unit);
    return (Number(lo) !== Number(hi) ? money(lo) + "–" + money(hi) : money(lo)) + unitSuffix(unit);
  }
  // Where the tracker records Rexius' posting of this position is up (for "What job seekers see").
  function postedOn(p) {
    return postings.filter(function (x) { return x.position_id === p.id && !x.ended_at; })
      .map(function (x) { return { channel: x.channel, label: CHANNEL_LABEL[x.channel] || x.channel, posted_at: x.posted_at }; });
  }
  // Only a web address becomes a link; anything else is shown as plain text.
  function extLink(url, text) {
    var href = RR.safeHref(url);
    if (!href) return el("span", null, text || String(url || ""));
    var a = el("a", null, text || url); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; return a;
  }
  // A market or national check row's link. The function settles each address against what the
  // search returned and stores x.link: "posting" opens that one job, so the label itself is the
  // link; "list" (a search or careers page listing several jobs) and "unverified" (not among
  // the search results) keep the label as plain text and say what the link is instead, so a
  // click never promises a posting it cannot open. Runs from before 2026-11-26 have no x.link.
  var LINK_NOTES = {
    list: ["list page", "A search or careers page that lists several jobs, not this posting's own page. The search returned no page for the single posting."],
    unverified: ["unconfirmed link", "This address was not among the pages the search returned, so it may not open the posting."]
  };
  function postLink(parent, x, label, url) {
    url = url === undefined ? x.url : url;
    var note = url ? LINK_NOTES[x.link] : null;
    if (!url || note) parent.appendChild(document.createTextNode(label)); else parent.appendChild(extLink(url, label));
    if (note) { var m = el("span", "meta", " · "); var a = extLink(url, note[0]); a.title = note[1]; m.appendChild(a); parent.appendChild(m); }
  }

  async function renderMarket(sec, p) {
    var st = RR.state();
    stopMarketPoll();
    sec.querySelectorAll(".market").forEach(function (n) { n.remove(); });
    var box = el("div", "market"); sec.appendChild(box);
    box.appendChild(el("div", "hint", "Loading…"));
    var checks = await loadMarket(p.id);
    if (openId !== p.id) return;
    drawMarket(box, p, checks);
    if (checks.some(isRunning)) scheduleMarketPoll(box, p);
  }
  function scheduleMarketPoll(box, p) {
    stopMarketPoll();
    marketPoll = setTimeout(async function () {
      if (openId !== p.id || !box.isConnected) return;
      var checks = await loadMarket(p.id);
      if (openId !== p.id || !box.isConnected) return;
      drawMarket(box, p, checks);
      if (checks.some(isRunning)) scheduleMarketPoll(box, p);
    }, 4000);
  }
  function drawMarket(box, p, checks) {
    var st = RR.state();
    box.innerHTML = "";
    var latest = checks[0] || null;
    var running = latest && isRunning(latest);
    // Controls (staff): tracking toggle, cadence, Check now.
    if (st.staff) {
      var row = el("div", "row market-controls");
      var lt = el("label", "check"); var cb = el("input"); cb.type = "checkbox"; cb.checked = !!p.market_tracking;
      lt.appendChild(cb); lt.appendChild(document.createTextNode(" Track on a schedule while open")); row.appendChild(lt);
      var sel = el("select"); sel.setAttribute("aria-label", "Cadence");
      [[7, "Weekly"], [30, "Monthly"]].forEach(function (o) { var opt = el("option", null, o[1]); opt.value = String(o[0]); if (Number(p.market_interval_days || 30) === o[0]) opt.selected = true; sel.appendChild(opt); });
      sel.disabled = !cb.checked; row.appendChild(sel);
      var saveTracking = async function () {
        cb.disabled = true; sel.disabled = true;
        var r = await sb.from("positions").update({ market_tracking: cb.checked, market_interval_days: Number(sel.value) }).eq("id", p.id);
        cb.disabled = false; sel.disabled = !cb.checked;
        if (r.error) { RR.notice("Could not save tracking: " + RR.errText(r.error)); cb.checked = !!p.market_tracking; sel.disabled = !cb.checked; return; }
        await RR.reloadPositions();
        var np = RR.state().positionById[p.id]; if (np) { p.market_tracking = np.market_tracking; p.market_interval_days = np.market_interval_days; }
        if (cb.checked && p.status === "open") { // the trigger may have started a run
          setTimeout(async function () { if (openId !== p.id || !box.isConnected) return; var cs = await loadMarket(p.id); drawMarket(box, p, cs); if (cs.some(isRunning)) scheduleMarketPoll(box, p); }, 2500);
        }
      };
      cb.addEventListener("change", saveTracking); sel.addEventListener("change", saveTracking);
      // Search depth: how many web searches one run may use for this position (null = standard).
      var depth = el("select"); depth.setAttribute("aria-label", "Search depth"); depth.title = aiCost() ? "Web searches per run. Each costs about a cent plus tokens; a run is about $0.55 at Standard, $0.85 at Deeper, $1.30 at Deepest." : "Web searches per run. Deeper runs cost more; use them for rare titles.";
      [["", "Standard (6 searches)"], ["10", "Deeper (10)"], ["15", "Deepest (15)"]].forEach(function (o) { var opt = el("option", null, o[1]); opt.value = o[0]; depth.appendChild(opt); });
      depth.value = p.market_max_searches == null ? "" : String(p.market_max_searches);
      if (depth.value !== String(p.market_max_searches == null ? "" : p.market_max_searches)) { var oc = el("option", null, "Custom (" + p.market_max_searches + ")"); oc.value = String(p.market_max_searches); oc.selected = true; depth.appendChild(oc); }
      depth.addEventListener("change", async function () {
        depth.disabled = true;
        var v = depth.value === "" ? null : Number(depth.value);
        var r = await sb.from("positions").update({ market_max_searches: v }).eq("id", p.id);
        depth.disabled = false;
        if (r.error) { RR.notice("Could not save the search depth: " + RR.errText(r.error)); depth.value = p.market_max_searches == null ? "" : String(p.market_max_searches); return; }
        p.market_max_searches = v; await RR.reloadPositions();
      });
      row.appendChild(depth);
      var btn = el("button", "btn small", running ? "Running…" : "Check now"); btn.type = "button"; btn.disabled = !!running;
      btn.addEventListener("click", async function () {
        btn.disabled = true; btn.textContent = "Starting…";
        var r = await sb.functions.invoke("recruiting-market-check", { body: { position_id: p.id } });
        var payload = r.data || null;
        if (r.error && r.error.context && typeof r.error.context.json === "function") { try { payload = await r.error.context.json(); } catch (e) { payload = null; } }
        if (r.error && !(payload && payload.status === "running")) {
          RR.notice("Could not start the market check: " + ((payload && payload.error) || RR.errText(r.error)));
          btn.disabled = false; btn.textContent = "Check now"; return;
        }
        var cs = await loadMarket(p.id);
        if (openId !== p.id || !box.isConnected) return;
        drawMarket(box, p, cs);
        if (cs.some(isRunning)) scheduleMarketPoll(box, p);
      });
      row.appendChild(btn);
      box.appendChild(row);
      box.appendChild(el("div", "hint", p.status === "open"
        ? "A scheduled check runs the morning after the last successful one is older than the cadence. " + (aiCost() ? "A run costs about fifty cents at the standard depth; use" : "Use") + " Deeper or Deepest for rare titles that run out of searches. The figures below are a sample from web search results, not a complete count."
        : "Scheduled checks only run while the position is open. Check now works on any position; Deeper and Deepest give rare titles more searches."));
    } else if (p.market_tracking) {
      box.appendChild(el("div", "hint", "Tracked " + (Number(p.market_interval_days) === 7 ? "weekly" : "monthly") + " while open."));
    }
    box.appendChild(benefitsEditor(p, drawRuns));
    var runs = el("div"); box.appendChild(runs);
    drawRuns();
    // The runs are drawn on their own: every run is compared with the benefits ticked now, so
    // ticking one redraws them (keeping open folds open) without rebuilding the tick boxes.
    function drawRuns() {
      var wasOpen = Array.prototype.map.call(runs.querySelectorAll("details"), function (d) { return d.open; });
      runs.innerHTML = "";
      setFoldMeta(box, latest, running, latest && runOutcome(latest, true, p));
      if (!latest) { runs.appendChild(el("div", "hint", "No market check yet." + (st.staff ? " Use Check now to run one." : ""))); return; }
      runs.appendChild(renderRun(latest, p, true));
      var earlier = checks.slice(1);
      if (earlier.length) {
        var det = el("details", "market-history");
        det.appendChild(el("summary", null, "Earlier runs (" + earlier.length + (checks.length >= 24 ? "+" : "") + ")"));
        earlier.forEach(function (c) {
          var d = el("details", "market-run");
          var sm = el("summary", null, RR.fmtDateTime(new Date(c.ran_at)) + " · " + runOutcome(c, false, p));
          d.appendChild(sm); d.appendChild(renderRun(c, p, false));
          det.appendChild(d);
        });
        runs.appendChild(det);
      }
      runs.querySelectorAll("details").forEach(function (d, i) { if (wasOpen[i]) d.open = true; });
    }
  }
  // What Rexius offers for this role, for the benefits comparison in every run. Staff tick
  // categories and it saves at once; managers see the list read-only.
  function benefitsEditor(p, onSaved) {
    var st = RR.state(), MR = RR.marketReport || {}, all = MR.BENEFITS || [];
    var mine = p.benefits || [];
    var det = el("details", "market-benefits");
    var sum = el("summary", null, "Rexius offers for this role: " + (mine.length ? mine.map(MR.benefitLabel || String).join(", ") : "not filled in"));
    det.appendChild(sum);
    if (!st.staff) { if (p.benefits_note) det.appendChild(el("div", "hint", p.benefits_note)); return det; }
    var grid = el("div", "benefit-grid");
    var boxes = [];
    all.forEach(function (b) {
      var l = el("label", "check"); var cb = el("input"); cb.type = "checkbox"; cb.value = b[0]; cb.checked = mine.indexOf(b[0]) >= 0;
      l.appendChild(cb); l.appendChild(document.createTextNode(" " + b[1])); grid.appendChild(l); boxes.push(cb);
      cb.addEventListener("change", save);
    });
    det.appendChild(grid);
    var note = el("input"); note.type = "text"; note.maxLength = 500; note.value = p.benefits_note || ""; note.placeholder = "Note, for example: health after 60 days; seasonal crew not eligible for PTO"; note.setAttribute("aria-label", "Benefits note");
    note.addEventListener("change", save); det.appendChild(note);
    var others = st.positions.filter(function (o) { return o.id !== p.id && (o.benefits || []).length; });
    if (others.length) {
      var copy = el("select"); copy.setAttribute("aria-label", "Copy benefits from another position");
      var o0 = el("option", null, "Copy from another position…"); o0.value = ""; copy.appendChild(o0);
      others.forEach(function (o) { var opt = el("option", null, o.title + " · " + o.location); opt.value = o.id; copy.appendChild(opt); });
      copy.addEventListener("change", function () {
        var src = RR.state().positionById[copy.value]; if (!src) return;
        boxes.forEach(function (cb) { cb.checked = (src.benefits || []).indexOf(cb.value) >= 0; });
        if (!note.value) note.value = src.benefits_note || "";
        copy.value = ""; save();
      });
      det.appendChild(copy);
    }
    det.appendChild(el("div", "hint", "Tick what Rexius offers for this role. Every market check below, earlier ones too, is compared with what is ticked here; until something is ticked, runs only count what others list."));
    async function save() {
      var keys = boxes.filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
      var r = await sb.from("positions").update({ benefits: keys, benefits_note: note.value.trim() || null }).eq("id", p.id);
      if (r.error) { RR.notice("Could not save the benefits: " + RR.errText(r.error)); return; }
      p.benefits = keys; p.benefits_note = note.value.trim() || null;
      sum.textContent = "Rexius offers for this role: " + (keys.length ? keys.map(MR.benefitLabel || String).join(", ") : "not filled in");
      if (onSaved) onSaved();
      await RR.reloadPositions();
    }
    return det;
  }
  // What job seekers see (runs since 2026-12-03): what the postings found show, one count per
  // employer, beside what Rexius' own posting shows, and where Rexius' posting is up.
  function renderView(c, p) {
    var MR = RR.marketReport;
    var m = MR && MR.viewModel ? MR.viewModel(c, postedOn(p)) : null;
    if (!m) return null;
    var wrap = el("div", "market-benefits-run");
    wrap.appendChild(el("div", "q", "What job seekers see (" + m.basis + ")"));
    var tbl = el("table", "mini");
    var thead = el("thead"); var trh = el("tr"); ["In the posting", "Others", "Rexius"].forEach(function (h) { trh.appendChild(el("th", null, h)); }); thead.appendChild(trh); tbl.appendChild(thead);
    var tbody = el("tbody");
    m.rows.forEach(function (r) {
      var tr = el("tr");
      tr.appendChild(el("td", null, r.label));
      tr.appendChild(el("td", "num", r.count + " of " + r.of));
      tr.appendChild(el("td", null, r.rexius));
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody); wrap.appendChild(tbl);
    m.notes.forEach(function (l) { wrap.appendChild(el("div", "meta", l)); });
    if (m.up) wrap.appendChild(el("div", "meta", m.up));
    if (m.rexius && m.rexius.url) { var src = el("div", "hint", "Rexius' posting as read: "); src.appendChild(extLink(m.rexius.url, m.rexius.title || m.rexius.url)); wrap.appendChild(src); }
    wrap.appendChild(el("div", "hint", m.caveat));
    return wrap;
  }
  // The benefits block of one run: what the postings list, by category, beside Rexius' own.
  function benefitGaps(c, p) {
    var m = RR.marketReport && RR.marketReport.benefitsModel ? RR.marketReport.benefitsModel(c, p) : null;
    return m ? m.gaps.length : 0;
  }
  function renderBenefits(c, p) {
    var m = RR.marketReport && RR.marketReport.benefitsModel ? RR.marketReport.benefitsModel(c, p) : null;
    if (!m) return null;
    var wrap = el("div", "market-benefits-run");
    wrap.appendChild(el("div", "q", "Benefits others list (" + m.basis + ")"));
    if (m.gaps.length) { var g = el("div", "notice-inline"); g.appendChild(el("span", "tag", "Benefits gap")); g.appendChild(document.createTextNode(m.line)); wrap.appendChild(g); }
    else wrap.appendChild(el("div", "meta", m.line));
    if (m.rows.length) {
      var tbl = el("table", "mini");
      var thead = el("thead"); var trh = el("tr"); ["Benefit", "Employers", "Rexius"].forEach(function (h) { trh.appendChild(el("th", null, h)); }); thead.appendChild(trh); tbl.appendChild(thead);
      var tbody = el("tbody");
      m.rows.forEach(function (r) {
        var tr = el("tr");
        var td = el("td", null, r.label); if (r.common) td.style.fontWeight = "600"; tr.appendChild(td);
        tr.appendChild(el("td", "num", r.count + " (" + r.share + "%)"));
        tr.appendChild(el("td", "num", r.rexius === true ? "Offers" : r.rexius === false ? "Not listed" : "—"));
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody); wrap.appendChild(tbl);
    }
    wrap.appendChild(el("div", "meta", m.spread));
    if (m.rexius && m.also.length) wrap.appendChild(el("div", "meta", "Rexius also offers: " + m.also.map(RR.marketReport.benefitLabel).join(", ") + "."));
    wrap.appendChild(el("div", "hint", m.caveat + (m.rows.length ? " Bold: listed by at least half of them." : "")));
    return wrap;
  }
  // noFlag: leave out "below market" (the fold's closed line shows it as a tag instead).
  function runOutcome(c, noFlag, p) {
    if (isRunning(c)) return "running";
    if (c.error) return "failed";
    if (c.summary == null) return "did not finish";
    var cmp = c.comparison, gaps = benefitGaps(c, p), v = c.posting_view, isNew = !!(cmp && cmp.basis) || !!v;
    var m = (c.postings || []).length;
    // Since 2026-12-03 a posting carries its own pay[]; earlier runs count the pay table's rows.
    var n = isNew ? (c.postings || []).filter(function (x) { return (x.pay || []).length; }).length : (c.pay_ranges || []).length;
    var others = cmp && (cmp.market_low_median != null || cmp.market_high_median != null) ? (cmp.basis === "alike" ? " · alike jobs " : " · others ") + rangeText(cmp.market_low_median, cmp.market_high_median, cmp.unit) : "";
    return m + " posting" + (m === 1 ? "" : "s") + (v ? " (" + v.alike + " alike)" : "") + ", " + n + " with pay" + others + (runFlag(c) && !noFlag ? " · " + runFlag(c).toLowerCase() : "") + (gaps ? " · " + gaps + " benefit gap" + (gaps === 1 ? "" : "s") : "");
  }
  function renderRun(c, p, isLatest) {
    var st = RR.state();
    var wrap = el("div", "market-run-body");
    var who = c.requested_by ? (st.profileNames[c.requested_by] || "a removed user") : null;
    var head = (isLatest ? "Latest run: " : "") + RR.fmtDateTime(new Date(c.ran_at)) + " · " + (TRIGGER_LABEL[c.trigger] || c.trigger) + (who ? " by " + who : "");
    wrap.appendChild(el("div", "meta", head));
    if (isRunning(c)) { wrap.appendChild(el("div", "hint", "Running… started " + RR.relTime(new Date(c.ran_at)) + ". This page refreshes on its own; a run takes one to two minutes.")); return wrap; }
    if (c.error) {
      var n = el("div", "notice-inline"); n.appendChild(el("span", "tag", "Failed")); n.appendChild(document.createTextNode(c.error));
      wrap.appendChild(n);
      if (!c.summary) return wrap;
    }
    if (c.summary == null) { wrap.appendChild(el("div", "notice-inline", "The run did not finish (the function was interrupted). Run it again.")); return wrap; }
    var MR = RR.marketReport || null, pm = MR && MR.payModel ? MR.payModel(c) : null;
    var flag = runFlag(c);
    if (flag) { var b = el("div", "notice-inline"); b.appendChild(el("span", "tag", flag)); b.appendChild(document.createTextNode(pm ? pm.verdict.text : "The top of the advertised range is below the median low end others advertise.")); wrap.appendChild(b); }
    wrap.appendChild(el("p", "market-summary", c.summary));
    var cmp = c.comparison;
    if (pm) {
      // Runs since 2026-12-03: pay against alike jobs, one figure per employer, and where Rexius sits.
      wrap.appendChild(el("div", "meta", (pm.others ? pm.othersLabel + " " + pm.others + " (" + pm.othersSub.charAt(0).toLowerCase() + pm.othersSub.slice(1) + ")" : "No posting found shows pay by the hour, week or year") +
        (cmp.position_min != null || cmp.position_max != null ? " · Rexius advertises " + rangeText(cmp.position_min, cmp.position_max, cmp.unit) : " · no Rexius range set")));
      pm.lines.forEach(function (l) { wrap.appendChild(el("div", "meta", l)); });
      if (!flag) wrap.appendChild(el("div", "hint", pm.verdict.text));
    } else if (cmp && cmp.market_low_median != null) {
      wrap.appendChild(el("div", "meta", "Others advertise " + rangeText(cmp.market_low_median, cmp.market_high_median, cmp.unit) + " (medians of " + cmp.ranges_compared + " range" + (cmp.ranges_compared === 1 ? "" : "s") + ")" +
        (cmp.position_min != null || cmp.position_max != null ? " · Rexius advertises " + rangeText(cmp.position_min, cmp.position_max, cmp.unit) : " · no Rexius range set")));
    }
    var pr = c.pay_ranges || [];
    if (pr.length) {
      var withJob = pr.some(function (r) { return r.alike; });
      var tbl = el("table", "mini");
      var thead = el("thead"); var trh = el("tr"); ["Employer", withJob ? "Title and job" : "Title", "Pay"].forEach(function (h) { trh.appendChild(el("th", null, h)); }); thead.appendChild(trh); tbl.appendChild(thead);
      var tbody = el("tbody");
      pr.forEach(function (r) {
        var tr = el("tr");
        if (r.alike === "different") tr.className = "market-different";
        var td = el("td"); postLink(td, r, r.employer || "—"); tr.appendChild(td);
        var tt = el("td", null, r.title || "—");
        // The job label sits under the title so the table still fits a phone screen.
        if (withJob && MR.alikeLabel(r)) tt.appendChild(el("div", "hint", MR.alikeLabel(r)));
        tr.appendChild(tt);
        tr.appendChild(el("td", "num", rangeText(r.min, r.max, r.unit)));
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody); wrap.appendChild(tbl);
      if (withJob) wrap.appendChild(el("div", "hint", "Same or similar: the kind of job a job seeker would weigh against Rexius' posting; only those are compared. Different jobs are listed, greyed, and left out."));
    }
    var view = renderView(c, p); if (view) wrap.appendChild(view);
    var ben = renderBenefits(c, p); if (ben) wrap.appendChild(ben);
    var po = c.postings || [];
    if (po.length) {
      wrap.appendChild(el("div", "q", "Who else is hiring (" + po.length + " found)"));
      var ul = el("ul", "log");
      po.forEach(function (x) {
        var li = el("li");
        var label = (x.employer || "Unknown") + (x.title ? " · " + x.title : "");
        postLink(li, x, label);
        var bits = [x.pay_text, x.location, x.posted ? "posted " + RR.fmtDay(x.posted) : null].filter(Boolean);
        if (bits.length) li.appendChild(el("span", "meta", " · " + bits.join(" · ")));
        var al = MR && MR.alikeLabel ? MR.alikeLabel(x) : null;
        if (al) li.appendChild(el("div", "meta", al + (x.alike === "different" && x.differences ? ": " + x.differences : x.differences ? " (" + x.differences + ")" : "")));
        var cond = [x.schedule, x.requirements].filter(Boolean);
        if (cond.length) li.appendChild(el("div", "meta", cond.join(" · ")));
        if ((x.benefits || []).length) { var bl = el("div", "meta", "Benefits: " + x.benefits.map(RR.marketReport ? RR.marketReport.benefitLabel : String).join(", ")); if (x.benefits_text) bl.title = x.benefits_text; li.appendChild(bl); }
        else if (x.no_benefits === true) { var nb = el("div", "meta", "Says no benefits come with the job"); if (x.benefits_text) nb.title = x.benefits_text; li.appendChild(nb); }
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
    } else wrap.appendChild(el("div", "hint", "No competing postings found in this run."));
    var src = c.sources || [];
    if (src.length) {
      var det = el("details"); det.appendChild(el("summary", "hint", "Sources (" + src.length + " pages the search returned)"));
      var sl = el("ul", "log");
      src.forEach(function (s) { var li = el("li"); li.appendChild(extLink(s.url, s.title || s.url)); if (s.age) li.appendChild(el("span", "meta", " · " + s.age)); sl.appendChild(li); });
      det.appendChild(sl); wrap.appendChild(det);
    }
    var usage = [];
    if (c.searches != null) usage.push(c.searches + " search" + (c.searches === 1 ? "" : "es"));
    if (aiCost() && (c.input_tokens != null || c.output_tokens != null)) usage.push(Number(c.input_tokens || 0).toLocaleString() + " in / " + Number(c.output_tokens || 0).toLocaleString() + " out tokens");
    if (c.model) usage.push(c.model);
    if (c.finished_at) usage.push(Math.round((new Date(c.finished_at) - new Date(c.ran_at)) / 1000) + " s");
    if (usage.length) wrap.appendChild(el("div", "meta", usage.join(" · ")));
    // Share: a PDF for a hiring manager, or the same report as text for an email.
    var share = el("div", "row market-share");
    var me = st.profile && st.profile.name ? st.profile.name : null;
    var dl = el("button", "btn small", "Download report (PDF)"); dl.type = "button";
    dl.title = "A one-to-three page report of this run, named " + (RR.marketReport ? RR.marketReport.fileName(p, c) : "market-check.pdf") + ", to send to the hiring manager.";
    dl.addEventListener("click", async function () {
      if (!RR.marketReport) { RR.notice("The report module did not load. Reload the page and try again."); return; }
      dl.disabled = true; dl.textContent = "Building…";
      try { await RR.marketReport.download(p, c, me, { postedOn: postedOn(p) }); } catch (e) { RR.notice("Could not build the report: " + RR.errText(e)); }
      dl.disabled = false; dl.textContent = "Download report (PDF)";
    });
    share.appendChild(dl);
    share.appendChild(linkBtn("Copy as text", async function () {
      if (!RR.marketReport) { RR.notice("The report module did not load. Reload the page and try again."); return; }
      var ok = false; try { ok = await RR.marketReport.copyText(p, c, me, { postedOn: postedOn(p) }); } catch (e) { ok = false; }
      RR.notice(ok ? "Report copied. Paste it into an email or message." : "Could not copy; your browser blocked clipboard access.");
    }));
    wrap.appendChild(share);
    return wrap;
  }

  // ---------- National market check (cost-of-living adjusted) ----------
  // One run = one national_checks row written by recruiting-national-check in two passes:
  // pass 1 postings and BLS, pass 2 cost of living and the adjustment. pass < 2 with no error
  // = still running. On demand only; no schedule.
  var nationalPoll = null;
  var NATIONAL_COLS = "id, position_id, ran_at, finished_at, requested_by, pass, summary, pay_samples, bls, cost_of_living, adjusted, comparison, below_market, sources, input_tokens, output_tokens, searches, model, error";
  function stopNationalPoll() { if (nationalPoll) { clearTimeout(nationalPoll); nationalPoll = null; } }
  async function loadNational(positionId) {
    var r = await sb.from("national_checks").select(NATIONAL_COLS).eq("position_id", positionId).order("ran_at", { ascending: false }).limit(12);
    if (r.error) { RR.notice("Could not load national checks: " + RR.errText(r.error)); return []; }
    return r.data || [];
  }
  function isNationalRunning(c) { return c.pass < 2 && c.error == null && (Date.now() - new Date(c.ran_at).getTime()) < 20 * 60 * 1000; }
  async function renderNational(sec, p) {
    stopNationalPoll();
    sec.querySelectorAll(".market").forEach(function (n) { n.remove(); });
    var box = el("div", "market national"); sec.appendChild(box);
    box.appendChild(el("div", "hint", "Loading…"));
    var checks = await loadNational(p.id);
    if (openId !== p.id) return;
    drawNational(box, p, checks);
    if (checks.some(isNationalRunning)) scheduleNationalPoll(box, p);
  }
  function scheduleNationalPoll(box, p) {
    stopNationalPoll();
    nationalPoll = setTimeout(async function () {
      if (openId !== p.id || !box.isConnected) return;
      var checks = await loadNational(p.id);
      if (openId !== p.id || !box.isConnected) return;
      drawNational(box, p, checks);
      if (checks.some(isNationalRunning)) scheduleNationalPoll(box, p);
    }, 5000);
  }
  function drawNational(box, p, checks) {
    var st = RR.state();
    box.innerHTML = "";
    var latest = checks[0] || null, running = latest && isNationalRunning(latest);
    setFoldMeta(box, latest, running, latest && nationalOutcome(latest, true));
    if (st.staff) {
      var row = el("div", "row market-controls");
      var depth = el("select"); depth.setAttribute("aria-label", "National search depth"); depth.title = aiCost() ? "Web searches per run across both passes. About $1.50 a run at Standard, $2.50 at Deepest." : "Web searches per run across both passes.";
      [["", "Standard (15 searches)"], ["10", "Lighter (10)"], ["20", "Deepest (20)"]].forEach(function (o) { var opt = el("option", null, o[1]); opt.value = o[0]; depth.appendChild(opt); });
      depth.value = p.national_max_searches == null ? "" : String(p.national_max_searches);
      if (depth.value !== String(p.national_max_searches == null ? "" : p.national_max_searches)) { var oc = el("option", null, "Custom (" + p.national_max_searches + ")"); oc.value = String(p.national_max_searches); oc.selected = true; depth.appendChild(oc); }
      depth.addEventListener("change", async function () {
        depth.disabled = true;
        var v = depth.value === "" ? null : Number(depth.value);
        var r = await sb.from("positions").update({ national_max_searches: v }).eq("id", p.id);
        depth.disabled = false;
        if (r.error) { RR.notice("Could not save the search depth: " + RR.errText(r.error)); depth.value = p.national_max_searches == null ? "" : String(p.national_max_searches); return; }
        p.national_max_searches = v; await RR.reloadPositions();
      });
      row.appendChild(depth);
      var btn = el("button", "btn small", running ? "Running…" : "Run national check"); btn.type = "button"; btn.disabled = !!running;
      btn.addEventListener("click", async function () {
        if (!confirm("Run a national market check for “" + p.title + "”? It takes three to six minutes" + (aiCost() ? " and costs about $1.50 to $2.50 in the Claude Console" : "") + ".")) return;
        btn.disabled = true; btn.textContent = "Starting…";
        var r = await sb.functions.invoke("recruiting-national-check", { body: { position_id: p.id } });
        var payload = r.data || null;
        if (r.error && r.error.context && typeof r.error.context.json === "function") { try { payload = await r.error.context.json(); } catch (e) { payload = null; } }
        if (r.error && !(payload && payload.status === "running")) {
          RR.notice("Could not start the national check: " + ((payload && payload.error) || RR.errText(r.error)));
          btn.disabled = false; btn.textContent = "Run national check"; return;
        }
        var cs = await loadNational(p.id);
        if (openId !== p.id || !box.isConnected) return;
        drawNational(box, p, cs);
        if (cs.some(isNationalRunning)) scheduleNationalPoll(box, p);
      });
      row.appendChild(btn);
      box.appendChild(row);
    }
    box.appendChild(el("div", "hint", "For specialised roles: what the role pays across the United States (postings and the Bureau of Labor Statistics), scaled to the " + p.location + " cost of living. On demand only; a sample from search results, not a complete count."));
    if (!latest) { box.appendChild(el("div", "hint", "No national check yet.")); return; }
    box.appendChild(renderNationalRun(latest, p, true));
    var earlier = checks.slice(1);
    if (earlier.length) {
      var det = el("details", "market-history");
      det.appendChild(el("summary", null, "Earlier runs (" + earlier.length + ")"));
      earlier.forEach(function (c) {
        var d = el("details", "market-run");
        d.appendChild(el("summary", null, RR.fmtDateTime(new Date(c.ran_at)) + " · " + nationalOutcome(c)));
        d.appendChild(renderNationalRun(c, p, false)); det.appendChild(d);
      });
      box.appendChild(det);
    }
  }
  function nationalOutcome(c, noFlag) {
    if (isNationalRunning(c)) return "running";
    if (c.error) return c.pass >= 1 ? "first pass only" : "failed";
    var cmp = c.comparison;
    return (c.pay_samples || []).length + " postings" + (cmp && cmp.adjusted_low_median != null ? " · adjusted " + rangeText(cmp.adjusted_low_median, cmp.adjusted_high_median, cmp.unit) : "") + (c.below_market && !noFlag ? " · below market" : "");
  }
  function renderNationalRun(c, p, isLatest) {
    var st = RR.state();
    var wrap = el("div", "market-run-body");
    var who = c.requested_by ? (st.profileNames[c.requested_by] || "a removed user") : null;
    wrap.appendChild(el("div", "meta", (isLatest ? "Latest run: " : "") + RR.fmtDateTime(new Date(c.ran_at)) + (who ? " by " + who : "")));
    if (isNationalRunning(c)) { wrap.appendChild(el("div", "hint", (c.pass === 0 ? "Searching postings and BLS figures… " : "Postings found; looking up cost of living… ") + "started " + RR.relTime(new Date(c.ran_at)) + ". This page refreshes on its own; a run takes three to six minutes.")); return wrap; }
    if (c.error) { var n = el("div", "notice-inline"); n.appendChild(el("span", "tag", c.pass >= 1 ? "Incomplete" : "Failed")); n.appendChild(document.createTextNode(c.error)); wrap.appendChild(n); if (c.pass < 1) return wrap; }
    if (c.summary == null) { wrap.appendChild(el("div", "notice-inline", "The run did not finish (the function was interrupted). Run it again.")); return wrap; }
    if (c.below_market) { var b = el("div", "notice-inline"); b.appendChild(el("span", "tag", "Below market")); b.appendChild(document.createTextNode("The top of the advertised range is below the median low end of the cost-of-living-adjusted national postings.")); wrap.appendChild(b); }
    wrap.appendChild(el("p", "market-summary", c.summary));
    var cmp = c.comparison;
    if (cmp && cmp.adjusted_low_median != null) {
      wrap.appendChild(el("div", "meta", "Adjusted to " + p.location + ": " + rangeText(cmp.adjusted_low_median, cmp.adjusted_high_median, cmp.unit) + " (medians of " + cmp.samples_compared + ")" +
        (cmp.raw_low_median != null ? " · as advertised elsewhere " + rangeText(cmp.raw_low_median, cmp.raw_high_median, cmp.unit) : "") +
        (cmp.bls_national_median_adjusted != null ? " · BLS national median adjusted " + money(cmp.bls_national_median_adjusted) + unitSuffix(cmp.unit) : "") +
        (cmp.position_min != null || cmp.position_max != null ? " · Rexius advertises " + rangeText(cmp.position_min, cmp.position_max, cmp.unit) : " · no Rexius range set")));
    }
    if (c.bls) {
      var bl = c.bls;
      var bt = "BLS " + bl.occupation + (bl.soc_code ? " (" + bl.soc_code + ")" : "") + (bl.year ? ", " + bl.year : "") + ": national median " + (bl.national_median != null ? money(bl.national_median) + unitSuffix(bl.unit) : "—") +
        (bl.p25 != null || bl.p75 != null ? ", 25th–75th " + rangeText(bl.p25, bl.p75, bl.unit) : "") + (bl.area_median != null ? "; " + (bl.area_name || "area") + " " + money(bl.area_median) + unitSuffix(bl.unit) : "");
      var bd = el("div", "meta"); if (bl.source_url) bd.appendChild(extLink(bl.source_url, bt)); else bd.textContent = bt; wrap.appendChild(bd);
    }
    var adj = c.adjusted || [];
    if (adj.length) {
      var tbl = el("table", "mini");
      var thead = el("thead"); var trh = el("tr"); ["Employer", "Metro", "Index", "As posted", "Adjusted"].forEach(function (h) { trh.appendChild(el("th", null, h)); }); thead.appendChild(trh); tbl.appendChild(thead);
      var tbody = el("tbody");
      adj.forEach(function (r) {
        var src = (c.pay_samples || []).filter(function (s) { return s.employer === r.employer && s.metro === r.metro; })[0];
        var tr = el("tr");
        var td = el("td"); postLink(td, src || {}, r.employer || "—"); if (r.title) td.appendChild(el("small", null, r.title)); tr.appendChild(td);
        tr.appendChild(el("td", null, r.metro || "—"));
        tr.appendChild(el("td", "num", r.index == null ? "—" : String(r.index)));
        tr.appendChild(el("td", "num", rangeText(r.min, r.max, r.unit)));
        tr.appendChild(el("td", "num", r.adjusted_min == null ? "—" : rangeText(r.adjusted_min, r.adjusted_max, r.unit)));
        tbody.appendChild(tr);
      });
      tbl.appendChild(tbody); wrap.appendChild(tbl);
    } else if ((c.pay_samples || []).length) {
      var ul = el("ul", "log");
      c.pay_samples.forEach(function (s) { var li = el("li"); var label = (s.employer || "Unknown") + (s.title ? " · " + s.title : ""); postLink(li, s, label); li.appendChild(el("span", "meta", " · " + rangeText(s.min, s.max, s.unit) + (s.metro ? " · " + s.metro : ""))); ul.appendChild(li); });
      wrap.appendChild(ul);
    }
    var col = c.cost_of_living;
    if (col) {
      var ct = "Cost of living: " + col.source_name + (col.year ? " " + col.year : "") + " · " + (col.rexius_metro || p.location) + " " + (col.rexius_index == null ? "—" : col.rexius_index) + " (US average 100)" + (col.notes ? " · " + col.notes : "");
      var cd = el("div", "meta"); if (col.source_url) cd.appendChild(extLink(col.source_url, ct)); else cd.textContent = ct; wrap.appendChild(cd);
    }
    var src2 = c.sources || [];
    if (src2.length) {
      var det = el("details"); det.appendChild(el("summary", "hint", "Sources (" + src2.length + " pages the search returned)"));
      var sl = el("ul", "log"); src2.forEach(function (s) { var li = el("li"); li.appendChild(extLink(s.url, s.title || s.url)); if (s.age) li.appendChild(el("span", "meta", " · " + s.age)); sl.appendChild(li); });
      det.appendChild(sl); wrap.appendChild(det);
    }
    var usage = [];
    if (c.searches != null) usage.push(c.searches + " search" + (c.searches === 1 ? "" : "es"));
    if (aiCost() && (c.input_tokens != null || c.output_tokens != null)) usage.push(Number(c.input_tokens || 0).toLocaleString() + " in / " + Number(c.output_tokens || 0).toLocaleString() + " out tokens");
    if (c.model) usage.push(c.model);
    if (c.finished_at) usage.push(Math.round((new Date(c.finished_at) - new Date(c.ran_at)) / 1000) + " s");
    if (usage.length) wrap.appendChild(el("div", "meta", usage.join(" · ")));
    if (c.pass >= 2 && RR.marketReport && RR.marketReport.downloadNational) {
      var share = el("div", "row market-share");
      var me = st.profile && st.profile.name ? st.profile.name : null;
      var dl = el("button", "btn small", "Download report (PDF)"); dl.type = "button";
      dl.addEventListener("click", async function () {
        dl.disabled = true; dl.textContent = "Building…";
        try { await RR.marketReport.downloadNational(p, c, me); } catch (e) { RR.notice("Could not build the report: " + RR.errText(e)); }
        dl.disabled = false; dl.textContent = "Download report (PDF)";
      });
      share.appendChild(dl);
      share.appendChild(linkBtn("Copy as text", async function () {
        var ok = false; try { ok = await RR.marketReport.copyNationalText(p, c, me); } catch (e) { ok = false; }
        RR.notice(ok ? "Report copied. Paste it into an email or message." : "Could not copy; your browser blocked clipboard access.");
      }));
      wrap.appendChild(share);
    }
    return wrap;
  }

  // People who applied for something else and whose newest summary lists this position among
  // the other positions the application relates to (view position_suggestions, admin and hr).
  // The list to read when a seasonal role opens again. Newest application first: no ranking.
  function renderSuggested(sec, p) {
    var st = RR.state();
    sb.from("position_suggestions").select("application_id, suggested_at, matches").eq("position_id", p.id).limit(500).then(function (r) {
      if (!sec.isConnected || openId !== p.id) return;
      sec.querySelectorAll(".log, .hint").forEach(function (n) { n.remove(); });
      if (r.error) { setFoldLine(sec, "Could not load"); sec.appendChild(el("div", "hint", "Could not load: " + RR.errText(r.error))); return; }
      var rows = (r.data || []).map(function (x) { return { s: x, a: st.appById[x.application_id] }; }).filter(function (x) { return x.a; })
        .sort(function (x, y) { return y.a.when - x.a.when; });
      setFoldLine(sec, rows.length ? rows.length + " application" + (rows.length === 1 ? "" : "s") : "None");
      if (!rows.length) {
        sec.appendChild(el("div", "hint", "None yet. When a summary of an application for another position finds stated facts that meet this role's requirements, the application is listed here."));
        return;
      }
      sec.appendChild(el("div", "hint", "They applied for another position; Claude's summary found stated facts that meet a requirement of this one. Newest application first, which is not a ranking. Read the application before you call anyone."));
      var ul = el("ul", "log");
      rows.slice(0, 40).forEach(function (x) {
        var a = x.a, li = el("li");
        var link = el("a", null, a.name); link.href = "#/applications"; link.addEventListener("click", function (e) { e.preventDefault(); RR.openApplicant(a.id); });
        li.appendChild(link);
        if (a.lead) { var star = el("span", "lead", "★"); star.title = "Good lead"; li.appendChild(star); }
        li.appendChild(el("span", "meta", " · applied " + RR.fmtDate(a.when) + (a.positionTitle || a.positionText ? " for " + (a.positionTitle || a.positionText) : "") + " · " + RR.stageName(a.stageId) + (a.contactPurged ? " · contact details removed" : "")));
        (Array.isArray(x.s.matches) ? x.s.matches : []).slice(0, 4).forEach(function (m) { li.appendChild(el("div", "meta", String(m))); });
        ul.appendChild(li);
      });
      sec.appendChild(ul);
      if (rows.length > 40) sec.appendChild(el("div", "hint", "Showing the newest 40 of " + rows.length + "."));
    });
  }

  function renderApplicants(sec, p) {
    var st = RR.state();
    var mine = st.apps.filter(function (a) { return a.positionId === p.id; }).sort(function (a, b) { return b.when - a.when; });
    if (!mine.length) { sec.appendChild(el("div", "hint", "None linked.")); return; }
    // Good leads for this role: the people to call first when it opens again.
    var leads = mine.filter(function (a) { return a.lead; }).sort(function (a, b) { return (a.lead.revisitOn || "9999").localeCompare(b.lead.revisitOn || "9999") || b.when - a.when; });
    if (leads.length) {
      var box = el("div", "lead-box on");
      box.appendChild(el("div", "lead-head", "★ " + leads.length + " good lead" + (leads.length === 1 ? "" : "s") + " on file for this role"));
      var ll = el("ul", "log");
      leads.forEach(function (a) {
        var li = el("li");
        var link = el("a", null, a.name); link.href = "#/applications"; link.addEventListener("click", function (e) { e.preventDefault(); RR.openApplicant(a.id); });
        li.appendChild(link);
        li.appendChild(el("span", "meta", " · applied " + RR.fmtDate(a.when) + (a.lead.revisitOn ? " · revisit " + RR.fmtDay(a.lead.revisitOn) : "") + (a.contactPurged ? " · contact details removed" : "")));
        if (a.lead.reason) li.appendChild(el("div", "meta", a.lead.reason));
        ll.appendChild(li);
      });
      box.appendChild(ll);
      sec.appendChild(box);
    }
    var ul = el("ul", "log");
    var LIMIT = 40;
    mine.slice(0, LIMIT).forEach(function (a) {
      var li = el("li");
      var link = el("a", null, a.name); link.href = "#/applications"; link.addEventListener("click", function (e) { e.preventDefault(); RR.openApplicant(a.id); });
      li.appendChild(link);
      if (a.lead) { var star = el("span", "lead", "★"); star.title = "Good lead"; li.appendChild(star); }
      li.appendChild(el("span", "meta", " · " + RR.fmtDate(a.when) + " · " + RR.stageName(a.stageId) + (a.source ? " · " + a.source : "")));
      ul.appendChild(li);
    });
    sec.appendChild(ul);
    if (mine.length > LIMIT) sec.appendChild(el("div", "hint", (mine.length - LIMIT).toLocaleString() + " more. Filter the Applications page by position to see them all."));
  }

  // ---------- Wiring ----------
  $("posQ").addEventListener("input", function () { filters.q = this.value; renderTable(statsByPosition()); });
  $("posStatus").addEventListener("change", function () { filters.status = this.value; renderTable(statsByPosition()); });
  $("posLoc").addEventListener("change", function () { filters.loc = this.value; renderTable(statsByPosition()); });
  $("posCount").value = filters.count;
  $("posCount").addEventListener("change", function () {
    filters.count = this.value === "all" ? "all" : "opening";
    try { localStorage.setItem(COUNT_PREF, filters.count); } catch (e) { /* the choice just is not remembered */ }
    renderTable(statsByPosition());
  });
  $("posAddBtn").addEventListener("click", function () { newPosition({}); });
  $("posSpendBtn").addEventListener("click", function () { openSpend(); });
  $("posSelAll").addEventListener("change", function () {
    var on = this.checked;
    picked = {};
    if (on) filteredPositions().forEach(function (p) { picked[p.id] = true; });
    renderTable(statsByPosition());
  });
  $("posBulkOpen").addEventListener("click", function () { bulkSetStatus("open"); });
  $("posBulkClose").addEventListener("click", function () { bulkSetStatus("closed"); });
  $("posBulkClear").addEventListener("click", function () { picked = {}; renderTable(statsByPosition()); });
  $("posRelinkBtn").addEventListener("click", relinkAll);
})();
