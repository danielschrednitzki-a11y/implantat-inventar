"""Implantat-Inventar – Webserver (FastAPI).

Start:  uvicorn app.main:app --host 0.0.0.0 --port 8080
"""
import csv
import io
import os
import re
from datetime import date, timedelta
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import db
from .gs1 import parse_code
from .recognize import ai_available, enrich_with_ai, recognize

VERFALL_WARN_TAGE = int(os.environ.get("INVENTAR_VERFALL_WARN_TAGE", "30"))
STATIC = Path(__file__).resolve().parent.parent / "static"

app = FastAPI(title="Implantat-Inventar")


# --------------------------------------------------------------------------- Status / Ampel

def ampel(ist: int, soll: int, mindest: int) -> str:
    if ist >= soll:
        return "gruen"
    if ist >= max(mindest, 1) and ist > 0:
        return "gelb"
    return "rot"


def status_rows(schrank_id: int | None = None) -> list[dict]:
    heute = date.today().isoformat()
    warn = (date.today() + timedelta(days=VERFALL_WARN_TAGE)).isoformat()
    sql = """
    SELECT s.schrank_id, s.artikel_id, s.soll, s.mindest,
           a.hersteller, a.bezeichnung, a.groesse, a.ref, a.gtin, a.kategorie,
           sc.name AS schrank,
           (SELECT COUNT(*) FROM bestand b WHERE b.schrank_id=s.schrank_id AND b.artikel_id=s.artikel_id
                AND b.status='lager' AND (b.verfall='' OR b.verfall>=?)) AS ist,
           (SELECT COUNT(*) FROM bestand b WHERE b.schrank_id=s.schrank_id AND b.artikel_id=s.artikel_id
                AND b.status='lager' AND b.verfall<>'' AND b.verfall<?) AS verfallen,
           (SELECT COUNT(*) FROM bestand b WHERE b.schrank_id=s.schrank_id AND b.artikel_id=s.artikel_id
                AND b.status='lager' AND b.verfall<>'' AND b.verfall>=? AND b.verfall<=?) AS bald_verfallend,
           (SELECT MIN(b.verfall) FROM bestand b WHERE b.schrank_id=s.schrank_id AND b.artikel_id=s.artikel_id
                AND b.status='lager' AND b.verfall>=?) AS naechster_verfall
    FROM soll s JOIN artikel a ON a.id=s.artikel_id JOIN schrank sc ON sc.id=s.schrank_id
    {where}
    ORDER BY sc.name, a.kategorie, a.bezeichnung, a.groesse
    """
    params = [heute, heute, heute, warn, heute]
    where = ""
    if schrank_id is not None:
        where = "WHERE s.schrank_id=?"
        params.append(schrank_id)
    rows = db.q(sql.format(where=where), params)
    for r in rows:
        r["ampel"] = ampel(r["ist"], r["soll"], r["mindest"])
        r["fehlend"] = max(0, r["soll"] - r["ist"])
    return rows


@app.get("/api/schraenke")
def schraenke():
    out = []
    for s in db.q("SELECT * FROM schrank ORDER BY name"):
        rows = status_rows(s["id"])
        s["rot"] = sum(r["ampel"] == "rot" for r in rows)
        s["gelb"] = sum(r["ampel"] == "gelb" for r in rows)
        s["gruen"] = sum(r["ampel"] == "gruen" for r in rows)
        s["verfallen"] = sum(r["verfallen"] for r in rows)
        s["bald_verfallend"] = sum(r["bald_verfallend"] for r in rows)
        s["positionen"] = len(rows)
        out.append(s)
    return out


@app.get("/api/status")
def status(schrank_id: int | None = None):
    return status_rows(schrank_id)


@app.get("/api/info")
def info():
    return {"ki": ai_available(), "verfall_warn_tage": VERFALL_WARN_TAGE, "db": str(db.DB_PATH)}


# --------------------------------------------------------------------------- Stammdaten

class SchrankIn(BaseModel):
    name: str
    standort: str = ""


@app.post("/api/schraenke")
def schrank_neu(s: SchrankIn):
    with db.tx() as con:
        cur = con.execute("INSERT INTO schrank(name, standort) VALUES (?,?)", (s.name, s.standort))
    return {"id": cur.lastrowid}


@app.put("/api/schraenke/{sid}")
def schrank_aendern(sid: int, s: SchrankIn):
    with db.tx() as con:
        con.execute("UPDATE schrank SET name=?, standort=? WHERE id=?", (s.name, s.standort, sid))
    return {"ok": True}


@app.delete("/api/schraenke/{sid}")
def schrank_loeschen(sid: int):
    if db.q1("SELECT 1 FROM bestand WHERE schrank_id=? AND status='lager'", (sid,)):
        raise HTTPException(400, "Schrank enthält noch Bestand")
    with db.tx() as con:
        con.execute("DELETE FROM schrank WHERE id=?", (sid,))
    return {"ok": True}


class ArtikelIn(BaseModel):
    hersteller: str = ""
    bezeichnung: str
    groesse: str = ""
    ref: str = ""
    gtin: str | None = None
    kategorie: str = ""


def _norm_gtin(g: str | None) -> str | None:
    if not g:
        return None
    g = g.strip()
    if g.startswith("HIBC:"):
        return g
    g = re.sub(r"\D", "", g)
    return g.zfill(14) if g else None


@app.get("/api/artikel")
def artikel_liste():
    return db.q("SELECT * FROM artikel ORDER BY hersteller, bezeichnung, groesse")


@app.post("/api/artikel")
def artikel_neu(a: ArtikelIn):
    gtin = _norm_gtin(a.gtin)
    if gtin and db.q1("SELECT 1 FROM artikel WHERE gtin=?", (gtin,)):
        raise HTTPException(400, "GTIN bereits vorhanden")
    with db.tx() as con:
        cur = con.execute(
            "INSERT INTO artikel(hersteller,bezeichnung,groesse,ref,gtin,kategorie) VALUES (?,?,?,?,?,?)",
            (a.hersteller, a.bezeichnung, a.groesse, a.ref, gtin, a.kategorie))
    return {"id": cur.lastrowid}


@app.put("/api/artikel/{aid}")
def artikel_aendern(aid: int, a: ArtikelIn):
    with db.tx() as con:
        con.execute(
            "UPDATE artikel SET hersteller=?,bezeichnung=?,groesse=?,ref=?,gtin=?,kategorie=? WHERE id=?",
            (a.hersteller, a.bezeichnung, a.groesse, a.ref, _norm_gtin(a.gtin), a.kategorie, aid))
    return {"ok": True}


@app.delete("/api/artikel/{aid}")
def artikel_loeschen(aid: int):
    if db.q1("SELECT 1 FROM bestand WHERE artikel_id=?", (aid,)):
        raise HTTPException(400, "Artikel hat Bestandshistorie und kann nicht gelöscht werden")
    with db.tx() as con:
        con.execute("DELETE FROM artikel WHERE id=?", (aid,))
    return {"ok": True}


class SollIn(BaseModel):
    schrank_id: int
    artikel_id: int
    soll: int
    mindest: int = 1


@app.put("/api/soll")
def soll_setzen(s: SollIn):
    if s.soll < 0 or s.mindest < 0:
        raise HTTPException(400, "Werte dürfen nicht negativ sein")
    with db.tx() as con:
        con.execute(
            """INSERT INTO soll(schrank_id,artikel_id,soll,mindest) VALUES (?,?,?,?)
               ON CONFLICT(schrank_id,artikel_id) DO UPDATE SET soll=excluded.soll, mindest=excluded.mindest""",
            (s.schrank_id, s.artikel_id, s.soll, s.mindest))
    return {"ok": True}


@app.delete("/api/soll/{schrank_id}/{artikel_id}")
def soll_loeschen(schrank_id: int, artikel_id: int):
    with db.tx() as con:
        con.execute("DELETE FROM soll WHERE schrank_id=? AND artikel_id=?", (schrank_id, artikel_id))
    return {"ok": True}


# --------------------------------------------------------------------------- Erkennung

def _finde_artikel(daten: dict) -> dict | None:
    gtin = _norm_gtin(daten.get("gtin") or daten.get("gtin_ersatz"))
    if gtin:
        a = db.q1("SELECT * FROM artikel WHERE gtin=?", (gtin,))
        if a:
            return a
    ref = (daten.get("ref") or "").strip()
    if ref:
        norm = re.sub(r"[\s\-./]", "", ref).upper()
        for a in db.q("SELECT * FROM artikel WHERE ref<>''"):
            if re.sub(r"[\s\-./]", "", a["ref"]).upper() == norm:
                return a
    return None


def _katalog_hint() -> str:
    rows = db.q("SELECT hersteller, bezeichnung, groesse, ref FROM artikel LIMIT 300")
    return "\n".join(f"- {r['hersteller']} | {r['bezeichnung']} | {r['groesse']} | REF {r['ref']}" for r in rows)


def _vorschlag(res: dict) -> dict:
    daten = res["daten"]
    art = _finde_artikel(daten)
    res["artikel"] = art
    # Passende Lagerstücke (für Entnahme)
    if art:
        sql = "SELECT b.*, s.name AS schrank FROM bestand b JOIN schrank s ON s.id=b.schrank_id " \
              "WHERE b.artikel_id=? AND b.status='lager'"
        params: list = [art["id"]]
        if daten.get("seriennr"):
            sql += " AND b.seriennr=?"
            params.append(daten["seriennr"])
        elif daten.get("charge"):
            sql += " AND b.charge=?"
            params.append(daten["charge"])
        res["lagerstuecke"] = db.q(sql + " ORDER BY b.verfall", params)
        res["soll_schraenke"] = db.q("SELECT schrank_id FROM soll WHERE artikel_id=?", (art["id"],))
    else:
        res["lagerstuecke"] = []
        res["soll_schraenke"] = []
    if daten.get("seriennr") and art:
        res["duplikat"] = bool(db.q1(
            "SELECT 1 FROM bestand WHERE artikel_id=? AND seriennr=? AND status='lager'",
            (art["id"], daten["seriennr"])))
    if daten.get("verfall") and daten["verfall"] < date.today().isoformat():
        res["warnung"] = "ACHTUNG: Verfallsdatum überschritten!"
    return res


@app.post("/api/erkennen")
async def erkennen(foto: UploadFile | None = File(None), code: str = Form("")):
    """Foto (iPad-Kamera) ODER Scanner-Code (Handscanner als Tastatur)."""
    if code.strip():
        daten = parse_code(code) or {}
        res = {"quelle": "scanner" if daten else "keine", "daten": daten, "codes": [code]}
        return _vorschlag(res)
    if not foto:
        raise HTTPException(400, "Foto oder Code erforderlich")
    data = await foto.read()
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(413, "Bild zu groß")
    try:
        res = recognize(data)
    except Exception as e:
        raise HTTPException(400, f"Bild konnte nicht gelesen werden: {e}")
    # KI nur, wenn Barcode nicht reicht (kein Code, oder Artikel unbekannt -> Name/Größe fehlt)
    if not res["daten"] or not _finde_artikel(res["daten"]):
        res = enrich_with_ai(res, _katalog_hint())
    res.pop("_img", None)
    return _vorschlag(res)


# --------------------------------------------------------------------------- Buchungen

class EingangIn(BaseModel):
    schrank_id: int
    artikel_id: int | None = None
    neuer_artikel: ArtikelIn | None = None
    charge: str = ""
    seriennr: str = ""
    verfall: str = ""
    anzahl: int = 1
    benutzer: str = ""


@app.post("/api/eingang")
def eingang(e: EingangIn):
    if e.anzahl < 1 or e.anzahl > 100:
        raise HTTPException(400, "Anzahl 1–100")
    if e.seriennr and e.anzahl != 1:
        raise HTTPException(400, "Mit Seriennummer nur Anzahl 1 möglich")
    if e.verfall and not re.match(r"^\d{4}-\d{2}-\d{2}$", e.verfall):
        raise HTTPException(400, "Verfallsdatum im Format JJJJ-MM-TT")
    if not db.q1("SELECT 1 FROM schrank WHERE id=?", (e.schrank_id,)):
        raise HTTPException(400, "Schrank unbekannt")
    artikel_id = e.artikel_id
    if not artikel_id:
        if not e.neuer_artikel:
            raise HTTPException(400, "Artikel fehlt")
        artikel_id = artikel_neu(e.neuer_artikel)["id"]
    if e.seriennr and db.q1("SELECT 1 FROM bestand WHERE artikel_id=? AND seriennr=? AND status='lager'",
                            (artikel_id, e.seriennr)):
        raise HTTPException(400, "Dieses Implantat (Seriennummer) ist bereits eingebucht")
    ids = []
    with db.tx() as con:
        for _ in range(e.anzahl):
            cur = con.execute(
                "INSERT INTO bestand(artikel_id,schrank_id,charge,seriennr,verfall) VALUES (?,?,?,?,?)",
                (artikel_id, e.schrank_id, e.charge, e.seriennr, e.verfall))
            ids.append(cur.lastrowid)
            con.execute(
                "INSERT INTO journal(typ,bestand_id,artikel_id,schrank_id,benutzer,info) VALUES (?,?,?,?,?,?)",
                ("eingang", cur.lastrowid, artikel_id, e.schrank_id, e.benutzer,
                 f"LOT {e.charge} SN {e.seriennr} EXP {e.verfall}".strip()))
        # Artikel ohne Soll in diesem Schrank -> Soll-Zeile anlegen (soll 0), damit er sichtbar ist
        con.execute("INSERT OR IGNORE INTO soll(schrank_id,artikel_id,soll,mindest) VALUES (?,?,0,0)",
                    (e.schrank_id, artikel_id))
    return {"ok": True, "bestand_ids": ids, "artikel_id": artikel_id}


class EntnahmeIn(BaseModel):
    bestand_id: int | None = None
    schrank_id: int | None = None
    artikel_id: int | None = None
    grund: str = "Verbrauch"      # Verbrauch | Verfall | Rücksendung | Korrektur
    benutzer: str = ""
    info: str = ""                # z. B. Saal / OP-Nr. (keine Patientendaten!)


@app.post("/api/entnahme")
def entnahme(e: EntnahmeIn):
    if e.bestand_id:
        b = db.q1("SELECT * FROM bestand WHERE id=? AND status='lager'", (e.bestand_id,))
    elif e.schrank_id and e.artikel_id:
        # FIFO: zuerst das am frühesten verfallende Stück
        b = db.q1("""SELECT * FROM bestand WHERE schrank_id=? AND artikel_id=? AND status='lager'
                     ORDER BY CASE WHEN verfall='' THEN '9999' ELSE verfall END, id LIMIT 1""",
                  (e.schrank_id, e.artikel_id))
    else:
        raise HTTPException(400, "bestand_id oder schrank_id+artikel_id angeben")
    if not b:
        raise HTTPException(404, "Kein passendes Stück im Lager")
    with db.tx() as con:
        con.execute("UPDATE bestand SET status='entnommen', entnahme_ts=datetime('now','localtime') WHERE id=?",
                    (b["id"],))
        con.execute(
            "INSERT INTO journal(typ,bestand_id,artikel_id,schrank_id,benutzer,info) VALUES (?,?,?,?,?,?)",
            ("entnahme", b["id"], b["artikel_id"], b["schrank_id"], e.benutzer,
             f"{e.grund}; LOT {b['charge']} SN {b['seriennr']} {e.info}".strip()))
    return {"ok": True, "bestand_id": b["id"]}


@app.get("/api/bestand")
def bestand(schrank_id: int | None = None, artikel_id: int | None = None):
    sql = """SELECT b.*, s.name AS schrank, a.bezeichnung, a.groesse, a.hersteller
             FROM bestand b JOIN schrank s ON s.id=b.schrank_id JOIN artikel a ON a.id=b.artikel_id
             WHERE b.status='lager'"""
    params: list = []
    if schrank_id:
        sql += " AND b.schrank_id=?"
        params.append(schrank_id)
    if artikel_id:
        sql += " AND b.artikel_id=?"
        params.append(artikel_id)
    return db.q(sql + " ORDER BY b.verfall", params)


@app.get("/api/verfall")
def verfall(tage: int = VERFALL_WARN_TAGE):
    grenze = (date.today() + timedelta(days=tage)).isoformat()
    return db.q("""SELECT b.*, s.name AS schrank, a.bezeichnung, a.groesse, a.hersteller, a.ref
                   FROM bestand b JOIN schrank s ON s.id=b.schrank_id JOIN artikel a ON a.id=b.artikel_id
                   WHERE b.status='lager' AND b.verfall<>'' AND b.verfall<=? ORDER BY b.verfall""", (grenze,))


@app.get("/api/journal")
def journal(limit: int = 200):
    return db.q("""SELECT j.*, s.name AS schrank, a.bezeichnung, a.groesse
                   FROM journal j LEFT JOIN schrank s ON s.id=j.schrank_id LEFT JOIN artikel a ON a.id=j.artikel_id
                   ORDER BY j.id DESC LIMIT ?""", (min(limit, 2000),))


@app.get("/api/export/bestellliste.csv")
def bestellliste():
    """Alle Positionen mit Fehlmenge – für die Nachbestellung (Excel, Semikolon)."""
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";")
    w.writerow(["Schrank", "Hersteller", "Bezeichnung", "Größe", "REF", "Soll", "Ist", "Fehlend", "Ampel"])
    for r in status_rows():
        if r["fehlend"] > 0:
            w.writerow([r["schrank"], r["hersteller"], r["bezeichnung"], r["groesse"], r["ref"],
                        r["soll"], r["ist"], r["fehlend"], r["ampel"]])
    data = "﻿" + buf.getvalue()  # BOM für Excel
    return StreamingResponse(iter([data]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": "attachment; filename=bestellliste.csv"})


# --------------------------------------------------------------------------- Frontend

app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")
