// Rexius Recruiter: the market check's arithmetic (recruiting-market-check), kept apart from
// the Deno function so it can be unit tested with Node (npm run market:test).
//
// Claude reads the postings and says what each one shows; everything counted or compared here
// is done in code, never by the model:
//   * pay figures in the unit the posting used: hour, week, year or mile ("up to" figures have
//     no start, "from" figures no top);
//   * each employer counts once, with the lowest start and the highest top of its postings;
//   * pay is compared with the postings for alike jobs (Claude marks each "same", "similar" or
//     "different" from Rexius' job as its own posting describes it); only when none of them
//     shows pay are all postings used, and then nothing is flagged;
//   * where Rexius sits is said in counts ("4 of 5 top out above Rexius"), never as a score.
// The tracker words the result (web/market-report.js); employerKey there is kept in step.

export const PAY_UNITS = ["hour", "week", "year", "mile"];
const HOURS_PER_WEEK = 40;
const WEEKS_PER_YEAR = 52;
const HOURS_PER_YEAR = HOURS_PER_WEEK * WEEKS_PER_YEAR; // 2080

// A figure outside these bounds is in the wrong unit or misread; it is dropped, not converted.
const BOUNDS = { hour: [5, 300], week: [100, 10000], year: [5000, 1000000], mile: [0.1, 5] };

function num(v) {
  if (typeof v === "number" && isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) { const n = Number(v.replace(/[$,\s]/g, "")); return isFinite(n) ? n : null; }
  return null;
}
function round2(n) { return Math.round(n * 100) / 100; }

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The pay figures of one posting, cleaned: [{min, max, unit}] with a known unit, numbers within
 * the bounds for that unit, min <= max, at least one of them set, no repeats. At most 4.
 */
export function cleanPay(list) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r !== "object") continue;
    const unit = PAY_UNITS.includes(r.unit) ? r.unit : null;
    if (!unit) continue;
    const [lo, hi] = BOUNDS[unit];
    const ok = (v) => (v != null && v >= lo && v <= hi ? v : null);
    let min = ok(num(r.min)), max = ok(num(r.max));
    if (min == null && max == null) continue;
    if (min != null && max != null && min > max) [min, max] = [max, min];
    const key = `${min}|${max}|${unit}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ min, max, unit });
    if (out.length >= 4) break;
  }
  return out;
}

/** How a posting shows pay: "range", "single", "up_to", "from" or "none" (from its figures). */
export function payShown(pay) {
  if (!pay || !pay.length) return "none";
  if (pay.some((p) => p.min != null && p.max != null && p.min !== p.max)) return "range";
  if (pay.some((p) => p.min != null && p.max != null)) return "single";
  if (pay.some((p) => p.max != null)) return "up_to";
  return "from";
}

/** A figure in a time unit (hour, week, year) converted to another time unit. */
export function convert(v, from, to) {
  if (v == null || from === to) return v;
  const hoursIn = { hour: 1, week: HOURS_PER_WEEK, year: HOURS_PER_YEAR };
  if (!hoursIn[from] || !hoursIn[to]) return null;
  return (v / hoursIn[from]) * hoursIn[to];
}

/**
 * One key per employer: names compared without case, punctuation or Inc/LLC/Co, so "System
 * Transport, Inc." and "SYSTEM TRANSPORT" are one employer. A posting with no employer named
 * counts on its own. Kept in step with employerKey in web/market-report.js.
 */
export function employerKey(name, i) {
  let n = String(name || "").toLowerCase();
  if (!n.trim() || /not named|not shown|unnamed|unknown|confidential/.test(n)) return "#" + i;
  n = n.replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|llc|co|corp|corporation|company|ltd|the)\b/g, " ").replace(/\s+/g, "");
  return n || "#" + i;
}

export function isAlike(p) { return p && (p.alike === "same" || p.alike === "similar"); }

/**
 * Per employer, the lowest start and the highest top among `units`, converted to `target`
 * (time units) or kept per mile. Returns [{key, start, top}] for employers with any figure.
 */
function employerFigures(postings, units, target) {
  const by = new Map();
  postings.forEach((p) => {
    const k = p._key;
    for (const f of p.pay || []) {
      if (!units.includes(f.unit)) continue;
      const lo = target === "mile" ? f.min : convert(f.min, f.unit, target);
      const hi = target === "mile" ? f.max : convert(f.max, f.unit, target);
      const e = by.get(k) || { key: k, start: null, top: null };
      if (lo != null) e.start = e.start == null ? lo : Math.min(e.start, lo);
      if (hi != null) e.top = e.top == null ? hi : Math.max(e.top, hi);
      by.set(k, e);
    }
  });
  return [...by.values()];
}

/**
 * One side of the pay comparison (time-based in `target`, or per mile). `rexMin`/`rexMax` are
 * Rexius' figures in the same unit. Alike postings first; all postings only when no alike one
 * shows pay in these units, and then `below_market` stays null.
 */
function side(keyed, units, target, rexMin, rexMax) {
  const alike = employerFigures(keyed.filter(isAlike), units, target);
  const basis = alike.length ? "alike" : "all";
  const figs = alike.length ? alike : employerFigures(keyed, units, target);
  if (!figs.length) return null;
  const starts = figs.map((e) => e.start).filter((v) => v != null);
  const tops = figs.map((e) => e.top).filter((v) => v != null);
  const rexTop = rexMax ?? rexMin, rexStart = rexMin;
  const lowMed = median(starts), highMed = median(tops);
  return {
    basis, employers: figs.length, starts_counted: starts.length, tops_counted: tops.length,
    low_median: lowMed == null ? null : round2(lowMed), high_median: highMed == null ? null : round2(highMed),
    rexius_min: rexMin ?? null, rexius_max: rexMax ?? null,
    tops_above: rexTop != null && tops.length ? tops.filter((t) => t > rexTop).length : null,
    starts_above: rexStart != null && starts.length ? starts.filter((s) => s > rexStart).length : null,
    // Below market: Rexius' top is lower than the middle of what employers with alike jobs top out at.
    below_market: basis === "alike" && rexTop != null && tops.length ? rexTop < highMed : null,
  };
}

/** True when `v` is written in `text` (commas and spaces ignored; 0.61 also as .61, 82000 as 82k). */
export function appearsIn(text, v) {
  if (v == null || typeof text !== "string") return false;
  const t = text.toLowerCase().replace(/(\d),(\d)/g, "$1$2");
  const forms = new Set([String(v)]);
  if (!Number.isInteger(v)) { forms.add(v.toFixed(2)); forms.add(v.toFixed(2).replace(/^0\./, ".")); forms.add(String(v).replace(/^0\./, ".")); }
  else { forms.add(v.toFixed(2)); if (v >= 1000 && v % 1000 === 0) forms.add(v / 1000 + "k"); if (v >= 1000 && v % 100 === 0) forms.add((v / 1000).toFixed(1) + "k"); }
  for (const f of forms) {
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^0-9.])${esc}($|[^0-9])`).test(t)) return true;
  }
  return false;
}

/**
 * The pay comparison stored on the run (market_checks.comparison). The old fields
 * (unit, position_min/max, market_low/high_median, ranges_compared, below_market) keep their
 * meaning for the time-based side, so earlier readers still work; `basis` marks this version.
 *   position: {pay_min, pay_max, pay_unit}; postings: cleaned, with pay[] and alike;
 *   rexius: Rexius' own posting as read (its pay[] already checked against the posting text).
 */
export function comparePay(position, postings, rexius) {
  const unit = position.pay_unit === "year" ? "year" : "hour";
  const posMin = num(position.pay_min), posMax = num(position.pay_max);
  const keyed = postings.map((p, i) => ({ ...p, _key: employerKey(p.employer, i) }));
  const time = side(keyed, ["hour", "week", "year"], unit, posMin, posMax);
  const milesRex = (rexius && rexius.pay || []).filter((f) => f.unit === "mile");
  const rexMileMin = milesRex.length ? Math.min(...milesRex.map((f) => f.min ?? f.max)) : null;
  const rexMileMax = milesRex.length ? Math.max(...milesRex.map((f) => f.max ?? f.min)) : null;
  const mile = side(keyed, ["mile"], "mile", rexMileMin, rexMileMax);
  if (!time && !mile) return null;
  return {
    unit, position_min: posMin, position_max: posMax,
    basis: time ? time.basis : null,
    employers: time ? time.employers : 0,
    ranges_compared: time ? time.employers : 0,
    market_low_median: time ? time.low_median : null,
    market_high_median: time ? time.high_median : null,
    starts_counted: time ? time.starts_counted : 0,
    tops_counted: time ? time.tops_counted : 0,
    tops_above: time ? time.tops_above : null,
    starts_above: time ? time.starts_above : null,
    // The stored flag: the time-based verdict, or per mile when there is none (only per-mile pay
    // found, or no Rexius range). The tracker words the two together ("Mixed" when they disagree).
    below_market: time && time.below_market != null ? time.below_market : mile ? mile.below_market : null,
    per_mile: mile,
  };
}

/**
 * What a job seeker sees across the postings found, one count per employer, beside Rexius' own
 * posting (market_checks.posting_view). Counts only, no score.
 */
export function postingView(postings, rexius) {
  const by = new Map();
  postings.forEach((p, i) => {
    const k = employerKey(p.employer, i);
    const e = by.get(k) || { pay: false, range: false, benefits: false, schedule: false, sign_on: false, alike: false };
    const shown = payShown(p.pay);
    if (shown !== "none") e.pay = true;
    if (shown === "range" || shown === "single") e.range = true;
    if ((p.benefits || []).length) e.benefits = true;
    if (p.schedule) e.schedule = true;
    if ((p.benefits || []).includes("signing_bonus")) e.sign_on = true;
    if (isAlike(p)) e.alike = true;
    by.set(k, e);
  });
  const all = [...by.values()], count = (f) => all.filter((e) => e[f]).length;
  return {
    employers: all.length,
    alike: count("alike"),
    shows_pay: count("pay"),
    shows_range: count("range"),
    lists_benefits: count("benefits"),
    states_schedule: count("schedule"),
    sign_on: count("sign_on"),
    rexius: rexius ? {
      url: rexius.url ?? null, title: rexius.title ?? null,
      pay: rexius.pay || [], pay_shown: payShown(rexius.pay),
      benefits: rexius.benefits || [], schedule: rexius.schedule ?? null, requirements: rexius.requirements ?? null,
      sign_on: (rexius.benefits || []).includes("signing_bonus"),
    } : null,
  };
}
