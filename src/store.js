// Datenzugriff. Zwei Varianten mit identischer Schnittstelle:
//   ExcelStore – Excel-Datei in SharePoint/OneDrive (Office 365) über Microsoft Graph
//   DemoStore  – lokal im Browser (zum Ausprobieren, ohne Anmeldung)
//
// Schnittstelle:
//   await store.init()
//   await store.artikel()                 -> [{ID, Schrank, Kategorie, Hersteller, Bezeichnung, Größe, REF, GTIN, Soll, Mindest, Ist, Status}]
//   await store.buchen([{ArtikelID, Menge, Art, Info}])
//   await store.neuerArtikel({...})       -> ID
//   await store.buchungen(limit)

import { PublicClientApplication, InteractionRequiredAuthError } from "@azure/msal-browser";

export const SPALTEN = ["ID", "Schrank", "Kategorie", "Hersteller", "Bezeichnung", "Größe", "REF", "GTIN", "Soll", "Mindest", "Ist", "Status"];
const BUCHUNG_SPALTEN = ["Zeitpunkt", "ArtikelID", "Menge", "Art", "Benutzer", "Info"];

export const normGtin = (g) => {
  g = String(g ?? "").trim();
  if (!g) return "";
  if (g.startsWith("HIBC:")) return g;
  g = g.replace(/\D/g, "");
  return g ? g.padStart(14, "0") : "";
};

// Ein Artikel kann mehrere Codes tragen (DataMatrix-GTIN, HIBC, …). Sie stehen im Feld GTIN, durch Leerzeichen getrennt.
// Formen: 14-stellige GTIN, "HIBC:…", "REF:…" (Code ohne GTIN, nur Artikelnummer)
export const normCode = (c) => {
  c = String(c ?? "").trim();
  const m = c.match(/^(HIBC|REF):(.+)$/i);
  return m ? `${m[1].toUpperCase()}:${m[2].trim()}` : normGtin(c);
};
export const normCodes = (s) => [...new Set(String(s ?? "").split(/[\s,;|]+/).map(normCode).filter(Boolean))].join(" ");
export const codesVon = (a) => normCodes(a?.GTIN).split(" ").filter(Boolean);

const jetzt = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
export const neueId = () => "A-" + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();

export function ampel(ist, soll, mindest) {
  if (ist >= soll) return "grün";
  if (ist > 0 && ist >= mindest) return "gelb";
  return "rot";
}

function normalisiere(a) {
  const n = (v) => (v === "" || v == null || isNaN(+v) ? 0 : +v);
  const out = { ...a, ID: String(a.ID ?? "").trim(), GTIN: normCodes(a.GTIN), REF: String(a.REF ?? ""), Soll: n(a.Soll), Mindest: n(a.Mindest), Ist: n(a.Ist) };
  out.Status = ampel(out.Ist, out.Soll, out.Mindest); // lokal nachrechnen (identisch zur Excel-Formel)
  return out;
}

// ------------------------------------------------------------------ Excel über Microsoft Graph
export class ExcelStore {
  constructor(cfg, benutzer) {
    this.cfg = cfg;
    this.benutzer = benutzer;
    this.scopes = ["Files.ReadWrite.All"];
    this.msal = new PublicClientApplication({
      auth: {
        clientId: cfg.clientId,
        authority: `https://login.microsoftonline.com/${cfg.tenantId || "organizations"}`,
        redirectUri: location.origin + location.pathname,
      },
      cache: { cacheLocation: "localStorage" },
    });
    this.session = null;
  }

  get name() { return "Excel (Office 365)"; }

  async init() {
    await this.msal.initialize();
    const r = await this.msal.handleRedirectPromise();
    if (r?.account) this.msal.setActiveAccount(r.account);
    const acc = this.msal.getActiveAccount() || this.msal.getAllAccounts()[0];
    if (!acc) {
      await this.msal.loginRedirect({ scopes: this.scopes });
      return new Promise(() => {}); // Seite wird umgeleitet
    }
    this.msal.setActiveAccount(acc);
    this.konto = acc.name || acc.username;
    await this._datei();
  }

  async _token() {
    try {
      return (await this.msal.acquireTokenSilent({ scopes: this.scopes })).accessToken;
    } catch (e) {
      if (e instanceof InteractionRequiredAuthError || /interaction_required|login_required/.test(e.errorCode || "")) {
        await this.msal.acquireTokenRedirect({ scopes: this.scopes });
        return new Promise(() => {});
      }
      throw e;
    }
  }

  async _graph(pfad, opts = {}, versuch = 0) {
    const headers = { Authorization: "Bearer " + (await this._token()) };
    if (opts.body) headers["Content-Type"] = "application/json";
    if (this.session && pfad.startsWith(this.wb)) headers["workbook-session-id"] = this.session;
    const r = await fetch("https://graph.microsoft.com/v1.0" + pfad, {
      method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (r.status === 429 || r.status === 503 || r.status === 504) {
      if (versuch < 4) {
        await new Promise((res) => setTimeout(res, (+(r.headers.get("Retry-After")) || 2 ** versuch) * 1000));
        return this._graph(pfad, opts, versuch + 1);
      }
    }
    if (!r.ok) {
      const t = await r.json().catch(() => ({}));
      // abgelaufene Arbeitsmappen-Sitzung -> neu öffnen und einmal wiederholen
      if (this.session && versuch === 0 && /session/i.test(t?.error?.code || t?.error?.message || "")) {
        this.session = null;
        await this._sitzung();
        return this._graph(pfad, opts, 1);
      }
      throw new Error(`Excel/Graph ${r.status}: ${t?.error?.message || r.statusText}`);
    }
    return r.status === 204 ? null : r.json();
  }

  async _datei() {
    // Freigabelink der Excel-Datei -> driveId/itemId (einmal auflösen, dann merken)
    const key = "inventar_datei_" + this.cfg.excelLink;
    let ids = JSON.parse(localStorage.getItem(key) || "null");
    if (!ids) {
      const b64 = btoa(unescape(encodeURIComponent(this.cfg.excelLink))).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
      const item = await this._graph(`/shares/u!${b64}/driveItem`);
      ids = { drive: item.parentReference.driveId, item: item.id, name: item.name };
      localStorage.setItem(key, JSON.stringify(ids));
    }
    this.dateiname = ids.name;
    this.wb = `/drives/${ids.drive}/items/${ids.item}/workbook`;
    await this._sitzung();
  }

  async _sitzung() {
    try {
      const s = await this._graph(`${this.wb}/createSession`, { method: "POST", body: { persistChanges: true } });
      this.session = s.id;
    } catch { this.session = null; } // ohne Sitzung geht es auch, nur langsamer
  }

  async _tabelle(name) {
    const r = await this._graph(`${this.wb}/tables/${name}/range?$select=values`);
    const [kopf, ...zeilen] = r.values;
    return zeilen.filter((z) => z.some((v) => v !== "" && v != null))
      .map((z) => Object.fromEntries(kopf.map((k, i) => [String(k).trim(), z[i]])));
  }

  async artikel() {
    return (await this._tabelle("tArtikel")).filter((a) => a.ID).map(normalisiere);
  }

  async buchen(liste) {
    if (!liste.length) return;
    const values = liste.map((b) => [jetzt(), b.ArtikelID, b.Menge, b.Art, this.benutzer() || this.konto || "", b.Info || ""]);
    await this._graph(`${this.wb}/tables/tBuchungen/rows/add`, { method: "POST", body: { values } });
  }

  async neuerArtikel(a) {
    const id = neueId();
    const IST = "=SUMIFS(tBuchungen[Menge],tBuchungen[ArtikelID],[@ID])";
    const STATUS = '=IF([@Ist]>=[@Soll],"grün",IF(AND([@Ist]>0,[@Ist]>=[@Mindest]),"gelb","rot"))';
    // Spaltenreihenfolge aus der Datei lesen (falls jemand Spalten umsortiert hat)
    const kopf = (await this._graph(`${this.wb}/tables/tArtikel/headerRowRange?$select=values`)).values[0].map((k) => String(k).trim());
    const werte = { ...a, ID: id, GTIN: a.GTIN ? "'" + a.GTIN : "", REF: a.REF ? "'" + a.REF : "", Ist: IST, Status: STATUS };
    await this._graph(`${this.wb}/tables/tArtikel/rows/add`, { method: "POST", body: { values: [kopf.map((k) => werte[k] ?? "")] } });
    return id;
  }

  async gtinLernen(artikel, gtin) {
    // GTIN bei einem vorhandenen Artikel nachtragen (Zeile per ID suchen, nur Zelle GTIN ändern)
    const kopf = (await this._graph(`${this.wb}/tables/tArtikel/headerRowRange?$select=values`)).values[0].map((k) => String(k).trim());
    const ids = (await this._graph(`${this.wb}/tables/tArtikel/columns('ID')/dataBodyRange?$select=values`)).values.map((v) => String(v[0]).trim());
    const idx = ids.indexOf(artikel.ID);
    const sp = kopf.indexOf("GTIN");
    if (idx < 0 || sp < 0) return;
    const zeile = await this._graph(`${this.wb}/tables/tArtikel/rows/itemAt(index=${idx})/range?$select=address`);
    // z. B. "Artikel!A5:L5" -> Zelle der GTIN-Spalte in dieser Zeile
    const [blatt, bereich] = zeile.address.split("!");
    const [, startSp, nr] = bereich.split(":")[0].match(/^([A-Z]+)(\d+)$/);
    const zuZahl = (b) => [...b].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
    const zuBuchst = (n) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
    const adr = zuBuchst(zuZahl(startSp) + sp) + nr;
    await this._graph(`${this.wb}/worksheets('${encodeURIComponent(blatt.replace(/^'|'$/g, ""))}')/range(address='${adr}')`,
      { method: "PATCH", body: { values: [["'" + gtin]] } });
  }

  async buchungen(limit = 300) {
    const rows = await this._tabelle("tBuchungen");
    return rows.slice(-limit).reverse();
  }
}

// ------------------------------------------------------------------ Demo (lokal im Browser)
export class DemoStore {
  constructor(benutzer) { this.benutzer = benutzer; this.mem = {}; }
  get name() { return "Demo (nur dieses Gerät)"; }
  // localStorage, falls verfügbar – sonst nur im Arbeitsspeicher (z. B. privates Surfen)
  _l(k, d) { try { const v = localStorage.getItem("demo_" + k); if (v !== null) return JSON.parse(v); } catch {} return this.mem[k] ?? d; }
  _s(k, v) { this.mem[k] = v; try { localStorage.setItem("demo_" + k, JSON.stringify(v)); } catch {} }

  async init() {
    this.konto = "Demo";
    this.dateiname = "Demo-Daten";
    if (this._l("artikel", null)) return;
    const art = [], buch = [];
    const add = (schrank, kat, her, bez, gr, ref, gtin, soll, mindest, ist) => {
      const ID = "A-" + String(art.length + 1).padStart(4, "0");
      art.push({ ID, Schrank: schrank, Kategorie: kat, Hersteller: her, Bezeichnung: bez, "Größe": gr, REF: ref, GTIN: gtin, Soll: soll, Mindest: mindest });
      if (ist) buch.push({ Zeitpunkt: "2026-01-01 08:00:00", ArtikelID: ID, Menge: ist, Art: "Eingang", Benutzer: "Demo", Info: "Anfangsbestand" });
    };
    [["3,5 x 12 mm", 4, 4], ["3,5 x 14 mm", 4, 3], ["3,5 x 16 mm", 4, 4], ["3,5 x 18 mm", 3, 0], ["3,5 x 20 mm", 2, 2]]
      .forEach(([g, s, i], k) => add("Trauma-Schrank 1", "Kortikalisschrauben 3,5 mm", "DemoMed", "Kortikalisschraube", g, `204.81${2 + k}`, `0761234500010${k}`, s, 1, i));
    [["5 Loch", 2, 0], ["7 Loch", 3, 1], ["9 Loch", 2, 2]]
      .forEach(([g, s, i], k) => add("Trauma-Schrank 1", "Platten", "DemoMed", "LCP-Platte 3,5", g, `223.5${k}5`, `0761234500020${k}`, s, 1, i));
    ["Gr. 2", "Gr. 3", "Gr. 4", "Gr. 5"].forEach((g, k) => add("Endoprothetik", "Hüftschäfte", "OrthoDemo", "Hüftschaft zementfrei", g, `HS-0${k + 2}`, `0409876500030${k}`, 2, 1, [2, 1, 2, 0][k]));
    this._s("artikel", art);
    this._s("buchungen", buch);
  }

  async artikel() {
    const buch = this._l("buchungen", []);
    const ist = {};
    buch.forEach((b) => (ist[b.ArtikelID] = (ist[b.ArtikelID] || 0) + +b.Menge));
    return this._l("artikel", []).map((a) => normalisiere({ ...a, Ist: ist[a.ID] || 0 }));
  }

  async buchen(liste) {
    const buch = this._l("buchungen", []);
    liste.forEach((b) => buch.push({ Zeitpunkt: jetzt(), ArtikelID: b.ArtikelID, Menge: b.Menge, Art: b.Art, Benutzer: this.benutzer(), Info: b.Info || "" }));
    this._s("buchungen", buch);
  }

  async neuerArtikel(a) {
    const art = this._l("artikel", []);
    const ID = neueId();
    art.push({ ...a, ID });
    this._s("artikel", art);
    return ID;
  }

  get kannStammdaten() { return true; }

  async artikelAendern(id, felder) {
    const art = this._l("artikel", []);
    const x = art.find((y) => y.ID === id);
    if (x) { Object.assign(x, felder); this._s("artikel", art); }
  }

  async artikelEntfernen(id) {
    this._s("artikel", this._l("artikel", []).filter((y) => y.ID !== id));
  }

  async artikelImport(liste) {
    const art = this._l("artikel", []);
    liste.forEach((a) => art.push({ ...a, Ist: undefined, ID: neueId() }));
    this._s("artikel", art);
  }

  async gtinLernen(artikel, gtin) {
    const art = this._l("artikel", []);
    const x = art.find((y) => y.ID === artikel.ID);
    if (x) { x.GTIN = gtin; this._s("artikel", art); }
  }

  async buchungen(limit = 300) { return this._l("buchungen", []).slice(-limit).reverse(); }

  // Anordnung speichern: [{ID, Schrank?, Fach?, KachelX?, KachelY?}]
  async layoutSpeichern(liste) {
    const art = this._l("artikel", []);
    for (const l of liste) {
      const x = art.find((y) => y.ID === l.ID);
      if (x) for (const k of ["Schrank", "Fach", "KachelX", "KachelY"]) if (k in l) x[k] = l[k];
    }
    this._s("artikel", art);
  }

  zuruecksetzen() { this.mem = {}; try { ["artikel", "buchungen"].forEach((k) => localStorage.removeItem("demo_" + k)); } catch {} }
}
