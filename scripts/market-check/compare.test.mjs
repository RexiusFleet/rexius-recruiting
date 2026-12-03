// Unit tests for the market check's arithmetic (supabase/functions/_shared/market-compare.mjs).
// Run: npm run market:test. Invented postings shaped like real runs; no network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { appearsIn, cleanPay, comparePay, convert, employerKey, payShown, postingView } from "../../supabase/functions/_shared/market-compare.mjs";

test("cleanPay: known units, bounds, order, no repeats", () => {
  assert.deepEqual(cleanPay([
    { min: 22, max: 18, unit: "hour" },          // swapped
    { min: null, max: 86000, unit: "year" },      // up to
    { min: "1,200", max: null, unit: "week" },    // from, as text
    { min: 0.61, max: 0.61, unit: "mile" },
    { min: 45000, max: 50000, unit: "hour" },     // a yearly figure called hourly: dropped
    { min: 20, max: 25, unit: "day" },            // unknown unit: dropped
    { min: 18, max: 22, unit: "hour" },           // repeat of the first once swapped
  ]), [
    { min: 18, max: 22, unit: "hour" },
    { min: null, max: 86000, unit: "year" },
    { min: 1200, max: null, unit: "week" },
    { min: 0.61, max: 0.61, unit: "mile" },
  ]);
  assert.deepEqual(cleanPay(null), []);
});

test("payShown", () => {
  assert.equal(payShown([]), "none");
  assert.equal(payShown([{ min: 20, max: 25, unit: "hour" }]), "range");
  assert.equal(payShown([{ min: 0.61, max: 0.61, unit: "mile" }]), "single");
  assert.equal(payShown([{ min: null, max: 82000, unit: "year" }]), "up_to");
  assert.equal(payShown([{ min: 1200, max: null, unit: "week" }]), "from");
  assert.equal(payShown([{ min: null, max: 82000, unit: "year" }, { min: 0.61, max: 0.61, unit: "mile" }]), "single");
});

test("convert between time units", () => {
  assert.equal(convert(1500, "week", "year"), 78000);
  assert.equal(convert(20, "hour", "year"), 41600);
  assert.equal(convert(41600, "year", "hour"), 20);
  assert.equal(convert(800, "week", "hour"), 20);
  assert.equal(convert(null, "week", "year"), null);
});

test("employerKey: one employer however it is spelled", () => {
  assert.equal(employerKey("System Transport, Inc.", 0), employerKey("SYSTEM TRANSPORT", 1));
  assert.equal(employerKey("Leavitt's Freight Service", 0), employerKey("Leavitts Freight Service", 1));
  assert.notEqual(employerKey("Not shown (Craigslist ad)", 0), employerKey("Not named", 1));
});

const crew = (employer, min, max, alike = "same", unit = "hour") => ({ employer, alike, pay: cleanPay([{ min, max, unit }]) });

test("comparePay: alike jobs only, one figure per employer, where Rexius sits", () => {
  const postings = [
    crew("Edge Landscaping", 23, 27),
    crew("Landscape Elements LLC", 23, 26),
    crew("Landscape Elements", 24, 30),              // same employer: start 23, top 30
    crew("First Class Landscaping", 20, 25),
    crew("Newport Ave Landscaping", 22, 24),
    crew("Bend Park and Recreation District", 21.13, 25.14, "similar"),
    crew("Tree Service Co", 30, 40, "different"),    // different job: left out
  ];
  const c = comparePay({ pay_min: 20, pay_max: 23, pay_unit: "hour" }, postings, null);
  assert.equal(c.basis, "alike");
  assert.equal(c.employers, 5);
  assert.equal(c.ranges_compared, 5);
  assert.equal(c.market_low_median, 22);       // starts 23, 23, 20, 22, 21.13
  assert.equal(c.market_high_median, 25.14);   // tops 27, 30, 25, 24, 25.14
  assert.equal(c.tops_above, 5);               // every top is above $23
  assert.equal(c.starts_above, 4);             // 23, 23, 22, 21.13 start above $20
  assert.equal(c.below_market, true);          // $23 < median top
  assert.equal(c.per_mile, null);
});

test("comparePay: weekly and yearly pay meet in the position's unit; per mile apart", () => {
  const postings = [
    { employer: "System Transport", alike: "similar", pay: cleanPay([{ min: 1400, max: 2410, unit: "week" }, { min: 0.6, max: 0.71, unit: "mile" }]) },
    { employer: "System Transport", alike: "similar", pay: cleanPay([{ min: 52036.23, max: 112372.87, unit: "year" }]) },
    { employer: "Leavitt's Freight Service", alike: "same", pay: cleanPay([{ min: null, max: 86000, unit: "year" }]) },
    { employer: "Knight Transportation", alike: "different", pay: cleanPay([{ min: 0.54, max: 0.54, unit: "mile" }]) },
    { employer: "TP Trucking", alike: "same", pay: cleanPay([{ min: 0.6, max: 0.7, unit: "mile" }]) },
  ];
  const rexius = { pay: cleanPay([{ min: null, max: 82000, unit: "year" }, { min: 0.61, max: 0.61, unit: "mile" }]) };
  const c = comparePay({ pay_min: null, pay_max: 82000, pay_unit: "year" }, postings, rexius);
  assert.equal(c.basis, "alike");
  assert.equal(c.employers, 2);                // System Transport once, Leavitt's
  assert.equal(c.starts_counted, 1);           // Leavitt's shows only "up to"
  assert.equal(c.market_low_median, 52036.23); // lowest start of System Transport's postings
  assert.equal(c.market_high_median, 105660); // tops 125320 (2410 x 52) and 86000
  assert.equal(c.tops_above, 2);
  assert.equal(c.starts_above, null);          // Rexius shows no start
  assert.equal(c.below_market, true);
  assert.equal(c.per_mile.basis, "alike");     // Knight's job is different and left out
  assert.equal(c.per_mile.employers, 2);
  assert.equal(c.per_mile.rexius_min, 0.61);
  assert.equal(c.per_mile.tops_above, 2);      // 0.71 and 0.70 above 0.61
  assert.equal(c.per_mile.starts_above, 0);
});

test("comparePay: no alike job shows pay, so all are used and nothing is flagged", () => {
  const postings = [crew("A", 30, 35, "different"), crew("B", 28, 32, "different"), crew("C", null, null, "same")];
  const c = comparePay({ pay_min: 20, pay_max: 23, pay_unit: "hour" }, postings, null);
  assert.equal(c.basis, "all");
  assert.equal(c.employers, 2);
  assert.equal(c.tops_above, 2);
  assert.equal(c.below_market, null);
});

test("comparePay: nothing to compare", () => {
  assert.equal(comparePay({ pay_min: 20, pay_max: 23, pay_unit: "hour" }, [crew("A", null, null)], null), null);
  const c = comparePay({ pay_min: null, pay_max: null, pay_unit: "hour" }, [crew("A", 20, 25)], null);
  assert.equal(c.tops_above, null);
  assert.equal(c.below_market, null);
});

test("comparePay: per-mile pay alone still gives a verdict", () => {
  const postings = [
    { employer: "System Transport", alike: "similar", pay: cleanPay([{ min: 0.68, max: 0.72, unit: "mile" }]) },
    { employer: "Dunn Transport", alike: "different", pay: cleanPay([{ min: 1400, max: 1900, unit: "week" }]) },
  ];
  const rexius = { pay: cleanPay([{ min: 0.61, max: 0.61, unit: "mile" }]) };
  const c = comparePay({ pay_min: null, pay_max: 82000, pay_unit: "year" }, postings, rexius);
  assert.equal(c.basis, "all");                // the only weekly pay is a different job
  assert.equal(c.per_mile.below_market, true);
  assert.equal(c.below_market, true);          // no time-based verdict, so per mile decides
  const t = comparePay({ pay_min: null, pay_max: 82000, pay_unit: "year" },
    [...postings, { employer: "Trans-System", alike: "similar", pay: cleanPay([{ min: 900, max: 1300, unit: "week" }]) }], rexius);
  assert.equal(t.basis, "alike");
  assert.equal(t.below_market, false);         // by the year Rexius is above; per mile below ("Mixed" in the tracker)
  assert.equal(t.per_mile.below_market, true);
});

test("appearsIn: a figure is only kept when Rexius' posting says it", () => {
  const text = "Pay: Up to $82,000 annually. $1,200+ a week. Rate of Pay $.61 per mile. Wait rate $26.75 per hour.";
  assert.ok(appearsIn(text, 82000));
  assert.ok(appearsIn(text, 1200));
  assert.ok(appearsIn(text, 0.61));
  assert.ok(appearsIn(text, 26.75));
  assert.ok(!appearsIn(text, 0.65));
  assert.ok(!appearsIn(text, 61));
  assert.ok(!appearsIn(text, 8200));
  assert.ok(appearsIn("Up to $82K a year", 82000));
});

test("postingView: one count per employer, beside Rexius' posting", () => {
  const postings = [
    { employer: "System Transport", alike: "similar", pay: cleanPay([{ min: 1400, max: 2410, unit: "week" }]), benefits: [], schedule: "Home weekly" },
    { employer: "System Transport, Inc.", alike: "different", pay: [], benefits: ["health"], schedule: null },
    { employer: "Leavitt's", alike: "same", pay: cleanPay([{ min: null, max: 86000, unit: "year" }]), benefits: ["retirement", "signing_bonus"], schedule: null },
    { employer: "Dunn Transport", alike: "different", pay: [], benefits: [], schedule: "Home weekly" },
  ];
  const rexius = { url: "https://rexius.com/blogs/careers/truck-driver8", title: "Flatbed Truck Driver - Home Most Nights", pay: cleanPay([{ min: null, max: 82000, unit: "year" }]), benefits: ["health", "dental"], schedule: "Home most nights", requirements: "Class A CDL" };
  const v = postingView(postings, rexius);
  assert.deepEqual({ ...v, rexius: undefined }, { employers: 3, alike: 2, shows_pay: 2, shows_range: 1, lists_benefits: 2, states_schedule: 2, sign_on: 1, rexius: undefined });
  assert.equal(v.rexius.pay_shown, "up_to");
  assert.equal(v.rexius.sign_on, false);
  assert.equal(postingView([], null).rexius, null);
});
