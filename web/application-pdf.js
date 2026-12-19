/* Application PDF: renders one applicant's details as a printable hand-off document so HR can
 * send it to a hiring manager without opening the Jotform inbox and downloading Jotform's own
 * PDF (which renders every answer, including the driver licence, signature and initials fields
 * this app never stores).
 *
 * The document is built here, in the browser, from what the tracker already holds: app.js
 * assembles a small document model (sections of label/value rows, employer blocks and
 * question/answer pairs) from the data the signed-in role may read, and this file lays it out
 * with the shared kit in pdf-kit.js (jsPDF, Public Sans, the Rexius wordmark). Nothing is
 * fetched from Jotform and nothing is written to Supabase; the PDF exists only as the download
 * in the user's browser.
 *
 * Model (everything optional except name and sections):
 *   { name, subtitle, byline, sections: [
 *       { title, rows: [[label, value], ...] }            key/value block
 *       { title, hint, rows, jobs: [{ n, employer, fields: [[label, value, empty], ...] }], items, empty }
 *                                                         Work History: a line of context, the
 *                                                         rows above the employers, one numbered
 *                                                         block per employer with every field as a
 *                                                         label/value row (`empty` true greys a
 *                                                         "not given"), then question/answer pairs;
 *                                                         `empty` is the line shown when no
 *                                                         employer was listed
 *       { title, items: [{ q, a }] }                       question/answer list
 *       { title, text }                                    a paragraph
 *     ], note }
 * Empty values are skipped, so callers can pass every field without checking it first. The
 * Position and Location rows of the "Application" section are lifted into the two at-a-glance
 * tiles under the title (Position gets three fifths of the width, Location two); the rest of
 * the section, including source and start date, stays in the Application block below.
 */
(function () {
  "use strict";

  var TILE_ROWS = { "Position": { label: "Position", span: 3 }, "Location": { label: "Location", span: 2 } };

  function has(v) { return v != null && String(v).trim() !== ""; }

  // One employer: its number and name, then every field of its block as a label/value row, so a
  // reference check finds the phone, the dates and the supervisor in the same place each time.
  // An employer's block is never split across pages when it fits on one; a longer block keeps its
  // name with its first rows.
  //
  // For the few minutes after a release a browser can hold one of the page's scripts from before
  // it: a job without `fields` (app.js from before 2026-12-18) is drawn from the six parts it
  // has, and a kit without kvHeight or pageRoom (pdf-kit.js from before then) is measured roughly.
  function fieldsOf(j) {
    if (j.fields) return j.fields;
    return [["Location", j.location], ["Job title", j.title], ["Role and responsibilities", j.responsibilities],
      ["Start date", j.start], ["End date", j.end], ["Reason for leaving", j.reason]].filter(function (f) { return has(f[1]); });
  }
  function rowHeight(w, label, value) { return w.kvHeight ? w.kvHeight(label, value) : (has(value) ? 19 : 0); }
  function pageRoom(w) { return w.pageRoom ? w.pageRoom() : 620; }
  function jobHeight(w, j) {
    var h = 25;                                        // the name line and the space under the block
    fieldsOf(j).forEach(function (f) { h += rowHeight(w, f[0], f[1]); });
    return h;
  }
  function job(w, j, K, first) {
    var fields = fieldsOf(j), h = jobHeight(w, j) + (first ? 0 : 22);
    var broke = w.need(h <= pageRoom(w) ? h : 62 + Math.min(fields.length, 4) * 19);
    if (!first && !broke) { w.space(3); w.rule(K.C.line, 0.5); w.space(16); }
    w.paragraph((j.n ? j.n + ". " : "") + (j.employer || "(employer not named)"), { size: 11, style: "semibold", after: 5 });
    fields.forEach(function (f) { w.kv(f[0], f[1], f[2] ? { valueColor: K.C.faint } : null); });
    w.space(4);
  }

  async function build(model) {
    var K = window.RR && RR.pdfKit;
    if (!K) throw new Error("The PDF module did not load. Reload the page and try again.");
    var doc = await K.create({
      kind: "Employment application",
      title: model.name,
      subtitle: model.subtitle,
      date: new Date().toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }),
      byline: model.byline,
      docTitle: model.name + " - application"
    });
    var w = doc.w;

    // At a glance: the two facts a manager asks first, lifted out of the Application section.
    var tiles = [], lifted = {};
    (model.sections || []).forEach(function (s) {
      if (s.title !== "Application") return;
      (s.rows || []).forEach(function (r) {
        var t = TILE_ROWS[r[0]];
        if (t && has(r[1]) && !lifted[r[0]]) { lifted[r[0]] = true; tiles.push({ label: t.label, value: r[1], span: t.span }); }
      });
    });
    if (tiles.length) w.tiles(tiles);

    (model.sections || []).forEach(function (s) {
      var rows = (s.rows || []).filter(function (r) { return has(r[1]) && !(s.title === "Application" && lifted[r[0]]); });
      var jobs = s.jobs || [];
      var items = (s.items || []).filter(function (i) { return has(i.a); });
      if (!rows.length && !jobs.length && !items.length && !has(s.text) && !has(s.empty)) return;
      // A section of employers starts on the page its first employer is on.
      var keep = 0;
      if (jobs.length) {
        if (has(s.hint)) { w.font("normal", 8.5); keep += w.pdf.splitTextToSize(K.safeText(s.hint), w.width).length * 8.5 * 1.38 + 8; }
        rows.forEach(function (r) { keep += rowHeight(w, r[0], r[1]); });
        keep += (rows.length ? 8 : 0) + jobHeight(w, jobs[0]);
        if (34 + keep > pageRoom(w)) keep = 0;
      }
      w.heading(s.title, keep || undefined);
      if (has(s.hint)) w.paragraph(s.hint, { size: 8.5, color: K.C.mute, after: 8 });
      rows.forEach(function (r) { w.kv(r[0], r[1]); });
      if (rows.length && jobs.length) w.space(8);
      jobs.forEach(function (j, n) { job(w, j, K, n === 0); });
      if (!jobs.length && has(s.empty)) w.paragraph(s.empty, { size: 10, color: K.C.mute, after: 8 });
      if (jobs.length && items.length) { w.space(3); w.rule(K.C.line, 0.5); w.space(16); }
      items.forEach(function (i) {
        // A question keeps its answer's first line on its page, however many lines the question takes.
        w.font("normal", 9); w.need(w.pdf.splitTextToSize(K.safeText(i.q), w.width).length * 9 * 1.38 + 1 + 16);
        w.paragraph(i.q, { size: 9, color: K.C.mute, after: 1 });
        w.paragraph(i.a, { size: 10, after: 7 });
      });
      if (has(s.text)) w.paragraph(s.text, { size: 10 });
    });
    if (model.note) w.note(model.note);
    w.footers();
    return doc.pdf;
  }

  // "<Last>-<First>-application.pdf" from the stored "First [Middle] Last" name (last word, first
  // word; a middle name is left out).
  function fileName(name) {
    var K = window.RR && RR.pdfKit;
    var parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    var last = parts.length > 1 ? parts.pop() : "";
    var first = parts[0] || "";
    var stem = [K.slug(last), K.slug(first)].filter(Boolean).join("-") || "applicant";
    return stem + "-application.pdf";
  }

  async function download(model) {
    var pdf = await build(model);
    pdf.save(fileName(model.name));
  }

  window.RR = window.RR || {};
  window.RR.applicationPdf = { build: build, download: download, fileName: fileName,
    safeText: function (s) { return RR.pdfKit.safeText(s); } };
})();
