# Implantat-Inventar

Soll/Ist-Ampel für Implantatschränke – im Browser auf dem iPad am Schrank, in jedem Saal und Büro.
**Kein eigener Server:** Die Daten liegen in **einer Excel-Datei in Office 365** (SharePoint/OneDrive).
Wareneingang per **Foto mehrerer Kisten** (Beschriftung nach oben).

| Ampel | Bedeutung |
|---|---|
| 🟢 grün | Ist ≥ Soll |
| 🟡 gelb | knapp: unter Soll, aber ≥ Mindestbestand |
| 🔴 rot | fehlt: unter Mindestbestand bzw. 0 |

## So funktioniert es

```
iPad am Schrank ─┐                              ┌─ Excel-Datei in SharePoint/OneDrive
PC im OP-Saal   ─┼─ Browser ─ App (statische ──►│   Blatt "Artikel"   (Soll, Mindest, Ist, Ampel)
PC im Büro      ─┘            Webseite)         │   Blatt "Buchungen" (jede Zu-/Abbuchung)
                              Microsoft-Anmeldung└─ auch direkt in Excel lesbar & pflegbar
```

- Die App ist eine **reine Webseite** (HTML/JS). Sie speichert nichts selbst, sondern liest und
  schreibt die Excel-Datei über die offizielle Microsoft-365-Schnittstelle mit der Anmeldung des Benutzers.
- **Ist-Bestand = Summe der Buchungen** (Excel-Formel). Die App hängt nur Zeilen an – mehrere iPads
  gleichzeitig sind dadurch unkritisch, und jede Änderung ist nachvollziehbar.
- **Soll/Mindestbestand, Artikel, Schränke** werden bequem **direkt in Excel** gepflegt.
  Die Ampel ist in Excel zusätzlich als Farbmarkierung sichtbar.

### Foto-Erfassung mehrerer Kisten
1. Kisten nebeneinander legen, Beschriftung nach oben, von oben ohne Spiegelung fotografieren.
2. **Barcodes** (UDI-DataMatrix/GS1/HIBC) werden **lokal im Browser** gelesen – jede Kiste ein Code,
   gruppiert nach Artikel (GTIN). Trägt eine Kiste mehrere Codes, wird sie nur einmal gezählt.
3. **Optional KI** (Claude): zählt die Kisten zusätzlich anhand der Beschriftung und ordnet sie den
   Artikeln zu – fängt Kisten mit unlesbarem Code auf und füllt bei neuen Artikeln Name/Größe vor.
4. Ergebnisliste prüfen, Mengen ggf. korrigieren → **Einbuchen**.

Modi: **Eingang** (+), **Entnahme** (−), **Inventur** (gezählte Menge ersetzt den Ist-Bestand).
Unbekannte Artikel werden beim ersten Mal angelegt bzw. einem vorhandenen Artikel zugeordnet –
die GTIN wird gespeichert, ab dann erfolgt die Erkennung automatisch.
Zusätzlich gibt es an jeder Kachel **+ / −** für einzelne Stücke.

## Ausprobieren (Demo-Modus)

Solange `config.json` leer ist, läuft die App im Demo-Modus (Daten nur im Browser des Geräts).

```bash
npm install
npm run dev        # http://localhost:8080
npm test
```

## Einrichtung mit Office 365 (einmalig, mit der IT)

### 1. Excel-Datei ablegen
`vorlage/Implantat-Inventar.xlsx` in eine SharePoint-Bibliothek (z. B. Team „OP-Pflege“) hochladen.
Alle Benutzer brauchen **Bearbeiten-Rechte**. Beispielzeilen löschen, eigene Artikel/Soll eintragen.
Tabellen `tArtikel`/`tBuchungen` und Spaltennamen nicht umbenennen.
Den **Link** der Datei kopieren („Link kopieren“ – Personen in der Organisation).

### 2. App-Registrierung in Microsoft Entra ID (IT/Admin)
- Entra Admin Center → App-Registrierungen → Neu: „Implantat-Inventar“, nur dieses Verzeichnis
- Plattform **Single-Page-Anwendung (SPA)**, Umleitungs-URI = Web-Adresse der App (Schritt 3),
  z. B. `https://inventar.<klinik>.de/`
- API-Berechtigungen: Microsoft Graph → delegiert → **`Files.ReadWrite.All`** → Administratorzustimmung erteilen
- Notieren: **Anwendungs-ID (clientId)** und **Verzeichnis-ID (tenantId)**

### 3. Webseite bereitstellen (statisch, kein Server zu betreiben)
`npm run build` erzeugt den Ordner `dist/`. Diesen auf einen **statischen HTTPS-Webspeicher** kopieren,
z. B. **Azure Static Web Apps** (kostenlose Stufe, im Klinik-Tenant) oder ein vorhandener interner Webserver.
Hinweis: Eine SharePoint-Bibliothek kann HTML-Seiten nicht als App ausführen.

### 4. `config.json` ausfüllen (im bereitgestellten Ordner)
```json
{ "clientId": "…", "tenantId": "…", "excelLink": "https://<klinik>.sharepoint.com/:x:/s/…", "kiModell": "claude-opus-5-5" }
```

### 5. iPads
Safari → App-Adresse öffnen → mit dem Klinik-Konto anmelden.
Für fest montierte iPads unter *Einstellungen* den Kiosk-Link des Schranks öffnen → Teilen →
„Zum Home-Bildschirm“, optional *Geführter Zugriff*.

## KI-Erkennung (optional)
Unter *Einstellungen* pro Gerät einen Anthropic-API-Schlüssel eintragen.
- Fotos der Etiketten werden an Anthropic (Cloud) übertragen – **nur nach Freigabe durch
  IT-Sicherheit/Datenschutz**. Auf den Etiketten stehen keine Patientendaten.
- Der Schlüssel liegt im Browser des Geräts – nur auf klinikeigenen, verwalteten iPads verwenden.
- Ohne Schlüssel funktioniert alles über die Barcodes (lokal, offline).

## Bekannte Einschränkungen
- **Anmeldung:** Microsoft-Anmeldungen in reinen Web-Apps laufen nach ca. 24 h ab; auf iPads kann daher
  etwa täglich eine erneute Anmeldung nötig sein (abhängig von den Richtlinien der Klinik-IT).
- Erkennung hängt von der Fotoqualität ab: Barcodes müssen scharf und ohne Spiegelung sichtbar sein.
  Bei vielen Kisten lieber 2 Fotos machen. Mengen vor dem Buchen immer kurz prüfen.
- Es wird nur die **Stückzahl** geführt (kein Verfallsdatum/Charge).

## Projektaufbau
| Pfad | Inhalt |
|---|---|
| `src/main.js` | Oberfläche (Übersicht, Schrank, Foto-Erfassung, Protokoll, Einstellungen) |
| `src/store.js` | Excel-Anbindung (Microsoft Graph) und Demo-Speicher |
| `src/scan.js` | Mehrfach-Barcodeerkennung, KI-Zählung, Zusammenführen |
| `src/gs1.js` | UDI-Parser (GS1, HIBC) |
| `vorlage/` | Excel-Vorlage + Erzeugungsskript |
| `public/` | HTML, CSS, `config.json` |
