"use strict";
/* Implantat-Inventar – Frontend (ohne Build-Schritt, läuft direkt in Safari/iPad). */

const $app = document.getElementById("app");
const AMPEL_TEXT = { rot: "fehlt", gelb: "knapp", gruen: "ok" };
let refreshTimer = null;
let INFO = { ki: false, verfall_warn_tage: 30 };

// ------------------------------------------------------------------ Helfer
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get(k, d = "") { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const benutzer = () => store.get("benutzer");
const datum = (iso) => (iso ? iso.split("-").reverse().join(".") : "");
const heute = () => new Date().toISOString().slice(0, 10);

async function api(path, opts = {}) {
  const o = { ...opts };
  if (o.json !== undefined) {
    o.body = JSON.stringify(o.json);
    o.headers = { "Content-Type": "application/json" };
    delete o.json;
  }
  const r = await fetch(path, o);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail ? (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)) : r.statusText);
  return data;
}

function toast(msg, err = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "show" + (err ? " err" : "");
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = ""), err ? 4500 : 2500);
}

function params() {
  const h = location.hash.slice(1) || "/";
  const [path, qs] = h.split("?");
  return { path, q: new URLSearchParams(qs || "") };
}

// ------------------------------------------------------------------ Router
const routes = [
  [/^\/$/, viewUebersicht, "uebersicht"],
  [/^\/schrank\/(\d+)$/, viewSchrank, "uebersicht"],
  [/^\/eingang$/, viewEingang, "eingang"],
  [/^\/entnahme$/, viewEntnahme, "entnahme"],
  [/^\/verfall$/, viewVerfall, "verfall"],
  [/^\/stammdaten$/, viewStammdaten, "stammdaten"],
  [/^\/journal$/, viewJournal, "journal"],
];

async function route() {
  clearInterval(refreshTimer);
  const { path, q } = params();
  document.body.classList.toggle("kiosk", q.get("kiosk") === "1");
  for (const [re, fn, nav] of routes) {
    const m = path.match(re);
    if (m) {
      document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === nav));
      try { await fn(m, q); } catch (e) { $app.innerHTML = `<div class="alert rot">Fehler: ${esc(e.message)}</div>`; }
      return;
    }
  }
  location.hash = "#/";
}
window.addEventListener("hashchange", route);

function autoRefresh(fn, sek = 30) {
  refreshTimer = setInterval(() => { if (!document.hidden) fn(); }, sek * 1000);
}

// ------------------------------------------------------------------ Übersicht
async function viewUebersicht() {
  const render = async () => {
    const s = await api("/api/schraenke");
    const gesamt = s.reduce((a, x) => ({ rot: a.rot + x.rot, gelb: a.gelb + x.gelb, gruen: a.gruen + x.gruen }), { rot: 0, gelb: 0, gruen: 0 });
    $app.innerHTML = `
      <h1>Übersicht
        <span class="pill rot">${gesamt.rot} fehlt</span>
        <span class="pill gelb">${gesamt.gelb} knapp</span>
        <span class="pill gruen">${gesamt.gruen} ok</span>
        <a class="btn ghost" style="margin-left:auto" href="/api/export/bestellliste.csv">Bestellliste (CSV)</a>
      </h1>
      ${s.length ? "" : `<div class="card">Noch keine Schränke angelegt. <a href="#/stammdaten">Zu den Stammdaten</a></div>`}
      <div class="grid">
        ${s.map((x) => `
          <a class="card schrank ${x.rot ? "rot" : x.gelb ? "gelb" : "gruen"}" href="#/schrank/${x.id}">
            <h3>${esc(x.name)}</h3>
            <div class="muted small">${esc(x.standort)} · ${x.positionen} Positionen</div>
            <div class="zaehler">
              <span class="pill rot">${x.rot}</span><span class="pill gelb">${x.gelb}</span><span class="pill gruen">${x.gruen}</span>
            </div>
            ${x.verfallen ? `<div class="alert rot small">${x.verfallen} verfallen – bitte aussortieren</div>` : ""}
            ${x.bald_verfallend ? `<div class="alert gelb small">${x.bald_verfallend} verfallen in ≤ ${INFO.verfall_warn_tage} Tagen</div>` : ""}
          </a>`).join("")}
      </div>`;
  };
  await render();
  autoRefresh(render);
}

// ------------------------------------------------------------------ Schrankansicht (Soll/Ist)
async function viewSchrank(m, q) {
  const id = +m[1];
  const kiosk = q.get("kiosk") === "1";
  const render = async () => {
    const [schraenke, rows] = await Promise.all([api("/api/schraenke"), api(`/api/status?schrank_id=${id}`)]);
    const s = schraenke.find((x) => x.id === id);
    if (!s) { $app.innerHTML = `<div class="alert rot">Schrank nicht gefunden</div>`; return; }
    const filter = store.get("filter_" + id, "alle");
    const sicht = rows.filter((r) => filter === "alle" || (filter === "probleme" && r.ampel !== "gruen"));
    // Rot zuerst, dann gelb, dann grün
    const ord = { rot: 0, gelb: 1, gruen: 2 };
    if (filter === "probleme") sicht.sort((a, b) => ord[a.ampel] - ord[b.ampel]);
    // Gruppiert nach Kategorie / Implantattyp
    const gruppen = {};
    sicht.forEach((r) => { const k = r.kategorie || r.bezeichnung; (gruppen[k] ||= []).push(r); });

    $app.innerHTML = `
      <h1>${kiosk ? "" : `<a href="#/" class="btn ghost">‹</a>`} ${esc(s.name)}
        <span class="pill rot">${s.rot}</span><span class="pill gelb">${s.gelb}</span><span class="pill gruen">${s.gruen}</span>
      </h1>
      <div class="row" style="margin-bottom:12px">
        <a class="btn" href="#/eingang?schrank=${id}${kiosk ? "&kiosk=1&zurueck=" + encodeURIComponent(location.hash) : ""}">＋ Eingang</a>
        <a class="btn" href="#/entnahme?schrank=${id}${kiosk ? "&kiosk=1&zurueck=" + encodeURIComponent(location.hash) : ""}">－ Entnahme</a>
        <select id="filter" style="width:auto">
          <option value="alle" ${filter === "alle" ? "selected" : ""}>Alle anzeigen</option>
          <option value="probleme" ${filter === "probleme" ? "selected" : ""}>Nur fehlend / knapp</option>
        </select>
        ${kiosk ? "" : `<a class="btn ghost" href="#/schrank/${id}?kiosk=1" title="Für fest montiertes iPad">Kiosk-Modus</a>`}
        <span class="muted small" style="margin-left:auto">Stand ${new Date().toLocaleTimeString("de-DE")}</span>
      </div>
      <div class="legende"><span class="l-rot">fehlt (unter Mindestbestand)</span><span class="l-gelb">knapp (unter Soll)</span><span class="l-gruen">Soll erfüllt</span></div>
      ${Object.entries(gruppen).map(([g, list]) => `
        <h2>${esc(g)}</h2>
        <div class="tiles">
          ${list.map((r) => `
            <div class="tile ${r.ampel}">
              <div class="hersteller">${esc(r.hersteller)}${r.ref ? " · REF " + esc(r.ref) : ""}</div>
              ${r.kategorie ? `<div class="name">${esc(r.bezeichnung)}</div>` : ""}
              <div class="groesse">${esc(r.groesse || (r.kategorie ? "" : r.bezeichnung))}</div>
              <div class="zahlen"><span class="ist">${r.ist}</span><span class="soll">/ ${r.soll}</span>
                <span class="muted small">${AMPEL_TEXT[r.ampel]}</span></div>
              ${r.verfallen ? `<div class="warn" style="color:var(--rot)">⚠ ${r.verfallen} verfallen</div>` : ""}
              ${r.bald_verfallend ? `<div class="warn" style="color:#a37a00">⏳ ${r.bald_verfallend} bald (${datum(r.naechster_verfall)})</div>` : ""}
              <div class="aktion">
                <button class="ghost" data-minus="${r.artikel_id}" ${r.ist + r.verfallen ? "" : "disabled"} title="Entnahme">−</button>
              </div>
            </div>`).join("")}
        </div>`).join("") || `<div class="card muted">Keine Positionen${filter !== "alle" ? " mit Handlungsbedarf 👍" : ". Soll-Bestände unter Stammdaten festlegen."}</div>`}`;

    document.getElementById("filter").onchange = (e) => { store.set("filter_" + id, e.target.value); render(); };
    $app.querySelectorAll("[data-minus]").forEach((b) => b.onclick = async () => {
      const r = rows.find((x) => x.artikel_id === +b.dataset.minus);
      if (!confirm(`1 × ${r.bezeichnung} ${r.groesse} aus "${s.name}" entnehmen?\n(Es wird das Stück mit dem frühesten Verfallsdatum gebucht.)`)) return;
      try {
        await api("/api/entnahme", { method: "POST", json: { schrank_id: id, artikel_id: r.artikel_id, benutzer: benutzer() } });
        toast("Entnahme gebucht");
        render();
      } catch (e) { toast(e.message, true); }
    });
  };
  await render();
  autoRefresh(render, 20);
}

// ------------------------------------------------------------------ Foto / Scanner-Erfassung (gemeinsam)
function erfassungHTML(titel) {
  return `
    <div class="card kamera">
      <div style="font-size:48px">📷</div>
      <div><b>${titel}</b><br><span class="muted small">Etikett mit UDI-Barcode (DataMatrix) formatfüllend fotografieren</span></div>
      <label class="btn big" for="foto">Foto aufnehmen</label>
      <input type="file" id="foto" accept="image/*" capture="environment">
      <div style="width:100%;max-width:520px">
        <label for="scan">… oder mit Handscanner scannen / Code eingeben</label>
        <input id="scan" placeholder="Scanner-Eingabe (Enter)" autocomplete="off" autocapitalize="off" spellcheck="false">
      </div>
      ${INFO.ki ? `<span class="muted small">KI-Etikettenerkennung aktiv (falls kein Barcode lesbar)</span>` : `<span class="muted small">KI-Erkennung nicht konfiguriert – nur Barcode</span>`}
    </div>
    <div id="ergebnis"></div>`;
}

function bindErfassung(onResult) {
  const foto = document.getElementById("foto");
  const scan = document.getElementById("scan");
  const erg = document.getElementById("ergebnis");
  const senden = async (fd, previewUrl) => {
    erg.innerHTML = `<div class="card row"><div class="spinner"></div> Erkenne Etikett …</div>`;
    try {
      const res = await api("/api/erkennen", { method: "POST", body: fd });
      onResult(res, previewUrl);
    } catch (e) {
      erg.innerHTML = `<div class="alert rot">${esc(e.message)}</div>`;
    }
  };
  foto.onchange = () => {
    const f = foto.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append("foto", f);
    senden(fd, URL.createObjectURL(f));
    foto.value = "";
  };
  scan.onkeydown = (e) => {
    if (e.key !== "Enter" || !scan.value.trim()) return;
    e.preventDefault();
    const fd = new FormData();
    fd.append("code", scan.value);
    scan.value = "";
    senden(fd, null);
  };
  // Handscanner tippen schnell -> Fokus halten (nicht auf Touch-Geräten, sonst springt die Tastatur auf)
  if (!("ontouchstart" in window)) scan.focus();
}

function quelleHTML(res, previewUrl) {
  const q = { barcode: "UDI-Barcode", scanner: "Scanner", ki: "KI-Etikettenerkennung", "barcode+ki": "Barcode + KI", keine: "nichts erkannt" }[res.quelle] || res.quelle;
  return `
    <div class="row" style="align-items:flex-start;gap:16px">
      ${previewUrl ? `<img class="preview" src="${previewUrl}" alt="">` : ""}
      <div>
        <span class="quelle">Quelle: ${esc(q)}</span>
        ${res.ki_sicherheit ? `<span class="quelle">KI-Sicherheit: ${esc(res.ki_sicherheit)}</span>` : ""}
        ${res.ki_hinweis ? `<div class="muted small">${esc(res.ki_hinweis)}</div>` : ""}
        ${res.ki_fehler ? `<div class="alert gelb small">KI nicht verfügbar: ${esc(res.ki_fehler)}</div>` : ""}
        ${res.warnung ? `<div class="alert rot">${esc(res.warnung)}</div>` : ""}
        ${res.duplikat ? `<div class="alert rot">Diese Seriennummer ist bereits eingebucht!</div>` : ""}
        ${res.quelle !== "keine" && (res.quelle.includes("ki")) ? `<div class="alert gelb small">KI-Werte bitte mit dem Etikett abgleichen.</div>` : ""}
      </div>
    </div>`;
}

// ------------------------------------------------------------------ Eingang
async function viewEingang(_m, q) {
  const [schraenke, artikel] = await Promise.all([api("/api/schraenke"), api("/api/artikel")]);
  const vorSchrank = q.get("schrank") || store.get("letzter_schrank");
  const zurueck = q.get("zurueck");
  $app.innerHTML = `
    <h1>${zurueck ? `<a class="btn ghost" href="${esc(zurueck)}">‹</a>` : ""} Wareneingang</h1>
    <div class="card" style="margin-bottom:14px">
      <label>Ziel-Schrank</label>
      <select id="schrank">${schraenke.map((s) => `<option value="${s.id}" ${String(s.id) === vorSchrank ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
    </div>
    ${erfassungHTML("Implantat einbuchen")}
    <div class="row" style="margin-top:12px"><button class="ghost" id="manuell">Ohne Foto manuell erfassen</button></div>`;
  const $schrank = document.getElementById("schrank");
  $schrank.onchange = () => store.set("letzter_schrank", $schrank.value);
  if (!schraenke.length) { $app.insertAdjacentHTML("afterbegin", `<div class="alert rot">Bitte zuerst einen Schrank anlegen.</div>`); }

  const formular = (res, previewUrl) => {
    const d = res.daten || {};
    const a = res.artikel;
    const erg = document.getElementById("ergebnis");
    // Artikel hat genau einen Stamm-Schrank -> vorwählen (außer Schrank kam fest per Link)
    if (!q.get("schrank") && res.soll_schraenke?.length === 1) $schrank.value = res.soll_schraenke[0].schrank_id;
    erg.innerHTML = `
      <div class="card" style="margin-top:14px">
        ${quelleHTML(res, previewUrl)}
        <h2>Artikel</h2>
        <select id="artikel">
          <option value="">➕ Neuer Artikel …</option>
          ${artikel.map((x) => `<option value="${x.id}" ${a && a.id === x.id ? "selected" : ""}>${esc(x.hersteller)} – ${esc(x.bezeichnung)} ${esc(x.groesse)} ${x.ref ? "(REF " + esc(x.ref) + ")" : ""}</option>`).join("")}
        </select>
        ${a ? `<div class="alert gruen small">Artikel erkannt: ${esc(a.bezeichnung)} ${esc(a.groesse)}</div>` : (d.gtin ? `<div class="alert gelb small">GTIN ${esc(d.gtin)} ist noch nicht im Katalog – Artikel wird neu angelegt und beim nächsten Scan automatisch erkannt.</div>` : "")}
        <div id="neu" class="form" style="margin-top:12px">
          <div><label>Hersteller</label><input id="n_hersteller" value="${esc(d.hersteller)}"></div>
          <div><label>Bezeichnung / Implantattyp *</label><input id="n_bezeichnung" value="${esc(d.bezeichnung)}"></div>
          <div><label>Größe</label><input id="n_groesse" value="${esc(d.groesse)}"></div>
          <div><label>REF</label><input id="n_ref" value="${esc(d.ref)}"></div>
          <div><label>GTIN (UDI-DI)</label><input id="n_gtin" value="${esc(d.gtin || d.gtin_ersatz)}"></div>
          <div><label>Kategorie (Gruppierung)</label><input id="n_kategorie" placeholder="z. B. Schrauben 3,5 mm"></div>
        </div>
        <h2>Charge / Verfall</h2>
        <div class="form">
          <div><label>Charge (LOT)</label><input id="charge" value="${esc(d.charge)}"></div>
          <div><label>Seriennummer (SN)</label><input id="seriennr" value="${esc(d.seriennr)}"></div>
          <div><label>Verfallsdatum</label><input id="verfall" type="date" value="${esc(d.verfall)}"></div>
          <div><label>Anzahl</label><input id="anzahl" type="number" min="1" max="100" value="1" inputmode="numeric"></div>
        </div>
        <div class="row" style="margin-top:16px">
          <button class="big" id="buchen">✓ Einbuchen</button>
          <button class="ghost" id="abbrechen">Abbrechen</button>
        </div>
      </div>`;
    const $art = document.getElementById("artikel");
    const neuSichtbar = () => (document.getElementById("neu").style.display = $art.value ? "none" : "");
    $art.onchange = neuSichtbar;
    neuSichtbar();
    document.getElementById("abbrechen").onclick = () => (erg.innerHTML = "");
    document.getElementById("buchen").onclick = async (ev) => {
      const v = (id) => document.getElementById(id).value.trim();
      const body = {
        schrank_id: +$schrank.value,
        charge: v("charge"), seriennr: v("seriennr"), verfall: v("verfall"),
        anzahl: +v("anzahl") || 1, benutzer: benutzer(),
      };
      if ($art.value) body.artikel_id = +$art.value;
      else {
        if (!v("n_bezeichnung")) return toast("Bezeichnung fehlt", true);
        body.neuer_artikel = { hersteller: v("n_hersteller"), bezeichnung: v("n_bezeichnung"), groesse: v("n_groesse"), ref: v("n_ref"), gtin: v("n_gtin") || null, kategorie: v("n_kategorie") };
      }
      if (body.verfall && body.verfall < heute() && !confirm("Verfallsdatum liegt in der Vergangenheit. Trotzdem einbuchen?")) return;
      ev.target.disabled = true;
      try {
        await api("/api/eingang", { method: "POST", json: body });
        store.set("letzter_schrank", $schrank.value);
        toast(`${body.anzahl} × eingebucht`);
        if (zurueck) location.hash = zurueck; else viewEingang(_m, q);
      } catch (e) { toast(e.message, true); ev.target.disabled = false; }
    };
  };
  bindErfassung(formular);
  document.getElementById("manuell").onclick = () => formular({ quelle: "manuell", daten: {} }, null);
}

// ------------------------------------------------------------------ Entnahme
async function viewEntnahme(_m, q) {
  const zurueck = q.get("zurueck");
  $app.innerHTML = `<h1>${zurueck ? `<a class="btn ghost" href="${esc(zurueck)}">‹</a>` : ""} Entnahme</h1>
    ${erfassungHTML("Verbrauchtes Implantat scannen")}`;
  bindErfassung((res, previewUrl) => {
    const erg = document.getElementById("ergebnis");
    const st = res.lagerstuecke || [];
    const vorSchrank = q.get("schrank");
    st.sort((a, b) => (String(b.schrank_id) === vorSchrank) - (String(a.schrank_id) === vorSchrank));
    erg.innerHTML = `
      <div class="card" style="margin-top:14px">
        ${quelleHTML(res, previewUrl)}
        ${res.artikel ? `<h2>${esc(res.artikel.bezeichnung)} ${esc(res.artikel.groesse)}</h2>` : `<div class="alert rot">Artikel nicht im Katalog gefunden.</div>`}
        ${res.artikel && !st.length ? `<div class="alert rot">Kein passendes Stück (Charge/SN) im Lager.</div>` : ""}
        <div class="form" style="margin-bottom:12px">
          <div><label>Grund</label><select id="grund"><option>Verbrauch</option><option>Verfall</option><option>Rücksendung</option><option>Beschädigt</option><option>Korrektur</option></select></div>
          <div><label>Saal / OP-Nr. (keine Patientendaten)</label><input id="info"></div>
        </div>
        ${st.length ? `<div class="tablewrap"><table>
          <tr><th>Schrank</th><th>Charge</th><th>SN</th><th>Verfall</th><th></th></tr>
          ${st.map((b) => `<tr><td>${esc(b.schrank)}</td><td>${esc(b.charge)}</td><td>${esc(b.seriennr)}</td>
            <td>${datum(b.verfall)}</td><td><button data-b="${b.id}">Entnehmen</button></td></tr>`).join("")}
        </table></div>` : ""}
      </div>`;
    erg.querySelectorAll("[data-b]").forEach((btn) => btn.onclick = async () => {
      btn.disabled = true;
      try {
        await api("/api/entnahme", { method: "POST", json: { bestand_id: +btn.dataset.b, grund: document.getElementById("grund").value, info: document.getElementById("info").value, benutzer: benutzer() } });
        toast("Entnahme gebucht");
        if (zurueck) location.hash = zurueck; else viewEntnahme(_m, q);
      } catch (e) { toast(e.message, true); btn.disabled = false; }
    });
  });
}

// ------------------------------------------------------------------ Verfall
async function viewVerfall(_m, q) {
  const tage = +(q.get("tage") || 90);
  const rows = await api(`/api/verfall?tage=${tage}`);
  const h = heute();
  $app.innerHTML = `
    <h1>Verfallsdaten
      <select id="tage" style="width:auto">${[30, 60, 90, 180, 365].map((t) => `<option ${t === tage ? "selected" : ""} value="${t}">nächste ${t} Tage</option>`).join("")}</select>
    </h1>
    ${rows.length ? `<div class="tablewrap"><table>
      <tr><th></th><th>Verfall</th><th>Artikel</th><th>Größe</th><th>Schrank</th><th>Charge</th><th>SN</th></tr>
      ${rows.map((r) => `<tr><td><span class="dot ${r.verfall < h ? "rot" : "gelb"}"></span></td><td><b>${datum(r.verfall)}</b></td>
        <td>${esc(r.hersteller)} ${esc(r.bezeichnung)}</td><td>${esc(r.groesse)}</td><td>${esc(r.schrank)}</td><td>${esc(r.charge)}</td><td>${esc(r.seriennr)}</td></tr>`).join("")}
    </table></div>` : `<div class="card">Keine Implantate mit Verfall in diesem Zeitraum 👍</div>`}`;
  document.getElementById("tage").onchange = (e) => (location.hash = `#/verfall?tage=${e.target.value}`);
}

// ------------------------------------------------------------------ Protokoll
async function viewJournal() {
  const rows = await api("/api/journal?limit=300");
  $app.innerHTML = `<h1>Protokoll</h1><div class="tablewrap"><table>
    <tr><th>Zeit</th><th>Typ</th><th>Artikel</th><th>Schrank</th><th>Details</th><th>Benutzer</th></tr>
    ${rows.map((r) => `<tr><td>${esc(r.ts)}</td><td>${esc(r.typ)}</td><td>${esc(r.bezeichnung)} ${esc(r.groesse)}</td>
      <td>${esc(r.schrank)}</td><td class="small">${esc(r.info)}</td><td>${esc(r.benutzer)}</td></tr>`).join("")}
  </table></div>`;
}

// ------------------------------------------------------------------ Stammdaten
async function viewStammdaten(_m, q) {
  const [schraenke, artikel] = await Promise.all([api("/api/schraenke"), api("/api/artikel")]);
  const sid = +(q.get("schrank") || schraenke[0]?.id || 0);
  const status = sid ? await api(`/api/status?schrank_id=${sid}`) : [];
  const imSchrank = new Set(status.map((r) => r.artikel_id));
  $app.innerHTML = `
    <h1>Stammdaten</h1>
    <h2>Schränke</h2>
    <div class="tablewrap"><table>
      <tr><th>Name</th><th>Standort</th><th>iPad-Link (Kiosk)</th><th></th></tr>
      ${schraenke.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.standort)}</td>
        <td class="small"><code>${esc(location.origin)}/#/schrank/${s.id}?kiosk=1</code></td>
        <td><button class="ghost" data-del-schrank="${s.id}">Löschen</button></td></tr>`).join("")}
    </table></div>
    <div class="row" style="margin-top:10px">
      <input id="s_name" placeholder="Name (z. B. Schrank Trauma 1)" style="max-width:280px">
      <input id="s_standort" placeholder="Standort (z. B. OP-Saal 3)" style="max-width:280px">
      <button id="s_add">Schrank anlegen</button>
    </div>

    <h2>Soll-Bestand je Schrank</h2>
    <div class="row" style="margin-bottom:10px">
      <select id="soll_schrank" style="max-width:320px">${schraenke.map((s) => `<option value="${s.id}" ${s.id === sid ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
    </div>
    ${sid ? `<div class="tablewrap"><table>
      <tr><th></th><th>Artikel</th><th>Größe</th><th>Ist</th><th>Soll</th><th>Mindest (darunter rot)</th><th></th></tr>
      ${status.map((r) => `<tr><td><span class="dot ${r.ampel}"></span></td><td>${esc(r.hersteller)} ${esc(r.bezeichnung)}</td><td>${esc(r.groesse)}</td><td>${r.ist}</td>
        <td><input type="number" min="0" inputmode="numeric" style="width:90px" data-soll="${r.artikel_id}" value="${r.soll}"></td>
        <td><input type="number" min="0" inputmode="numeric" style="width:90px" data-min="${r.artikel_id}" value="${r.mindest}"></td>
        <td><button class="ghost" data-del-soll="${r.artikel_id}">Entfernen</button></td></tr>`).join("")}
    </table></div>
    <div class="row" style="margin-top:10px">
      <select id="soll_artikel" style="max-width:420px"><option value="">Artikel zum Schrank hinzufügen …</option>
        ${artikel.filter((a) => !imSchrank.has(a.id)).map((a) => `<option value="${a.id}">${esc(a.hersteller)} – ${esc(a.bezeichnung)} ${esc(a.groesse)}</option>`).join("")}</select>
      <input id="soll_n" type="number" min="0" value="2" style="width:90px" title="Soll">
      <input id="min_n" type="number" min="0" value="1" style="width:90px" title="Mindest">
      <button id="soll_add">Hinzufügen</button>
    </div>` : ""}

    <h2>Artikelkatalog</h2>
    <div class="tablewrap"><table>
      <tr><th>Hersteller</th><th>Bezeichnung</th><th>Größe</th><th>REF</th><th>GTIN</th><th>Kategorie</th><th></th></tr>
      ${artikel.map((a) => `<tr data-art="${a.id}">
        ${["hersteller", "bezeichnung", "groesse", "ref", "gtin", "kategorie"].map((f) => `<td><input data-f="${f}" value="${esc(a[f])}"></td>`).join("")}
        <td class="row" style="flex-wrap:nowrap"><button class="ghost" data-save-art="${a.id}">Speichern</button><button class="ghost" data-del-art="${a.id}">✕</button></td></tr>`).join("")}
      <tr id="neuArt">${["hersteller", "bezeichnung", "groesse", "ref", "gtin", "kategorie"].map((f) => `<td><input data-f="${f}" placeholder="${f}"></td>`).join("")}
        <td><button id="art_add">Anlegen</button></td></tr>
    </table></div>`;

  const reload = (s = sid) => viewStammdaten(_m, new URLSearchParams(s ? `schrank=${s}` : ""));
  const safe = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

  document.getElementById("s_add").onclick = safe(async () => {
    const name = document.getElementById("s_name").value.trim();
    if (!name) return toast("Name fehlt", true);
    const r = await api("/api/schraenke", { method: "POST", json: { name, standort: document.getElementById("s_standort").value.trim() } });
    toast("Schrank angelegt"); reload(r.id);
  });
  $app.querySelectorAll("[data-del-schrank]").forEach((b) => b.onclick = safe(async () => {
    if (!confirm("Schrank löschen?")) return;
    await api(`/api/schraenke/${b.dataset.delSchrank}`, { method: "DELETE" }); reload(0);
  }));
  const ss = document.getElementById("soll_schrank");
  if (ss) ss.onchange = () => reload(+ss.value);
  const speicherSoll = safe(async (aid) => {
    const soll = +$app.querySelector(`[data-soll="${aid}"]`).value;
    const mindest = +$app.querySelector(`[data-min="${aid}"]`).value;
    await api("/api/soll", { method: "PUT", json: { schrank_id: sid, artikel_id: aid, soll, mindest } });
    toast("Gespeichert");
  });
  $app.querySelectorAll("[data-soll],[data-min]").forEach((i) => i.onchange = () => speicherSoll(+(i.dataset.soll || i.dataset.min)));
  $app.querySelectorAll("[data-del-soll]").forEach((b) => b.onclick = safe(async () => {
    await api(`/api/soll/${sid}/${b.dataset.delSoll}`, { method: "DELETE" }); reload();
  }));
  const sa = document.getElementById("soll_add");
  if (sa) sa.onclick = safe(async () => {
    const aid = +document.getElementById("soll_artikel").value;
    if (!aid) return;
    await api("/api/soll", { method: "PUT", json: { schrank_id: sid, artikel_id: aid, soll: +document.getElementById("soll_n").value, mindest: +document.getElementById("min_n").value } });
    reload();
  });
  const artWerte = (tr) => Object.fromEntries([...tr.querySelectorAll("[data-f]")].map((i) => [i.dataset.f, i.value.trim()]));
  $app.querySelectorAll("[data-save-art]").forEach((b) => b.onclick = safe(async () => {
    const w = artWerte(b.closest("tr")); w.gtin = w.gtin || null;
    await api(`/api/artikel/${b.dataset.saveArt}`, { method: "PUT", json: w }); toast("Gespeichert");
  }));
  $app.querySelectorAll("[data-del-art]").forEach((b) => b.onclick = safe(async () => {
    if (!confirm("Artikel löschen?")) return;
    await api(`/api/artikel/${b.dataset.delArt}`, { method: "DELETE" }); reload();
  }));
  document.getElementById("art_add").onclick = safe(async () => {
    const w = artWerte(document.getElementById("neuArt")); w.gtin = w.gtin || null;
    if (!w.bezeichnung) return toast("Bezeichnung fehlt", true);
    await api("/api/artikel", { method: "POST", json: w }); toast("Artikel angelegt"); reload();
  });
}

// ------------------------------------------------------------------ Benutzer & Start
function benutzerAnzeigen() {
  document.getElementById("benutzerBtn").textContent = "👤 " + (benutzer() || "Name eingeben");
}
document.getElementById("benutzerBtn").onclick = () => {
  const n = prompt("Ihr Name / Kürzel (für das Protokoll):", benutzer());
  if (n !== null) { store.set("benutzer", n.trim()); benutzerAnzeigen(); }
};
benutzerAnzeigen();
api("/api/info").then((i) => (INFO = i)).catch(() => {}).finally(route);
