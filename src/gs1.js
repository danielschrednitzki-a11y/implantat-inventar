// Parser für UDI-Barcodes auf Implantatverpackungen (GS1 und HIBC).
// Ergebnis: { format, gtin, charge, seriennr, verfall (YYYY-MM-DD), ref }

const GS = "\x1d";

// AI -> [feste Länge | null (variabel), Feldname | null]
const AI = {
  "00": [18, null], "01": [14, "gtin"], "02": [14, null], "10": [null, "charge"],
  "11": [6, "herstelldatum"], "17": [6, "verfall"], "21": [null, "seriennr"],
  "22": [null, null], "240": [null, "ref"], "241": [null, null], "30": [null, null], "7003": [10, null],
};
const AI_SORTED = Object.keys(AI).sort((a, b) => b.length - a.length);

function yymmdd(s) {
  const yy = +s.slice(0, 2), mm = +s.slice(2, 4);
  let dd = +s.slice(4, 6);
  if (!/^\d{6}$/.test(s) || mm < 1 || mm > 12) return null;
  const year = yy < 70 ? 2000 + yy : 1900 + yy;
  if (dd === 0) dd = new Date(Date.UTC(year, mm, 0)).getUTCDate(); // Tag 00 = Monatsende
  return `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function clean(raw) {
  return String(raw).trim()
    .replace(/^\][A-Za-z]\d/, "")                // Symbologie-Kennung (]d2, ]C1)
    .replaceAll("<GS>", GS).replaceAll("\\x1d", GS).replaceAll("~1", GS)
    .replace(/^\x1d+/, "");                       // führendes Trennzeichen (FNC1 als GS kodiert)
}

function store(out, ai, val) {
  const name = AI[ai]?.[1];
  if (!name) return;
  if (name === "verfall" || name === "herstelldatum") { val = yymmdd(val); if (!val) return; }
  if (name === "gtin") val = val.padStart(14, "0");
  out[name] = val;
}

export function parseGS1(raw) {
  const s = clean(raw);
  const out = { format: "GS1" };
  if (s.startsWith("(")) {
    for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) store(out, m[1], m[2].trim());
    return Object.keys(out).length > 1 ? out : null;
  }
  if (!/^(01|02|00|10|11|17|21|240)\d/.test(s)) return null;
  let i = 0;
  while (i < s.length) {
    if (s[i] === GS) { i++; continue; }
    const ai = AI_SORTED.find((a) => s.startsWith(a, i));
    if (!ai) break;
    i += ai.length;
    const len = AI[ai][0];
    let val;
    if (len) { val = s.slice(i, i + len); i += len; }
    else { let end = s.indexOf(GS, i); if (end < 0) end = s.length; val = s.slice(i, end); i = end; }
    store(out, ai, val);
  }
  return Object.keys(out).length > 1 ? out : null;
}

export function parseHIBC(raw) {
  const s = clean(raw);
  if (!s.startsWith("+")) return null;
  const out = { format: "HIBC" };
  const parts = s.slice(1).split("/");
  let sec = parts[0];
  if (!sec.startsWith("$") && sec.length >= 7) {
    out.hibc_lic = sec.slice(0, 4);
    out.ref = sec.slice(4, -2);           // letzte 2 Zeichen: Einheit + Prüfzeichen
    out.gtin = `HIBC:${out.hibc_lic}${out.ref}`;
    sec = parts[1] || "";
  }
  let m;
  if ((m = sec.match(/^\$\$3(\d{6})(.*)/))) { out.verfall = yymmdd(m[1]); out.charge = m[2].slice(0, -1); }
  else if ((m = sec.match(/^\$\$(\d{4})(.*)/))) { out.verfall = yymmdd(m[1] + "00"); out.charge = m[2].slice(0, -1); }
  else if (sec.startsWith("$")) out.charge = sec.slice(1, -1);
  return out;
}

export const parseCode = (raw) => parseGS1(raw) || parseHIBC(raw);
