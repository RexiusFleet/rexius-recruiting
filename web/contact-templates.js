/* Message templates in the contact log (2026-12-03).
 *
 * The "Log a contact" form in an application's drawer (app.js, contactForm) can start from a
 * template: a Documents entry of kind Template with typed text. Picking one fills in the
 * placeholders below from the application, shows the message to read over and copy, and fills
 * "What happened" with "Sent “<template title>”". Logging the contact stores the document's id in
 * contacts.template_key. Nothing is sent to the applicant: staff copy the message into their own
 * email or text.
 *
 * Placeholders: {name} (full name), {first_name}, {position}, {location}, {my_name} (the signed-in
 * user's name). Anything else in braces is left as written and listed as "still to fill in".
 *
 * Translate to Spanish sends the template's text BEFORE the placeholders are filled, so the
 * applicant's name never reaches Claude (CLAUDE.md section 5); the placeholders are filled in the
 * browser afterwards. If the translation lost or changed a placeholder, the message says so.
 *
 * A template tagged Spanish or English-and-Spanish (documents.language) is labelled so in the
 * list and offers no Translate button; for an applicant from the Spanish form those are listed
 * first.
 */
(function () {
  "use strict";
  var RR = window.RR; if (!RR) return;
  var sb = RR.sb, el = RR.el;

  var KNOWN = ["name", "first_name", "position", "location", "my_name"];
  var PH = /\{([a-z_]+)\}/gi;

  async function loadTemplates() {
    var r = await sb.from("documents").select("id, title, body, language").eq("kind", "template").not("body", "is", null).is("retired_at", null).order("title");
    if (r.error) return { error: r.error, rows: [] };
    return { rows: (r.data || []).filter(function (d) { return d.body && d.body.trim(); }) };
  }
  function placeholders(text) { var out = []; (text.match(PH) || []).forEach(function (m) { m = m.toLowerCase(); if (out.indexOf(m) < 0) out.push(m); }); return out.sort(); }
  function values(a, myName) {
    var full = (a.name && a.name !== "(no name)") ? a.name.trim() : "";
    return {
      name: full,
      first_name: full ? full.split(/\s+/)[0] : "",
      position: a.positionTitle || a.positionText || "",
      location: a.location || "",
      my_name: myName || ""
    };
  }
  // Known placeholders with a value are filled; the rest stay as written.
  function fill(text, vals) {
    return text.replace(PH, function (m, k) { k = k.toLowerCase(); return KNOWN.indexOf(k) >= 0 && vals[k] ? vals[k] : m; });
  }
  function unfilled(text) { return placeholders(text); }

  // attach(form, opts): adds the template picker to the top of the contact form.
  //   opts.app       the application (normalized row from app.js)
  //   opts.myName    the signed-in user's name, for {my_name}
  //   opts.summary   the "What happened" textarea
  //   opts.kind      the Kind select
  // Returns { opened(), reset(), templateKey() } for app.js to call.
  function attach(form, opts) {
    var a = opts.app;
    var box = el("div", "tmpl");
    var lt = el("label", null, "Start from a template (optional)"); var pick = el("select");
    lt.appendChild(pick); box.appendChild(lt);
    var none = el("div", "hint"); none.hidden = true; box.appendChild(none);
    var msgWrap = el("div", "tmpl-msg"); msgWrap.hidden = true;
    var lm = el("label", null, "Message"); var msg = el("textarea"); msg.style.minHeight = "140px"; lm.appendChild(msg); msgWrap.appendChild(lm);
    var left = el("div", "hint warn"); left.hidden = true; msgWrap.appendChild(left);
    var row = el("div", "row");
    var copy = el("button", "btn small", "Copy message"); copy.type = "button"; row.appendChild(copy);
    var tr = el("button", "btn small", "Translate to Spanish"); tr.type = "button"; row.appendChild(tr);
    msgWrap.appendChild(row);
    var status = el("div", "hint"); msgWrap.appendChild(status);
    if (a.language === "es") msgWrap.appendChild(el("div", "hint", "This applicant applied on the Spanish form."));
    box.appendChild(msgWrap);
    form.insertBefore(box, form.firstChild);

    var templates = [], current = null, spanish = null, autoSummary = "";
    var LANG_NOTE = { es: " (Spanish)", both: " (English and Spanish)" };
    function isSpanish(t) { return t && (t.language === "es" || t.language === "both"); }
    var vals = values(a, opts.myName);

    function show() {
      var base = spanish != null ? spanish : (current ? current.body : "");
      msg.value = fill(base, vals); msg.lang = spanish != null ? "es" : "en";
      var todo = unfilled(msg.value);
      left.textContent = todo.length ? "Still to fill in: " + todo.join(", ") + ". Edit the message before you copy it." : "";
      left.hidden = !todo.length;
      tr.textContent = spanish != null ? "Back to English" : "Translate to Spanish";
      tr.hidden = isSpanish(current);
      setSummary();
    }
    function setSummary() {
      var s = opts.summary;
      var next = current ? "Sent “" + current.title + "”" + (spanish != null || (current && current.language === "es") ? " (in Spanish)" : "") : "";
      // Only replace text the form wrote itself, never what someone typed.
      if (!s.value.trim() || s.value === autoSummary) { s.value = next; autoSummary = next; }
    }
    pick.addEventListener("change", function () {
      current = templates.filter(function (t) { return t.id === pick.value; })[0] || null;
      spanish = null; status.textContent = "";
      msgWrap.hidden = !current;
      if (current && opts.kind && opts.kind.value === "call") opts.kind.value = "email";
      show();
    });
    copy.addEventListener("click", async function () {
      try { await navigator.clipboard.writeText(msg.value); status.textContent = "Copied. Paste it into your email or text, then press Log contact."; }
      catch (e) { msg.select(); status.textContent = "The message is selected; copy it with Ctrl+C or ⌘C."; }
    });
    tr.addEventListener("click", async function () {
      if (!current) return;
      if (spanish != null) { spanish = null; status.textContent = ""; show(); return; }
      if (!RR.summary || !RR.summary.translateText) { status.textContent = "The translator did not load. Reload the page and try again."; return; }
      tr.disabled = true; tr.textContent = "Translating…"; status.textContent = "";
      // The template text, not the filled message: no name or other applicant detail goes to Claude.
      var r = await RR.summary.translateText(a.id, "en-es", current.body);
      tr.disabled = false;
      if (r.error) { status.textContent = "Could not translate: " + r.error; show(); return; }
      spanish = r.translation;
      var before = placeholders(current.body).join(" "), after = placeholders(spanish).join(" ");
      show();
      status.textContent = "Translated by Claude" + (r.cost ? " (" + r.cost + ")" : "") + ". Read it over before you send it." +
        (before !== after ? " The translation changed a placeholder in braces, so check the names and details in it." : "");
    });

    return {
      opened: async function () {
        var r = await loadTemplates();
        templates = r.rows;
        // Spanish-form applicants see the Spanish and bilingual templates first.
        if (a.language === "es") templates = templates.filter(isSpanish).concat(templates.filter(function (t) { return !isSpanish(t); }));
        pick.innerHTML = "";
        var o0 = el("option", null, templates.length ? "— None —" : "No templates yet"); o0.value = ""; pick.appendChild(o0);
        templates.forEach(function (t) { var o = el("option", null, t.title + (LANG_NOTE[t.language] || "")); o.value = t.id; pick.appendChild(o); });
        pick.disabled = !templates.length;
        none.textContent = r.error ? "Could not load templates: " + RR.errText(r.error) : (templates.length ? "" : "Add one on the Documents page: kind Template, with typed text. Placeholders: {first_name}, {name}, {position}, {location}, {my_name}.");
        none.hidden = !none.textContent;
        this.reset();
      },
      reset: function () { pick.value = ""; current = null; spanish = null; autoSummary = ""; msgWrap.hidden = true; status.textContent = ""; },
      templateKey: function () { return current ? current.id : null; }
    };
  }

  RR.contactTemplates = { attach: attach, fill: fill, placeholders: placeholders, values: values };
})();
