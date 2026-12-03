// Datenhaltung in Supabase (Online-Datenbank, Rechenzentrum Frankfurt).
// Gleiche Schnittstelle wie ExcelStore/DemoStore, zusätzlich Login, Stammdatenpflege und Live-Updates.
import { createClient } from "@supabase/supabase-js";
import { ampel, normGtin } from "./store.js";

const zuApp = (r) => {
  const a = {
    ID: r.id, Schrank: r.schrank, Kategorie: r.kategorie, Hersteller: r.hersteller, Bezeichnung: r.bezeichnung,
    "Größe": r.groesse, REF: r.ref, GTIN: normGtin(r.gtin), Soll: r.soll ?? 0, Mindest: r.mindest ?? 0, Ist: r.ist ?? 0,
    Fach: r.fach ?? null, KachelX: r.kachel_x ?? null, KachelY: r.kachel_y ?? null,
  };
  a.Status = ampel(a.Ist, a.Soll, a.Mindest);
  return a;
};
const zuDb = (a) => {
  const o = {};
  const map = { Schrank: "schrank", Kategorie: "kategorie", Hersteller: "hersteller", Bezeichnung: "bezeichnung", "Größe": "groesse", REF: "ref", GTIN: "gtin", Soll: "soll", Mindest: "mindest" };
  for (const [k, v] of Object.entries(map)) if (a[k] !== undefined) o[v] = k === "Soll" || k === "Mindest" ? Math.max(0, parseInt(a[k], 10) || 0) : k === "GTIN" ? normGtin(a[k]) : String(a[k] ?? "").trim();
  return o;
};
const fehler = (error) => {
  if (!error) return;
  const m = error.message || String(error);
  if (/JWT|session|not authenticated|permission denied/i.test(m)) throw new Error("Keine Berechtigung – bitte neu anmelden. (" + m + ")");
  throw new Error(m);
};

export class SupabaseStore {
  constructor(cfg, benutzer) {
    this.benutzer = benutzer;
    this.sb = createClient(cfg.supabaseUrl, cfg.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: "implantat-inventar-auth" },
    });
    this.kannStammdaten = true;
  }

  get name() { return "Online-Datenbank (Supabase)"; }

  async init() {
    const { data } = await this.sb.auth.getSession();
    this.konto = data.session?.user?.email || "";
    this.dateiname = "";
    return !!data.session;
  }

  get angemeldet() { return !!this.konto; }

  async login(email, passwort) {
    const { data, error } = await this.sb.auth.signInWithPassword({ email: email.trim(), password: passwort });
    if (error) throw new Error(/invalid/i.test(error.message) ? "E-Mail oder Passwort falsch" : error.message);
    this.konto = data.user.email;
  }

  async logout() { await this.sb.auth.signOut(); this.konto = ""; }

  // Live-Aktualisierung: ruft cb auf, sobald irgendwo gebucht oder ein Artikel geändert wird
  live(cb) {
    let t;
    const anstoss = () => { clearTimeout(t); t = setTimeout(cb, 400); };
    this.kanal = this.sb.channel("inventar")
      .on("postgres_changes", { event: "*", schema: "public", table: "buchungen" }, anstoss)
      .on("postgres_changes", { event: "*", schema: "public", table: "artikel" }, anstoss)
      .subscribe();
  }

  async artikel() {
    const { data, error } = await this.sb.from("bestand").select("*").order("schrank").order("kategorie").order("bezeichnung").order("groesse");
    fehler(error);
    // Spalten für die Anordnung fehlen, solange supabase/layout.sql nicht ausgeführt wurde
    this.layoutFehlt = data.length > 0 && !("fach" in data[0]);
    return data.map(zuApp);
  }

  async buchen(liste) {
    if (!liste.length) return;
    const zeilen = liste.map((b) => ({ artikel_id: b.ArtikelID, menge: b.Menge, art: b.Art, benutzer: this.benutzer() || this.konto, info: b.Info || "" }))
      .filter((z) => z.menge !== 0);
    const { error } = await this.sb.from("buchungen").insert(zeilen);
    fehler(error);
  }

  async neuerArtikel(a) {
    const { data, error } = await this.sb.from("artikel").insert({ ...zuDb(a), soll: parseInt(a.Soll, 10) || 0, mindest: a.Mindest ?? 1 }).select("id").single();
    fehler(error);
    return data.id;
  }

  async artikelAendern(id, felder) {
    const { error } = await this.sb.from("artikel").update(zuDb(felder)).eq("id", id);
    fehler(error);
  }

  async artikelEntfernen(id) {
    // nicht löschen (Buchungshistorie bleibt), nur ausblenden
    const { error } = await this.sb.from("artikel").update({ aktiv: false }).eq("id", id);
    fehler(error);
  }

  async artikelImport(liste) {
    const { error } = await this.sb.from("artikel").insert(liste.map((a) => ({ ...zuDb(a), mindest: a.Mindest === undefined || a.Mindest === "" ? 1 : parseInt(a.Mindest, 10) || 0 })));
    fehler(error);
  }

  // Anordnung speichern: [{ID, Schrank?, Fach?, KachelX?, KachelY?}]
  async layoutSpeichern(liste) {
    if (this.layoutFehlt) throw new Error("Anordnung kann noch nicht gespeichert werden: bitte supabase/layout.sql im SQL Editor ausführen.");
    const map = { Schrank: "schrank", Fach: "fach", KachelX: "kachel_x", KachelY: "kachel_y" };
    const res = await Promise.all(liste.map((l) => {
      const o = {};
      for (const [k, v] of Object.entries(map)) if (k in l) o[v] = l[k];
      return this.sb.from("artikel").update(o).eq("id", l.ID);
    }));
    res.forEach((r) => fehler(r.error));
  }

  async gtinLernen(artikel, gtin) {
    await this.artikelAendern(artikel.ID, { GTIN: gtin });
  }

  async buchungen(limit = 300) {
    const { data, error } = await this.sb.from("buchungen").select("*").order("id", { ascending: false }).limit(limit);
    fehler(error);
    return data.map((b) => ({
      Zeitpunkt: new Date(b.zeitpunkt).toLocaleString("de-DE"), ArtikelID: b.artikel_id, Menge: b.menge, Art: b.art, Benutzer: b.benutzer, Info: b.info,
    }));
  }
}
