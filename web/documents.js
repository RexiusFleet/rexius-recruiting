/* Documents page (Phase 7): the library of job descriptions, interview guides, application forms and templates in
 * recruiting.documents. A document is either an uploaded file in bucket recruiting-files under
 * documents/<id>/<file name> (shown in the tracker's file viewer, file-viewer.js) or inline text (body).
 * RLS shows each user the documents their role allows (min_role); admin and hr add, edit,
 * replace, retire and delete. The Storage policies for the documents/ prefix mirror that.
 *
 * Versions (2026-12-03, migration 20261127000100): a trigger keeps the old file or text in
 * recruiting.document_versions whenever the content changes and sets `version`, so this page
 * never removes an old file on replace and never sends a version number. New uploads go to
 * documents/<id>/<random>/<file name> so a same-named file never collides with an earlier one.
 * Retiring hides a document from the list, the job description picker and the contact-log
 * templates and keeps its history; "Delete for good" is offered only on a retired document.
 */
(function () {
  "use strict";
  var RR = window.RR; if (!RR) return;
  var sb = RR.sb, $ = RR.$, el = RR.el;

  var KIND_LABEL = { description: "Job description", interview_guide: "Interview guide", application_form: "Application form", template: "Template", other: "Other" };
  // documents.language (migration 20261128000100). LANG_TAG is the short label on the list.
  var LANG_LABEL = { en: "English", es: "Spanish", both: "English and Spanish" };
  var LANG_TAG = { es: "Español", both: "EN + ES" };
  var ROLE_LABEL = { manager: "Everyone (managers and advertisers too)", hr: "HR and admins", admin: "Admins only" };
  var COLS = "id, title, kind, position_id, storage_path, body, version, min_role, created_by, created_at, updated_at, retired_at, retired_by, language";
  var MAX_BYTES = 25 * 1024 * 1024;

  var docs = [], loaded = false, openId = null;
  var filters = { q: "", kind: "", lang: "", retired: false };

  RR.registerPage("documents", {
    show: show,
    hide: function () {},
    drawerClosed: function () { openId = null; history.replaceState(null, "", "#/documents"); },
    reset: function () { docs = []; loaded = false; openId = null; $("docRows").innerHTML = ""; }
  });

  async function show(param) {
    RR.setHeader("Documents", loaded ? metaLine() : "Loading…");
    if (!loaded) await load();
    render();
    if (param === "new") newDocument();
    else if (param) { var d = byId(param); if (d) openDocument(d.id); }
  }
  async function load() {
    var r = await sb.from("documents").select(COLS).order("kind").order("title");
    if (r.error) { RR.notice("Could not load documents: " + RR.errText(r.error)); return; }
    docs = r.data || []; loaded = true;
  }
  function byId(id) { return docs.filter(function (d) { return d.id === id; })[0] || null; }
  function metaLine() {
    var live = docs.filter(function (d) { return !d.retired_at; }), retired = docs.length - live.length;
    var n = {}; live.forEach(function (d) { n[d.kind] = (n[d.kind] || 0) + 1; });
    var parts = Object.keys(KIND_LABEL).filter(function (k) { return n[k]; }).map(function (k) { return n[k] + " " + KIND_LABEL[k].toLowerCase() + (n[k] === 1 ? "" : "s"); });
    var line = live.length ? live.length + " documents (" + parts.join(", ") + ")" : "No documents yet.";
    return line + (retired ? " · " + retired + " retired" : "");
  }
  function positionName(id) { var p = RR.state().positionById[id]; return p ? p.title + " · " + p.location : ""; }
  function isFile(d) { return !!d.storage_path; }

  // ---------- List ----------
  function render() {
    RR.setHeader("Documents", metaLine());
    var q = filters.q.trim().toLowerCase();
    var rows = docs.filter(function (d) {
      if (!filters.retired && d.retired_at) return false;
      if (filters.kind && d.kind !== filters.kind) return false;
      // "Spanish" also lists bilingual documents, and so does "English".
      if (filters.lang && d.language !== filters.lang && !(d.language === "both" && filters.lang !== "both")) return false;
      if (q && [d.title, positionName(d.position_id), KIND_LABEL[d.kind], LANG_LABEL[d.language]].join(" ").toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var tbody = $("docRows"); tbody.innerHTML = "";
    $("docTable").hidden = !rows.length;
    $("docEmpty").hidden = !!rows.length;
    $("docEmpty").textContent = docs.length ? "No documents match." : (RR.state().staff ? "No documents yet. Add a job description, an interview guide or a message template." : "No documents have been shared with your role yet.");
    rows.forEach(function (d) {
      var tr = el("tr", (d.id === openId ? "selected" : "") + (d.retired_at ? " retired" : "")); tr.dataset.id = d.id;
      var tdName = el("td", "name", d.title); if (LANG_TAG[d.language]) tdName.appendChild(el("span", "tag", LANG_TAG[d.language])); if (d.retired_at) tdName.appendChild(el("span", "tag", "Retired")); tr.appendChild(tdName);
      tr.appendChild(el("td", null, KIND_LABEL[d.kind] || d.kind));
      tr.appendChild(el("td", "col-pos", positionName(d.position_id) || "—"));
      tr.appendChild(el("td", "col-role", ROLE_LABEL[d.min_role] || d.min_role));
      tr.appendChild(el("td", "num", String(d.version)));
      tr.appendChild(el("td", "col-upd date", RR.fmtDate(new Date(d.updated_at))));
      var tdT = el("td");
      if (isFile(d)) { var b = el("button", "link", "📄 " + RR.fileName(d.storage_path)); b.type = "button"; b.title = "View " + d.title; b.addEventListener("click", function (e) { e.stopPropagation(); viewFile(d); }); tdT.appendChild(b); }
      else tdT.appendChild(el("span", "meta", "Text"));
      tr.appendChild(tdT);
      RR.rowOpens(tr, function () { openDocument(d.id); }, "Open " + d.title);
      tbody.appendChild(tr);
    });
  }

  // Files open inside the tracker (file-viewer.js: PDFs, images and Word .docx are shown, anything
  // else is offered as a download), fetched with a storage download as the signed-in user so the
  // documents/ policies decide who can read them.
  function viewFile(d) {
    if (!RR.fileViewer) return openFile(d);
    var name = RR.fileName(d.storage_path);
    RR.fileViewer.open({ title: d.title + (d.versionLabel ? " (" + d.versionLabel + ")" : ""), fileName: name, load: async function () {
      var res = await sb.storage.from(RR.BUCKET).download(d.storage_path);
      if (res.error || !res.data) throw (res.error || new Error("nothing came back"));
      return res.data;
    } });
  }
  // Fallback when the viewer script did not load: a download through a signed URL.
  async function openFile(d) {
    var w = window.open("about:blank", "_blank");
    var res = await sb.storage.from(RR.BUCKET).createSignedUrl(d.storage_path, RR.SIGNED_URL_SECONDS, { download: RR.fileName(d.storage_path) });
    if (res.error || !res.data) { if (w) w.close(); RR.notice("Could not open the file: " + RR.errText(res.error)); return; }
    if (w) w.location.href = res.data.signedUrl; else window.location.href = res.data.signedUrl;
  }

  // ---------- Drawer ----------
  function newDocument() {
    openId = "new";
    history.replaceState(null, "", "#/documents/new");
    RR.showDrawer("New document", "", function (body) { body.appendChild(docForm(null)); });
  }
  function openDocument(id) {
    var d = byId(id); if (!d) return;
    var st = RR.state();
    openId = id;
    history.replaceState(null, "", "#/documents/" + id);
    document.querySelectorAll("#docRows tr").forEach(function (tr) { tr.classList.toggle("selected", tr.dataset.id === id); });
    RR.showDrawer(d.title, (KIND_LABEL[d.kind] || d.kind) + " · version " + d.version + " · updated " + RR.fmtDate(new Date(d.updated_at)) + (d.retired_at ? " · retired" : ""), function (body) {
      if (d.retired_at) body.appendChild(retiredBox(d));
      var sec = RR.section(body, "Content");
      var links = el("div", "links");
      if (isFile(d)) { var b = el("button", "link", "📄 View " + RR.fileName(d.storage_path)); b.type = "button"; b.addEventListener("click", function () { viewFile(d); }); links.appendChild(b); links.appendChild(el("div", "hint", "Opens here in the tracker, with a Download button.")); }
      sec.appendChild(links);
      var used = el("div", "hint"); used.hidden = true; sec.appendChild(used);
      usedBy(d).then(function (ps) {
        if (!ps.length || openId !== d.id) return;
        used.textContent = "Used as the job description for " + positionList(ps) + ".";
        used.hidden = false;
      });
      if (d.body) { var pre = el("div", "doc-body", d.body); sec.appendChild(pre); if (navigator.clipboard) { var cp = el("button", "btn small", "Copy text"); cp.type = "button"; cp.addEventListener("click", function () { navigator.clipboard.writeText(d.body).then(function () { cp.textContent = "Copied"; setTimeout(function () { cp.textContent = "Copy text"; }, 1500); }); }); sec.appendChild(cp); } }
      sec = RR.section(body, "History");
      sec.appendChild(el("div", "hint", "Loading…"));
      loadHistory(sec, d);
      sec = RR.section(body, st.staff ? "Edit" : "About");
      if (st.staff) sec.appendChild(docForm(d));
      else {
        var dl = el("dl", "kv");
        RR.kv(dl, "Position", positionName(d.position_id)); RR.kv(dl, "Language", LANG_LABEL[d.language]); RR.kv(dl, "Visible to", ROLE_LABEL[d.min_role]); RR.kv(dl, "Added", RR.fmtDate(new Date(d.created_at)));
        sec.appendChild(dl);
      }
    });
  }

  // ---------- History ----------
  // The current version and every earlier one from document_versions, newest first. An earlier
  // file opens in the viewer; earlier text unfolds. Staff can make an earlier version current
  // again, which is an ordinary content change: the trigger keeps today's version too.
  async function loadHistory(sec, d) {
    var r = await sb.from("document_versions").select("id, version, title, storage_path, body, in_use_from, replaced_at, replaced_by").eq("document_id", d.id).order("version", { ascending: false });
    if (openId !== d.id) return;
    sec.querySelectorAll(".hint, .log").forEach(function (n) { n.remove(); });
    if (r.error) { sec.appendChild(el("div", "hint", "Could not load the history: " + RR.errText(r.error))); return; }
    var rows = r.data || [], st = RR.state(), names = st.profileNames || {};
    var since = rows.length ? new Date(rows[0].replaced_at) : new Date(d.created_at);
    var ul = el("ul", "log doc-history");
    var cur = el("li");
    cur.appendChild(el("div", "when", "Version " + d.version + " · current · since " + RR.fmtDate(since)));
    cur.appendChild(el("div", null, isFile(d) ? "File: " + RR.fileName(d.storage_path) : "Typed text"));
    ul.appendChild(cur);
    rows.forEach(function (v) {
      var li = el("li");
      var who = v.replaced_by ? (names[v.replaced_by] || "a removed user") : "";
      li.appendChild(el("div", "when", "Version " + v.version + " · " + RR.fmtDate(new Date(v.in_use_from)) + " to " + RR.fmtDate(new Date(v.replaced_at)) + (who ? " · replaced by " + who : "")));
      if (v.title !== d.title) li.appendChild(el("div", "hint", "Titled “" + v.title + "” then."));
      var acts = el("div", "row");
      if (v.storage_path) {
        var b = el("button", "link", "📄 " + RR.fileName(v.storage_path)); b.type = "button";
        b.addEventListener("click", function () { viewFile({ title: d.title, storage_path: v.storage_path, versionLabel: "version " + v.version }); });
        acts.appendChild(b);
      } else {
        var det = el("details"); det.appendChild(el("summary", null, "Show the text"));
        det.appendChild(el("div", "doc-body", v.body || "")); li.appendChild(det);
      }
      if (st.staff && !d.retired_at) {
        var mk = el("button", "link", "Make this the current version"); mk.type = "button";
        mk.addEventListener("click", function () { restoreVersion(d, v); });
        acts.appendChild(mk);
      }
      if (acts.childNodes.length) li.appendChild(acts);
      ul.appendChild(li);
    });
    sec.appendChild(ul);
    if (!rows.length) sec.appendChild(el("div", "hint", "No earlier versions. Each time the file or text is replaced, the old one is kept here."));
  }
  async function restoreVersion(d, v) {
    if (!confirm("Make version " + v.version + " the current version of “" + d.title + "”? Today's version " + d.version + " stays in the history.")) return;
    var r = await guardedUpdate(d, { storage_path: v.storage_path, body: v.body });
    if (r.conflict) { RR.notice(conflictText(r.conflict) + " Nothing was restored; the drawer now shows the saved document."); replaceDoc(r.conflict); render(); openDocument(d.id); return; }
    if (r.error) { RR.notice("Could not restore that version: " + RR.errText(r.error)); return; }
    replaceDoc(r.data); render(); openDocument(d.id);
  }

  // ---------- Overlapping edits ----------
  // A save goes through only if the document is still as this page read it (same updated_at).
  // If someone saved it in between, nothing is written: the caller gets the saved row back to
  // show, and what this person typed stays in the form for them to copy.
  async function guardedUpdate(d, patch) {
    var r = await sb.from("documents").update(patch).eq("id", d.id).eq("updated_at", d.updated_at).select(COLS);
    if (r.error) return { error: r.error };
    if (r.data && r.data.length) return { data: r.data[0] };
    var now = await sb.from("documents").select(COLS).eq("id", d.id).maybeSingle();
    if (now.error) return { error: now.error };
    if (!now.data) return { error: { message: "the document was deleted" } };
    return { conflict: now.data };
  }
  function conflictText(fresh) {
    return "Someone else saved “" + fresh.title + "” at " + RR.fmtDateTime(new Date(fresh.updated_at)) + ", after you opened it, so your changes were not saved.";
  }

  // ---------- Positions that use a document as their job description ----------
  async function usedBy(d) {
    var r = await sb.from("positions").select("id, title, location, status").eq("description_doc_id", d.id).order("title");
    return r.error ? [] : (r.data || []);
  }
  function positionList(ps) { return ps.map(function (p) { return p.title + " (" + p.location + ")"; }).join(", "); }
  function replaceDoc(row) { var i = docs.findIndex(function (x) { return x.id === row.id; }); if (i >= 0) docs[i] = row; else docs.push(row); }

  // ---------- Retire, restore, delete for good ----------
  function retiredBox(d) {
    var st = RR.state(), names = st.profileNames || {};
    var box = el("div", "sitebox warn");
    box.appendChild(el("p", null, "Retired " + RR.fmtDate(new Date(d.retired_at)) + (d.retired_by && names[d.retired_by] ? " by " + names[d.retired_by] : "") + ". It is hidden from the library, the job description picker and the contact-log templates. Its history is kept."));
    if (st.staff) {
      var row = el("div", "row");
      var back = el("button", "btn small", "Restore"); back.type = "button";
      back.addEventListener("click", async function () {
        var r = await sb.from("documents").update({ retired_at: null, retired_by: null }).eq("id", d.id).select(COLS).single();
        if (r.error) { RR.notice("Could not restore: " + RR.errText(r.error)); return; }
        replaceDoc(r.data); render(); openDocument(d.id);
      });
      var del = el("button", "link", "Delete for good"); del.type = "button";
      del.addEventListener("click", function () { deleteForGood(d); });
      row.appendChild(back); row.appendChild(del); box.appendChild(row);
    }
    return box;
  }
  async function retire(d) {
    var ps = await usedBy(d);
    var linked = ps.length ? "\n\nIt is the job description for " + ps.length + " position" + (ps.length === 1 ? "" : "s") + ": " + positionList(ps) + ". " + (ps.length === 1 ? "It keeps" : "They keep") + " the link (shown as retired), and applicant summaries and market checks keep reading it. To stop that, pick another description on the position." : "";
    if (!confirm("Retire “" + d.title + "”? It leaves the library list, the job description picker and the contact-log templates. Its history is kept and you can restore it." + linked)) return;
    var r = await sb.from("documents").update({ retired_at: new Date().toISOString(), retired_by: RR.state().session.user.id }).eq("id", d.id).select(COLS).single();
    if (r.error) { RR.notice("Could not retire: " + RR.errText(r.error)); return; }
    replaceDoc(r.data); RR.closeDrawer(); render();
  }
  // Files first, while the rows still point at them (Storage only lets a user remove an object
  // they can read, and the read rule needs a documents or document_versions row), then the row;
  // its versions go with it.
  async function deleteForGood(d) {
    var v = await sb.from("document_versions").select("storage_path").eq("document_id", d.id);
    if (v.error) { RR.notice("Could not read the history: " + RR.errText(v.error)); return; }
    var paths = (v.data || []).map(function (x) { return x.storage_path; }).concat([d.storage_path]).filter(Boolean);
    paths = paths.filter(function (p, i) { return paths.indexOf(p) === i; });
    var n = (v.data || []).length + 1;
    var ps = await usedBy(d);
    var linked = ps.length ? "\n\n" + ps.length + " position" + (ps.length === 1 ? " loses its" : "s lose their") + " job description: " + positionList(ps) + "." : "";
    if (!confirm("Delete “" + d.title + "” for good, with all " + n + " version" + (n === 1 ? "" : "s") + (paths.length ? " and " + paths.length + " file" + (paths.length === 1 ? "" : "s") : "") + "? This cannot be undone." + linked)) return;
    if (paths.length) {
      var rs = await sb.storage.from(RR.BUCKET).remove(paths);
      if (rs.error) { RR.notice("Could not remove the files, so nothing was deleted: " + RR.errText(rs.error)); return; }
    }
    var r = await sb.from("documents").delete().eq("id", d.id);
    if (r.error) { RR.notice("The files are removed but the document could not be deleted: " + RR.errText(r.error)); return; }
    docs = docs.filter(function (x) { return x.id !== d.id; });
    RR.closeDrawer(); render();
  }

  function docForm(d) {
    var isNew = !d; d = d || { kind: "description", min_role: "hr", version: 1, language: "en" };
    var st = RR.state();
    var form = el("form", "review");
    var lt = el("label", null, "Title"); var title = el("input"); title.type = "text"; title.required = true; title.value = d.title || ""; lt.appendChild(title); form.appendChild(lt);
    var r1 = el("div", "row");
    var lk = el("label", null, "Kind"); var kind = el("select"); Object.keys(KIND_LABEL).forEach(function (k) { var o = el("option", null, KIND_LABEL[k]); o.value = k; if (d.kind === k) o.selected = true; kind.appendChild(o); }); lk.appendChild(kind); r1.appendChild(lk);
    var lr = el("label", null, "Visible to"); var role = el("select"); Object.keys(ROLE_LABEL).forEach(function (k) { var o = el("option", null, ROLE_LABEL[k]); o.value = k; if (d.min_role === k) o.selected = true; role.appendChild(o); }); lr.appendChild(role); r1.appendChild(lr);
    form.appendChild(r1);
    var lg = el("label", null, "Language"); var lang = el("select"); Object.keys(LANG_LABEL).forEach(function (k) { var o = el("option", null, LANG_LABEL[k]); o.value = k; if ((d.language || "en") === k) o.selected = true; lang.appendChild(o); }); lg.appendChild(lang); form.appendChild(lg);
    var lp = el("label", null, "Position (optional)"); var pos = RR.positionSelect(d.position_id || null, true); lp.appendChild(pos); form.appendChild(lp);
    // Content: a file, or typed text. Either kind of document can switch: a file can be replaced
    // by a new upload or by typed text (the file is then removed), and text by a file.
    // Applicant summaries and market checks read only typed text, never a file, so a job
    // description defaults to text and a file description says what it misses.
    var wasFile = !isNew && isFile(d);
    var modeTouched = false;
    var lm = el("label", null, "Content"); var modeSel = el("select");
    [["text", "Type or paste the text"], ["file", "Upload a file (PDF, Word, …)"]].forEach(function (p) { var o = el("option", null, p[1]); o.value = p[0]; modeSel.appendChild(o); });
    modeSel.value = isNew ? (d.kind === "description" ? "text" : "file") : (wasFile ? "file" : "text");
    var mode = modeSel.value;
    lm.appendChild(modeSel); form.appendChild(lm);
    var descHint = el("div", "hint warn");
    form.appendChild(descHint);
    var lf = el("label", null, wasFile ? "Replace the file (optional)" : "File"); var file = el("input"); file.type = "file"; lf.appendChild(file);
    if (wasFile) lf.appendChild(el("div", "hint", "Current: " + RR.fileName(d.storage_path) + ". A new file becomes version " + (d.version + 1) + "; the current one stays in the history."));
    form.appendChild(lf);
    var lb = el("label", null, "Text"); var bodyTa = el("textarea"); bodyTa.value = d.body || ""; bodyTa.style.minHeight = "160px"; lb.appendChild(bodyTa);
    var textHint = el("div", "hint"); lb.appendChild(textHint);
    form.appendChild(lb);
    function syncMode() {
      mode = modeSel.value; lf.hidden = mode !== "file"; lb.hidden = mode !== "text";
      var isDesc = kind.value === "description";
      bodyTa.placeholder = isDesc ? "Paste the job description: duties, requirements, licences, schedule, pay…" : "Hi {first_name}, thanks for applying for {position} at Rexius…";
      textHint.textContent = wasFile && mode === "text" ? "The typed text becomes version " + (d.version + 1) + "; the current file (" + RR.fileName(d.storage_path) + ") stays in the history."
        : kind.value === "template" ? "Use it from an application’s contact log (Log a contact → Start from a template). These fill in there: {first_name}, {name}, {position}, {location}, {my_name}."
        : "";
      textHint.hidden = !textHint.textContent;
      descHint.textContent = isDesc && mode === "file"
        ? "Applicant summaries and market checks can’t read a file. Paste the description’s text instead (Type or paste the text) so they can use it."
        : "";
      descHint.hidden = !descHint.textContent;
    }
    modeSel.addEventListener("change", function () { modeTouched = true; syncMode(); });
    kind.addEventListener("change", function () {
      if (isNew && !modeTouched) modeSel.value = kind.value === "description" ? "text" : "file";
      syncMode();
    });
    syncMode();
    var btns = el("div", "row");
    var save = el("button", "btn small primary", isNew ? "Add document" : "Save"); save.type = "submit"; btns.appendChild(save);
    var status = el("span", "saving"); btns.appendChild(status);
    if (!isNew) {
      // Retire, not delete: the history stays. Delete for good is offered on a retired document.
      var del = el("button", "link", d.retired_at ? "Delete for good" : "Retire document"); del.type = "button";
      del.addEventListener("click", function () { if (d.retired_at) deleteForGood(d); else retire(d); });
      btns.appendChild(del);
    }
    form.appendChild(btns);
    // Shown when a save found the document changed by someone else: the form keeps what was
    // typed (copy it), Reload opens the saved version.
    var clash = el("div", "hint warn"); clash.hidden = true; form.appendChild(clash);
    function showConflict(fresh) {
      clash.innerHTML = "";
      clash.appendChild(document.createTextNode(conflictText(fresh) + " Copy anything you typed, then reload to see their version. "));
      var rl = el("button", "link", "Reload"); rl.type = "button";
      rl.addEventListener("click", function () { openDocument(fresh.id); });
      clash.appendChild(rl);
      clash.hidden = false;
      save.disabled = true;
    }
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var f = file.files && file.files[0];
      if (mode === "file" && !wasFile && !f) { status.textContent = "Choose a file."; return; }
      if (mode === "text" && wasFile && !confirm("Replace the file " + RR.fileName(d.storage_path) + " with the typed text? The file stays in the history.")) return;
      if (mode === "text" && !bodyTa.value.trim()) { status.textContent = "Type the text."; return; }
      if (f && f.size > MAX_BYTES) { status.textContent = "The file is over 25 MB."; return; }
      save.disabled = true; status.textContent = f ? "Uploading…" : "Saving…";
      var id = isNew ? newId() : d.id;
      var payload = { title: title.value.trim(), kind: kind.value, language: lang.value, min_role: role.value, position_id: pos.value || null };
      var newPath = null;
      if (f) {
        newPath = "documents/" + id + "/" + newId().slice(0, 8) + "/" + safeName(f.name);
        var up = await sb.storage.from(RR.BUCKET).upload(newPath, f, { upsert: false, contentType: f.type || "application/octet-stream" });
        if (up.error) { save.disabled = false; status.textContent = ""; RR.notice("Upload failed: " + RR.errText(up.error)); return; }
        payload.storage_path = newPath; payload.body = null;
      } else if (mode === "text") {
        payload.body = bodyTa.value; payload.storage_path = null;
      }
      var r = isNew
        ? await sb.from("documents").insert(Object.assign({ id: id, created_by: st.session.user.id }, payload)).select(COLS).single()
        : await guardedUpdate(d, payload);
      if (r.conflict) {
        if (newPath) await sb.storage.from(RR.BUCKET).remove([newPath]);
        save.disabled = false; status.textContent = "";
        replaceDoc(r.conflict); render();
        showConflict(r.conflict);
        return;
      }
      if (r.error) {
        if (newPath) await sb.storage.from(RR.BUCKET).remove([newPath]);
        save.disabled = false; status.textContent = ""; RR.notice("Could not save the document: " + RR.errText(r.error)); return;
      }
      // The old file is not removed: the trigger keeps it as an earlier version.
      replaceDoc(r.data);
      save.disabled = false; status.textContent = "Saved";
      render(); openDocument(r.data.id);
    });
    return form;
  }
  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  // Storage keys: keep letters, digits, dots, dashes and underscores; spaces become dashes.
  function safeName(n) { n = (n || "file").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, "-").replace(/[^A-Za-z0-9._-]/g, ""); return n.replace(/^[.-]+/, "") || "file"; }

  // ---------- Wiring ----------
  $("docQ").addEventListener("input", function () { filters.q = this.value; render(); });
  $("docKind").addEventListener("change", function () { filters.kind = this.value; render(); });
  $("docLang").addEventListener("change", function () { filters.lang = this.value; render(); });
  $("docRetired").addEventListener("change", function () { filters.retired = this.checked; render(); });
  $("docAddBtn").addEventListener("click", newDocument);
})();
