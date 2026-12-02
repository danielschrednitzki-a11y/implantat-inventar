# Implantat-Inventar

Browserbasierte Bestandsführung für Implantate mit Soll/Ist-Ampel –
optimiert für iPads direkt am Schrank, nutzbar von jedem PC in Saal und Büro.

| Ampel | Bedeutung |
|---|---|
| 🟢 Grün | Ist ≥ Soll |
| 🟡 Gelb | knapp: Ist < Soll, aber ≥ Mindestbestand |
| 🔴 Rot | fehlt: Ist < Mindestbestand (Standard: 0 Stück) |

Verfallene Stücke zählen **nicht** zum Ist-Bestand und werden extra gewarnt;
Stücke mit Verfall in ≤ 30 Tagen werden gelb markiert.

## Funktionen

- **Übersicht** aller Schränke mit Ampel-Zählern, Bestellliste als CSV (Excel)
- **Schrankansicht** mit großen Soll/Ist-Kacheln, gruppiert nach Implantattyp,
  Filter „nur fehlend/knapp“, aktualisiert sich automatisch alle 20 s
- **Kiosk-Modus** für das fest montierte iPad: `http://server:8080/#/schrank/1?kiosk=1`
- **Wareneingang per Foto**: iPad-Kamera → UDI-Barcode (GS1-DataMatrix, GS1-128, HIBC)
  wird ausgelesen → Artikel, Größe, Charge, Seriennummer, Verfallsdatum vorausgefüllt
- **KI-Fallback (optional)**: Ist kein Barcode lesbar oder der Artikel neu, liest Claude
  das Etikett (Hersteller, Produkt, Größe, REF, LOT, Verfall). Immer nur Vorschlag –
  der Benutzer bestätigt.
- **Lernender Katalog**: unbekannte GTIN → Artikel einmal anlegen, ab dann automatisch erkannt
- **Handscanner** (USB/Bluetooth, Tastatur-Modus) werden ebenfalls unterstützt
- **Entnahme** per Scan (exakt nach Charge/SN) oder per „−“ an der Kachel (FIFO nach Verfall)
- **Verfallsliste**, **Protokoll** aller Bewegungen, Duplikat-Schutz bei Seriennummern

## Architektur

```
 iPad am Schrank ─┐
 PC im OP-Saal  ──┼── Browser ──►  Inventar-Server (Python, 1 Prozess)  ──►  inventar.sqlite
 PC im Büro     ──┘   (WLAN/LAN)    Windows-VM / PC im Kliniknetz             auf Netzlaufwerk
```

**Warum ein kleiner Server und nicht nur eine Datei?** Ein iPad-Browser kann nicht direkt
auf ein Netzlaufwerk (SMB) schreiben, und mehrere Geräte, die gleichzeitig dieselbe Datei
ändern, führen früher oder später zu Datenverlust. Deshalb schreibt **nur der Server**
in die Datenbankdatei; alle Geräte gehen über den Browser. Die Datei selbst liegt trotzdem
zentral auf dem Netzlaufwerk (wird mitgesichert).

> ⚠️ Es darf nur **ein** Serverprozess gleichzeitig auf die Datenbankdatei zugreifen.
> Die Datei nicht mit Excel/Access o. Ä. öffnen, solange der Server läuft.

## Installation (Windows)

1. Python 3.11+ installieren (python.org, „Add to PATH“).
2. Ordner auf den Server/PC kopieren.
3. In `start.bat` den Pfad `INVENTAR_DATA_DIR` auf das Netzlaufwerk setzen (UNC-Pfad).
4. `start.bat` ausführen → im Browser `http://<servername>:8080` öffnen.
5. Unter **Stammdaten** Schränke, Artikel und Soll-Bestände anlegen.
6. Auf dem iPad in Safari den Kiosk-Link öffnen → „Teilen → Zum Home-Bildschirm“,
   dann ggf. *Geführter Zugriff* (Einstellungen → Bedienungshilfen) aktivieren.

Für Dauerbetrieb den Server als Windows-Dienst einrichten (z. B. mit NSSM) – IT fragen.

### Linux / Test

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
INVENTAR_DATA_DIR=/pfad/zum/share .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8080
.venv/bin/python -m scripts.demo_daten     # optional Demo-Daten
.venv/bin/python -m pytest tests
```

## Konfiguration (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `INVENTAR_DATA_DIR` | `./data` | Ordner der Datenbank (Netzlaufwerk) |
| `INVENTAR_VERFALL_WARN_TAGE` | `30` | Vorwarnzeit Verfall |
| `ANTHROPIC_API_KEY` | – | aktiviert die KI-Etikettenerkennung |
| `INVENTAR_AI` | `auto` | `off` schaltet KI aus |
| `INVENTAR_AI_MODEL` | `claude-opus-5-5` | Modell für die Etikettenerkennung |

## Hinweise Klinik-IT / Datenschutz

- Es werden **keine Patientendaten** gespeichert (Feld „Saal/OP-Nr.“ bewusst ohne Patientenbezug).
- KI-Erkennung sendet das **Foto des Etiketts** an die Anthropic-API (Cloud). Vor Aktivierung
  mit IT-Sicherheit/Datenschutz abstimmen; ohne API-Key läuft alles rein lokal (Barcode).
- **Kamera im Browser:** Der Foto-Button nutzt die iPad-Kamera-App und funktioniert auch über
  http. Für einen späteren Live-Scanner im Browser ist HTTPS (internes Zertifikat) nötig.
- Noch **keine Benutzeranmeldung** – Name wird pro Gerät für das Protokoll gespeichert.
  Für den Produktivbetrieb: Anmeldung (z. B. AD/LDAP) ergänzen.
- Backup: Datenbankdatei wird mit dem Netzlaufwerk gesichert.
