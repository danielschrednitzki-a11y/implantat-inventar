"""Erkennung von Implantatverpackungen aus einem Foto.

Stufe 1 (lokal, offline, exakt): UDI-Barcodes (GS1-DataMatrix, GS1-128, HIBC)
         mit zxing-cpp lesen -> GTIN, Charge, Seriennummer, Verfallsdatum.
Stufe 2 (optional, KI): Ist kein Barcode lesbar oder die GTIN unbekannt,
         wird das Etikett per Claude (Vision) ausgelesen: Hersteller,
         Produkt, Größe, REF, LOT, Verfall.

Das Ergebnis ist immer nur ein VORSCHLAG – die Buchung erfolgt erst nach
Bestätigung durch den Benutzer.
"""
import base64
import io
import json
import logging
import os

from PIL import Image, ImageOps

from .gs1 import merge_codes

log = logging.getLogger("inventar.recognize")

AI_MODEL = os.environ.get("INVENTAR_AI_MODEL", "claude-opus-5-5")


def ai_available() -> bool:
    if os.environ.get("INVENTAR_AI", "auto").lower() in ("0", "off", "false", "nein"):
        return False
    return bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))


def _load_image(data: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img)  # iPad-Fotos richtig drehen
    return img.convert("RGB")


def read_barcodes(img: Image.Image) -> list[str]:
    import zxingcpp

    texts: list[str] = []
    variants = [img]
    # Große iPad-Fotos zusätzlich verkleinert versuchen; DataMatrix ist oft winzig,
    # daher auch Graustufen + Kontrast.
    if max(img.size) > 2000:
        v = img.copy()
        v.thumbnail((2000, 2000))
        variants.append(v)
    variants.append(ImageOps.autocontrast(ImageOps.grayscale(img)))
    for v in variants:
        try:
            for r in zxingcpp.read_barcodes(v):
                if r.text and r.text not in texts:
                    texts.append(r.text)
        except Exception as e:  # pragma: no cover
            log.warning("Barcode-Lesefehler: %s", e)
        if texts:
            break
    return texts


_SCHEMA = {
    "type": "object",
    "properties": {
        "hersteller": {"type": "string"},
        "bezeichnung": {"type": "string", "description": "Produktname/Implantattyp"},
        "groesse": {"type": "string", "description": "Größe/Maße, z. B. '4,1 x 10 mm' oder 'Gr. 5'"},
        "ref": {"type": "string", "description": "Artikelnummer (REF)"},
        "gtin": {"type": "string", "description": "GTIN/UDI-DI (14-stellig) falls lesbar, sonst leer"},
        "charge": {"type": "string", "description": "LOT/Charge"},
        "seriennr": {"type": "string", "description": "SN falls vorhanden"},
        "verfall": {"type": "string", "description": "Verfallsdatum als YYYY-MM-DD, sonst leer"},
        "sicherheit": {"type": "string", "enum": ["hoch", "mittel", "niedrig"]},
        "hinweis": {"type": "string", "description": "Unsicherheiten, unlesbare Stellen"},
    },
    "required": ["hersteller", "bezeichnung", "groesse", "ref", "gtin", "charge",
                 "seriennr", "verfall", "sicherheit", "hinweis"],
    "additionalProperties": False,
}

_PROMPT = """Du liest das Etikett einer Implantat-Verpackung (Medizinprodukt) aus.
Extrahiere ausschließlich, was tatsächlich auf dem Etikett steht – nichts raten.
Symbole: REF = Artikelnummer, LOT = Charge, SN = Seriennummer,
Sanduhr-Symbol = Verfallsdatum, Fabrik-Symbol = Herstelldatum (NICHT Verfall).
Datumsangaben in YYYY-MM-DD umwandeln (bei nur Jahr-Monat den letzten Tag des Monats).
Unlesbare Felder leer lassen und im Feld 'hinweis' vermerken.
{katalog}"""


def read_label_ai(img: Image.Image, katalog_hint: str = "") -> dict:
    import anthropic

    v = img.copy()
    v.thumbnail((1568, 1568))
    buf = io.BytesIO()
    v.save(buf, format="JPEG", quality=90)
    b64 = base64.standard_b64encode(buf.getvalue()).decode()

    client = anthropic.Anthropic()
    prompt = _PROMPT.format(
        katalog=("Bekannte Artikel im Katalog (zur Orientierung, nur verwenden wenn "
                 "das Etikett eindeutig passt):\n" + katalog_hint) if katalog_hint else ""
    )
    # Server-seitiger Fallback: lehnt das Modell ab, springt automatisch ein
    # anderes Modell ein (gleicher Aufruf).
    resp = client.beta.messages.create(
        model=AI_MODEL,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        max_tokens=4000,
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": _SCHEMA}},
        messages=[{
            "role": "user",
            "content": [
                {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b64}},
                {"type": "text", "text": prompt},
            ],
        }],
    )
    if resp.stop_reason == "refusal":
        raise RuntimeError("KI hat die Anfrage abgelehnt")
    text = next((b.text for b in resp.content if b.type == "text"), "")
    return json.loads(text)


def recognize(data: bytes, katalog_hint: str = "") -> dict:
    """Gibt {'quelle': 'barcode'|'ki'|'barcode+ki'|'keine', 'daten': {...}, 'codes': [...]} zurück."""
    img = _load_image(data)
    codes = read_barcodes(img)
    daten = merge_codes(codes) if codes else {}
    quelle = "barcode" if daten else "keine"
    return {"quelle": quelle, "daten": daten, "codes": codes, "_img": img}


def enrich_with_ai(result: dict, katalog_hint: str = "") -> dict:
    """KI ergänzt fehlende Felder; Barcode-Werte haben immer Vorrang."""
    img = result.pop("_img", None)
    if img is None or not ai_available():
        return result
    try:
        ki = read_label_ai(img, katalog_hint)
    except Exception as e:
        log.exception("KI-Erkennung fehlgeschlagen")
        result["ki_fehler"] = str(e)
        return result
    daten = result["daten"]
    for k, v in ki.items():
        if k in ("sicherheit", "hinweis"):
            result["ki_" + k] = v
        elif v and not daten.get(k):
            daten[k] = v
    result["quelle"] = "barcode+ki" if result["quelle"] == "barcode" else "ki"
    return result
