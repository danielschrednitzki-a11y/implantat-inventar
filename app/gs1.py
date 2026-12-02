"""Parser für UDI-Barcodes auf Implantatverpackungen.

Unterstützt:
  * GS1 (DataMatrix / GS1-128) – Application Identifier 01, 10, 11, 17, 21, 240 …
    sowohl mit FNC1/GS-Trennzeichen als auch in Klammerschreibweise "(01)…(17)…".
  * HIBC (Health Industry Bar Code, beginnt mit '+') – Grundformat.

Ergebnis: dict mit gtin, charge, seriennr, verfall (YYYY-MM-DD), ref, format.
"""
import re
from datetime import date
import calendar

GS = "\x1d"

# AI -> (feste Länge oder None für variabel, Feldname)
_AI = {
    "00": (18, None),
    "01": (14, "gtin"),
    "02": (14, None),
    "10": (None, "charge"),
    "11": (6, "herstelldatum"),
    "17": (6, "verfall"),
    "21": (None, "seriennr"),
    "22": (None, None),
    "240": (None, "ref"),
    "241": (None, None),
    "30": (None, None),
    "7003": (10, None),
}
_AI_SORTED = sorted(_AI, key=len, reverse=True)


def _yymmdd(s: str) -> str:
    """GS1-Datum YYMMDD -> ISO. Tag 00 = letzter Tag des Monats."""
    yy, mm, dd = int(s[0:2]), int(s[2:4]), int(s[4:6])
    # GS1: Jahrhundert-Fenster; für Verfallsdaten praktisch immer 20xx
    year = 2000 + yy if yy < 70 else 1900 + yy
    if dd == 0:
        dd = calendar.monthrange(year, mm)[1]
    return date(year, mm, dd).isoformat()


def _clean(raw: str) -> str:
    raw = raw.strip()
    # Symbologie-Kennungen von Scannern entfernen (]d2, ]C1, ]Q3)
    raw = re.sub(r"^\][A-Za-z]\d", "", raw)
    # Manche Scanner senden FNC1 als Text
    raw = raw.replace("<GS>", GS).replace("\\x1d", GS).replace("~1", GS)
    return raw


def parse_gs1(raw: str) -> dict | None:
    raw = _clean(raw)
    out: dict = {"format": "GS1"}

    # Klammerschreibweise (01)0123...(17)261231(10)ABC
    if raw.startswith("("):
        for ai, val in re.findall(r"\((\d{2,4})\)([^(]*)", raw):
            _store(out, ai, val.strip())
        return out if len(out) > 1 else None

    s = raw
    # Muss mit bekanntem AI beginnen (auch 2. Zeile eines GS1-128, z. B. "17…10…")
    if not re.match(r"^(01|02|00|10|11|17|21|240)\d", s):
        return None
    i = 0
    while i < len(s):
        if s[i] == GS:
            i += 1
            continue
        ai = next((a for a in _AI_SORTED if s.startswith(a, i)), None)
        if ai is None:
            break  # unbekannter AI -> Rest ignorieren
        i += len(ai)
        length, _ = _AI[ai]
        if length:
            val = s[i:i + length]
            i += length
        else:
            end = s.find(GS, i)
            if end == -1:
                end = len(s)
            val = s[i:end]
            i = end
        _store(out, ai, val)
    return out if len(out) > 1 else None


def _store(out: dict, ai: str, val: str) -> None:
    _, name = _AI.get(ai, (None, None))
    if not name:
        return
    if name in ("verfall", "herstelldatum"):
        try:
            val = _yymmdd(val)
        except (ValueError, IndexError):
            return
    if name == "gtin":
        val = val.zfill(14)
    out[name] = val


def parse_hibc(raw: str) -> dict | None:
    """Vereinfachter HIBC-Parser.
    Primär:   +LIC(4)PCN(1-18)UoM(1)Check
    Sekundär: +$$3YYMMDD LOT / +$$YYMM LOT / +$LOT ...
    """
    raw = _clean(raw)
    if not raw.startswith("+"):
        return None
    out: dict = {"format": "HIBC"}
    parts = raw[1:].split("/")
    prim = parts[0]
    if not prim.startswith("$") and len(prim) >= 7:
        lic = prim[:4]
        pcn = prim[4:-2]   # letzte 2 Zeichen: UoM + Prüfzeichen
        out["ref"] = pcn
        out["hibc_lic"] = lic
        out["gtin_ersatz"] = f"HIBC:{lic}{pcn}"
        sec = parts[1] if len(parts) > 1 else ""
    else:
        sec = prim
    m = re.match(r"^\$\$3(\d{6})(.*)", sec)
    if m:
        try:
            out["verfall"] = _yymmdd(m.group(1))
        except ValueError:
            pass
        out["charge"] = m.group(2)[:-1] if m.group(2) else ""
    else:
        m = re.match(r"^\$\$(\d{4})(.*)", sec)
        if m:
            try:
                out["verfall"] = _yymmdd(m.group(1)[:2] + m.group(1)[2:4] + "00")
            except ValueError:
                pass
            out["charge"] = m.group(2)[:-1] if m.group(2) else ""
        elif sec.startswith("$"):
            out["charge"] = sec[1:-1]
    return out


def parse_code(raw: str) -> dict | None:
    return parse_gs1(raw) or parse_hibc(raw)


def merge_codes(texts: list[str]) -> dict:
    """Mehrere Barcodes einer Verpackung (z. B. GS1-128 in zwei Zeilen) zusammenführen."""
    result: dict = {}
    for t in texts:
        p = parse_code(t)
        if p:
            for k, v in p.items():
                if v and k not in result:
                    result[k] = v
    return result
