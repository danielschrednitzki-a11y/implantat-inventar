// Erkennung MEHRERER Implantat-Kisten auf einem Foto.
//
// 1) Barcodes (lokal im Browser, kein Internet nötig): alle UDI-DataMatrix-Codes
//    im Bild werden gelesen – zuerst im ganzen Bild, dann in überlappenden
//    Kacheln (kleine Codes auf großen Fotos). Jeder Code = eine Kiste.
// 2) KI (optional): Claude zählt die Kisten anhand der Beschriftung und ordnet
//    sie den Artikeln des Schranks zu – fängt Kisten auf, deren Code nicht
//    lesbar war (Spiegelung, Unschärfe, verdeckt).
// Ergebnis ist immer ein Vorschlag; Mengen werden vor dem Buchen bestätigt.

import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import Anthropic from "@anthropic-ai/sdk";
import { parseCode } from "./gs1.js";
import { normGtin } from "./store.js";

prepareZXingModule({
  overrides: { locateFile: (p, prefix) => (p.endsWith(".wasm") ? new URL("zxing_reader.wasm", document.baseURI).href : prefix + p) },
  fireImmediately: false,
});

const LESEOPTIONEN = {
  formats: ["DataMatrix", "Code128", "QRCode", "DataBarExp", "Aztec"],
  tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true,
  maxNumberOfSymbols: 255,
};

// ------------------------------------------------------------------ Bild laden
export async function ladeBild(datei) {
  const bmp = await createImageBitmap(datei, { imageOrientation: "from-image" });
  // iPad-Fotos (12 MP) auf max. 4000 px begrenzen – reicht für DataMatrix und spart Speicher
  const f = Math.min(1, 4000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * f);
  c.height = Math.round(bmp.height * f);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

const mitte = (pos) => {
  const p = [pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft];
  return { x: p.reduce((s, q) => s + q.x, 0) / 4, y: p.reduce((s, q) => s + q.y, 0) / 4, r: Math.hypot(p[0].x - p[2].x, p[0].y - p[2].y) / 2 };
};

async function lies(canvas, x, y, w, h) {
  const data = canvas.getContext("2d").getImageData(x, y, w, h);
  const res = await readBarcodes(data, LESEOPTIONEN);
  return res.filter((r) => r.isValid && r.text).map((r) => {
    const m = mitte(r.position);
    return { text: r.text, format: r.format, x: m.x + x, y: m.y + y, r: m.r };
  });
}

// Alle Codes im Bild finden; doppelte Funde (Ganzbild + Kachel) über die Position zusammenführen
export async function leseAlleCodes(canvas, fortschritt = () => {}) {
  const funde = [];
  const hinzu = (liste) => {
    for (const f of liste) {
      const dup = funde.find((g) => g.text === f.text && Math.hypot(g.x - f.x, g.y - f.y) < Math.max(g.r, f.r, 20));
      if (!dup) funde.push(f);
    }
  };
  fortschritt("Barcodes im ganzen Bild …");
  hinzu(await lies(canvas, 0, 0, canvas.width, canvas.height));
  // Kacheln 3 × 2 mit 20 % Überlappung (in voller Auflösung)
  const nx = canvas.width >= canvas.height ? 3 : 2, ny = canvas.width >= canvas.height ? 2 : 3;
  const tw = Math.ceil(canvas.width / nx), th = Math.ceil(canvas.height / ny);
  const ox = Math.round(tw * 0.2), oy = Math.round(th * 0.2);
  let k = 0;
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    fortschritt(`Barcodes Detailsuche ${++k}/${nx * ny} …`);
    const x = Math.max(0, ix * tw - ox), y = Math.max(0, iy * th - oy);
    hinzu(await lies(canvas, x, y, Math.min(canvas.width - x, tw + 2 * ox), Math.min(canvas.height - y, th + 2 * oy)));
  }
  return funde;
}

// Funde -> Kisten. Trägt eine Kiste DataMatrix UND GS1-128, zählt nur die DataMatrix.
export function zaehleKisten(funde) {
  const geparst = funde.map((f) => ({ ...f, d: parseCode(f.text) })).filter((f) => f.d?.gtin || f.d?.ref);
  const proSchluessel = {};
  for (const f of geparst) {
    const key = f.d.gtin ? normGtin(f.d.gtin) : "REF:" + f.d.ref;
    const g = (proSchluessel[key] ||= { key, gtin: f.d.gtin ? normGtin(f.d.gtin) : "", ref: f.d.ref || "", matrix: [], linear: [], beispiel: f.d });
    const istMatrix = ["DataMatrix", "QRCode", "Aztec"].some((x) => String(f.format).replace(/\s/g, "").startsWith(x));
    g[istMatrix ? "matrix" : "linear"].push(f);
  }
  return Object.values(proSchluessel).map((g) => ({
    key: g.key, gtin: g.gtin, ref: g.ref, beispiel: g.beispiel,
    anzahl: g.matrix.length || g.linear.length,
    punkte: (g.matrix.length ? g.matrix : g.linear).map(({ x, y, r }) => ({ x, y, r })),
  }));
}

// ------------------------------------------------------------------ KI-Zählung
const SCHEMA = {
  type: "object",
  properties: {
    kisten_gesamt: { type: "integer", description: "Gesamtzahl erkennbarer Implantat-Packungen im Bild" },
    positionen: {
      type: "array",
      items: {
        type: "object",
        properties: {
          artikel_id: { type: "string", description: "ID aus der Katalogliste, falls eindeutig passend, sonst leer" },
          hersteller: { type: "string" },
          bezeichnung: { type: "string" },
          groesse: { type: "string" },
          ref: { type: "string" },
          anzahl: { type: "integer" },
          sicherheit: { type: "string", enum: ["hoch", "mittel", "niedrig"] },
        },
        required: ["artikel_id", "hersteller", "bezeichnung", "groesse", "ref", "anzahl", "sicherheit"],
        additionalProperties: false,
      },
    },
    hinweis: { type: "string", description: "z. B. verdeckte/unlesbare Packungen" },
  },
  required: ["kisten_gesamt", "positionen", "hinweis"],
  additionalProperties: false,
};

export async function kiZaehlen(canvas, katalog, apiKey, modell) {
  const c = document.createElement("canvas");
  const f = Math.min(1, 2400 / Math.max(canvas.width, canvas.height));
  c.width = Math.round(canvas.width * f);
  c.height = Math.round(canvas.height * f);
  c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
  const b64 = c.toDataURL("image/jpeg", 0.9).split(",")[1];

  const liste = katalog.map((a) => `${a.ID} | ${a.Hersteller} | ${a.Bezeichnung} | ${a["Größe"]} | REF ${a.REF}`).join("\n");
  const prompt = `Das Foto zeigt mehrere Implantat-Packungen (Medizinprodukte), Beschriftung nach oben.
Zähle die Packungen und gruppiere sie nach identischem Produkt (gleiche REF/Größe).
Lies nur, was tatsächlich auf den Etiketten steht. Größenangaben genau übernehmen.
Ordne jede Gruppe einer ID aus dem Katalog zu, wenn REF bzw. Produkt und Größe eindeutig passen; sonst artikel_id leer lassen.
Packungen, die nur teilweise im Bild oder unlesbar sind: mitzählen, wenn eindeutig, sonst im Hinweis erwähnen.

Katalog (ID | Hersteller | Bezeichnung | Größe | REF):
${liste || "(leer)"}`;

  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const resp = await client.beta.messages.create({
    model: modell || "claude-opus-5-5",
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
      { type: "text", text: prompt },
    ] }],
  });
  if (resp.stop_reason === "refusal") throw new Error("KI hat die Anfrage abgelehnt");
  const text = resp.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Keine Antwort der KI");
  return JSON.parse(text);
}

// ------------------------------------------------------------------ Zusammenführen
// Ergebnis-Zeilen: { artikel | null, neu: {...}, barcode, ki, menge, gtin }
export function zusammenfuehren(kisten, ki, katalog) {
  const zeilen = [];
  const finde = (gtin, ref) =>
    (gtin && katalog.find((a) => a.GTIN && a.GTIN === gtin)) ||
    (ref && katalog.find((a) => a.REF && a.REF.replace(/[\s.\-/]/g, "").toUpperCase() === String(ref).replace(/[\s.\-/]/g, "").toUpperCase()));

  for (const k of kisten) {
    const art = finde(k.gtin, k.ref);
    const z = art && zeilen.find((x) => x.artikel?.ID === art.ID);
    if (z) { z.barcode += k.anzahl; continue; }
    zeilen.push({ artikel: art || null, gtin: k.gtin, neu: art ? null : { REF: k.ref || "", GTIN: k.gtin }, barcode: k.anzahl, ki: null });
  }
  for (const p of ki?.positionen || []) {
    let art = katalog.find((a) => a.ID === p.artikel_id) || finde("", p.ref);
    let z = art ? zeilen.find((x) => x.artikel?.ID === art.ID) : null;
    // KI-Gruppe ohne Katalogtreffer: einer unbekannten Barcode-Gruppe mit gleicher REF zuordnen
    if (!z && !art) z = zeilen.find((x) => !x.artikel && x.neu?.REF && x.neu.REF === p.ref);
    if (z) {
      z.ki = (z.ki || 0) + p.anzahl;
      if (z.neu) Object.assign(z.neu, { Hersteller: z.neu.Hersteller || p.hersteller, Bezeichnung: z.neu.Bezeichnung || p.bezeichnung, "Größe": z.neu["Größe"] || p.groesse, REF: z.neu.REF || p.ref });
      z.sicherheit = p.sicherheit;
    } else {
      zeilen.push({ artikel: art || null, gtin: "", neu: art ? null : { Hersteller: p.hersteller, Bezeichnung: p.bezeichnung, "Größe": p.groesse, REF: p.ref, GTIN: "" }, barcode: 0, ki: p.anzahl, sicherheit: p.sicherheit });
    }
  }
  // Vorschlag: höhere Zahl aus Barcode und KI (ein nicht lesbarer Code soll keine Kiste "verschlucken")
  zeilen.forEach((z) => (z.menge = Math.max(z.barcode, z.ki ?? 0)));
  return zeilen;
}
