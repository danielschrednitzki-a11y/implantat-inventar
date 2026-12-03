// Implantat-Inventar – Oberfläche (läuft komplett im Browser; Daten in Supabase, alternativ Excel/Demo)
import { ExcelStore, DemoStore, ampel, normCodes } from "./store.js";
import { SupabaseStore } from "./supabase-store.js";
import LAYOUT_SQL from "../supabase/layout.sql";
import { ladeBild, leseAlleCodes, zaehleKisten, kiZaehlen, zusammenfuehren, codeSchluessel } from "./scan.js";

const $app = document.getElementById("app");
const FARBE = { "grün": "gruen", gelb: "gelb", rot: "rot" };
const TEXT = { "grün": "ok", gelb: "knapp", rot: "fehlt" };
let timer = null;
let neuZeichnen = null; // aktuelle Ansicht neu zeichnen (Live-Aktualisierung)
let CFG = {};
let store;

// ------------------------------------------------------------------ Helfer
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = {
  get(k, d = "") { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const benutzer = () => ls.get("benutzer");
const kiKey = () => ls.get("ki_key");

function toast(msg, err = false, aktion = null) {
  const t = document.getElementById("toast");
  t.innerHTML = `<span>${esc(msg)}</span>${aktion ? `<button type="button">${esc(aktion.text)}</button>` : ""}`;
  if (aktion) t.querySelector("button").onclick = () => { t.className = ""; aktion.fn(); };
  t.className = "show" + (err ? " err" : "") + (aktion ? " aktion" : "");
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = ""), err ? 5000 : aktion ? 7000 : 2500);
}
// Eigene Dialoge statt confirm()/prompt() (funktionieren auch in eingebetteten/gesperrten Browsern).
// Aufbau wie ein iOS-Hinweis: Titel, Text, optional Liste/Eingabe, „Abbrechen“ links, Aktion rechts.
function dialog(text, { eingabe = null, ok = "OK", abbrechen = "Abbrechen", liste = null, mengen = false, knoepfe = null } = {}) {
  return new Promise((resolve) => {
    const [titel, ...rest] = String(text).split("\n");
    const d = document.createElement("div");
    d.className = "dlg";
    d.innerHTML = `<form class="dlg-box" role="alertdialog" aria-modal="true" aria-labelledby="dlgT">
      <div class="dlg-inhalt"><div class="dlg-titel" id="dlgT">${esc(titel)}</div>
      ${rest.length ? `<div class="dlg-text">${esc(rest.join("\n")).replace(/\n/g, "<br>")}</div>` : ""}
      ${liste ? `<ul class="dlg-liste">${liste.map((l, i) => mengen
        ? `<li class="mit-menge"><label for="dlgM${i}">${esc(l)}</label><span class="stepper"><button type="button" data-m="-1" aria-label="weniger">−</button><input id="dlgM${i}" class="dlg-menge" type="number" min="0" max="${Array.isArray(mengen) ? mengen[i] : 999}" inputmode="numeric" value="1"><button type="button" data-m="1" aria-label="mehr">+</button></span></li>`
        : `<li>${esc(l)}</li>`).join("")}</ul>` : ""}
      ${eingabe !== null ? `<input id="dlgInput" value="${esc(eingabe)}" autocomplete="off">` : ""}</div>
      ${knoepfe ? `<div class="dlg-knoepfe senkrecht">${knoepfe.map((k, i) => `<button type="button" data-k="${i}">${esc(k)}</button>`).join("")}<button type="button" data-x class="abbr">${esc(abbrechen)}</button></div>`
        : `<div class="dlg-knoepfe"><button type="button" data-x>${esc(abbrechen)}</button><button type="submit" class="standard">${esc(ok)}</button></div>`}</form>`;
    const taste = (e) => e.key === "Escape" && nein();
    const zu = (wert) => { d.remove(); document.removeEventListener("keydown", taste); resolve(wert); };
    const nein = () => zu(knoepfe || eingabe !== null ? null : false);
    document.addEventListener("keydown", taste);
    // Mengen: Rückgabe als Zahlenliste (gleiche Reihenfolge wie `liste`)
    d.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => {
      const inp = b.parentElement.querySelector("input");
      inp.value = Math.min(+inp.max, Math.max(0, (parseInt(inp.value, 10) || 0) + +b.dataset.m));
    }));
    d.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      zu(mengen ? [...d.querySelectorAll(".dlg-menge")].map((i) => Math.min(+i.max, Math.max(0, parseInt(i.value, 10) || 0)))
        : eingabe !== null ? d.querySelector("input").value.trim() : true);
    };
    d.querySelector("[data-x]").onclick = nein;
    d.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => zu(+b.dataset.k)));
    d.onclick = (e) => { if (e.target === d) nein(); };
    document.body.appendChild(d);
    (mengen ? d.querySelector("[type=submit]") : d.querySelector("input") || d.querySelector("[type=submit]") || d.querySelector("button")).focus();
  });
}

function params() {
  const [path, qs] = (location.hash.slice(1) || "/").split("?");
  return { path, q: new URLSearchParams(qs || "") };
}
const schraenkeAus = (artikel) => [...new Set(artikel.map((a) => a.Schrank || "(ohne Schrank)"))];
const zaehle = (liste) => ({ rot: liste.filter((a) => a.Status === "rot").length, gelb: liste.filter((a) => a.Status === "gelb").length, gruen: liste.filter((a) => a.Status === "grün").length });
const pills = (z) => `<span class="pill rot">${z.rot}</span><span class="pill gelb">${z.gelb}</span><span class="pill gruen">${z.gruen}</span>`;
const artName = (a) => `${a.Bezeichnung} ${a["Größe"] || ""}`.trim();

// ------------------------------------------------------------------ Router
const routes = [
  [/^\/$/, viewUebersicht, "uebersicht"],
  [/^\/schrank\/(.+)$/, viewUebersicht, "uebersicht"],
  [/^\/foto$/, viewFoto, "foto"],
  [/^\/protokoll$/, viewProtokoll, "protokoll"],
  [/^\/einstellungen$/, viewEinstellungen, "einstellungen"],
  [/^\/stammdaten$/, viewStammdaten, "stammdaten"],
];
async function route() {
  clearInterval(timer);
  neuZeichnen = null;
  document.body.classList.remove("mit-leiste");
  const { path, q } = params();
  document.body.classList.toggle("kiosk", q.get("kiosk") === "1");
  for (const [re, fn, nav] of routes) {
    const m = path.match(re);
    if (!m) continue;
    window.scrollTo(0, 0);
    document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === nav));
    try { await fn(m, q); } catch (e) { console.error(e); $app.innerHTML = `<div class="alert rot">Fehler: ${esc(e.message)}</div><button onclick="location.reload()">Neu laden</button>`; }
    return;
  }
  location.hash = "#/";
}
window.addEventListener("hashchange", route);
const autoRefresh = (fn, sek) => {
  neuZeichnen = () => fn().catch(() => {});
  timer = setInterval(() => !document.hidden && fn().catch(() => {}), sek * 1000);
};

// ------------------------------------------------------------------ Übersicht: Liste · Schränke · Kacheln
// Antippen markiert Artikel (grau), „Herausnehmen“/„Hineinlegen“ bucht je 1 Stück.
// „Bearbeiten“: Schubkästen zwischen Schränken bzw. Kacheln im Raster verschieben.
const auswahl = new Set();
let bearbeiten = false;
let ziehtGerade = false;
// Letzte Entnahme (Herausnehmen) – bleibt 10 Minuten widerrufbar, auch nach Ansichtswechsel
let letzteEntnahme = null;
const WIDERRUF_MS = 10 * 60 * 1000;
const ANSICHTEN = { liste: "Liste", schraenke: "Schränke", kacheln: "Kacheln" };
const KACHEL_SPALTEN = 6;
const sortFach = (a, b) => (a.Fach ?? 1e9) - (b.Fach ?? 1e9);
// Link zum SQL Editor des eigenen Supabase-Projekts (Projektkennung aus der URL)
const sqlEditorLink = () => {
  const ref = (CFG.supabaseUrl || "").match(/^https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  return ref ? `https://supabase.com/dashboard/project/${ref}/sql/new` : "https://supabase.com/dashboard";
};
const statusText = (a) => `${TEXT[a.Status]}, ${a.Ist} von ${a.Soll}`;

async function viewUebersicht(m, q) {
  const fest = m?.[1] ? decodeURIComponent(m[1]) : null; // Schrank-Seite bzw. Kiosk am Schrank
  const kiosk = q?.get("kiosk") === "1";
  let artikel = [];
  let suche = "";
  bearbeiten = false;
  const ansicht = () => ls.get("ansicht", "liste");
  const zurueck = encodeURIComponent(location.hash);

  $app.innerHTML = `
    <div class="kopf">
      <div><h1>${fest ? `${kiosk ? "" : `<a href="#/" class="zurueck" aria-label="Zurück zur Übersicht">‹</a>`}${esc(fest)}` : "Übersicht"}</h1>
        <div class="zusammenfassung" id="summe"></div></div>
      ${fest ? `<a class="btn bordered" href="#/foto?modus=eingang&schrank=${encodeURIComponent(fest)}&zurueck=${zurueck}${kiosk ? "&kiosk=1" : ""}">Lieferung erfassen</a>` : ""}
    </div>
    <div class="werkzeuge">
      <div class="segmented" role="tablist" aria-label="Darstellung" id="ansicht">${Object.entries(ANSICHTEN).map(([k, t]) =>
        `<button type="button" role="tab" data-a="${k}">${t}</button>`).join("")}</div>
      <input type="search" id="suche" class="suche" placeholder="Suchen" aria-label="Artikel suchen" autocomplete="off">
      <span class="spacer"></span>
      ${fest || kiosk ? "" : `<button type="button" class="plain" id="export">Bestellliste</button>`}
      ${kiosk ? "" : `<button type="button" class="plain" id="bearbeiten">Bearbeiten</button>`}
    </div>
    <div id="hinweis"></div>
    <div id="inhalt"></div>
    <div class="aktionsleiste" id="leiste" role="toolbar" aria-label="Markierte Artikel">
      <button type="button" class="plain klein" id="aufheben">Auswahl aufheben</button>
      <button type="button" class="bordered klein" id="widerruf" hidden title="Letzte Entnahme widerrufen" aria-label="Letzte Entnahme widerrufen"><span aria-hidden="true">↶</span><span class="wtext"> Widerrufen</span></button>
      <span id="anzahl" class="anzahl" aria-live="polite"></span>
      <button type="button" class="bordered" id="hinein">Hineinlegen</button>
      <button type="button" class="prominent" id="heraus">Herausnehmen</button>
    </div>`;
  document.body.classList.add("mit-leiste");

  const $inhalt = document.getElementById("inhalt");
  const sichtbar = () => artikel.filter((a) => !fest || (a.Schrank || "(ohne Schrank)") === fest);
  const passt = (a) => !suche || `${a.Schrank} ${a.Kategorie} ${a.Hersteller} ${a.Bezeichnung} ${a["Größe"]} ${a.REF} ${a.GTIN}`.toLowerCase().includes(suche);
  const sel = (a) => (auswahl.has(a.ID) ? " markiert" : "");
  const aria = (a) => `role="checkbox" tabindex="0" aria-checked="${auswahl.has(a.ID)}" aria-label="${esc(a.Hersteller + " " + artName(a) + ", " + statusText(a))}"`;

  // ---------------------------------------------------------------- Darstellungen
  const zeichneListe = (liste) => {
    const gruppen = schraenkeAus(liste);
    const gefiltert = liste.filter(passt);
    return `${!fest && gruppen.length > 1 ? `<div class="schrank-chips">${gruppen.map((s) => {
      const l = liste.filter((a) => (a.Schrank || "(ohne Schrank)") === s);
      return `<a class="chip" href="#/schrank/${encodeURIComponent(s)}"><span class="chip-name">${esc(s)}</span>${pills(zaehle(l))}</a>`;
    }).join("")}</div>` : ""}
    ${gruppen.map((s) => {
      const l = gefiltert.filter((a) => (a.Schrank || "(ohne Schrank)") === s);
      if (!l.length) return "";
      return `<section class="gruppe"><h2 class="gruppe-titel">${esc(s)}</h2><div class="liste">${l.map((a) => `
        <div class="zeile${sel(a)}" data-id="${esc(a.ID)}" ${aria(a)}>
          <span class="check" aria-hidden="true"></span>
          <span class="ampel ${FARBE[a.Status]}" aria-hidden="true"></span>
          <div class="zeile-text"><div class="titel">${esc(artName(a))}</div>
            <div class="unter">${esc([a.Hersteller, a.REF && "REF " + a.REF, a.Kategorie].filter(Boolean).join(" · "))}</div></div>
          <div class="menge"><span class="ist">${a.Ist}</span><span class="soll">/ ${a.Soll}</span>
            <div class="status ${FARBE[a.Status]}">${TEXT[a.Status]}</div></div>
        </div>`).join("")}</div></section>`;
    }).join("") || `<div class="leer">${suche ? "Keine Treffer." : "Keine Artikel."}</div>`}`;
  };

  const zeichneSchraenke = (liste) => {
    const namen = fest ? [fest] : schraenkeAus(liste).sort((a, b) => a.localeCompare(b, "de"));
    return `<div class="schraenke${bearbeiten ? " bearbeiten" : ""}">${namen.map((s) => {
      const l = liste.filter((a) => (a.Schrank || "(ohne Schrank)") === s).sort(sortFach);
      return `<div class="schrank-spalte">
        <div class="schrank-kopf"><span class="schrank-name">${esc(s)}</span>${pills(zaehle(l))}</div>
        <div class="korpus" data-drop="${esc(s)}">${l.map((a) => `
          <div class="fach${sel(a)}${passt(a) ? "" : " gedimmt"}" data-id="${esc(a.ID)}" ${aria(a)}>
            <span class="check" aria-hidden="true"></span>
            <span class="ampel ${FARBE[a.Status]}" aria-hidden="true"></span>
            <span class="fach-name">${esc(artName(a))}</span>
            <span class="fach-zahl"><b>${a.Ist}</b>/${a.Soll}<small class="status ${FARBE[a.Status]}">${TEXT[a.Status]}</small></span>
            <span class="griff" aria-hidden="true"></span>
          </div>`).join("") || `<div class="leer klein">leer</div>`}</div>
      </div>`;
    }).join("")}
    ${bearbeiten && !fest ? `<div class="schrank-spalte"><div class="schrank-kopf"><span class="schrank-name muted">Neuer Schrank</span></div>
      <div class="korpus neu" data-drop="__neu">Schubkasten hierher ziehen</div></div>` : ""}</div>`;
  };

  // Kachelpositionen je Schrank: gespeicherte Position, sonst nächste freie Zelle
  const kachelPos = (l) => {
    const belegt = new Set(), pos = new Map();
    for (const a of l) {
      const k = `${a.KachelX},${a.KachelY}`;
      if (Number.isInteger(a.KachelX) && Number.isInteger(a.KachelY) && a.KachelX >= 0 && a.KachelX < KACHEL_SPALTEN && a.KachelY >= 0 && !belegt.has(k)) {
        belegt.add(k); pos.set(a.ID, { x: a.KachelX, y: a.KachelY });
      }
    }
    let i = 0;
    for (const a of l) {
      if (pos.has(a.ID)) continue;
      while (belegt.has(`${i % KACHEL_SPALTEN},${Math.floor(i / KACHEL_SPALTEN)}`)) i++;
      belegt.add(`${i % KACHEL_SPALTEN},${Math.floor(i / KACHEL_SPALTEN)}`);
      pos.set(a.ID, { x: i % KACHEL_SPALTEN, y: Math.floor(i / KACHEL_SPALTEN) });
    }
    return pos;
  };
  const zeichneKacheln = (liste) => {
    const namen = fest ? [fest] : schraenkeAus(liste);
    return namen.map((s) => {
      const l = liste.filter((a) => (a.Schrank || "(ohne Schrank)") === s);
      const pos = kachelPos(l);
      const zeilen = Math.max(1, ...[...pos.values()].map((p) => p.y + 1)) + (bearbeiten ? 1 : 0);
      let zellen = "";
      if (bearbeiten) for (let y = 0; y < zeilen; y++) for (let x = 0; x < KACHEL_SPALTEN; x++)
        zellen += `<div class="zelle" data-x="${x}" data-y="${y}" style="grid-column:${x + 1};grid-row:${y + 1}"></div>`;
      return `<section class="gruppe">${fest ? "" : `<h2 class="gruppe-titel">${esc(s)}</h2>`}
        <div class="kachelraster${bearbeiten ? " bearbeiten" : ""}" data-schrank="${esc(s)}" style="--spalten:${KACHEL_SPALTEN}">${zellen}${l.map((a) => {
          const p = pos.get(a.ID);
          return `<div class="kachel ${FARBE[a.Status]}${sel(a)}${passt(a) ? "" : " gedimmt"}" data-id="${esc(a.ID)}" data-x="${p.x}" data-y="${p.y}"
            style="grid-column:${p.x + 1};grid-row:${p.y + 1}" ${aria(a)}>
            <span class="check" aria-hidden="true"></span>
            <div class="k-hersteller">${esc(a.Hersteller)}</div>
            <div class="k-name">${esc(a.Kategorie ? a.Bezeichnung : "")}</div>
            <div class="k-groesse">${esc(a["Größe"] || (a.Kategorie ? "" : a.Bezeichnung))}</div>
            <div class="k-zahlen"><span class="ist">${a.Ist}</span><span class="soll">/ ${a.Soll}</span></div>
            <div class="status ${FARBE[a.Status]}"><span class="ampel ${FARBE[a.Status]}" aria-hidden="true"></span>${TEXT[a.Status]}</div>
          </div>`;
        }).join("")}</div></section>`;
    }).join("") || `<div class="leer">Keine Artikel.</div>`;
  };

  // ---------------------------------------------------------------- Zeichnen
  const zeichne = () => {
    const liste = sichtbar();
    const a = ansicht();
    for (const id of [...auswahl]) if (!artikel.some((x) => x.ID === id)) auswahl.delete(id);
    document.getElementById("summe").innerHTML = `${pills(zaehle(liste))}<span class="muted">${liste.length} Artikel · Stand ${new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}</span>`;
    document.querySelectorAll("#ansicht [data-a]").forEach((b) => { b.setAttribute("aria-selected", b.dataset.a === a); b.classList.toggle("aktiv", b.dataset.a === a); });
    const $b = document.getElementById("bearbeiten");
    if ($b) { $b.hidden = a === "liste"; $b.textContent = bearbeiten ? "Fertig" : "Bearbeiten"; $b.className = bearbeiten ? "prominent klein" : "plain"; }
    document.getElementById("hinweis").innerHTML = bearbeiten
      ? `<div class="hinweis">${a === "schraenke" ? "Schubkästen ziehen, um sie zu ordnen oder in einen anderen Schrank zu verschieben. Antippen öffnet „Verschieben nach …“." : "Kacheln auf eine freie Stelle ziehen. Auf einer belegten Stelle tauschen die Kacheln den Platz."}
         </div>${store.layoutFehlt ? `<div class="hinweis einrichten"><b>Einmalige Einrichtung nötig:</b> Damit die Anordnung gespeichert werden kann, braucht die Datenbank drei zusätzliche Spalten.
           <ol><li><button type="button" class="bordered klein" id="sqlKopieren">SQL-Befehl kopieren</button></li>
           <li><a href="${esc(sqlEditorLink())}" target="_blank" rel="noopener">Supabase SQL Editor öffnen</a> (mit dem Supabase-Konto anmelden)</li>
           <li>Einfügen (Strg+V) und unten rechts <b>Run</b> klicken – „Success. No rows returned“ ist richtig.</li>
           <li>Diese Seite neu laden.</li></ol></div>` : ""}`
      : !artikel.length ? `<div class="card">Noch keine Artikel. Unter <a href="#/stammdaten">Stammdaten</a> anlegen bzw. eine Liste importieren – oder über <a href="#/foto?modus=eingang">Lieferung</a> per Foto aufnehmen.</div>` : "";
    document.getElementById("sqlKopieren")?.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(LAYOUT_SQL); toast("SQL-Befehl kopiert"); }
      catch { await dialog("Bitte manuell kopieren\nInhalt der Datei supabase/layout.sql aus dem Repository."); }
    });
    $inhalt.innerHTML = a === "schraenke" ? zeichneSchraenke(liste) : a === "kacheln" ? zeichneKacheln(liste) : zeichneListe(liste);
    leiste();
  };
  const leiste = () => {
    const n = auswahl.size;
    document.getElementById("leiste").classList.toggle("versteckt", bearbeiten);
    document.getElementById("anzahl").textContent = n ? `${n} markiert` : "Artikel antippen zum Markieren";
    document.getElementById("anzahl").classList.toggle("leer", !n);
    document.getElementById("heraus").disabled = !n;
    document.getElementById("hinein").disabled = !n;
    document.getElementById("aufheben").hidden = !n;
    document.getElementById("widerruf").hidden = !(letzteEntnahme && Date.now() - letzteEntnahme.zeit < WIDERRUF_MS);
  };
  const laden = async () => {
    if (ziehtGerade) return;
    artikel = await store.artikel();
    zeichne();
  };

  // ---------------------------------------------------------------- Markieren
  const umschalten = (el) => {
    const id = el.dataset.id;
    auswahl.has(id) ? auswahl.delete(id) : auswahl.add(id);
    el.classList.toggle("markiert", auswahl.has(id));
    el.setAttribute("aria-checked", auswahl.has(id));
    leiste();
  };
  $inhalt.addEventListener("click", (e) => {
    const el = e.target.closest("[data-id]");
    if (!el || bearbeiten) return;
    umschalten(el);
  });
  $inhalt.addEventListener("keydown", (e) => {
    const el = e.target.closest("[data-id]");
    if (el && !bearbeiten && (e.key === " " || e.key === "Enter")) { e.preventDefault(); umschalten(el); }
  });
  document.getElementById("aufheben").onclick = () => { auswahl.clear(); zeichne(); };

  const markierte = () => [...auswahl].map((id) => artikel.find((a) => a.ID === id)).filter(Boolean);
  document.getElementById("heraus").onclick = async () => {
    const buchbar = markierte().filter((a) => a.Ist > 0);
    const ohne = auswahl.size - buchbar.length;
    if (!buchbar.length) return toast("Kein Bestand vorhanden – nichts herausgenommen", true);
    const mengen = await dialog(`Artikel herausnehmen\nAnzahl je Artikel wählen (höchstens der vorhandene Bestand).${ohne ? `\n${ohne} Artikel ohne Bestand ${ohne === 1 ? "wird" : "werden"} übersprungen.` : ""}`, {
      liste: buchbar.map((a) => `${artName(a)} – ${a.Schrank} (Bestand ${a.Ist})`), mengen: buchbar.map((a) => a.Ist), ok: "Herausnehmen" });
    if (!mengen) return;
    const buchungen = buchbar.map((a, i) => ({ ArtikelID: a.ID, Menge: -Math.min(mengen[i], a.Ist), Art: "Entnahme", Info: "Übersicht" })).filter((b) => b.Menge < 0);
    if (!buchungen.length) return toast("Anzahl 0 – nichts gebucht", true);
    try {
      await store.buchen(buchungen);
      auswahl.clear();
      await laden();
      const stueck = buchungen.reduce((n, b) => n - b.Menge, 0);
      letzteEntnahme = { buchungen, zeit: Date.now(), namen: buchungen.map((b) => { const a = artikel.find((x) => x.ID === b.ArtikelID); return `${-b.Menge} × ${a ? artName(a) : b.ArtikelID}`; }) };
      leiste();
      toast(`${stueck} Stück herausgenommen (${buchungen.length} Artikel)`, false, { text: "Widerrufen", fn: () => widerrufen(false) });
    } catch (e) { toast(e.message, true); }
  };
  // Entnahme zurückbuchen (Korrekturbuchung, Protokoll bleibt vollständig)
  const widerrufen = async (fragen = true) => {
    const l = letzteEntnahme;
    if (!l) return;
    if (fragen && !(await dialog("Letzte Entnahme widerrufen?\nDiese Artikel werden wieder dem Bestand zugebucht:", { liste: l.namen, ok: "Widerrufen" }))) return;
    try {
      await store.buchen(l.buchungen.map((b) => ({ ArtikelID: b.ArtikelID, Menge: -b.Menge, Art: "Korrektur", Info: "Entnahme widerrufen" })));
      letzteEntnahme = null;
      await laden();
      toast("Entnahme widerrufen");
    } catch (e) { toast(e.message, true); }
  };
  document.getElementById("widerruf").onclick = () => widerrufen(true);
  document.getElementById("hinein").onclick = async () => {
    const liste = markierte();
    const mengen = await dialog("Haben Sie wirklich diese Artikel hineingelegt?\nBitte die Anzahl je Artikel prüfen.", {
      liste: liste.map((a) => `${artName(a)} – ${a.Schrank}`), mengen: true, ok: "Hineinlegen" });
    if (!mengen) return;
    const buchungen = liste.map((a, i) => ({ ArtikelID: a.ID, Menge: mengen[i], Art: "Eingang", Info: "Übersicht" })).filter((b) => b.Menge > 0);
    if (!buchungen.length) return toast("Anzahl 0 – nichts gebucht", true);
    try {
      await store.buchen(buchungen);
      auswahl.clear();
      await laden();
      const stueck = buchungen.reduce((n, b) => n + b.Menge, 0);
      toast(`${stueck} Stück hineingelegt (${buchungen.length} Artikel)`);
    } catch (e) { toast(e.message, true); }
  };

  // ---------------------------------------------------------------- Werkzeugleiste
  document.querySelectorAll("#ansicht [data-a]").forEach((b) => (b.onclick = () => {
    ls.set("ansicht", b.dataset.a);
    if (b.dataset.a === "liste") bearbeiten = false;
    zeichne();
  }));
  document.getElementById("suche").oninput = (e) => { suche = e.target.value.trim().toLowerCase(); zeichne(); };
  const $bearb = document.getElementById("bearbeiten");
  if ($bearb) {
    $bearb.hidden = !store.layoutSpeichern;
    $bearb.onclick = () => { bearbeiten = !bearbeiten; zeichne(); };
  }
  document.getElementById("export")?.addEventListener("click", () => csvHerunterladen("bestellliste.csv",
    [["Schrank", "Kategorie", "Hersteller", "Bezeichnung", "Größe", "REF", "GTIN", "Soll", "Ist", "Fehlend", "Status"],
     ...artikel.filter((a) => a.Ist < a.Soll).map((a) => [a.Schrank, a.Kategorie, a.Hersteller, a.Bezeichnung, a["Größe"], a.REF, a.GTIN, a.Soll, a.Ist, a.Soll - a.Ist, a.Status])]));

  // ---------------------------------------------------------------- Anordnen (Bearbeiten)
  const speichern = async (aenderungen, vorher, meldung) => {
    // sofort lokal übernehmen, dann speichern; mit Widerrufen
    const anwenden = (l) => l.forEach((x) => Object.assign(artikel.find((a) => a.ID === x.ID) || {}, x));
    anwenden(aenderungen);
    zeichne();
    try {
      await store.layoutSpeichern(aenderungen);
      toast(meldung, false, { text: "Widerrufen", fn: async () => {
        anwenden(vorher); zeichne();
        try { await store.layoutSpeichern(vorher); } catch (e) { toast(e.message, true); }
      } });
    } catch (e) { toast(e.message, true); await laden(); }
  };
  const merke = (ids, felder) => ids.map((id) => {
    const a = artikel.find((x) => x.ID === id);
    return Object.fromEntries([["ID", id], ...felder.map((f) => [f, a[f] ?? null])]);
  });

  // Schubkasten in Schrank `ziel` vor `vorId` (oder ans Ende) legen
  const fachVerschieben = async (id, ziel, vorId = null) => {
    if (ziel === "__neu") {
      ziel = (await dialog("Neuer Schrank\nWie soll der Schrank heißen?", { eingabe: "", ok: "Anlegen" }))?.trim();
      if (!ziel) return;
    }
    const a = artikel.find((x) => x.ID === id);
    const quelle = a.Schrank || "(ohne Schrank)";
    const inSchrank = (s) => artikel.filter((x) => (x.Schrank || "(ohne Schrank)") === s && x.ID !== id).sort(sortFach);
    const zielListe = inSchrank(ziel);
    const i = vorId ? zielListe.findIndex((x) => x.ID === vorId) : -1;
    zielListe.splice(i < 0 ? zielListe.length : i, 0, a);
    const neu = zielListe.map((x, n) => ({ ID: x.ID, Fach: n, ...(x.ID === id ? { Schrank: ziel } : {}) }));
    if (quelle !== ziel) inSchrank(quelle).forEach((x, n) => neu.push({ ID: x.ID, Fach: n }));
    const vorher = merke(neu.map((x) => x.ID), ["Fach"]).map((x) => (x.ID === id ? { ...x, Schrank: a.Schrank } : x));
    await speichern(neu, vorher, quelle === ziel ? "Reihenfolge geändert" : `„${artName(a)}“ nach „${ziel}“ verschoben`);
  };

  const kachelVerschieben = async (id, schrank, x, y) => {
    const l = artikel.filter((a) => (a.Schrank || "(ohne Schrank)") === schrank);
    const pos = kachelPos(l);
    const alt = pos.get(id);
    if (alt.x === x && alt.y === y) return;
    const andere = l.find((a) => a.ID !== id && pos.get(a.ID).x === x && pos.get(a.ID).y === y);
    pos.set(id, { x, y });
    if (andere) pos.set(andere.ID, alt);
    // alle Positionen des Schranks festschreiben, damit nichts nachrutscht
    const neu = l.map((a) => ({ ID: a.ID, KachelX: pos.get(a.ID).x, KachelY: pos.get(a.ID).y }))
      .filter((n) => { const a = l.find((z) => z.ID === n.ID); return a.KachelX !== n.KachelX || a.KachelY !== n.KachelY; });
    await speichern(neu, merke(neu.map((n) => n.ID), ["KachelX", "KachelY"]), andere ? "Kacheln getauscht" : "Kachel verschoben");
  };

  // Ziehen mit Maus, Stift oder Finger (Pointer Events); kurzes Antippen = Menü
  $inhalt.addEventListener("pointerdown", (e) => {
    if (!bearbeiten || e.button > 0) return;
    const el = e.target.closest(".fach, .kachel");
    if (!el) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    let geist = null, ziel = null;
    const istFach = el.classList.contains("fach");
    const aufraeumen = () => document.querySelectorAll(".ziel, .einf-davor, .einf-ende").forEach((z) => z.classList.remove("ziel", "einf-davor", "einf-ende"));
    const finde = (x, y) => {
      const unter = document.elementFromPoint(x, y);
      if (istFach) {
        const korpus = unter?.closest("[data-drop]");
        if (!korpus) return null;
        // erster Schubkasten, dessen Mitte unterhalb des Zeigers liegt
        const vor = [...korpus.querySelectorAll(".fach")].find((f) => f !== el && y < f.getBoundingClientRect().top + f.getBoundingClientRect().height / 2) || null;
        return { schrank: korpus.dataset.drop, korpus, vor };
      }
      const raster = el.closest(".kachelraster");
      const z = unter?.closest(".zelle, .kachel");
      if (!z || z.closest(".kachelraster") !== raster) return null;
      return { schrank: raster.dataset.schrank, x: +z.dataset.x, y: +z.dataset.y };
    };
    const zeige = (t) => {
      aufraeumen();
      if (!t) return;
      if (istFach) {
        // Einfügemarke ohne Layoutverschiebung
        if (t.vor) t.vor.classList.add("einf-davor"); else t.korpus.classList.add("einf-ende");
      } else {
        el.closest(".kachelraster").querySelector(`.zelle[data-x="${t.x}"][data-y="${t.y}"]`)?.classList.add("ziel");
      }
    };
    const bewegen = (ev) => {
      if (!geist) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 8) return;
        geist = el.cloneNode(true);
        geist.classList.add("geist");
        geist.style.cssText = `width:${r.width}px;height:${r.height}px`;
        document.body.appendChild(geist);
        el.classList.add("zieht");
        ziehtGerade = true;
      }
      geist.style.transform = `translate(${ev.clientX - dx}px, ${ev.clientY - dy}px) scale(1.04)`;
      if (ev.clientY < 70) scrollBy(0, -12); else if (ev.clientY > innerHeight - 70) scrollBy(0, 12);
      const hs = el.closest(".schraenke");
      if (hs) { const b = hs.getBoundingClientRect(); if (ev.clientX < b.left + 40) hs.scrollLeft -= 12; else if (ev.clientX > b.right - 40) hs.scrollLeft += 12; }
      ziel = finde(ev.clientX, ev.clientY);
      zeige(ziel);
    };
    const ende = async (ev) => {
      removeEventListener("pointermove", bewegen);
      removeEventListener("pointerup", ende);
      removeEventListener("pointercancel", ende);
      if (!geist) {
        if (ev.type === "pointerup" && istFach) {
          // Alternative zum Ziehen: Menü
          const namen = schraenkeAus(artikel).filter((s) => s !== (artikel.find((a) => a.ID === el.dataset.id)?.Schrank || "(ohne Schrank)"));
          const wahl = await dialog(`Verschieben nach …\n${el.querySelector(".fach-name").textContent}`, { knoepfe: [...namen, "Neuer Schrank …"] });
          if (wahl !== null) await fachVerschieben(el.dataset.id, wahl < namen.length ? namen[wahl] : "__neu");
        }
        return;
      }
      geist.remove();
      el.classList.remove("zieht");
      aufraeumen();
      ziehtGerade = false;
      if (!ziel || ev.type !== "pointerup") return zeichne();
      if (istFach) await fachVerschieben(el.dataset.id, ziel.schrank, ziel.vor?.dataset.id || null);
      else await kachelVerschieben(el.dataset.id, ziel.schrank, ziel.x, ziel.y);
    };
    addEventListener("pointermove", bewegen);
    addEventListener("pointerup", ende);
    addEventListener("pointercancel", ende);
  });

  await laden();
  autoRefresh(laden, 60);
}

// ------------------------------------------------------------------ Lieferung per Foto (mehrere Kisten) / Inventur
async function viewFoto(_m, q) {
  const modus = q.get("modus") || "eingang";
  const zurueck = q.get("zurueck");
  const artikel = await store.artikel();
  const schraenke = schraenkeAus(artikel);
  const schrank = q.get("schrank") || ls.get("letzter_schrank") || schraenke[0] || "";
  const link = (mo) => { const p = new URLSearchParams(q); p.set("modus", mo); return "#/foto?" + p; };
  const TITEL = { eingang: "Lieferung", entnahme: "Entnahme", inventur: "Inventur" };

  $app.innerHTML = `
    <h1>${zurueck ? `<a class="zurueck" href="${esc(zurueck)}" aria-label="Zurück">‹</a>` : ""}${TITEL[modus]}</h1>
    <div class="row" style="margin-bottom:14px">
      <div class="segmented" role="tablist">${["eingang", "inventur"].concat(modus === "entnahme" ? ["entnahme"] : []).map((mo) => `<a role="tab" href="${link(mo)}" class="${mo === modus ? "aktiv" : ""}" aria-selected="${mo === modus}">${TITEL[mo]}</a>`).join("")}</div>
      <select id="schrank" style="max-width:320px">${schraenke.map((s) => `<option ${s === schrank ? "selected" : ""}>${esc(s)}</option>`).join("")}<option value="__neu">➕ Neuer Schrank …</option></select>
    </div>
    <div class="card kamera">
      <div class="kamera-symbol" aria-hidden="true"></div>
      <div><b>${modus === "inventur" ? "Fach/Schrank fotografieren" : "Kisten fotografieren"}</b><br>
        <span class="muted small">Kisten nebeneinander legen, <b>Beschriftung nach oben</b>, Barcodes sichtbar, möglichst von oben ohne Spiegelung.
        ${modus === "inventur" ? "<br>Inventur: Die gezählte Menge ersetzt den Ist-Bestand der erkannten Artikel." : ""}</span></div>
      <label class="btn big" for="foto">Foto aufnehmen</label>
      <input type="file" id="foto" accept="image/*" capture="environment">
      <label class="ghost btn" for="fotoAlbum" style="min-height:40px">aus Fotos wählen</label>
      <input type="file" id="fotoAlbum" accept="image/*">
      ${store instanceof DemoStore ? `<button class="ghost" id="beispiel" style="min-height:40px">Mit Beispielfoto testen (7 Kisten)</button>` : ""}
      <span class="muted small">${kiKey() ? "Barcode + KI-Zählung aktiv" : "Nur Barcode-Erkennung (KI unter Einstellungen aktivierbar)"}</span>
    </div>
    <div id="ergebnis"></div>`;

  const $schrank = document.getElementById("schrank");
  $schrank.onchange = async () => {
    if ($schrank.value === "__neu") {
      const n = await dialog("Name des neuen Schranks:", { eingabe: "" });
      if (n?.trim()) { $schrank.insertAdjacentHTML("afterbegin", `<option selected>${esc(n.trim())}</option>`); }
      else $schrank.value = schrank;
    }
    ls.set("letzter_schrank", $schrank.value);
  };
  const erg = document.getElementById("ergebnis");
  const status = (t) => (erg.innerHTML = `<div class="card row" style="margin-top:14px"><div class="spinner"></div> ${esc(t)}</div>`);

  const verarbeite = async (datei) => {
    if (!datei) return;
    try {
      status("Bild wird geladen …");
      const canvas = await ladeBild(datei);
      const funde = await leseAlleCodes(canvas, status);
      const kisten = zaehleKisten(funde);
      const sKat = artikel.filter((a) => a.Schrank === $schrank.value);
      // Katalog: Artikel des gewählten Schranks zuerst (gleiche GTIN kann in mehreren Schränken liegen)
      const katalog = [...sKat, ...artikel.filter((a) => a.Schrank !== $schrank.value)];
      let ki = null, kiFehler = "";
      if (kiKey()) {
        status(`${kisten.reduce((n, k) => n + k.anzahl, 0)} Barcodes gefunden – KI zählt die Kisten …`);
        try { ki = await kiZaehlen(canvas, katalog, kiKey(), CFG.kiModell, kisten); } catch (e) { kiFehler = e.message; }
      }
      const zeilen = zusammenfuehren(kisten, ki, katalog);
      zeigeErgebnis(canvas, funde, zeilen, ki, kiFehler);
    } catch (e) {
      console.error(e);
      erg.innerHTML = `<div class="alert rot">Fehler bei der Erkennung: ${esc(e.message)}</div>`;
    }
  };
  for (const id of ["foto", "fotoAlbum"]) {
    const inp = document.getElementById(id);
    inp.onchange = () => { verarbeite(inp.files[0]); inp.value = ""; };
  }
  document.getElementById("beispiel")?.addEventListener("click", async () => {
    status("Beispielfoto wird geladen …");
    try { verarbeite(await (await fetch("beispiel-kisten.jpg")).blob()); } catch (e) { toast(e.message, true); }
  });

  function zeigeErgebnis(canvas, funde, zeilen, ki, kiFehler) {
    // Vorschau mit Markierung der gelesenen Codes
    // Vorschau: jeder gelesene Code bekommt die Nummer seiner Zeile in der Liste unten
    const pv = document.createElement("canvas");
    const f = Math.min(1, 1200 / Math.max(canvas.width, canvas.height));
    pv.width = canvas.width * f; pv.height = canvas.height * f;
    const rohZeile = (fund) => { const k = codeSchluessel(fund.text); return k ? zeilen.findIndex((z) => z.keys?.includes(k)) : -1; };
    // Vorschlag „Zweit-Code“: Liegen alle Codes einer unbekannten Zeile jeweils direkt neben Codes derselben
    // anderen Zeile (gleiche Anzahl), sind es vermutlich weitere Codes auf denselben Kisten.
    {
      const nahe = 0.18 * Math.max(canvas.width, canvas.height);
      const mitZeile = funde.map((fd) => ({ fd, i: rohZeile(fd) })).filter((x) => x.i >= 0);
      zeilen.forEach((z, i) => {
        if (z.artikel || z.ki !== null) return;
        const eigene = mitZeile.filter((x) => x.i === i);
        if (!eigene.length) return;
        const ziele = eigene.map(({ fd }) => {
          let best = null, d = Infinity;
          for (const x of mitZeile) if (x.i !== i) { const e = Math.hypot(x.fd.x - fd.x, x.fd.y - fd.y); if (e < d) { d = e; best = x.i; } }
          return d < nahe ? best : null;
        });
        const c = ziele[0];
        if (c !== null && c < i && ziele.every((t) => t === c) && zeilen[c].zweitVon === undefined && z.barcode <= Math.max(zeilen[c].barcode, zeilen[c].ki ?? 0)) {
          z.zweitVon = c; z.ignorieren = false;
          // Artikelnummer aus dem Zweit-Code (z. B. HIBC) für den neuen Artikel übernehmen
          if (!zeilen[c].artikel && zeilen[c].neu && !zeilen[c].neu.REF && z.neu?.REF) zeilen[c].neu.REF = z.neu.REF;
        }
      });
    }
    // Zeile, zu der ein Code im Foto gezählt wird (Zweit-Codes zeigen die Nummer ihrer Hauptzeile)
    const wahl = (i) => erg.querySelector(`tr[data-i="${i}"] .art`)?.value ?? "";
    const zeileVon = (fund) => {
      let i = rohZeile(fund);
      for (let n = 0; i >= 0 && wahl(i).startsWith("__zu:") && n < 5; n++) i = +wahl(i).slice(5);
      return i;
    };
    const zeichneVorschau = () => {
      const g = pv.getContext("2d");
      g.drawImage(canvas, 0, 0, pv.width, pv.height);
      const ign = new Set([...erg.querySelectorAll("tr.ignoriert:not(.zweit)")].map((tr) => +tr.dataset.i));
      const rad = Math.max(14, Math.round(Math.max(pv.width, pv.height) / 55));
      for (const fund of funde) {
        const i = zeileVon(fund);
        const x = fund.x * f, y = fund.y * f;
        const farbe = i < 0 || ign.has(i) ? "#8e8e93" : "#0071e3";
        g.lineWidth = 3; g.strokeStyle = farbe;
        g.beginPath(); g.arc(x, y, Math.min(40, Math.max(12, fund.r * f * 1.1)), 0, 7); g.stroke();
        // Nummern-Plakette oben links am Code
        const px = x - rad * 1.2, py = y - rad * 1.2;
        g.fillStyle = farbe; g.beginPath(); g.arc(px, py, rad, 0, 7); g.fill();
        g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke();
        g.fillStyle = "#fff"; g.font = `700 ${Math.round(rad * 1.15)}px -apple-system, "Segoe UI", sans-serif`;
        g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText(i < 0 ? "?" : String(i + 1), px, py + 1);
      }
    };
    const summeB = zeilen.reduce((n, z) => n + z.barcode, 0);
    const anzIgn = zeilen.filter((z) => z.ignorieren).length;
    const anzZweit = zeilen.filter((z) => z.zweitVon !== undefined).length;
    const optionen = (z, i) => `<option value="">＋ Neu anlegen</option><option value="__ign" ${z.ignorieren ? "selected" : ""}>Ignorieren</option>
      ${zeilen.length > 1 ? `<optgroup label="Weiterer Code auf derselben Kiste wie">${zeilen.map((_, j) => j === i ? "" :
        `<option value="__zu:${j}" ${z.zweitVon === j ? "selected" : ""}>Zweit-Code von Zeile ${j + 1}</option>`).join("")}</optgroup>` : ""}
      <optgroup label="Vorhandener Artikel">` +
      artikel.map((a) => `<option value="${esc(a.ID)}" ${!z.ignorieren && z.zweitVon === undefined && z.artikel?.ID === a.ID ? "selected" : ""}>${esc(a.Hersteller)} ${esc(artName(a))}${a.REF ? " · REF " + esc(a.REF) : ""} · ${esc(a.Schrank)}</option>`).join("") + `</optgroup>`;
    // Spalten wie in den Stammdaten (Breiten in %)
    const SP = [["Erkannt", 11], ["Zuordnung", 19], ["Hersteller", 10], ["Bezeichnung *", 17], ["Größe", 9], ["REF", 9], ["Kategorie", 11], ["Soll", 6],
      [modus === "inventur" ? "Gezählt" : "Menge", 7], ...(modus === "inventur" ? [["Ist bisher", 6]] : [])];
    const summeSp = SP.reduce((n, [, w]) => n + w, 0);
    const FELDER = ["Hersteller", "Bezeichnung", "Größe", "REF", "Kategorie", "Soll"];
    const werte = (z, a) => a ? { Hersteller: a.Hersteller, Bezeichnung: a.Bezeichnung, "Größe": a["Größe"], REF: a.REF, Kategorie: a.Kategorie, Soll: a.Soll }
      : { ...z.neu, Kategorie: z.neu?.Kategorie || "", Soll: z.neu?.Soll ?? Math.max(1, z.menge) };

    erg.innerHTML = `
      <div class="card" style="margin-top:14px">
        <div class="row" style="align-items:flex-start;gap:18px">
          <div class="bildwrap" id="pv"></div>
          <div style="flex:1;min-width:240px">
            <div class="row" style="gap:6px">${ki ? `<span class="quelle">KI: ${ki.kisten_gesamt} Kisten</span>` : ""}<span class="quelle">${summeB} Codes gelesen</span></div>
            ${ki?.hinweis ? `<div class="muted small" style="margin-top:6px">${esc(ki.hinweis)}</div>` : ""}
            ${kiFehler ? `<div class="alert gelb small">KI nicht verfügbar: ${esc(kiFehler)}</div>` : ""}
            ${anzIgn ? `<div class="muted small" style="margin-top:6px">${anzIgn} Code(s) konnte die KI keiner Kiste zuordnen – vermutlich Zweit-Codes derselben Packungen. Sie stehen unten auf „Ignorieren“.</div>` : ""}
            ${anzZweit ? `<div class="muted small" style="margin-top:6px">${anzZweit} Code(s) liegen jeweils auf denselben Kisten wie ein anderer Code und sind als „Zweit-Code“ vorgeschlagen. Sie werden beim Artikel gespeichert, aber nicht extra gezählt.</div>` : ""}
            ${!ki && zeilen.some((z) => !z.artikel && z.zweitVon === undefined) ? `<div class="muted small" style="margin-top:6px">Auf einer Kiste stehen oft mehrere Codes. Gehört eine Zeile zur selben Kiste wie eine andere, unter Zuordnung „Zweit-Code von Zeile …“ wählen – die App merkt sich das für die nächsten Fotos.</div>` : ""}
            ${zeilen.length || funde.length ? `<ul class="legende-foto" aria-label="Legende">
              <li><span class="lg-nr">1</span> Code gehört zu Zeile 1 der Liste und wird gebucht</li>
              <li><span class="lg-nr">1</span> auch bei Zweit-Codes: Code gehört zur selben Kiste wie Zeile 1</li>
              <li><span class="lg-nr grau">4</span> Zeile steht auf „Ignorieren“ – wird nicht gebucht</li>
              <li><span class="lg-nr grau">?</span> Code ohne Artikelnummer (z. B. nur Charge/Verfall) – wird nicht gezählt</li>
              <li><span class="badge ki">KI 2</span> von der KI gezählte Kisten</li>
              <li><span class="badge">Code 3</span> gelesene Barcodes (eine Kiste trägt oft mehrere)</li>
              <li><span class="badge neu">unsicher</span> KI ist sich nicht sicher – bitte prüfen</li>
              <li class="muted">Foto antippen zum Vergrößern</li>
            </ul>` : ""}
            ${!zeilen.length ? `<div class="alert rot">Nichts erkannt. Näher heran, ohne Spiegelung, Barcodes scharf fotografieren.</div>` : ""}
          </div>
        </div>
        ${zeilen.length ? `
        <h2>Bitte prüfen</h2>
        <div class="tablewrap"><table class="stamm erg">
          <colgroup>${SP.map(([, w]) => `<col style="width:${(w * 100 / summeSp).toFixed(2)}%">`).join("")}</colgroup>
          <tr>${SP.map(([t]) => `<th>${t}</th>`).join("")}</tr>
          ${zeilen.map((z, i) => {
            const zweit = z.zweitVon !== undefined;
            const aus = z.ignorieren || zweit;
            const w = werte(z, aus ? null : z.artikel);
            const fest = !!z.artikel && !aus;
            return `
            <tr data-i="${i}" class="${aus ? "ignoriert" : ""}${zweit ? " zweit" : ""}">
              <td class="erkannt"><span class="nr" aria-label="Nummer im Foto">${i + 1}</span>${z.ki !== null ? `<span class="badge ki">KI ${z.ki}</span>` : ""}${z.barcode ? `<span class="badge">Code ${z.barcode}</span>` : ""}
                ${z.sicherheit && z.sicherheit !== "hoch" ? `<span class="badge neu">unsicher</span>` : ""}
                ${z.keys?.length ? `<div class="codes">${z.keys.map((k) => esc(k.replace(/^REF:/, "REF "))).join("<br>")}</div>` : ""}</td>
              <td><select class="art" aria-label="Zuordnung">${optionen(z, i)}</select>
                ${z.artikel && !aus && z.artikel.Schrank !== $schrank.value ? `<div class="small" style="color:var(--gelb-text)">liegt in „${esc(z.artikel.Schrank)}“</div>` : ""}</td>
              ${FELDER.map((f) => `<td><input data-f="${f}" value="${esc(w[f])}" title="${esc(w[f])}" ${f === "Soll" ? 'type="number" min="0" inputmode="numeric"' : ""} ${fest || aus ? "disabled" : ""}></td>`).join("")}
              <td><input class="menge" type="number" min="0" inputmode="numeric" value="${aus ? 0 : z.menge}" ${aus ? "disabled" : ""} aria-label="Menge"></td>
              ${modus === "inventur" ? `<td class="zahl">${z.artikel ? z.artikel.Ist : "–"}</td>` : ""}
            </tr>`;
          }).join("")}
        </table></div>
        ${zeilen.some((z) => z.keys?.length) ? `<p class="muted small">Alle gelesenen Codes einer Kiste (inkl. Zweit-Codes) werden beim Artikel gespeichert – beim nächsten Foto wird die Kiste automatisch erkannt und nur einmal gezählt, auch ohne KI.</p>` : ""}
        <div class="row" style="margin-top:16px">
          <button class="big" id="buchen">${modus === "eingang" ? "Lieferung einbuchen" : modus === "entnahme" ? "Entnahme buchen" : "Inventur übernehmen"}</button>
          <button class="ghost" id="verwerfen">Verwerfen</button>
        </div>` : ""}
      </div>`;
    document.getElementById("pv").appendChild(pv);
    pv.title = "Antippen zum Vergrößern";
    pv.onclick = () => pv.classList.toggle("gross");
    zeichneVorschau();
    erg.querySelectorAll("tr[data-i]").forEach((tr) => {
      const z = zeilen[+tr.dataset.i];
      const sel = tr.querySelector(".art");
      sel.onchange = () => {
        const v = sel.value, zweit = v.startsWith("__zu:"), ign = v === "__ign" || zweit, a = artikel.find((x) => x.ID === v);
        const w = werte(z, a);
        tr.classList.toggle("ignoriert", ign);
        tr.classList.toggle("zweit", zweit);
        zeichneVorschau();
        tr.querySelectorAll("[data-f]").forEach((inp) => { inp.value = w[inp.dataset.f] ?? ""; inp.disabled = ign || !!a; });
        const m = tr.querySelector(".menge");
        m.disabled = ign;
        m.value = ign ? 0 : z.menge;
      };
    });
    document.getElementById("verwerfen")?.addEventListener("click", () => (erg.innerHTML = ""));
    document.getElementById("buchen")?.addEventListener("click", async (ev) => {
      ev.target.disabled = true;
      try {
        // Erst alles prüfen, dann schreiben (keine halb angelegten Artikel)
        for (const tr of erg.querySelectorAll("tr[data-i]")) {
          const menge = +tr.querySelector(".menge").value || 0;
          if (!tr.querySelector(".art").value && menge && !tr.querySelector('[data-f="Bezeichnung"]').value.trim()) {
            tr.querySelector('[data-f="Bezeichnung"]').focus();
            throw new Error("Bei neuen Artikeln fehlt die Bezeichnung");
          }
        }
        const buchungen = [];
        const ziel = $schrank.value;
        let aktuell = null;
        // Zweit-Codes ihrer Hauptzeile zuschlagen (auch über mehrere Stufen)
        const zusatz = zeilen.map(() => []);
        zeilen.forEach((z, i) => {
          let j = i;
          for (let n = 0; wahl(j).startsWith("__zu:") && n < 5; n++) j = +wahl(j).slice(5);
          if (j !== i) zusatz[j].push(...(z.keys || []));
        });
        for (const tr of erg.querySelectorAll("tr[data-i]")) {
          const i = +tr.dataset.i, z = zeilen[i];
          const menge = +tr.querySelector(".menge").value || 0;
          let id = tr.querySelector(".art").value;
          if (id === "__ign" || id.startsWith("__zu:")) continue;
          const codes = [...(z.keys || []), ...zusatz[i]];
          if (!id) {
            if (!menge) continue;
            const w = Object.fromEntries([...tr.querySelectorAll("[data-f]")].map((i) => [i.dataset.f, i.value.trim()]));
            id = await store.neuerArtikel({ ...w, Schrank: ziel, GTIN: normCodes(codes.join(" ")), Soll: +w.Soll || 0, Mindest: 1 });
          } else if (codes.length) {
            // alle Codes der Kiste beim Artikel merken – beim nächsten Foto werden sie automatisch erkannt
            const a = artikel.find((x) => x.ID === id);
            const neu = a && normCodes(`${a.GTIN || ""} ${codes.join(" ")}`);
            if (a && neu !== normCodes(a.GTIN)) await store.gtinLernen(a, neu);
          }
          if (modus === "inventur") {
            aktuell ||= await store.artikel();
            const ist = aktuell.find((x) => x.ID === id)?.Ist || 0;
            if (menge !== ist) buchungen.push({ ArtikelID: id, Menge: menge - ist, Art: "Inventur", Info: `gezählt ${menge} (vorher ${ist}) per Foto` });
          } else if (menge) {
            buchungen.push({ ArtikelID: id, Menge: modus === "eingang" ? menge : -menge, Art: modus === "eingang" ? "Eingang" : "Entnahme", Info: "per Foto" });
          }
        }
        await store.buchen(buchungen);
        ls.set("letzter_schrank", ziel);
        toast(`${buchungen.length} Position(en) gebucht`);
        if (zurueck) location.hash = zurueck; else erg.innerHTML = `<div class="alert gruen">Gebucht. Nächstes Foto möglich.</div>`;
      } catch (e) { toast(e.message, true); ev.target.disabled = false; }
    });
  }
}

// ------------------------------------------------------------------ Protokoll
async function viewProtokoll() {
  const [buch, artikel] = await Promise.all([store.buchungen(300), store.artikel()]);
  const art = Object.fromEntries(artikel.map((a) => [a.ID, a]));
  $app.innerHTML = `<h1>Protokoll <span class="muted small">(letzte 300 Buchungen)</span></h1><div class="tablewrap"><table>
    <tr><th>Zeit</th><th>Art</th><th>Menge</th><th>Artikel</th><th>Schrank</th><th>Benutzer</th><th>Info</th></tr>
    ${buch.map((b) => { const a = art[b.ArtikelID]; return `<tr><td>${esc(b.Zeitpunkt)}</td><td>${esc(b.Art)}</td>
      <td><b>${b.Menge > 0 ? "+" : ""}${esc(b.Menge)}</b></td><td>${a ? esc(a.Hersteller + " " + artName(a)) : esc(b.ArtikelID)}</td>
      <td>${esc(a?.Schrank)}</td><td>${esc(b.Benutzer)}</td><td class="small">${esc(b.Info)}</td></tr>`; }).join("")}
  </table></div>`;
}

// ------------------------------------------------------------------ Einstellungen
async function viewEinstellungen() {
  const artikel = await store.artikel();
  const basis = location.origin + location.pathname;
  $app.innerHTML = `
    <h1>Einstellungen</h1>
    <div class="card">
      <h2 style="margin-top:0">Datenquelle</h2>
      <p>${esc(store.name)}${store.dateiname ? ` – <b>${esc(store.dateiname)}</b>` : ""}${store.konto ? ` · angemeldet als ${esc(store.konto)}` : ""}</p>
      ${store instanceof DemoStore ? `<button class="ghost" id="demoReset">Demo-Daten zurücksetzen</button>` : ""}
      ${store.logout ? `<button class="ghost" id="logout">Abmelden</button>` : ""}
    </div>
    <div class="card" style="margin-top:14px">
      <h2 style="margin-top:0">Dieses Gerät</h2>
      <div class="form">
        <div><label>Name / Kürzel (Protokoll)</label><input id="name" value="${esc(benutzer())}"></div>
        <div><label>KI-Schlüssel (Anthropic API-Key, optional)</label><input id="key" type="password" value="${esc(kiKey())}" placeholder="sk-ant-…" autocomplete="off"></div>
      </div>
      <p class="muted small">Der KI-Schlüssel wird nur auf diesem Gerät gespeichert. Mit KI werden Fotos der Etiketten an Anthropic übertragen – nur nach Freigabe durch IT/Datenschutz verwenden. Ohne Schlüssel arbeitet die Erkennung rein lokal über die Barcodes.</p>
      <button id="speichern">Speichern</button>
    </div>
    <div class="card" style="margin-top:14px">
      <h2 style="margin-top:0">Links für fest montierte iPads (Kiosk)</h2>
      <div class="tablewrap"><table>${schraenkeAus(artikel).map((s) => `<tr><td>${esc(s)}</td><td class="small"><code>${esc(basis)}#/schrank/${encodeURIComponent(s)}?kiosk=1</code></td></tr>`).join("")}</table></div>
      <p class="muted small">Link in Safari öffnen → Teilen → „Zum Home-Bildschirm“. Optional „Geführter Zugriff“ aktivieren.</p>
    </div>`;
  document.getElementById("speichern").onclick = () => {
    ls.set("benutzer", document.getElementById("name").value.trim());
    ls.set("ki_key", document.getElementById("key").value.trim());
    benutzerAnzeigen();
    toast("Gespeichert");
  };
  document.getElementById("logout")?.addEventListener("click", async () => { if (await dialog("Dieses Gerät abmelden?", { ok: "Abmelden" })) { await store.logout(); location.reload(); } });
  document.getElementById("demoReset")?.addEventListener("click", async () => { if (await dialog("Demo-Daten zurücksetzen?", { ok: "Zurücksetzen" })) { store.zuruecksetzen(); location.reload(); } });
}

// ------------------------------------------------------------------ Aktualisierung
// GitHub Pages lässt Browser Dateien 10 Minuten zwischenspeichern. Die App prüft daher selbst,
// ob eine neuere Fassung veröffentlicht wurde, und bietet das Neuladen an.
async function versionPruefen() {
  if (typeof __BUILD__ === "undefined") return;
  try {
    const { build } = await (await fetch("version.json?t=" + Date.now(), { cache: "no-store" })).json();
    if (!build || build === __BUILD__ || document.getElementById("updateHinweis")) return;
    const d = document.createElement("div");
    d.id = "updateHinweis";
    d.className = "banner update";
    d.innerHTML = `Eine neue Version der App ist verfügbar. <button type="button" class="prominent klein">Jetzt aktualisieren</button>`;
    d.querySelector("button").onclick = () => {
      const u = new URL(location.href);
      u.searchParams.set("v", build); // neue Adresse umgeht den Zwischenspeicher
      location.replace(u.toString());
    };
    document.getElementById("banner").appendChild(d);
  } catch {}
}
setInterval(() => !document.hidden && versionPruefen(), 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => !document.hidden && versionPruefen());

// ------------------------------------------------------------------ Start
function benutzerAnzeigen() {
  document.getElementById("benutzerBtn").innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="currentColor"/><path d="M4 20c0-4 3.6-6 8-6s8 2 8 6" fill="currentColor"/></svg><span>${esc(benutzer() || "Name eingeben")}</span>`;
}
document.getElementById("benutzerBtn").onclick = async () => {
  const n = await dialog("Ihr Name / Kürzel (für das Protokoll):", { eingabe: benutzer(), ok: "Speichern" });
  if (n !== null) { ls.set("benutzer", n.trim()); benutzerAnzeigen(); }
};

(async () => {
  benutzerAnzeigen();
  try { CFG = await (await fetch("config.json", { cache: "no-store" })).json(); } catch { CFG = {}; }
  const demo = new URLSearchParams(location.search).has("demo");
  if (!demo && CFG.supabaseUrl && CFG.supabaseKey) store = new SupabaseStore(CFG, benutzer);
  else if (!demo && CFG.clientId && CFG.excelLink) store = new ExcelStore(CFG, benutzer);
  else {
    store = new DemoStore(benutzer);
    document.getElementById("banner").innerHTML = `<div class="banner">Demo-Modus – Daten nur auf diesem Gerät.</div>`;
  }
  document.querySelector('[data-nav="stammdaten"]').hidden = !store.kannStammdaten;
  let ok;
  try { ok = await store.init(); } catch (e) {
    $app.innerHTML = `<div class="alert rot">Verbindung zur Datenquelle fehlgeschlagen: ${esc(e.message)}</div><button onclick="location.reload()">Erneut versuchen</button>`;
    return;
  }
  if (ok === false) return viewLogin();
  store.live?.(() => neuZeichnen?.());
  route();
  versionPruefen();
})();

// ------------------------------------------------------------------ Anmeldung (Online-Datenbank)
function viewLogin() {
  document.querySelector("nav").hidden = true;
  $app.innerHTML = `
    <form class="card" id="login" style="max-width:440px;margin:40px auto">
      <h1 style="margin-top:0">Anmelden</h1>
      <div class="form" style="grid-template-columns:1fr">
        <div><label for="email">E-Mail</label><input id="email" type="email" autocomplete="username" autocapitalize="off" required></div>
        <div><label for="pw">Passwort</label><input id="pw" type="password" autocomplete="current-password" required></div>
      </div>
      <div id="loginFehler"></div>
      <button class="big" style="width:100%;margin-top:16px">Anmelden</button>
      <p class="muted small">Das Gerät bleibt angemeldet, bis es unter Einstellungen abgemeldet wird. Zugänge vergibt die verantwortliche Person im Supabase-Dashboard.</p>
    </form>`;
  document.getElementById("login").onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    try {
      await store.login(document.getElementById("email").value, document.getElementById("pw").value);
      document.querySelector("nav").hidden = false;
      store.live?.(() => neuZeichnen?.());
      route();
    } catch (err) {
      document.getElementById("loginFehler").innerHTML = `<div class="alert rot">${esc(err.message)}</div>`;
      btn.disabled = false;
    }
  };
}

// ------------------------------------------------------------------ CSV
function csvHerunterladen(name, zeilen) {
  const zelle = (v) => { const t = String(v ?? ""); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const text = "\ufeff" + zeilen.map((z) => z.map(zelle).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function csvLesen(text) {
  text = text.replace(/^\ufeff/, "");
  const trenner = (text.split("\n")[0].match(/;/g) || []).length >= (text.split("\n")[0].match(/,/g) || []).length ? ";" : ",";
  const zeilen = [];
  let z = [""], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"' && text[i + 1] === '"') { z[z.length - 1] += '"'; i++; } else if (c === '"') inQ = false; else z[z.length - 1] += c; }
    else if (c === '"') inQ = true;
    else if (c === trenner) z.push("");
    else if (c === "\n") { zeilen.push(z); z = [""]; }
    else if (c !== "\r") z[z.length - 1] += c;
  }
  if (z.some((x) => x.trim())) zeilen.push(z);
  const kopf = zeilen.shift().map((k) => k.trim().toLowerCase());
  const feld = { schrank: "Schrank", kategorie: "Kategorie", hersteller: "Hersteller", bezeichnung: "Bezeichnung", artikel: "Bezeichnung", "größe": "Größe", groesse: "Größe", ref: "REF", artikelnummer: "REF", gtin: "GTIN", soll: "Soll", mindest: "Mindest", mindestbestand: "Mindest", ist: "Ist", bestand: "Ist" };
  return zeilen.filter((r) => r.some((x) => x.trim())).map((r) => Object.fromEntries(kopf.map((k, i) => [feld[k], (r[i] ?? "").trim()]).filter(([k]) => k)));
}

// ------------------------------------------------------------------ Stammdaten (Artikel, Soll, Schränke)
async function viewStammdaten(_m, q) {
  const alle = await store.artikel();
  const schraenke = schraenkeAus(alle);
  // Filter: Schrank (Standard: alle), Kategorie, Hersteller (leer = alle)
  const filter = q.get("schrank") || "*";
  const imSchrank = filter === "*" ? alle : alle.filter((a) => a.Schrank === filter);
  // Kategorie/Hersteller, die es im gewählten Schrank nicht gibt, verwerfen
  const fKat = imSchrank.some((a) => a.Kategorie === q.get("kat")) ? q.get("kat") : "";
  const fHer = imSchrank.some((a) => a.Hersteller === q.get("her")) ? q.get("her") : "";
  const werteVon = (l, f) => [...new Set(l.map((a) => a[f] || "").filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const kategorien = werteVon(imSchrank.filter((a) => !fHer || a.Hersteller === fHer), "Kategorie");
  const hersteller = werteVon(imSchrank.filter((a) => !fKat || a.Kategorie === fKat), "Hersteller");
  const liste = imSchrank.filter((a) => (!fKat || a.Kategorie === fKat) && (!fHer || a.Hersteller === fHer));
  const passtFilter = (a) => (filter === "*" || a.Schrank === filter) && (!fKat || a.Kategorie === fKat) && (!fHer || a.Hersteller === fHer);
  // Spaltenbreiten in % (Rest: feste Spalten für Ampel, Ist, Aktion) – passt ohne horizontales Scrollen
  // Schrank-Spalte nur bei „Alle Schränke“ (sonst steht überall derselbe Wert)
  const F = [["Schrank", 8], ["Kategorie", 8], ["Hersteller", 10], ["Bezeichnung", 20], ["Größe", 6], ["REF", 12], ["GTIN", 15], ["Soll", 5], ["Mindest", 5]]
    .filter(([f]) => f !== "Schrank" || filter === "*");
  // Textfelder zweizeilig (kleine Schrift, gleiche Zeilenhöhe), Zahlen als Zahlenfeld
  const feld = (f, wert, ph = "") => f === "Soll" || f === "Mindest"
    ? `<input data-f="${f}" value="${esc(wert)}" type="number" min="0" inputmode="numeric" ${ph ? `placeholder="${ph}"` : ""}>`
    : `<textarea data-f="${f}" rows="2" spellcheck="false" title="${esc(wert)}" ${ph ? `placeholder="${ph}"` : ""}>${esc(wert)}</textarea>`;
  const zelle = (a, [f]) => `<td>${feld(f, a[f])}</td>`;
  $app.innerHTML = `
    <h1>Stammdaten</h1>
    <div class="row" style="margin-bottom:12px">
      <select id="sFilter" class="filter" aria-label="Schrank"><option value="*">Alle Schränke</option>${schraenke.map((s) => `<option ${s === filter ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
      <select id="kFilter" class="filter" aria-label="Kategorie"><option value="">Alle Kategorien</option>${kategorien.map((k) => `<option ${k === fKat ? "selected" : ""}>${esc(k)}</option>`).join("")}</select>
      <select id="hFilter" class="filter" aria-label="Hersteller"><option value="">Alle Hersteller</option>${hersteller.map((h) => `<option ${h === fHer ? "selected" : ""}>${esc(h)}</option>`).join("")}</select>
      <span class="muted small">${liste.length} von ${alle.length} Artikeln</span>
      <span style="flex:1"></span>
      <button class="ghost" id="exp" title="Exportiert die ${liste.length} angezeigten Artikel">${liste.length < alle.length ? "Auswahl" : "Liste"} exportieren (CSV)</button>
      <label class="btn ghost" for="imp">Liste importieren (CSV)</label><input type="file" id="imp" accept=".csv,text/csv" hidden>
    </div>
    <p class="muted small">Soll = Zielmenge im Schrank · Mindest = darunter wird die Ampel rot. Änderungen werden beim Verlassen eines Feldes gespeichert. Neue Artikel in der letzten Zeile eintragen und ＋ tippen.
      Import: CSV aus Excel mit Spalten Schrank; Kategorie; Hersteller; Bezeichnung; Größe; REF; GTIN; Soll; Mindest (optional „Ist“ als Anfangsbestand).</p>
    <div class="tablewrap"><table class="stamm">
      <colgroup><col style="width:30px">${F.map(([, w]) => `<col style="width:${(w * 100 / F.reduce((n, [, x]) => n + x, 0)).toFixed(2)}%">`).join("")}<col style="width:40px"><col style="width:52px"></colgroup>
      <tr><th></th>${F.map(([f]) => `<th>${f === "Mindest" ? "Mind." : f === "GTIN" ? "Codes (GTIN/HIBC)" : f}</th>`).join("")}<th>Ist</th><th></th></tr>
      ${liste.map((a) => `<tr data-id="${esc(a.ID)}"><td><span class="dot ${FARBE[a.Status]}"></span></td>${F.map((f) => zelle(a, f)).join("")}<td class="zahl">${a.Ist}</td>
        <td><button class="ghost" data-weg title="Artikel ausblenden" aria-label="Artikel ausblenden">✕</button></td></tr>`).join("")}
      <tr id="neu"><td></td>${F.map(([f]) => `<td>${feld(f, f === "Schrank" && filter !== "*" ? filter : f === "Kategorie" ? fKat : f === "Hersteller" ? fHer : f === "Mindest" ? 1 : "", f)}</td>`).join("")}
        <td></td><td><button id="add" title="Artikel anlegen" aria-label="Artikel anlegen">＋</button></td></tr>
    </table></div>`;
  const gehe = (sch, kat, her) => {
    const p = new URLSearchParams();
    if (sch && sch !== "*") p.set("schrank", sch);
    if (kat) p.set("kat", kat);
    if (her) p.set("her", her);
    location.hash = "#/stammdaten" + (p.toString() ? "?" + p : "");
  };
  const neu = (s) => gehe(s, "", "");
  document.getElementById("sFilter").onchange = (e) => gehe(e.target.value, fKat, fHer);
  document.getElementById("kFilter").onchange = (e) => gehe(filter, e.target.value, fHer);
  document.getElementById("hFilter").onchange = (e) => gehe(filter, fKat, e.target.value);
  // Eingabetaste übernimmt (kein Zeilenumbruch im Feld)
  // einzeilige Einträge senkrecht mittig, zweizeilige oben beginnend
  const hoehe = (t) => {
    t.classList.add("zwei"); t.style.height = "0px";
    const zwei = t.scrollHeight > 30; // Inhaltshöhe incl. Innenabstand
    t.style.height = ""; t.classList.toggle("zwei", zwei);
  };
  $app.querySelectorAll("table.stamm textarea").forEach((t) => {
    t.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); t.blur(); } };
    t.addEventListener("input", () => hoehe(t));
    hoehe(t);
  });
  $app.querySelectorAll("tr[data-id] input, tr[data-id] textarea").forEach((inp) => (inp.onchange = async () => {
    try { await store.artikelAendern(inp.closest("tr").dataset.id, { [inp.dataset.f]: inp.value }); toast("Gespeichert"); }
    catch (e) { toast(e.message, true); }
  }));
  $app.querySelectorAll("[data-weg]").forEach((b) => (b.onclick = async () => {
    const id = b.closest("tr").dataset.id, a = alle.find((x) => x.ID === id);
    if (!(await dialog(`„${a.Bezeichnung} ${a["Größe"]}“ ausblenden?\nDie Buchungshistorie bleibt erhalten.`, { ok: "Ausblenden" }))) return;
    try { await store.artikelEntfernen(id); viewStammdaten(_m, q); } catch (e) { toast(e.message, true); }
  }));
  document.getElementById("add").onclick = async () => {
    const w = Object.fromEntries([...document.querySelectorAll("#neu [data-f]")].map((i) => [i.dataset.f, i.value.trim()]));
    if (!w.Schrank && filter !== "*") w.Schrank = filter;
    if (!w.Schrank || !w.Bezeichnung) return toast("Schrank und Bezeichnung angeben", true);
    try { await store.neuerArtikel(w); toast("Artikel angelegt"); if (passtFilter(w)) viewStammdaten(_m, q); else neu("*"); }
    catch (e) { toast(e.message, true); }
  };
  // Export folgt den Filtern; alle Spalten (auch Schrank), damit die Datei wieder importiert werden kann
  document.getElementById("exp").onclick = () => {
    const S = ["Schrank", "Kategorie", "Hersteller", "Bezeichnung", "Größe", "REF", "GTIN", "Soll", "Mindest", "Ist", "Status"];
    const teil = [filter !== "*" && filter, fKat, fHer].filter(Boolean).join("_")
      .replace(/[äöüÄÖÜß]/g, (c) => ({ ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" })[c]).replace(/[^\w-]+/g, "-");
    csvHerunterladen(`artikel${teil ? "_" + teil : ""}.csv`, [S, ...liste.map((a) => S.map((f) => a[f]))]);
  };
  document.getElementById("imp").onchange = async (e) => {
    const datei = e.target.files[0];
    e.target.value = "";
    if (!datei) return;
    try {
      const rows = csvLesen(await datei.text()).filter((r) => r.Bezeichnung && r.Schrank);
      if (!rows.length) throw new Error("Keine gültigen Zeilen gefunden (Spalten Schrank und Bezeichnung nötig)");
      const mitIst = rows.filter((r) => +r.Ist > 0).length;
      if (!(await dialog(`${rows.length} Artikel importieren?${mitIst ? `\n${mitIst} davon mit Anfangsbestand (Ist).` : ""}`, { ok: "Importieren" }))) return;
      const vorher = new Set(alle.map((a) => a.ID));
      await store.artikelImport(rows);
      if (mitIst) {
        const jetzt = (await store.artikel()).filter((a) => !vorher.has(a.ID));
        const buch = [];
        for (const r of rows.filter((r) => +r.Ist > 0)) {
          const a = jetzt.find((x) => x.Schrank === r.Schrank && x.Bezeichnung === r.Bezeichnung && (x["Größe"] || "") === (r["Größe"] || "") && (x.REF || "") === (r.REF || ""));
          if (a) buch.push({ ArtikelID: a.ID, Menge: +r.Ist, Art: "Inventur", Info: "Anfangsbestand (Import)" });
        }
        await store.buchen(buch);
      }
      toast(`${rows.length} Artikel importiert`);
      viewStammdaten(_m, q);
    } catch (err) { toast(err.message, true); }
  };
}

export { ampel };
