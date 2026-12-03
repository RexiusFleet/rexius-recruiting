/* Market check report: one run of the per-position market check (Phase 9a), or of the national
 * check, as a PDF to send to a hiring manager, or as plain text to paste into an email. Built
 * here in the browser from the row the page already holds, with the shared kit in pdf-kit.js
 * (jsPDF, Public Sans, the Rexius wordmark), the same way application-pdf.js builds the
 * application PDF. Nothing is fetched and nothing is written to Supabase; the file exists only
 * as the download in the user's browser.
 *
 * The report says what the run found and how it compares with Rexius' advertised range. It
 * carries the same caveat as the page: a sample from web search results, not a complete count.
 * Pay figures are what other employers advertise; no Rexius wage is in it. Page titles that the
 * search returned are stripped of any HTML before they are printed.
 */
(function () {
  "use strict";

  function K() { var k = window.RR && RR.pdfKit; if (!k) throw new Error("The PDF module did not load. Reload the page and try again."); return k; }

  // ---------- Shared wording (PDF and text) ----------
  function money(n) { if (n == null) return "—"; var v = Number(n), whole = Math.abs(v - Math.round(v)) < 0.005; return "$" + v.toLocaleString(undefined, { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }); }
  function unitSuffix(u) { return u === "year" ? "/yr" : u === "week" ? "/wk" : u === "mile" ? "/mile" : "/hr"; }
  // min null: "up to"; max null: "from" (a posting's own figures; medians always have both or one).
  function rangeText(lo, hi, unit) {
    if (lo == null && hi == null) return "—";
    if (lo == null) return "up to " + money(hi) + unitSuffix(unit);
    if (hi == null) return money(lo) + "+" + unitSuffix(unit);
    return (Number(lo) !== Number(hi) ? money(lo) + "–" + money(hi) : money(lo)) + unitSuffix(unit);
  }
  function payList(pay) { return (pay || []).map(function (f) { return rangeText(f.min, f.max, f.unit); }).join(", "); }
  function fmtDateTime(d) { return d.toLocaleString(undefined, { month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }); }
  function fmtDay(s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ""); if (!m) return s || ""; return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); }
  function today() { return new Date().toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }); }
  function clean(s) { return window.RR && RR.pdfKit ? RR.pdfKit.stripHtml(s) : String(s == null ? "" : s); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  var TRIGGER = { manual: "run by hand", schedule: "scheduled run", opened: "run when the position opened" };

  // Benefit categories a market check records (the same keys as positions.benefits), in order.
  var BENEFITS = [["health", "Health insurance"], ["dental", "Dental"], ["vision", "Vision"], ["retirement", "Retirement plan"], ["retirement_match", "Retirement match"], ["pto", "Paid time off"], ["holidays", "Paid holidays"], ["bonus", "Bonus or profit sharing"], ["signing_bonus", "Hiring or sign-on bonus"], ["referral_bonus", "Referral bonus"], ["year_round", "Year-round work"], ["training", "Paid training or licence"], ["gear", "Uniform, boots or tools"], ["discount", "Employee discount"], ["life_disability", "Life or disability insurance"]];
  var BENEFIT_LABEL = {}; BENEFITS.forEach(function (b) { BENEFIT_LABEL[b[0]] = b[1]; });
  function benefitLabel(k) { return BENEFIT_LABEL[k] || k; }
  function benefitList(keys) { return (keys || []).map(benefitLabel).join(", "); }
  // What the run says about benefits, as rows and sentences both renderers use. Worked out here
  // from the run's postings rather than the copy the run saved, so that:
  //   * each employer counts once (an employer with four postings used to count four times), with
  //     the benefits listed on any of its postings;
  //   * the comparison is with the benefits ticked for the position now (`position`), so an
  //     earlier run is compared too; without a position, the run's own copy is used.
  // Null on runs from before benefits were recorded or where no employer listed any.
  function employerKey(name, i) {
    var n = String(name || "").toLowerCase();
    if (!n.trim() || /not named|unnamed|unknown|confidential/.test(n)) return "#" + i;
    n = n.replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|llc|co|corp|corporation|company|ltd|the)\b/g, " ").replace(/\s+/g, "");
    return n || "#" + i;
  }
  function benefitKeys(list) {
    var given = {};
    (Array.isArray(list) ? list : []).forEach(function (k) { if (BENEFIT_LABEL[k]) given[k] = true; });
    if (given.retirement_match) given.retirement = true;   // a match implies a plan, as in the function
    return BENEFITS.map(function (b) { return b[0]; }).filter(function (k) { return given[k]; });
  }
  function median(xs) { var s = xs.slice().sort(function (a, b) { return a - b; }), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function benefitsModel(check, position) {
    var postings = Array.isArray(check.postings) ? check.postings : [];
    if (!postings.some(function (x) { return Array.isArray(x.benefits); })) return null;
    var employers = {}, saysNone = {}, order = [];
    postings.forEach(function (x, i) {
      var k = employerKey(x.employer, i);
      if (!employers[k]) { employers[k] = {}; order.push(k); }
      benefitKeys(x.benefits).forEach(function (b) { employers[k][b] = true; });
      if (x.no_benefits === true) saysNone[k] = true;   // the posting says no benefits come with the job
    });
    var lists = order.map(function (k) { return Object.keys(employers[k]); });
    var withAny = lists.filter(function (l) { return l.length; });
    // An employer says none only when none of its postings lists anything.
    var sayNone = order.filter(function (k, i) { return saysNone[k] && !lists[i].length; }).length;
    if (!withAny.length && !sayNone) return null;
    var cats = !withAny.length ? [] : BENEFITS.map(function (b) {
      var count = withAny.filter(function (l) { return l.indexOf(b[0]) >= 0; }).length;
      return { key: b[0], count: count, share: Math.round(100 * count / withAny.length) };
    }).filter(function (c) { return c.count > 0; }).sort(function (x, y) { return y.count - x.count; });
    var common = cats.filter(function (c) { return c.count >= 2 && c.count * 2 >= withAny.length; }).map(function (c) { return c.key; });
    var ticked = position && Array.isArray(position.benefits) ? position.benefits : (check.benefits && check.benefits.rexius) || [];
    var rex = ticked.length ? benefitKeys(ticked) : null;
    var gaps = rex ? common.filter(function (k) { return rex.indexOf(k) < 0; }) : [];
    var also = rex ? rex.filter(function (k) { return common.indexOf(k) < 0; }) : [];
    var rows = cats.map(function (c) { return { label: benefitLabel(c.key), count: c.count, share: c.share, common: common.indexOf(c.key) >= 0, rexius: rex ? rex.indexOf(c.key) >= 0 : null }; });
    var basis = withAny.length + " of " + plural(order.length, "employer", "employers") + " listed benefits" + (postings.length !== order.length ? ", from " + plural(postings.length, "posting", "postings") : "");
    var line;
    if (!rex) line = "Rexius' benefits for this position are not filled in, so nothing is compared.";
    else if (!withAny.length) line = "No employer found listed a benefit, so nothing is compared.";
    else if (gaps.length) line = "Commonly listed and not among Rexius' benefits for this position: " + benefitList(gaps) + ".";
    else if (common.length) line = "Rexius offers every benefit that at least half of these employers list.";
    else line = "No benefit was listed by at least half of these employers.";
    // How much others put in their postings, beside how much Rexius lists: counts, not a score.
    // An employer that says it offers none is told apart from one whose postings show none.
    var sizes = withAny.map(function (l) { return l.length; }), showNone = order.length - withAny.length - sayNone;
    var lo = sizes.length ? Math.min.apply(null, sizes) : 0, hi = sizes.length ? Math.max.apply(null, sizes) : 0;
    var range = (lo === hi ? String(lo) : lo + " to " + hi) + (withAny.length > 2 ? " (median " + (Math.round(median(sizes) * 10) / 10) + ")" : "");
    var notListing = [];
    if (sayNone) notListing.push(sayNone + (sayNone === 1 ? " says it offers" : " say they offer") + " no benefits");
    if (showNone) notListing.push(showNone + (showNone === 1 ? " shows" : " show") + (sayNone ? " none" : " no benefits"));
    var listing = !withAny.length ? "" : withAny.length === 1 ? "the one that does lists " + lo : "the " + withAny.length + " that do list " + range;
    var spread = order.length === 1 ? (withAny.length ? "The one employer found lists " + plural(lo, "benefit", "benefits") + "." : "The one employer found says it offers no benefits.")
      : notListing.length ? "Of " + plural(order.length, "employer", "employers") + " found, " + notListing.join(" and ") + (listing ? "; " + listing : "") + "."
      : "Every employer found lists benefits, " + range + " each.";
    if (rex) spread += " Rexius lists " + rex.length + " for this position.";
    return { rows: rows, basis: basis, line: line, spread: spread, gaps: gaps, common: common, rexius: rex, also: also, sayNone: sayNone,
      caveat: "Each employer counts once, with the benefits listed on any of its postings. An employer whose postings show no benefits is not counted as offering none; only one whose posting says so is." + (rex ? " Compared with the benefits ticked for this position now." : "") };
  }

  // Verdict wording shared by both reports. `what` names the market side of the comparison.
  function verdict(below, what) {
    if (below === true) return { chip: "Below market", tone: "warn", text: "The top of Rexius' range is below the median low end " + what + "." };
    if (below === false) return { chip: "At or above market", tone: "good", text: "The top of Rexius' range is at or above the median low end " + what + "." };
    return { chip: "Nothing to compare", tone: "neutral", text: "Rexius has no advertised range to compare, or no pay figures were found." };
  }

  // ---------- Pay against alike jobs (runs since 2026-12-03, comparison.basis set) ----------
  function whoN(n, basis) { return basis === "alike" ? plural(n, "employer with an alike job", "employers with alike jobs") : plural(n, "employer found", "employers found"); }
  // "4 of 5 top out above Rexius' $23/hr, and 3 of 5 start above Rexius' $20/hr" (counts, no score).
  // single (one employer): "does not top out above Rexius' $82,000/yr", for "The one employer ...".
  function sitsText(topsAbove, topsOf, startsAbove, startsOf, topPhrase, startPhrase, single) {
    var out = [];
    if (single) {
      if (topsAbove != null) out.push((topsAbove ? "tops out above " : "does not top out above ") + topPhrase);
      if (startsAbove != null && startPhrase) out.push((startsAbove ? "starts above " : "does not start above ") + startPhrase);
      return out.join(" and ");
    }
    if (topsAbove != null) out.push(topsAbove + " of " + topsOf + (topsAbove === 1 ? " tops" : " top") + " out above " + topPhrase);
    if (startsAbove != null && startPhrase) out.push(startsAbove + " of " + startsOf + (startsAbove === 1 ? " starts" : " start") + " above " + startPhrase);
    return out.join(", and ");
  }
  // The function compares Rexius' advertised range with the employers whose jobs Claude marked
  // "same" or "similar" (one figure each), and says where Rexius sits in counts. Older runs have
  // no basis and keep the wording above.
  function payModel(check) {
    var cmp = check.comparison;
    // Runs since 2026-12-03 always carry per_mile (null or an object); basis is null when only
    // per-mile pay was found.
    if (!cmp || (!cmp.basis && !("per_mile" in cmp))) return null;
    var unit = cmp.unit || "hour";
    var rexTop = cmp.position_max != null ? cmp.position_max : cmp.position_min;
    var lines = [];
    var others = cmp.market_low_median != null || cmp.market_high_median != null ? rangeText(cmp.market_low_median, cmp.market_high_median, unit) : null;
    if (cmp.basis === "all") lines.push("None of the alike jobs found shows pay, so the figures below are from every employer found and nothing is flagged.");
    var one = cmp.employers === 1;
    var sits = sitsText(cmp.tops_above, cmp.tops_counted, cmp.starts_above, cmp.starts_counted, "Rexius' " + money(rexTop) + unitSuffix(unit), cmp.position_min != null ? "Rexius' " + money(cmp.position_min) + unitSuffix(unit) : null, one);
    if (sits) lines.push(one ? "The one " + (cmp.basis === "alike" ? "employer with an alike job" : "employer found") + " that shows pay " + sits + "."
      : "Of the " + whoN(cmp.employers, cmp.basis) + " that show pay, " + sits + ".");
    var pm = cmp.per_mile, mile = null;
    if (pm) {
      mile = rangeText(pm.low_median, pm.high_median, "mile");
      var ml = "Per mile: " + (pm.rexius_min != null ? "Rexius' posting shows " + rangeText(pm.rexius_min, pm.rexius_max, "mile") : "Rexius' posting shows no per-mile rate") + ". " +
        whoN(pm.employers, pm.basis).replace(/^./, function (c) { return c.toUpperCase(); }) + (pm.employers === 1 ? " shows " : " show ") + mile + (pm.employers > 1 ? " (median start and top)" : "");
      var msits = pm.rexius_min != null ? sitsText(pm.tops_above, pm.tops_counted, pm.starts_above, pm.starts_counted, "Rexius' rate", "it", pm.employers === 1) : "";
      lines.push(ml + (msits ? "; " + (pm.employers === 1 ? "it " : "") + msits : "") + ".");
    }
    // The verdict weighs both sides: pay by the hour, week or year (in the position's unit) and,
    // apart, per mile. When they disagree it says "Mixed" rather than letting one hide the other.
    // tb is worked out from the stored figures, since below_market falls back to per mile when
    // there is no time-based verdict (comparePay in market-compare.mjs).
    var tb = cmp.basis === "alike" && rexTop != null && cmp.tops_counted && cmp.market_high_median != null ? Number(rexTop) < Number(cmp.market_high_median) : null;
    var mb = pm && pm.basis === "alike" && pm.below_market != null ? pm.below_market : null;
    var by = unit === "year" ? "By the year" : "By the hour", MID = "the middle of what employers with alike jobs top out at";
    var v = tb === false && mb === true ? { chip: "Mixed", tone: "warn", text: by + ", Rexius' top is at or above " + MID + "; per mile, it is lower." }
      : tb === true && mb === false ? { chip: "Mixed", tone: "warn", text: by + ", Rexius' top is lower than " + MID + "; per mile, it is at or above." }
      : tb === true ? { chip: "Below market", tone: "warn", text: "Rexius' top is lower than " + MID + (mb === true ? ", " + by.toLowerCase() + " and per mile." : ".") }
      : tb === false ? { chip: "At or above market", tone: "good", text: "Rexius' top is at or above " + MID + (mb === false ? ", " + by.toLowerCase() + " and per mile." : ".") }
      : mb === true ? { chip: "Below market", tone: "warn", text: "Per mile, Rexius' rate is lower than " + MID + "." }
      : mb === false ? { chip: "At or above market", tone: "good", text: "Per mile, Rexius' rate is at or above " + MID + "." }
      : cmp.basis === "all" ? { chip: "Nothing alike", tone: "neutral", text: "No alike job found shows pay, so nothing is flagged." }
      : !cmp.basis ? { chip: "Nothing to compare", tone: "neutral", text: "No posting found shows pay by the hour, week or year." }
      : { chip: "Nothing to compare", tone: "neutral", text: rexTop == null ? "Rexius has no advertised range to compare." : "No top figure was found to compare." };
    return { others: others, othersLabel: cmp.basis === "alike" ? "Alike jobs advertise" : "Others advertise",
      othersSub: others && one ? "From the one " + (cmp.basis === "alike" ? "employer with an alike job" : "employer found") + " that shows pay"
        : (others ? "Median start and top of " : "") + plural(cmp.employers, cmp.basis === "alike" ? "employer with an alike job" : "employer", cmp.basis === "alike" ? "employers with alike jobs" : "employers"),
      mile: mile, lines: lines, verdict: v, basis: cmp.basis };
  }

  // ---------- What job seekers see (posting_view, runs since 2026-12-03) ----------
  // postedOn: where the tracker records Rexius' posting is up, [{label, posted_at}] (optional).
  var VIEW_ROWS = [
    ["shows_pay", "Shows pay"],
    ["shows_range", "Shows a set rate or a range, not only \u201cup to\u201d"],
    ["lists_benefits", "Lists benefits"],
    ["states_schedule", "States the schedule or home time"],
    ["sign_on", "Offers a sign-on bonus"]
  ];
  function viewModel(check, postedOn) {
    var v = check.posting_view;
    if (!v || !v.employers) return null;
    var r = v.rexius, n = v.employers;
    function rex(key) {
      if (!r) return { yes: null, text: "—" };
      if (key === "shows_pay") return r.pay && r.pay.length ? { yes: true, text: payList(r.pay) } : { yes: false, text: "No" };
      if (key === "shows_range") return r.pay_shown === "range" || r.pay_shown === "single" ? { yes: true, text: "Yes" } : r.pay_shown === "up_to" ? { yes: false, text: "No, \u201cup to\u201d only" } : r.pay_shown === "from" ? { yes: false, text: "No, a starting figure only" } : { yes: false, text: "No" };
      if (key === "lists_benefits") return r.benefits && r.benefits.length ? { yes: true, text: plural(r.benefits.length, "benefit", "benefits") } : { yes: false, text: "No" };
      if (key === "states_schedule") return r.schedule ? { yes: true, text: r.schedule } : { yes: false, text: "No" };
      return r.sign_on ? { yes: true, text: "Yes" } : { yes: false, text: "No" };
    }
    var rows = VIEW_ROWS.map(function (d) { var x = rex(d[0]); return { label: d[1], count: v[d[0]], of: n, rexius: x.text, rexYes: x.yes }; });
    var notes = [];
    rows.forEach(function (row) {
      var most = row.count >= 2 && row.count * 2 >= n, few = row.count * 2 < n;
      var what = row.label.charAt(0).toLowerCase() + row.label.slice(1);
      if (row.rexYes === false && most) notes.push("Most of them " + what.replace(/^shows/, "show").replace(/^lists/, "list").replace(/^states/, "state").replace(/^offers/, "offer") + "; Rexius' posting does not.");
      if (row.rexYes === true && few) notes.push("Rexius' posting " + what + "; " + (row.count ? "only " + row.count + " of " + n + (row.count === 1 ? " does." : " do.") : "none of them does."));
    });
    if (!r) notes.push("This run has no Rexius posting to set beside them (no live rexius.com job page was linked to this position, or it could not be read), so only the others are counted.");
    var up = null;
    if (postedOn) {
      up = postedOn.length ? "Rexius' posting is up on " + postedOn.map(function (x) { return x.label + (x.posted_at ? " (since " + fmtDay(x.posted_at) + ")" : ""); }).join(", ") + "." : "No posting of this position is recorded in the tracker.";
      if (!postedOn.some(function (x) { return x.channel === "indeed"; })) up += " No Indeed posting is recorded; most job seekers search Indeed.";
    }
    return { rows: rows, notes: notes, up: up, employers: n, alike: v.alike, rexius: r,
      basis: plural(n, "employer", "employers") + " found" + (v.alike != null ? ", " + v.alike + " with alike jobs" : ""),
      caveat: "Each employer counts once, with what any of its postings shows. Counts only; what a posting shows is not a judgement of the job." };
  }
  function alikeLabel(x) { return !x || !x.alike ? null : x.alike === "same" ? "Same job" : x.alike === "similar" ? "Similar job" : "Different job"; }

  // Everything the local report says, in one structure both renderers walk.
  function model(position, check, preparedBy, opts) {
    var cmp = check.comparison || null;
    var pm = payModel(check), view = viewModel(check, opts && opts.postedOn);
    var ranges = check.pay_ranges || [], postings = check.postings || [], sources = check.sources || [];
    var ran = new Date(check.ran_at);
    // Rexius' range as it was when the run compared it (the comparison keeps a copy), else today's.
    var rMin = cmp && cmp.position_min != null ? cmp.position_min : position.pay_min;
    var rMax = cmp && cmp.position_max != null ? cmp.position_max : position.pay_max;
    var rUnit = cmp && cmp.unit ? cmp.unit : (position.pay_unit || "hour");
    var hasMarket = cmp && cmp.market_low_median != null;
    var v = pm ? pm.verdict : verdict(hasMarket ? check.below_market : null, "others advertise");
    var withPay = pm ? postings.filter(function (x) { return (x.pay || []).length; }).length : ranges.length;
    var figures = [];
    figures.push(["Rexius advertises", rMin != null || rMax != null ? rangeText(rMin, rMax, rUnit) : "no range set"]);
    if (pm && pm.others) figures.push([pm.othersLabel, pm.others + " (" + pm.othersSub.charAt(0).toLowerCase() + pm.othersSub.slice(1) + ")"]);
    else if (!pm && hasMarket) figures.push(["Others advertise", rangeText(cmp.market_low_median, cmp.market_high_median, cmp.unit) + " (medians of " + plural(cmp.ranges_compared, "range", "ranges") + " found)"]);
    figures.push(["Against the market", v.chip + ": " + v.text]);
    if (pm) pm.lines.forEach(function (l) { figures.push(["Where Rexius sits", l]); });
    figures.push(["Postings found", postings.length + (view ? " from " + plural(view.employers, "employer", "employers") + ", " + view.alike + " with alike jobs" : "") + (withPay ? "; " + withPay + " show pay" : "")]);
    var ben = benefitsModel(check, position);
    if (ben) figures.push(["Benefits", ben.basis + ". " + ben.line]);
    return {
      benefits: ben, pay: pm, view: view, withPay: withPay,
      title: position.title + " · " + position.location,
      subtitle: "Run " + fmtDateTime(ran) + " · " + (TRIGGER[check.trigger] || check.trigger),
      rexius: rMin != null || rMax != null ? rangeText(rMin, rMax, rUnit) : "No range set",
      market: pm ? pm.others : hasMarket ? rangeText(cmp.market_low_median, cmp.market_high_median, cmp.unit) : null,
      marketLabel: pm ? pm.othersLabel : "Others advertise",
      marketSub: pm ? (pm.others ? pm.othersSub : "No pay figures found") : hasMarket ? "Medians of " + plural(cmp.ranges_compared, "pay range", "pay ranges") + " found" : "No pay figures found",
      verdict: v,
      figures: figures,
      summary: check.summary || "",
      ranges: ranges, postings: postings, sources: sources,
      caveat: "This is a sample drawn from web search results on " + fmtDateTime(ran) + ", not a complete count of openings. Pay figures are what other employers advertised on the pages found; none is a Rexius wage. Generated by Rexius Recruiter with Claude (" + (check.model || "Claude") + ", " + (check.searches != null ? plural(check.searches, "web search", "web searches") : "web search") + ").",
      byline: (preparedBy ? "Prepared by " + preparedBy + " · " : "") + "Rexius Recruiter · " + today(),
      ran: ran
    };
  }

  // ---------- Plain text ----------
  function text(position, check, preparedBy, opts) {
    var m = model(position, check, preparedBy, opts);
    var out = [m.title, "Market check · " + m.subtitle, ""];
    m.figures.forEach(function (f) { out.push(f[0] + ": " + f[1]); });
    out.push("", m.summary, "");
    if (m.ranges.length) {
      out.push("Pay others advertise");
      m.ranges.forEach(function (r) { out.push("- " + (r.employer || "Unknown") + (r.title ? ", " + clean(r.title) : "") + ": " + rangeText(r.min, r.max, r.unit) + (alikeLabel(r) ? " [" + alikeLabel(r).toLowerCase() + "]" : "") + (r.url ? " (" + r.url + ")" + linkTag(r) : "")); });
      out.push("");
    }
    if (m.view) {
      out.push("What job seekers see (" + m.view.basis + ")");
      m.view.rows.forEach(function (r) { out.push("- " + r.label + ": " + r.count + " of " + r.of + "; Rexius: " + r.rexius); });
      m.view.notes.forEach(function (l) { out.push(l); });
      if (m.view.up) out.push(m.view.up);
      out.push(m.view.caveat, "");
    }
    if (m.benefits) {
      out.push("Benefits others list (" + m.benefits.basis + ")");
      m.benefits.rows.forEach(function (r) { out.push("- " + r.label + ": " + r.count + " (" + r.share + "%)" + (r.rexius === true ? ", Rexius offers" : r.rexius === false ? ", not among Rexius' benefits" : "")); });
      if (m.benefits.rexius && m.benefits.also.length) out.push("Rexius also offers: " + benefitList(m.benefits.also) + ".");
      out.push(m.benefits.line, m.benefits.spread, m.benefits.caveat, "");
    }
    if (m.postings.length) {
      out.push("Who else is hiring");
      m.postings.forEach(function (p) {
        var bits = [p.pay_text, p.location, p.posted ? "posted " + fmtDay(p.posted) : null, p.schedule, p.requirements].filter(Boolean);
        var al = alikeLabel(p);
        out.push("- " + (p.employer || "Unknown") + (p.title ? ", " + clean(p.title) : "") + (bits.length ? " (" + bits.join(", ") + ")" : "") + (al ? " [" + al.toLowerCase() + (p.differences ? ": " + p.differences : "") + "]" : "") + (p.url ? " " + p.url + linkTag(p) : ""));
      });
      out.push("");
    }
    if (m.sources.length) { out.push("Sources"); m.sources.forEach(function (s) { out.push("- " + (clean(s.title) ? clean(s.title) + " " : "") + s.url); }); out.push(""); }
    out.push(m.caveat, m.byline);
    return out.join("\n");
  }

  // ---------- PDF ----------
  function linkCell(textValue, url, style) { return { text: textValue, link: url || null, style: style }; }
  // x.link (set by the function): "posting" opens that one job; "list" is a page listing several
  // jobs and "unverified" was not among the search results. Those two are marked, never passed
  // off as the posting. Runs from before 2026-11-26 have no x.link and are left as they were.
  function linkTag(x) { return !x || !x.url ? "" : x.link === "list" ? " [list page, not the single posting]" : x.link === "unverified" ? " [link not confirmed by the search]" : ""; }
  function marked(x) { return !!(x && x.url && (x.link === "list" || x.link === "unverified")); }
  function postCell(x, url) { var y = { url: url === undefined ? (x && x.url) : url, link: x && x.link }; return linkCell(((x && x.employer) || "Unknown") + (marked(y) ? " *" : ""), y.url, "semibold"); }
  var LINKS_LINE = "Employer names in the tables above link to the posting.";
  var MARKED_LINE = " A name marked * links to a page that lists several jobs, or to an address the search could not confirm, not to the single posting.";

  async function build(position, check, preparedBy, opts) {
    var kit = K();
    var m = model(position, check, preparedBy, opts);
    var doc = await kit.create({ kind: "Market check", title: m.title, subtitle: m.subtitle, date: today(), byline: m.byline, docTitle: m.title + " - market check" });
    var w = doc.w;
    w.tiles([
      { label: "Rexius advertises", value: m.rexius },
      { label: m.marketLabel, value: m.market || "—", sub: m.marketSub },
      { label: "Against the market", chip: m.verdict.chip, tone: m.verdict.tone, sub: m.verdict.text },
      { label: "Postings found", value: String(m.postings.length), sub: (m.view ? m.view.alike + " with alike jobs · " : "") + (m.withPay ? plural(m.withPay, "shows pay", "show pay") : "none shows pay") }
    ]);
    if (m.pay && m.pay.lines.length) m.pay.lines.forEach(function (l) { w.paragraph(l, { size: 10, leading: 1.4, after: 4 }); });
    w.heading("What the search found");
    w.paragraph(m.summary || "The run returned no summary.", { size: 10.5, leading: 1.45 });
    if (m.ranges.length) {
      var hasAlike = m.ranges.some(function (r) { return r.alike; });
      w.heading("Pay others advertise", 50);
      if (hasAlike) w.table([{ label: "Employer", width: 25 }, { label: "Title as posted", width: 37 }, { label: "Job", width: 13 }, { label: "Pay", width: 25, align: "right" }],
        m.ranges.map(function (r) { return [postCell(r), clean(r.title), alikeLabel(r) ? alikeLabel(r).replace(" job", "") : "—", rangeText(r.min, r.max, r.unit)]; }));
      else w.table([{ label: "Employer", width: 28 }, { label: "Title as posted", width: 48 }, { label: "Pay", width: 24, align: "right" }],
        m.ranges.map(function (r) { return [postCell(r), clean(r.title), rangeText(r.min, r.max, r.unit)]; }));
    }
    if (m.view) {
      w.heading("What job seekers see", 110);
      w.paragraph(m.view.basis.charAt(0).toUpperCase() + m.view.basis.slice(1) + ".", { size: 10, leading: 1.4, after: 6 });
      w.table([{ label: "In the posting", width: 46 }, { label: "Others", width: 18, align: "right" }, { label: "Rexius", width: 36 }],
        m.view.rows.map(function (r) { return [r.label, r.count + " of " + r.of, r.rexius]; }), { size: 9.5 });
      m.view.notes.forEach(function (l) { w.paragraph(l, { size: 10, leading: 1.4, after: 4 }); });
      if (m.view.up) w.paragraph(m.view.up, { size: 10, leading: 1.4, after: 4 });
      w.paragraph(m.view.caveat, { size: 8.5, color: kit.C.mute, after: 6 });
    }
    if (m.benefits) {
      w.heading("Benefits others list", 50);
      w.paragraph(m.benefits.basis + ". " + m.benefits.line + " " + m.benefits.spread, { size: 10, leading: 1.4, after: 6 });
      if (m.benefits.rows.length) w.table([{ label: "Benefit", width: 44 }, { label: "Employers listing it", width: 28, align: "right" }, { label: "Rexius", width: 28, align: "right" }],
        m.benefits.rows.map(function (r) { return [{ text: r.label, style: r.common ? "semibold" : null }, r.count + " (" + r.share + "%)", r.rexius === true ? "Offers" : r.rexius === false ? "Not listed" : "—"]; }), { size: 9.5 });
      if (m.benefits.rexius && m.benefits.also.length) w.paragraph("Rexius also offers: " + benefitList(m.benefits.also) + ".", { size: 9.5, after: 4 });
      w.paragraph(m.benefits.caveat + (m.benefits.rows.length ? " Benefits in bold are listed by at least half of them." : ""), { size: 8.5, color: kit.C.mute, after: 6 });
    }
    if (m.postings.length) {
      w.heading("Who else is hiring", 50);
      if (m.postings.some(function (p) { return p.alike; })) w.table([{ label: "Employer", width: 22 }, { label: "Title as posted", width: 28 }, { label: "Job", width: 26 }, { label: "Pay shown", width: 24 }],
        m.postings.map(function (p) { return [postCell(p), clean(p.title), (alikeLabel(p) || "—").replace(" job", "") + (p.differences ? ": " + p.differences : "") + (p.schedule ? " · " + p.schedule : ""), p.pay_text || "—"]; }), { size: 9 });
      else w.table([{ label: "Employer", width: 25 }, { label: "Title as posted", width: 32 }, { label: "Location", width: 16 }, { label: "Pay shown", width: 17 }, { label: "Posted", width: 15, align: "right" }],
        m.postings.map(function (p) { return [postCell(p), clean(p.title), p.location || "", p.pay_text || "—", p.posted ? fmtDay(p.posted) : "—"]; }), { size: 9 });
    }
    if (m.sources.length) {
      w.heading("Sources", 40);
      w.paragraph("Pages the web search returned, in the order found. " + LINKS_LINE + (m.ranges.concat(m.postings).some(marked) ? MARKED_LINE : ""), { size: 8.5, color: kit.C.mute, after: 8 });
      w.sources(m.sources);
    }
    w.note(m.caveat);
    w.footers();
    return doc.pdf;
  }

  function fileName(position, check) {
    var kit = K();
    var day = String(check.ran_at || "").slice(0, 10) || "undated";
    return [kit.slug(position.title), kit.slug(position.location), "market-check", day].filter(Boolean).join("-") + ".pdf";
  }
  async function download(position, check, preparedBy, opts) {
    var pdf = await build(position, check, preparedBy, opts);
    pdf.save(fileName(position, check));
  }
  async function copy(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(t); return true; }
    var ta = document.createElement("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
    var ok = false; try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove(); return ok;
  }
  async function copyText(position, check, preparedBy, opts) { return copy(text(position, check, preparedBy, opts)); }

  // ---------- National check (cost-of-living adjusted) ----------
  function nationalModel(position, check, preparedBy) {
    var cmp = check.comparison || null, col = check.cost_of_living || null, bls = check.bls || null;
    var ran = new Date(check.ran_at);
    var rMin = cmp && cmp.position_min != null ? cmp.position_min : position.pay_min;
    var rMax = cmp && cmp.position_max != null ? cmp.position_max : position.pay_max;
    var unit = cmp && cmp.unit ? cmp.unit : (position.pay_unit || "hour");
    var hasAdj = cmp && cmp.adjusted_low_median != null;
    var v = verdict(hasAdj ? check.below_market : null, "of the adjusted postings");
    var figures = [["Rexius advertises", rMin != null || rMax != null ? rangeText(rMin, rMax, unit) : "no range set"]];
    if (hasAdj) {
      figures.push(["Adjusted to " + position.location, rangeText(cmp.adjusted_low_median, cmp.adjusted_high_median, unit) + " (medians of " + plural(cmp.samples_compared, "posting", "postings") + ", scaled by cost of living)"]);
      if (cmp.raw_low_median != null) figures.push(["As advertised elsewhere", rangeText(cmp.raw_low_median, cmp.raw_high_median, unit)]);
    }
    figures.push(["Against the adjusted market", v.chip + ": " + v.text]);
    var method = [];
    if (bls) {
      method.push(["BLS occupation", bls.occupation + (bls.soc_code ? " (SOC " + bls.soc_code + ")" : "") + (bls.year ? ", " + bls.year + " wage data" : "")]);
      var figs = [];
      if (bls.national_median != null) figs.push("national median " + money(bls.national_median) + unitSuffix(bls.unit));
      if (bls.p25 != null || bls.p75 != null) figs.push("25th–75th percentile " + rangeText(bls.p25, bls.p75, bls.unit));
      if (bls.area_median != null) figs.push((bls.area_name || "area") + " median " + money(bls.area_median) + unitSuffix(bls.unit));
      if (cmp && cmp.bls_national_median_adjusted != null) figs.push("national median adjusted to " + position.location + " " + money(cmp.bls_national_median_adjusted) + unitSuffix(unit));
      if (figs.length) method.push(["BLS figures", figs.join("; ")]);
    }
    if (col) {
      method.push(["Cost-of-living index", col.source_name + (col.year ? ", " + col.year : "") + ". " + (col.rexius_metro || position.location) + " is " + (col.rexius_index == null ? "—" : col.rexius_index) + " against 100 for the US average; each posting's pay is multiplied by that index over its own metro's."]);
      if (col.notes) method.push(["Notes", col.notes]);
    }
    return {
      title: position.title + " · " + position.location,
      subtitle: "Run " + fmtDateTime(ran) + (check.pass < 2 ? " · first pass only" : ""),
      rexius: rMin != null || rMax != null ? rangeText(rMin, rMax, unit) : "No range set",
      adjusted: hasAdj ? rangeText(cmp.adjusted_low_median, cmp.adjusted_high_median, unit) : null,
      adjustedSub: hasAdj ? "Medians of " + plural(cmp.samples_compared, "posting", "postings") + ", scaled by cost of living" : "No comparable postings could be adjusted",
      raw: hasAdj && cmp.raw_low_median != null ? rangeText(cmp.raw_low_median, cmp.raw_high_median, unit) : null,
      verdict: v,
      figures: figures, method: method, summary: check.summary || "",
      rows: check.adjusted || [], samples: check.pay_samples || [], sources: check.sources || [], bls: bls, col: col,
      caveat: "A sample drawn from web search results on " + fmtDateTime(ran) + ", not a complete count. Pay figures are what other employers advertised or what the Bureau of Labor Statistics publishes; none is a Rexius wage. The cost-of-living adjustment multiplies each figure by the Rexius metro's index over the posting metro's index" + (col ? " (" + col.source_name + ")" : "") + " and is approximate. Generated by Rexius Recruiter with Claude (" + (check.model || "Claude") + ", " + (check.searches != null ? plural(check.searches, "web search", "web searches") : "web search") + ").",
      byline: (preparedBy ? "Prepared by " + preparedBy + " · " : "") + "Rexius Recruiter · " + today()
    };
  }
  function sampleFor(m, r) { return m.samples.filter(function (x) { return x.employer === r.employer && x.metro === r.metro; })[0] || null; }
  function urlFor(m, r) { var s = sampleFor(m, r); return s && s.url ? s.url : null; }
  function nationalText(position, check, preparedBy) {
    var m = nationalModel(position, check, preparedBy);
    var out = [m.title, "National market check · " + m.subtitle, ""];
    m.figures.forEach(function (f) { out.push(f[0] + ": " + f[1]); });
    m.method.forEach(function (f) { out.push(f[0] + ": " + f[1]); });
    out.push("", m.summary, "");
    if (m.rows.length) {
      out.push("Postings across the country, scaled to " + position.location);
      m.rows.forEach(function (r) { out.push("- " + (r.employer || "Unknown") + (r.title ? ", " + clean(r.title) : "") + " (" + r.metro + (r.index != null ? ", index " + r.index : "") + "): " + rangeText(r.min, r.max, r.unit) + " as posted" + (r.adjusted_min != null ? ", " + rangeText(r.adjusted_min, r.adjusted_max, r.unit) + " adjusted" : "") + (urlFor(m, r) ? " " + urlFor(m, r) + linkTag(sampleFor(m, r)) : "")); });
      out.push("");
    } else if (m.samples.length) {
      out.push("Postings across the country");
      m.samples.forEach(function (s) { out.push("- " + (s.employer || "Unknown") + (s.title ? ", " + clean(s.title) : "") + " (" + s.metro + "): " + rangeText(s.min, s.max, s.unit) + (s.url ? " " + s.url + linkTag(s) : "")); });
      out.push("");
    }
    if (m.sources.length) { out.push("Sources"); m.sources.forEach(function (s) { out.push("- " + (clean(s.title) ? clean(s.title) + " " : "") + s.url); }); out.push(""); }
    out.push(m.caveat, m.byline);
    return out.join("\n");
  }
  async function buildNational(position, check, preparedBy) {
    var kit = K();
    var m = nationalModel(position, check, preparedBy);
    var doc = await kit.create({ kind: "National market check", title: m.title, subtitle: m.subtitle, date: today(), byline: m.byline, docTitle: m.title + " - national market check" });
    var w = doc.w;
    var tiles = [{ label: "Rexius advertises", value: m.rexius }, { label: "Adjusted to " + position.location, value: m.adjusted || "—", sub: m.adjustedSub }];
    if (m.raw) tiles.push({ label: "As advertised elsewhere", value: m.raw, sub: "Before the cost-of-living adjustment" });
    tiles.push({ label: "Against the adjusted market", chip: m.verdict.chip, tone: m.verdict.tone, sub: m.verdict.text });
    w.tiles(tiles);
    w.heading("What the search found");
    w.paragraph(m.summary || "The run returned no summary.", { size: 10.5, leading: 1.45 });
    if (m.rows.length) {
      w.heading("Postings across the country, scaled to " + position.location, 50);
      w.table([{ label: "Employer", width: 28 }, { label: "Metro", width: 22 }, { label: "Index", width: 9, align: "right" }, { label: "As posted", width: 20, align: "right" }, { label: "Adjusted", width: 21, align: "right" }],
        m.rows.map(function (r) { return [postCell({ employer: r.employer, link: (sampleFor(m, r) || {}).link }, urlFor(m, r)), r.metro || "", r.index == null ? "—" : String(r.index), rangeText(r.min, r.max, r.unit), r.adjusted_min == null ? "—" : { text: rangeText(r.adjusted_min, r.adjusted_max, r.unit), style: "semibold" }]; }));
    } else if (m.samples.length) {
      w.heading("Postings across the country", 50);
      w.table([{ label: "Employer", width: 30 }, { label: "Title as posted", width: 34 }, { label: "Metro", width: 20 }, { label: "Pay", width: 16, align: "right" }],
        m.samples.map(function (s) { return [postCell(s), clean(s.title), s.metro || "", rangeText(s.min, s.max, s.unit)]; }));
    }
    if (m.method.length) {
      w.heading("Method", 40);
      m.method.forEach(function (f) { w.kv(f[0], f[1]); });
    }
    if (m.sources.length) {
      w.heading("Sources", 40);
      w.paragraph("Pages the web search returned, in the order found. Employer names in the table above link to the posting." + (m.samples.some(marked) ? MARKED_LINE : ""), { size: 8.5, color: kit.C.mute, after: 8 });
      w.sources(m.sources);
    }
    w.note(m.caveat);
    w.footers();
    return doc.pdf;
  }
  function nationalFileName(position, check) { return fileName(position, check).replace("-market-check-", "-national-check-"); }
  async function downloadNational(position, check, preparedBy) { var pdf = await buildNational(position, check, preparedBy); pdf.save(nationalFileName(position, check)); }
  async function copyNationalText(position, check, preparedBy) { return copy(nationalText(position, check, preparedBy)); }

  window.RR = window.RR || {};
  window.RR.marketReport = { BENEFITS: BENEFITS, benefitLabel: benefitLabel, benefitsModel: benefitsModel, payModel: payModel, viewModel: viewModel, alikeLabel: alikeLabel, rangeText: rangeText, build: build, download: download, copyText: copyText, text: text, fileName: fileName,
    buildNational: buildNational, downloadNational: downloadNational, copyNationalText: copyNationalText, nationalText: nationalText, nationalFileName: nationalFileName };
})();
