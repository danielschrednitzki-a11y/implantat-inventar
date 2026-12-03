# Implantat-Inventar

Soll/Ist-Ampel für Implantatschränke – im Browser auf dem iPad am Schrank, in jedem Saal und Büro.

**App:** https://danielschrednitzki-a11y.github.io/implantat-inventar/
**Daten:** Online-Datenbank Supabase (Rechenzentrum Frankfurt) – kein eigener Server, keine Patientendaten.

| Ampel | Bedeutung |
|---|---|
| 🟢 grün | Ist ≥ Soll |
| 🟡 gelb | knapp: unter Soll, aber ≥ Mindestbestand |
| 🔴 rot | fehlt: unter Mindestbestand bzw. 0 |

## Bedienung
- **Übersicht** – umschaltbar zwischen **Liste**, **Schränke** (Schränke nebeneinander, jeder Artikel ein
  Schubkasten mit Name und Ampel) und **Kacheln** (frei im Raster angeordnet).
  - Artikel **antippen** → grau markiert. Mehrere möglich, in allen Ansichten.
  - **Herausnehmen**: zieht je markiertem Artikel 1 Stück ab (mit „Widerrufen“).
  - **Hineinlegen**: bucht je 1 Stück zu – nach der Rückfrage „Haben Sie wirklich diese Artikel hineingelegt?“.
  - **Bearbeiten** (Schränke/Kacheln): Schubkästen per Ziehen ordnen oder in einen anderen Schrank verschieben
    (Antippen öffnet „Verschieben nach …“); Kacheln auf freie Stellen ziehen bzw. tauschen.
  - Bestellliste (CSV für Excel), Suche, Kiosk-Modus je Schrank für das iPad am Schrank.
- **Lieferung:** mehrere Kisten (Beschriftung nach oben) fotografieren → Barcodes werden erkannt
  und gezählt → prüfen → einbuchen. Trägt eine Kiste mehrere Codes (DataMatrix, Strichcode, HIBC), merkt sich die App
  alle beim Artikel (Spalte „Codes“ in den Stammdaten) – ab dem nächsten Foto wird jede Kiste ohne KI nur einmal gezählt. Zweiter Modus **Inventur** (gezählte Menge ersetzt den Bestand).
- **Stammdaten:** Artikel, Schrank, Soll und Mindestbestand pflegen; CSV-Import aus Excel
  (Spalten `Schrank; Kategorie; Hersteller; Bezeichnung; Größe; REF; GTIN; Soll; Mindest; Ist`)
- **Protokoll:** jede Buchung mit Zeit und Benutzer; Buchungen sind nicht löschbar (Korrektur = neue Buchung)
- Alle Geräte aktualisieren sich **live**, sobald irgendwo gebucht wird.

## Verwaltung (Supabase-Dashboard)
- **Benutzer anlegen:** Authentication → Users → Add user (Auto Confirm). Selbst-Registrierung ist gesperrt.
- **Schrank-iPads:** gemeinsames Konto, das Gerät bleibt angemeldet. Kiosk-Links unter *Einstellungen* in der App.
- **Datensicherung:** Export unter *Stammdaten* bzw. *Übersicht* als CSV; Tabellen auch im Table Editor einsehbar.
- Datenbank-Schema: `supabase/schema.sql`. Erweiterung für die Anordnung (Schubkästen/Kacheln):
  `supabase/layout.sql` einmalig im SQL Editor ausführen. Niemals den *Secret/service_role key* in die App eintragen.

## Veröffentlichung
Jede Änderung auf `main` wird per GitHub Actions automatisch gebaut und auf GitHub Pages veröffentlicht
(`.github/workflows/pages.yml`). Einstellungen der App: `public/config.json`.

## Ausprobieren (Demo-Modus)

Solange `config.json` leer ist, läuft die App im Demo-Modus (Daten nur im Browser des Geräts).

```bash
npm install
npm run dev        # http://localhost:8080
npm test
```

## Alternative: Excel in Office 365 (nur mit IT-Freigabe)

Statt Supabase kann die App auch eine Excel-Datei in SharePoint nutzen (`supabaseUrl` in `config.json` leeren).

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
| `src/main.js` | Oberfläche (Übersicht mit Liste/Schränke/Kacheln, Lieferung, Protokoll, Stammdaten, Einstellungen) |
| `src/supabase-store.js` | Anbindung Online-Datenbank (Supabase) |
| `src/store.js` | Excel-Anbindung (Microsoft Graph) und Demo-Speicher |
| `src/scan.js` | Mehrfach-Barcodeerkennung, KI-Zählung, Zusammenführen |
| `src/gs1.js` | UDI-Parser (GS1, HIBC) |
| `supabase/` | Datenbank-Schema und Erweiterungen |
| `vorlage/` | Excel-Vorlage + Erzeugungsskript |
| `public/` | HTML, CSS, `config.json` |
