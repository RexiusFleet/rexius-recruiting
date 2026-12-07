/* Reports page (Phase 7). Each report reads one recruiting.report_* view, renders it as a table with
 * a bar on the column that matters, and exports the table as CSV. Pivots (source x stage,
 * month x location) are done here from the long-format views.
 *
 * The two market reports (2026-12-03) read recruiting.market_checks directly instead of a view
 * (`load`), because the figures that matter for runs since 2026-12-03 are worked out in the
 * browser by market-report.js (payModel) from each run's stored comparison. A report with
 * `filter` gets a menu above the table that narrows the rows (and the CSV) to one value.
 *
 * Who sees which report (2026-12-04; the views enforce it, the list only hides what would come
 * back empty): `who: "spend"` (spend, cost per applicant and hire) is for admins and advertisers;
 * `who: "ads"` (source by stage, the funnels) for admins, HR and advertisers; the rest for admins
 * and HR. Managers have no Reports page.
 */
(function () {
  "use strict";
  var RR = window.RR; if (!RR) return;
  var sb = RR.sb, $ = RR.$, el = RR.el;

  var CHANNEL_LABEL = { rexius_com: "rexius.com", indeed: "Indeed", craigslist: "Craigslist", google_ads: "Google Ads", referral: "Referral", other: "Other" };
  var STATUS_LABEL = { draft: "Draft", open: "Open", closed: "Closed" };

  // Outcome reasons (2026-12-04): reasons could be picked from December 4, 2026, so outcomes
  // before then are left out by default; with them in, "Not recorded" would mostly measure the
  // date the box appeared, not whether staff use it.
  // Records start 2026-10-01 (Oregon); anything that began earlier is only partly in the tracker.
  var RECORDS_START = "2026-10-01";
  // A source with fewer applications than this gets counts but no shares in the source funnel.
  var MIN_PCT_BASE = 10;

  var SIDE_LABEL = { rexius: "Our decision", applicant: "Applicant's decision", none: "Not recorded" };
  var SIDE_ORDER = { rexius: 1, applicant: 2, none: 3 };
  var OUTCOME_ERA = { key: "since_reasons", label: "Outcomes", def: "true",
    options: [{ value: "true", label: "Since reasons began (Dec 4, 2026)" }, { value: "", label: "All, including earlier ones" }] };

  // ---------- Date range (2026-12-04) ----------
  // One From / To range for the whole page (Oregon dates, both ends included, kept while the page
  // is open). Each report says which date it filters on: `test(row, from, to)` drops rows on the
  // page, `after` filters the built table's rows instead of the view's, and a report with `rpc`
  // asks the database function for the range (averages, medians and costs cannot be added up
  // again from smaller pieces).
  function dayIn(d, from, to) { d = d ? String(d).slice(0, 10) : ""; return !!d && (!from || d >= from) && (!to || d <= to); }
  function onDay(key) { return function (r, from, to) { return dayIn(r[key], from, to); }; }
  function monthEnd(m) { var y = +m.slice(0, 4), mo = +m.slice(5, 7); return y + "-" + String(mo).padStart(2, "0") + "-" + String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, "0"); }
  var DATES = {
    applied: { basis: "when the application was submitted", test: onDay("applied_on") },
    outcome: { basis: "when the application reached Not selected or Withdrawn", test: onDay("outcome_on") },
    entered: { basis: "when the stay in a stage began" },
    spend: { basis: "whole spend periods that overlap the range, divided by the applicants inside those periods; the all-time columns become applicants submitted in the range" },
    spendMonth: { basis: "the month each spend period starts in (whole months that overlap the range)", test: function (r, from, to) { var m = String(r.month || "").slice(0, 10); return !!m && (!to || m <= to) && (!from || monthEnd(m) >= from); } },
    offered: { basis: "when the offer was made" },
    opening: { basis: "openings that were open at any time in the range", test: function (r, from, to) { return (!to || String(r.opened_at) <= to) && (!from || String(r.closed_at || RR.oregonYmd(new Date())) >= from); } },
    run: { basis: "when the market check ran", test: function (r, from, to) { return dayIn(RR.oregonYmd(new Date(r.ran_at)), from, to); } },
    runBuilt: { basis: "when the market check ran (the change since the last run still compares with the run before, even outside the range)", after: true, test: onDay("ran") }
  };
  var range = { from: "", to: "" };

  // Column: { key, label, num (right-align, number format), bar (draw a bar relative to the max), fmt(value, row) }
  // A report with `pre` gets menus above the table that narrow the view's rows before `build`
  // (so totals and shares follow the choice); `prep` adds derived fields first. Each pre entry is
  // { key, label, all, fmt?, desc? } with a menu of the values seen, or { key, label, def,
  // options: [{ value, label }] } for a fixed menu ("" = no narrowing).
  var REPORTS = [
    { key: "source-stage", who: "ads", title: "Applications by source and stage", view: "report_applications_by_source_stage", dates: DATES.applied,
      desc: "Where applicants heard about the job (as answered on the form) against the stage each is in now. Counts applications, not people: someone who applied twice counts twice.",
      build: function (rows) { return pivot(rows, "source", "stage_name", "applications", { allCols: stageNames(false), rowLabel: "Source", totalBar: true, desc: true }); } },
    { key: "time-in-stage", title: "Time in stage", view: "report_time_in_stage", order: "sort_order", rpc: "report_time_in_stage_between", dates: DATES.entered,
      desc: "How long applications stay in each stage: those that have moved on (average and median days) and those in it now. Stays that ended on or before October 27, 2026, the evening the statuses already in hand were brought across from the previous log, measure the wait for the tracker rather than review, so they are counted under “Carried over” and left out of the averages.",
      columns: [
        { key: "stage_name", label: "Stage" },
        { key: "completed_visits", label: "Moved on", num: true },
        { key: "avg_days", label: "Avg days", num: true, bar: true },
        { key: "median_days", label: "Median days", num: true },
        { key: "currently_in_stage", label: "In it now", num: true },
        { key: "avg_days_so_far", label: "Avg days so far", num: true },
        { key: "carried_over", label: "Carried over (Oct 27)", num: true }
      ] },
    { key: "spend", who: "spend", title: "Spend by channel by month", view: "report_spend_by_channel_month", dates: DATES.spendMonth,
      desc: "Hand-entered spend per channel, by the month each period starts in. Enter figures on the Positions page under each posting.", empty: "No spend has been entered yet. Enter figures on the Positions page under each posting.",
      build: function (rows) { rows.forEach(function (r) { r.channel_label = CHANNEL_LABEL[r.channel] || r.channel; r.month_label = monthLabel(r.month); }); return pivot(rows, "month_label", "channel_label", "spend", { rowLabel: "Month", money: true, totalBar: true, sortRowsBy: "month", desc: true, rowSortKey: function (r) { return r.month; } }); } },
    { key: "funnel-position", who: "ads", title: "Funnel by position", view: "report_position_funnel", dates: DATES.applied,
      desc: "How many applications per position reached each stage (someone interviewed and then not selected still counts as interviewed). Rows with no position are applications nothing matched.",
      build: function (rows) { rows.forEach(function (r) { r.pos_label = (r.position_title || "(no matched position)") + " · " + r.location + (r.position_status && r.position_status !== "open" ? " (" + STATUS_LABEL[r.position_status] + ")" : ""); }); return pivot(rows, "pos_label", "stage_name", "applications", { allCols: stageNames(true), rowLabel: "Position", noTotal: true, barCol: "first", sortRowsBy: "first", desc: true }); } },
    { key: "funnel-source", who: "ads", title: "Funnel by source", view: "report_position_funnel", dates: DATES.applied,
      desc: "Source quality: of the applicants from each source, how many reached each stage. A share is shown only when at least " + MIN_PCT_BASE + " applications came from the source; with fewer it would swing on one person. Counts applications, not people: someone who applied twice counts twice.",
      build: function (rows) { var t = pivot(rows, "source", "stage_name", "applications", { allCols: stageNames(true), rowLabel: "Source", noTotal: true, barCol: "first", sortRowsBy: "first", desc: true, pct: true, minPctBase: MIN_PCT_BASE }); t.note = "Shares are of the source's applications in the first column, and are left out for sources with fewer than " + MIN_PCT_BASE + "."; return t; } },
    { key: "cost", who: "spend", title: "Cost per applicant and per hire by channel", view: "report_cost_by_channel", rpc: "report_cost_by_channel_between", dates: DATES.spend,
      desc: "Total entered spend per channel, divided by the applicants whose source maps to that channel and who applied inside one of its spend periods, and by the hires among them. Applicants and hires outside every spend period are counted in the all-time columns but not in the cost, so a month with no spend entered does not make the others look cheaper. Channels with no spend entered show no cost; the source is what the applicant ticked on the form.",
      columns: [
        { key: "channel", label: "Channel", fmt: function (v) { return CHANNEL_LABEL[v] || v; } },
        { key: "spend", label: "Spend", num: true, money: true, bar: true },
        { key: "first_period", label: "From", fmt: function (v) { return v ? RR.fmtDay(v) : ""; } },
        { key: "last_period", label: "To", fmt: function (v) { return v ? RR.fmtDay(v) : ""; } },
        { key: "applicants_in_periods", label: "Applicants in spend periods", num: true },
        { key: "hires_in_periods", label: "Hires in spend periods", num: true },
        { key: "cost_per_applicant", label: "Per applicant", num: true, money: true },
        { key: "cost_per_hire", label: "Per hire", num: true, money: true },
        { key: "applicants", label: "Applicants (all time)", num: true },
        { key: "hires", label: "Hires (all time)", num: true },
        { key: "views", label: "Views (entered)", num: true },
        { key: "reported_applies", label: "Applies (entered)", num: true }
      ] },
    { key: "offers", title: "Offer acceptance", view: "report_offer_acceptance", rpc: "report_offer_acceptance_between", dates: DATES.offered,
      desc: "Offers recorded per position and their outcomes. Acceptance rate is accepted over accepted plus declined. No wages are stored.", empty: "No offers have been recorded yet, so there is nothing to report. Acceptance only shows once offers are logged in the tracker.",
      columns: [
        { key: "position_title", label: "Position", fmt: function (v, r) { return (v || "(no position)") + (r.location ? " · " + r.location : ""); } },
        { key: "offers", label: "Offers", num: true, bar: true },
        { key: "accepted", label: "Accepted", num: true },
        { key: "declined", label: "Declined", num: true },
        { key: "withdrawn", label: "Withdrawn", num: true },
        { key: "pending", label: "Pending", num: true },
        { key: "acceptance_pct", label: "Acceptance %", num: true },
        { key: "avg_days_to_respond", label: "Avg days to respond", num: true },
        { key: "last_offer", label: "Last offer", fmt: function (v) { return v ? RR.fmtDay(v) : ""; } }
      ] },
    { key: "outcome-reasons", title: "Outcome reasons", view: "report_outcome_reasons", prep: prepOutcomes, dates: DATES.outcome,
      pre: [OUTCOME_ERA, { key: "location", label: "Location", all: "All locations" }, { key: "pos_label", label: "Position", all: "All positions" }],
      desc: "Why applications ended without a hire: the reason staff picked for each application now in Not selected or Withdrawn, our decision or the applicant's. The reason is optional, so “Not recorded” counts outcomes with none. The dates above pick outcomes by when the application reached them.",
      build: buildOutcomeReasons },
    { key: "outcome-positions", title: "Outcome reasons by position", view: "report_outcome_reasons", prep: prepOutcomes, dates: DATES.outcome,
      pre: [OUTCOME_ERA, { key: "location", label: "Location", all: "All locations" }],
      desc: "For each position, how many applications ended without a hire, split into our decision, the applicant's decision and not recorded, with the most common reason.",
      build: buildOutcomePositions },
    { key: "time-to-fill", title: "Time to fill per opening", view: "report_time_to_fill", dates: DATES.opening,
      desc: "One line per opening: a position that closes and reopens next season gets a new line. Applicants applied from the day it opened until it next opened; hires are those of them who reached Hired, whenever that was. Correct opening dates on the Positions page.",
      columns: [
        { key: "title", label: "Position", fmt: function (v, r) { return v + " · " + r.location; } },
        { key: "opened_at", label: "Opened", fmt: function (v) { return v ? RR.fmtDay(v) + (v < RECORDS_START ? " *" : "") : ""; } },
        { key: "closed_at", label: "Closed", fmt: function (v) { return v ? RR.fmtDay(v) : "Open now"; } },
        { key: "applicants", label: "Applicants", num: true },
        { key: "hires", label: "Hires", num: true },
        { key: "days_to_first_hire", label: "Days to first hire", num: true, bar: true },
        { key: "days_open", label: "Days open", num: true },
        { key: "days_open_so_far", label: "Open so far (days)", num: true },
        { key: "note", label: "Note" }
      ],
      note: function (rows) { return rows.some(function (r) { return r.opened_at < RECORDS_START; }) ? "* Opened before records start (October 1, 2026): applicants from before then are not in the tracker, so its applicant count is short and its days run from a date the tracker did not see." : ""; },
      sort: function (a, b) { return String(b.opened_at).localeCompare(String(a.opened_at)) || a.title.localeCompare(b.title) || a.location.localeCompare(b.location); } },
    { key: "market-history", title: "Market history, run to run", load: loadMarketRuns, dates: DATES.runBuilt, filter: { key: "pos_label", label: "Position", all: "All positions" },
      desc: "Every finished market check, newest first within each position: what other employers advertise for the role (median start and top; for runs since December 3, 2026 only employers with alike jobs), what Rexius advertised at the time, and the change in others' top since the position's previous run in the same pay unit. A sample from web search results, never a complete count; the change from run to run is the signal.",
      build: buildMarketRuns },
    { key: "market-seasons", title: "Market history by season", load: loadMarketRuns, dates: DATES.run,
      desc: "One line per position, one column per season (winter is December to February), from the last finished market check in each season: others' median start and top, and the verdict when it flags. Seasons with no run are blank.",
      build: buildMarketSeasons },
    { key: "seasonality", title: "Seasonality", view: "report_seasonality", dates: DATES.applied,
      desc: "Applications per month by location. Records start October 1, 2026, so there is no spring yet: until a full year is in, compare a month with the same month a year later rather than with the months around it.",
      build: function (rows) { rows.forEach(function (r) { r.month_label = monthLabel(r.month); }); return pivot(rows, "month_label", "location", "applications", { rowLabel: "Month", totalBar: true, rowSortKey: function (r) { return r.month; }, desc: true }); } }
  ];

  var current = null, lastTable = null;

  RR.registerPage("reports", {
    show: show,
    hide: function () {},
    appsChanged: function () { if (current && document.body.dataset.page === "reports") open(current); },
    reset: function () { current = null; lastTable = null; $("reportList").innerHTML = ""; }
  });

  function allowed(r) {
    var st = RR.state();
    if (r.who === "spend") return st.seesSpend;
    if (r.who === "ads") return st.adsWork;
    return st.staff;
  }
  function show(param) {
    var mine = REPORTS.filter(allowed);
    RR.setHeader("Reports", "From the report views in the database." + (RR.state().seesSpend ? "" : " Ad spend and cost reports are for admins and the advertiser."));
    var list = $("reportList"); if (!list.children.length) mine.forEach(function (r) { var b = el("button", "rbtn", r.title); b.type = "button"; b.dataset.key = r.key; b.addEventListener("click", function () { RR.go("#/reports/" + r.key); }); list.appendChild(b); });
    if (!mine.length) return;
    var key = param && mine.some(function (r) { return r.key === param; }) ? param : mine[0].key;
    open(key);
  }
  // Always re-reads the view: the numbers change with every stage change, offer or spend row.
  // The Data API returns at most max_rows (1,000) rows per request whatever limit is asked for,
  // and the funnel view has a row per position, source and stage, so a busy season passes that.
  // The first request asks for the exact count; when there are more rows than came back, the
  // whole report is read again in pages, ordered by every column so the pages cannot overlap or
  // skip (a view has no key of its own). A report that still comes up short is an error, never a
  // table with rows missing.
  async function fetchReport(rep) {
    var q = sb.from(rep.view).select("*", { count: "exact" });
    if (rep.order) q = q.order(rep.order);
    var first = await q;
    if (first.error) return first;
    var rows = first.data || [], total = first.count;
    if (total == null || rows.length >= total) return { data: rows };
    if (!rows.length) return { error: { message: "the report came back empty although it has " + total + " rows" } };
    var cols = Object.keys(rows[0]), size = rows.length, out = [];
    while (out.length < total) {
      var pq = sb.from(rep.view).select("*");
      cols.forEach(function (c) { pq = pq.order(c); });
      var page = await pq.range(out.length, out.length + size - 1);
      if (page.error) return page;
      if (!page.data || !page.data.length) break;
      out = out.concat(page.data);
    }
    if (out.length < total) return { error: { message: "only " + out.length + " of " + total + " rows could be read" } };
    return { data: out };
  }

  async function open(key) {
    current = key;
    var rep = REPORTS.filter(function (r) { return r.key === key; })[0];
    document.querySelectorAll("#reportList .rbtn").forEach(function (b) { b.classList.toggle("on", b.dataset.key === key); });
    $("reportTitle").textContent = rep.title; $("reportDesc").textContent = rep.desc;
    // The cutoff note is about applications; the market reports read market checks.
    var cutoff = document.querySelector("#reportBody .report-head .hint"); if (cutoff) cutoff.hidden = !!rep.load;
    $("reportCsv").disabled = true; $("reportNote").textContent = "";
    var box = $("reportTable"); box.innerHTML = ""; box.appendChild(el("div", "skel", "Loading…"));
    var from = range.from || null, to = range.to || null, ranged = !!(from || to), d = rep.dates;
    $("reportDateBasis").textContent = d ? "Dates pick " + d.basis + "." : "";
    var r = rep.load ? await rep.load() : rep.rpc ? await sb.rpc(rep.rpc, { p_from: from, p_to: to }) : await fetchReport(rep);
    if (current !== key) return;
    if (r.error) { box.innerHTML = ""; box.appendChild(el("div", "empty", "Could not load the report: " + RR.errText(r.error))); return; }
    var rows = r.data || [];
    if (rep.rpc && rep.order) rows = rows.slice().sort(function (a, b) { return a[rep.order] - b[rep.order]; });
    if (ranged && d && d.test && !d.after) rows = rows.filter(function (x) { return d.test(x, from, to); });
    if (rep.prep) rows = rep.prep(rows);
    if (rep.pre) { openPre(rep, key, rows, box); return; }
    var table = rep.build ? rep.build(rows.map(function (x) { return Object.assign({}, x); })) : { columns: rep.columns, rows: rep.sort ? rows.slice().sort(rep.sort) : rows.slice() };
    if (table.note == null && rep.note) table.note = typeof rep.note === "function" ? rep.note(table.rows) : rep.note;
    if (table.empty == null && rep.empty) table.empty = rep.empty;
    if (ranged && d && d.test && d.after) table.rows = table.rows.filter(function (x) { return d.test(x, from, to); });
    if (ranged) table.empty = "Nothing in this date range.";
    box.innerHTML = "";
    if (!table.rows.length) { lastTable = table; box.appendChild(el("div", "empty", table.empty || "Nothing to report yet.")); return; }
    if (rep.filter) {
      // A menu of the values in the filter column; the table and the CSV show only the chosen one.
      var f = rep.filter, values = [];
      table.rows.forEach(function (row) { if (values.indexOf(row[f.key]) < 0) values.push(row[f.key]); });
      values.sort(function (a, b) { return String(a).localeCompare(String(b)); });
      var lab = el("label", "report-filter", f.label + " "), sel = el("select");
      var o0 = el("option", null, f.all); o0.value = ""; sel.appendChild(o0);
      values.forEach(function (v) { var o = el("option", null, v); o.value = v; sel.appendChild(o); });
      if (filterChoice[key] && values.indexOf(filterChoice[key]) >= 0) sel.value = filterChoice[key];
      lab.appendChild(sel); box.appendChild(lab);
      var holder = el("div"); box.appendChild(holder);
      var draw = function () {
        filterChoice[key] = sel.value;
        var shown = sel.value ? table.rows.filter(function (row) { return row[f.key] === sel.value; }) : table.rows;
        lastTable = Object.assign({}, table, { rows: shown });
        holder.innerHTML = ""; holder.appendChild(renderTable(lastTable));
      };
      sel.addEventListener("change", draw); draw();
    } else {
      lastTable = table;
      box.appendChild(renderTable(table));
    }
    $("reportCsv").disabled = false;
    $("reportNote").textContent = table.note || "";
  }
  var filterChoice = {};

  // Menus that narrow the view's rows before the report is built (rep.pre). Choices are kept
  // per report for the session, like filterChoice.
  var preChoice = {};
  function openPre(rep, key, rows, box) {
    box.innerHTML = "";
    var saved = preChoice[key] || (preChoice[key] = {});
    var bar = el("div", "report-filters"), holder = el("div"), sels = [];
    rep.pre.forEach(function (f) {
      var lab = el("label", "report-filter", f.label + " "), sel = el("select");
      var opts = f.options;
      if (!opts) {
        var vals = [];
        rows.forEach(function (row) { var v = row[f.key]; if (v != null && vals.indexOf(String(v)) < 0) vals.push(String(v)); });
        vals.sort(function (a, b) { return f.desc ? b.localeCompare(a) : a.localeCompare(b); });
        opts = [{ value: "", label: f.all }].concat(vals.map(function (v) { return { value: v, label: f.fmt ? f.fmt(v) : v }; }));
      }
      opts.forEach(function (o) { var op = el("option", null, o.label); op.value = o.value; sel.appendChild(op); });
      var want = saved[f.key] != null ? saved[f.key] : (f.def != null ? f.def : "");
      sel.value = opts.some(function (o) { return o.value === want; }) ? want : opts[0].value;
      sel.addEventListener("change", draw);
      sels.push({ f: f, sel: sel });
      lab.appendChild(sel); bar.appendChild(lab);
    });
    box.appendChild(bar); box.appendChild(holder);
    function draw() {
      var shown = rows.filter(function (row) {
        return sels.every(function (s) { saved[s.f.key] = s.sel.value; return !s.sel.value || String(row[s.f.key]) === s.sel.value; });
      });
      var table = rep.build(shown.map(function (x) { return Object.assign({}, x); }));
      lastTable = table;
      holder.innerHTML = "";
      $("reportNote").textContent = table.rows.length ? (table.note || "") : "";
      if (!table.rows.length) { $("reportCsv").disabled = true; holder.appendChild(el("div", "empty", rows.length ? "Nothing matches these choices." : (range.from || range.to ? "Nothing in this date range." : (table.empty || "Nothing to report yet.")))); return; }
      holder.appendChild(renderTable(table));
      $("reportCsv").disabled = false;
    }
    draw();
  }

  // ---------- Outcome reasons (report_outcome_reasons) ----------
  function prepOutcomes(rows) {
    rows.forEach(function (r) {
      r.since_reasons = r.since_reasons ? "true" : "false";
      r.pos_label = (r.position_title || "(no matched position)") + " · " + r.location;
    });
    return rows;
  }
  function outcomeStages() { return RR.state().stages.filter(function (s) { return s.is_terminal && !s.is_hired && !s.is_archive; }).map(function (s) { return s.name; }); }
  function pctTxt(n, d) { return d ? Math.round(100 * n / d) + "%" : ""; }
  var OUTCOME_EMPTY = "No application has ended in Not selected or Withdrawn yet.";
  // One row per reason, grouped by side with a subtotal row for each side, and a share of all
  // outcomes shown.
  function buildOutcomeReasons(rows) {
    var stages = outcomeStages(), groups = Object.create(null), total = 0;
    rows.forEach(function (r) { if (stages.indexOf(r.stage_name) < 0) stages.push(r.stage_name); });
    rows.forEach(function (r) {
      var g = groups[r.side] || (groups[r.side] = { reasons: Object.create(null), sum: { _total: 0 } });
      var rk = r.reason_id == null ? "none" : String(r.reason_id);
      var row = g.reasons[rk] || (g.reasons[rk] = { side: SIDE_LABEL[r.side] || r.side, reason: r.reason_id == null ? "(no reason picked)" : r.reason_label + (r.reason_active === false ? " (retired)" : ""), _sort: r.reason_sort == null ? 0 : r.reason_sort, _total: 0 });
      var n = Number(r.applications) || 0;
      row[r.stage_name] = (row[r.stage_name] || 0) + n; row._total += n;
      g.sum[r.stage_name] = (g.sum[r.stage_name] || 0) + n; g.sum._total += n;
      total += n;
    });
    var out = [];
    Object.keys(groups).sort(function (a, b) { return (SIDE_ORDER[a] || 9) - (SIDE_ORDER[b] || 9); }).forEach(function (side) {
      var g = groups[side], list = Object.keys(g.reasons).map(function (k) { return g.reasons[k]; });
      list.sort(function (a, b) { return a._sort - b._sort || a.reason.localeCompare(b.reason); });
      if (side !== "none") out.push(Object.assign({ side: SIDE_LABEL[side] || side, reason: side === "rexius" ? "All our decisions" : "All applicant decisions", _cls: "subtotal" }, g.sum));
      out = out.concat(list);
    });
    out.forEach(function (r) { r._share = pctTxt(r._total, total); });
    var none = groups.none ? groups.none.sum._total : 0;
    var columns = [{ key: "side", label: "Side" }, { key: "reason", label: "Reason" }];
    stages.forEach(function (s) { columns.push({ key: s, label: s, num: true }); });
    columns.push({ key: "_total", label: "Total", num: true, bar: true }, { key: "_share", label: "Share", num: true });
    return {
      empty: OUTCOME_EMPTY, columns: columns, rows: out,
      note: total ? total.toLocaleString() + " outcome" + (total === 1 ? "" : "s") + "; " + none.toLocaleString() + " (" + pctTxt(none, total) + ") with no reason recorded. Share is of all outcomes shown; the “All …” lines total their side." : ""
    };
  }
  // One row per position: outcomes by side, the share not recorded and the most common reason.
  function buildOutcomePositions(rows) {
    var byPos = Object.create(null);
    rows.forEach(function (r) {
      var p = byPos[r.pos_label] || (byPos[r.pos_label] = { pos: r.pos_label, total: 0, rexius: 0, applicant: 0, none: 0, reasons: Object.create(null) });
      var n = Number(r.applications) || 0;
      p.total += n; p[r.side] = (p[r.side] || 0) + n;
      if (r.reason_id != null) { var lbl = r.reason_label + " (" + (r.side === "rexius" ? "ours" : "theirs") + ")"; p.reasons[lbl] = (p.reasons[lbl] || 0) + n; }
    });
    var out = Object.keys(byPos).map(function (k) {
      var p = byPos[k], top = Object.keys(p.reasons).sort(function (a, b) { return p.reasons[b] - p.reasons[a] || a.localeCompare(b); });
      p.none_pct = pctTxt(p.none, p.total);
      p.top = top.length ? top[0] + " · " + p.reasons[top[0]] + (top.length > 1 && p.reasons[top[1]] === p.reasons[top[0]] ? " (tied)" : "") : "";
      return p;
    }).sort(function (a, b) { return b.total - a.total || a.pos.localeCompare(b.pos); });
    return {
      empty: OUTCOME_EMPTY,
      columns: [
        { key: "pos", label: "Position" },
        { key: "total", label: "Outcomes", num: true, bar: true },
        { key: "rexius", label: "Our decision", num: true },
        { key: "applicant", label: "Applicant's decision", num: true },
        { key: "none", label: "Not recorded", num: true },
        { key: "none_pct", label: "Not recorded %", num: true },
        { key: "top", label: "Most common reason" }
      ],
      rows: out,
      note: "Rows with no matched position are applications nothing matched to a position. A position with only a few outcomes says little on its own."
    };
  }

  // ---------- Market history (market_checks, all positions) ----------
  // Finished runs only (a summary and no error). Read in pages of 500, oldest first, so the
  // change from one run to the next can be worked out in order.
  var MARKET_COLS = "id, position_id, ran_at, comparison, below_market, posting_view, postings, pay_ranges";
  async function loadMarketRuns() {
    var out = [], size = 500;
    for (var from = 0; ; from += size) {
      var r = await sb.from("market_checks").select(MARKET_COLS).not("summary", "is", null).is("error", null)
        .order("ran_at", { ascending: true }).order("id", { ascending: true }).range(from, from + size - 1);
      if (r.error) return r;
      out = out.concat(r.data || []);
      if (!r.data || r.data.length < size) break;
    }
    return { data: out };
  }
  function moneyTxt(n) { if (n == null) return ""; var v = Number(n), whole = Math.abs(v - Math.round(v)) < 0.005; return "$" + v.toLocaleString(undefined, { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }); }
  function unitTxt(u) { return u === "year" ? "/yr" : u === "week" ? "/wk" : u === "mile" ? "/mile" : "/hr"; }
  function rangeTxt(lo, hi, unit) {
    if (lo == null && hi == null) return "";
    if (lo == null) return "up to " + moneyTxt(hi) + unitTxt(unit);
    if (hi == null) return moneyTxt(lo) + "+" + unitTxt(unit);
    return (Number(lo) !== Number(hi) ? moneyTxt(lo) + "–" + moneyTxt(hi) : moneyTxt(lo)) + unitTxt(unit);
  }
  // Oregon seasons: winter runs December to February and is named for both years.
  function seasonOf(ymdStr) {
    var y = +ymdStr.slice(0, 4), m = +ymdStr.slice(5, 7);
    if (m === 12) return { key: y + "-4", label: "Winter " + y + "–" + String(y + 1).slice(2) };
    if (m <= 2) return { key: (y - 1) + "-4", label: "Winter " + (y - 1) + "–" + String(y).slice(2) };
    if (m <= 5) return { key: y + "-1", label: "Spring " + y };
    if (m <= 8) return { key: y + "-2", label: "Summer " + y };
    return { key: y + "-3", label: "Fall " + y };
  }
  // One run as figures: others' median start and top in the comparison's unit, Rexius' range at
  // the time, and the verdict (payModel for runs since 2026-12-03; the old below_market flag,
  // which compared Rexius' top with others' median start, before then).
  function runFigures(c) {
    var cmp = c.comparison || {}, MR = RR.marketReport, pm = MR && MR.payModel ? MR.payModel(c) : null;
    var unit = cmp.unit || "hour";
    var employers = c.posting_view && c.posting_view.employers != null ? c.posting_view.employers : null;
    var verdict = pm ? (pm.verdict.chip === "Nothing to compare" || pm.verdict.chip === "Nothing alike" ? "" : pm.verdict.chip) : (c.below_market ? "Below market (old rule)" : "");
    return {
      unit: unit, low: cmp.market_low_median != null ? Number(cmp.market_low_median) : null, high: cmp.market_high_median != null ? Number(cmp.market_high_median) : null,
      basis: pm ? (cmp.basis === "alike" ? "Alike jobs" : cmp.basis === "all" ? "All employers (none alike showed pay)" : "No time-based pay found") : "All ranges found (before alike jobs were compared)",
      counted: cmp.employers != null ? cmp.employers : cmp.ranges_compared != null ? cmp.ranges_compared : null,
      postings: (c.postings || []).length, employers: employers,
      rexius: rangeTxt(cmp.position_min, cmp.position_max, unit),
      mile: cmp.per_mile ? rangeTxt(cmp.per_mile.low_median, cmp.per_mile.high_median, "mile") : "",
      verdict: verdict
    };
  }
  function posLabel(id) {
    var p = RR.state().positionById[id];
    return p ? p.title + " · " + p.location + (p.status && p.status !== "open" ? " (" + (STATUS_LABEL[p.status] || p.status) + ")" : "") : "(deleted position)";
  }
  function buildMarketRuns(runs) {
    var prev = {}, rows = [];
    runs.forEach(function (c) {
      var f = runFigures(c), day = RR.oregonYmd(new Date(c.ran_at));
      var last = prev[c.position_id + "|" + f.unit];
      var change = last && last.high != null && f.high != null ? f.high - last.high : null;
      rows.push({
        pos_label: posLabel(c.position_id), ran: day, season: seasonOf(day).label,
        postings: f.postings, counted: f.counted, basis: f.basis,
        others: rangeTxt(f.low, f.high, f.unit), mile: f.mile,
        change: change, change_unit: f.unit, change_from: last ? last.ran : null,
        rexius: f.rexius, verdict: f.verdict
      });
      if (f.high != null) prev[c.position_id + "|" + f.unit] = { high: f.high, ran: day };
    });
    rows.sort(function (a, b) { return a.pos_label.localeCompare(b.pos_label) || b.ran.localeCompare(a.ran); });
    return {
      empty: "No market check has finished yet. Turn tracking on or press Check now on a position's page.",
      columns: [
        { key: "pos_label", label: "Position" },
        { key: "ran", label: "Run", fmt: function (v) { return RR.fmtDay(v); } },
        { key: "season", label: "Season" },
        { key: "postings", label: "Postings found", num: true },
        { key: "counted", label: "Employers compared", num: true },
        { key: "basis", label: "Compared" },
        { key: "others", label: "Others' median start–top" },
        { key: "change", label: "Top since last run", num: true, fmt: function (v, r) { if (v == null) return r.change_from === null && r.others ? "first run" : ""; var a = Math.abs(v); return (v > 0 ? "+" : v < 0 ? "−" : "±") + moneyTxt(a) + unitTxt(r.change_unit) + " (since " + RR.fmtDay(r.change_from) + ")"; } },
        { key: "mile", label: "Per mile (median)" },
        { key: "rexius", label: "Rexius advertised then" },
        { key: "verdict", label: "Verdict" }
      ],
      rows: rows,
      note: "“Top since last run” compares others' median top with the position's previous run in the same pay unit. Runs before December 3, 2026 compared every range found and flagged “below market” when Rexius' top was under others' median start; later runs compare alike jobs only and flag when Rexius' top is under their median top."
    };
  }
  function buildMarketSeasons(runs) {
    var cols = {}, byPos = {};
    runs.forEach(function (c) {
      var f = runFigures(c), s = seasonOf(RR.oregonYmd(new Date(c.ran_at)));
      cols[s.key] = s.label;
      var row = byPos[c.position_id] || (byPos[c.position_id] = { _label: posLabel(c.position_id) });
      // Runs come oldest first, so the last one written for a season is its latest.
      var txt = rangeTxt(f.low, f.high, f.unit) || f.mile || "no pay found";
      row[s.key] = txt + (f.verdict && f.verdict !== "At or above market" ? " · " + f.verdict.toLowerCase() : "");
    });
    var keys = Object.keys(cols).sort();
    var rows = Object.keys(byPos).map(function (k) { return byPos[k]; }).sort(function (a, b) { return a._label.localeCompare(b._label); });
    return {
      empty: "No market check has finished yet. Turn tracking on or press Check now on a position's page.",
      columns: [{ key: "_label", label: "Position" }].concat(keys.map(function (k) { return { key: k, label: cols[k] }; })),
      rows: rows,
      note: "Each cell is the last finished run in that season: others' median start and top, then the verdict when it is not “at or above market”. Compare along a row; the figures are a sample of what search results showed, not a full count."
    };
  }

  // Stage names in pipeline order; funnelOnly leaves out Not selected and Withdrawn.
  function stageNames(funnelOnly) { return RR.state().stages.filter(function (s) { return !funnelOnly || !s.is_terminal || s.is_hired; }).map(function (s) { return s.name; }); }

  // ---------- Pivot: long rows -> one row per rowKey, one column per colKey ----------
  // o.allCols: fixed column list in order (columns with no data still show); otherwise the
  // columns seen, ordered by o.orderCols or alphabetically.
  function pivot(rows, rowKey, colKey, valKey, o) {
    // Row and column keys are applicant-typed text (a source, a free-text position), so these are
    // maps with no inherited names: "__proto__" or "constructor" is just another row.
    var cols = Object.create(null), colOrder = Object.create(null), data = Object.create(null), rowSort = Object.create(null);
    rows.forEach(function (r) {
      var ck = r[colKey], rk = r[rowKey];
      cols[ck] = true; if (o.orderCols) colOrder[ck] = r[o.orderCols];
      var d = data[rk] || (data[rk] = { _label: rk, _total: 0 });
      d[ck] = (d[ck] || 0) + Number(r[valKey] || 0);
      d._total += Number(r[valKey] || 0);
      if (o.rowSortKey) rowSort[rk] = o.rowSortKey(r);
    });
    var colKeys = o.allCols ? o.allCols.slice() : Object.keys(cols).sort(function (a, b) { return o.orderCols ? (colOrder[a] - colOrder[b]) : a.localeCompare(b); });
    if (o.allCols) Object.keys(cols).forEach(function (c) { if (colKeys.indexOf(c) < 0) colKeys.push(c); });
    var out = Object.keys(data).map(function (k) { return data[k]; });
    var first = colKeys[0];
    out.sort(function (a, b) {
      var r = 0;
      if (o.rowSortKey) r = String(rowSort[a._label]).localeCompare(String(rowSort[b._label]));
      else if (o.sortRowsBy === "first") r = (a[first] || 0) - (b[first] || 0);
      else r = a._total - b._total;
      if (!r) r = a._label.localeCompare(b._label);
      return o.desc ? -r : r;
    });
    var columns = [{ key: "_label", label: o.rowLabel }];
    colKeys.forEach(function (ck, i) {
      var c = { key: ck, label: ck, num: true, money: !!o.money };
      if (o.barCol === "first" && i === 0) c.bar = true;
      if (o.pct && i > 0) c.fmt = function (v, r) { var base = r[first] || 0; return fmtNum(v, o.money) + (base && v != null && base >= (o.minPctBase || 1) ? " (" + Math.round(100 * v / base) + "%)" : ""); };
      columns.push(c);
    });
    if (!o.noTotal) columns.push({ key: "_total", label: "Total", num: true, money: !!o.money, bar: !!o.totalBar });
    return { columns: columns, rows: out };
  }

  // ---------- Table with bars ----------
  function fmtNum(v, money) {
    if (v == null || v === "") return "";
    var n = Number(v); if (isNaN(n)) return String(v);
    return money ? "$" + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : n.toLocaleString(undefined, { maximumFractionDigits: 1 });
  }
  function cellText(c, r) { var v = r[c.key]; if (c.fmt) return c.fmt(v, r); return c.num ? fmtNum(v, c.money) : (v == null ? "" : String(v)); }
  function renderTable(t) {
    var table = el("table", "report-table");
    var thead = el("thead"), trh = el("tr");
    t.columns.forEach(function (c) { trh.appendChild(el("th", c.num ? "num" : "", c.label)); });
    thead.appendChild(trh); table.appendChild(thead);
    var max = {};
    t.columns.forEach(function (c) { if (c.bar) max[c.key] = t.rows.reduce(function (m, r) { return Math.max(m, Number(r[c.key]) || 0); }, 0); });
    var tbody = el("tbody");
    t.rows.forEach(function (r) {
      var tr = el("tr", r._cls || "");
      t.columns.forEach(function (c) {
        var td = el("td", c.num ? "num" : "");
        td.dataset.label = c.label; // shown beside the value when rows stack as cards on phones (styles.css)
        if (c.bar && max[c.key]) {
          var cell = el("div", "barcell");
          var bar = el("span", "bar-in"); bar.style.width = (100 * (Number(r[c.key]) || 0) / max[c.key]) + "%"; cell.appendChild(bar);
          cell.appendChild(el("span", "bar-txt", cellText(c, r))); td.appendChild(cell);
        } else td.textContent = cellText(c, r);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    return table;
  }
  function monthLabel(ymdStr) { var m = /^(\d{4})-(\d{2})/.exec(ymdStr || ""); if (!m) return ymdStr || ""; return new Date(+m[1], +m[2] - 1, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" }); }

  function exportCsv() {
    if (!lastTable || !current) return;
    var rep = REPORTS.filter(function (r) { return r.key === current; })[0];
    var head = lastTable.columns.map(function (c) { return c.label; });
    var rows = lastTable.rows.map(function (r) { return lastTable.columns.map(function (c) { var v = r[c.key]; return c.fmt ? c.fmt(v, r) : (v == null ? "" : v); }); });
    RR.downloadCsv("rexius-report-" + rep.key, head, rows);
  }
  $("reportCsv").addEventListener("click", exportCsv);

  // Presets fill From and To; typing a date switches the menu to "Custom dates".
  function addDays(ymdStr, n) { var t = new Date(ymdStr + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function presetRange(v) {
    var today = RR.oregonYmd(new Date()), y = today.slice(0, 4), m = +today.slice(5, 7);
    if (v === "30") return { from: addDays(today, -29), to: today };
    if (v === "90") return { from: addDays(today, -89), to: today };
    if (v === "month") return { from: today.slice(0, 8) + "01", to: today };
    if (v === "last-month") { var lm = m === 1 ? (+y - 1) + "-12" : y + "-" + String(m - 1).padStart(2, "0"); return { from: lm + "-01", to: monthEnd(lm + "-01") }; }
    if (v === "year") return { from: y + "-01-01", to: today };
    return { from: "", to: "" };
  }
  function setRange(from, to) {
    if (from && to && from > to) { var t = from; from = to; to = t; }
    range = { from: from || "", to: to || "" };
    $("reportFrom").value = range.from; $("reportTo").value = range.to;
    if (current && document.body.dataset.page === "reports") open(current);
  }
  $("reportPreset").addEventListener("change", function () { if ($("reportPreset").value === "custom") return; var p = presetRange($("reportPreset").value); setRange(p.from, p.to); });
  ["reportFrom", "reportTo"].forEach(function (id) { $(id).addEventListener("change", function () { $("reportPreset").value = ($("reportFrom").value || $("reportTo").value) ? "custom" : "all"; setRange($("reportFrom").value, $("reportTo").value); }); });
})();
