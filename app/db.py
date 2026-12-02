"""SQLite-Datenhaltung.

Die Datenbankdatei liegt in INVENTAR_DATA_DIR (z. B. ein Netzlaufwerk).
Wichtig: Es darf immer nur EIN Serverprozess auf die Datei schreiben.
Alle iPads/PCs greifen über den Browser auf diesen einen Server zu,
nie direkt auf die Datei.
"""
import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

DATA_DIR = Path(os.environ.get("INVENTAR_DATA_DIR", Path(__file__).resolve().parent.parent / "data"))
DB_PATH = DATA_DIR / "inventar.sqlite"

# Ein globaler Lock serialisiert Schreibzugriffe – auf Netzlaufwerken ist
# das SQLite-eigene Locking unzuverlässig, deshalb sichern wir zusätzlich ab.
_lock = threading.RLock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS schrank (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    standort    TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS artikel (
    id           INTEGER PRIMARY KEY,
    hersteller   TEXT DEFAULT '',
    bezeichnung  TEXT NOT NULL,
    groesse      TEXT DEFAULT '',
    ref          TEXT DEFAULT '',          -- Artikelnummer / REF
    gtin         TEXT UNIQUE,              -- aus UDI-Barcode (GS1 AI 01)
    kategorie    TEXT DEFAULT ''
);

-- Soll-Bestand je Schrank und Artikel
CREATE TABLE IF NOT EXISTS soll (
    schrank_id  INTEGER NOT NULL REFERENCES schrank(id) ON DELETE CASCADE,
    artikel_id  INTEGER NOT NULL REFERENCES artikel(id) ON DELETE CASCADE,
    soll        INTEGER NOT NULL DEFAULT 1,
    mindest     INTEGER NOT NULL DEFAULT 1,   -- darunter = ROT
    PRIMARY KEY (schrank_id, artikel_id)
);

-- Einzelne physische Implantate (eine Zeile = ein Stück)
CREATE TABLE IF NOT EXISTS bestand (
    id           INTEGER PRIMARY KEY,
    artikel_id   INTEGER NOT NULL REFERENCES artikel(id),
    schrank_id   INTEGER NOT NULL REFERENCES schrank(id),
    charge       TEXT DEFAULT '',     -- LOT (AI 10)
    seriennr     TEXT DEFAULT '',     -- SN  (AI 21)
    verfall      TEXT DEFAULT '',     -- ISO-Datum YYYY-MM-DD (AI 17)
    eingang_ts   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    status       TEXT NOT NULL DEFAULT 'lager',   -- lager | entnommen
    entnahme_ts  TEXT
);
CREATE INDEX IF NOT EXISTS ix_bestand_lager ON bestand(schrank_id, artikel_id, status);

-- Protokoll aller Bewegungen
CREATE TABLE IF NOT EXISTS journal (
    id          INTEGER PRIMARY KEY,
    ts          TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    typ         TEXT NOT NULL,         -- eingang | entnahme | korrektur | stammdaten
    bestand_id  INTEGER,
    artikel_id  INTEGER,
    schrank_id  INTEGER,
    benutzer    TEXT DEFAULT '',
    info        TEXT DEFAULT ''
);
"""


def _connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    # WAL funktioniert NICHT auf Netzlaufwerken (SMB/NFS) -> klassisches Journal
    con.execute("PRAGMA journal_mode = DELETE")
    con.execute("PRAGMA synchronous = FULL")
    return con


_con: sqlite3.Connection | None = None


def get_con() -> sqlite3.Connection:
    global _con
    if _con is None:
        _con = _connect()
        _con.executescript(SCHEMA)
        _con.commit()
    return _con


@contextmanager
def tx():
    """Transaktion mit globalem Lock."""
    with _lock:
        con = get_con()
        try:
            yield con
            con.commit()
        except Exception:
            con.rollback()
            raise


def q(sql: str, params=()) -> list[dict]:
    with _lock:
        return [dict(r) for r in get_con().execute(sql, params).fetchall()]


def q1(sql: str, params=()) -> dict | None:
    rows = q(sql, params)
    return rows[0] if rows else None
