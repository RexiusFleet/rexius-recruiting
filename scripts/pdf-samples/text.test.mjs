// Tests for safeText in web/pdf-kit.js: how text is made ready for the PDF font, which has no
// glyph for a tab, for most bullets or for emoji and prints "?" for whatever it cannot draw.
// Every example is invented. Run: npm run pdf:test
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web");
globalThis.window = globalThis;                 // pdf-kit.js is a browser script
await import(path.join(web, "pdf-kit.js"));
const { safeText } = globalThis.RR.pdfKit;

test("two tabs between two columns become a line break, not ??", () => {
  const pasted = "R. Delgado:\nPhone: 541-555-0177\t\tEmail: r.delgado@example.com\nPantry coordinator, and league volunteer";
  assert.equal(safeText(pasted), "R. Delgado:\nPhone: 541-555-0177\nEmail: r.delgado@example.com\nPantry coordinator, and league volunteer");
  assert.equal(safeText("Phone: 541-555-0177 \t \t Email: r@example.com"), "Phone: 541-555-0177\nEmail: r@example.com", "spaces around the tabs go with them");
  assert.equal(safeText("one\t\t\ttwo\t\tthree"), "one\ntwo\nthree");
});

test("one tab becomes one space: after a bullet, between words", () => {
  assert.equal(safeText("\u2022\tMowed and edged\n\u2022\tIrrigation repair"), "\u2022 Mowed and edged\n\u2022 Irrigation repair");
  assert.equal(safeText("-\tForklift"), "- Forklift");
  assert.equal(safeText("Crew lead\tEugene"), "Crew lead Eugene");
  assert.equal(safeText("Crew lead \tEugene"), "Crew lead Eugene", "a space beside the tab does not double up");
});

test("tabs at either end of a line go", () => {
  assert.equal(safeText("\t\tIndented line\t\n\tNext line"), "Indented line\nNext line");
  assert.equal(safeText("\t"), "");
});

test("bullets the font lacks become the one it has", () => {
  assert.equal(safeText("\u25CF Mowing\n\u25CB Edging\n\u25AA Pruning\n\uF0B7\tPasted from Word"), "\u2022 Mowing\n\u2022 Edging\n\u2022 Pruning\n\u2022 Pasted from Word");
});

test("every kind of line end is a line break", () => {
  assert.equal(safeText("a\r\nb\rc\u2028d\u2029e\u000Bf\u000Cg\u0085h"), "a\nb\nc\nd\ne\nf\ng\nh");
});

test("characters that take no room go; odd spaces, hyphens and primes become plain ones", () => {
  assert.equal(safeText("Bark\u200B\u200B\u200B blower\uFEFF"), "Bark blower");
  assert.equal(safeText("soft\u00ADhyphen"), "softhyphen");
  assert.equal(safeText("thin\u2009space, narrow\u202Fspace"), "thin space, narrow space");
  assert.equal(safeText("part\u2011time, 5\u2032 10\u2033, \u22125"), "part-time, 5' 10\", -5");
});

test("what the font can draw is left alone", () => {
  const fine = "Mar\u00EDa Jos\u00E9 Fern\u00E1ndez \u2013 \u201Cjardiner\u00EDa\u201D \u2022 3 a\u00F1os\u2026 \u00BFS\u00ED? \u00A1Claro! 100% & more";
  assert.equal(safeText(fine), fine);
  assert.equal(safeText("line one\nline two\n\nline four"), "line one\nline two\n\nline four");
  assert.equal(safeText(null), "");
  assert.equal(safeText(42), "42");
});

test("what it cannot draw is one ? for each character, emoji included", () => {
  assert.equal(safeText("Thanks \u{1F600}"), "Thanks ?");
  assert.equal(safeText("\u4F60\u597D"), "??");
  assert.equal(safeText("check \u2713"), "check ?");
});

test("cleaning twice changes nothing more", () => {
  for (const s of ["R. Delgado:\nPhone: 541-555-0177\t\tEmail: r@example.com", "\u25CF\tOne\n\u25CF\tTwo", "a\u2028b\t\t\tc \u{1F600}"]) {
    assert.equal(safeText(safeText(s)), safeText(s));
  }
});
