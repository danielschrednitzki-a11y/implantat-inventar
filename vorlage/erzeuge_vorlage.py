"""Erzeugt die Excel-Vorlage Implantat-Inventar.xlsx.

    python3 vorlage/erzeuge_vorlage.py

Aufbau:
  Blatt "Artikel"   – Tabelle tArtikel: Stammdaten + Soll/Mindest (von Hand pflegen),
                      Ist und Status werden per Formel aus den Buchungen berechnet.
  Blatt "Buchungen" – Tabelle tBuchungen: jede Zu-/Abbuchung eine Zeile (die App hängt
                      nur Zeilen an -> mehrere iPads gleichzeitig sind unproblematisch).
"""
from pathlib import Path

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.table import Table, TableFormula, TableStyleInfo

OUT = Path(__file__).with_name("Implantat-Inventar.xlsx")

ART_COLS = ["ID", "Schrank", "Kategorie", "Hersteller", "Bezeichnung", "Größe", "REF", "GTIN",
            "Soll", "Mindest", "Ist", "Status"]
IST = "SUMIFS(tBuchungen[Menge],tBuchungen[ArtikelID],tArtikel[[#This Row],[ID]])"
STATUS = ('IF(tArtikel[[#This Row],[Ist]]>=tArtikel[[#This Row],[Soll]],"grün",'
          'IF(AND(tArtikel[[#This Row],[Ist]]>0,tArtikel[[#This Row],[Ist]]>=tArtikel[[#This Row],[Mindest]]),'
          '"gelb","rot"))')

BEISPIEL = [
    ("A-0001", "Beispiel-Schrank", "Kortikalisschrauben 3,5 mm", "Musterfirma", "Kortikalisschraube", "3,5 x 14 mm", "204.814", "07612345000101", 4, 1),
    ("A-0002", "Beispiel-Schrank", "Kortikalisschrauben 3,5 mm", "Musterfirma", "Kortikalisschraube", "3,5 x 16 mm", "204.816", "07612345000118", 4, 1),
    ("A-0003", "Beispiel-Schrank", "Platten", "Musterfirma", "LCP-Platte 3,5", "7 Loch", "223.571", "07612345000200", 2, 1),
]
BUCHUNGEN = [
    ("2026-01-01 08:00", "A-0001", 4, "Eingang", "Beispiel", "Anfangsbestand"),
    ("2026-01-01 08:00", "A-0002", 1, "Eingang", "Beispiel", "Anfangsbestand"),
]

wb = Workbook()
ws = wb.active
ws.title = "Artikel"
ws.append(ART_COLS)
for r in BEISPIEL:
    ws.append(list(r) + [f"={IST}", f"={STATUS}"])
n = len(BEISPIEL) + 1
t = Table(displayName="tArtikel", ref=f"A1:L{n}")
t.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
t._initialise_columns()
t.tableColumns[10].calculatedColumnFormula = TableFormula(attr_text=IST)
t.tableColumns[11].calculatedColumnFormula = TableFormula(attr_text=STATUS)
ws.add_table(t)
for col, w in zip("ABCDEFGHIJKL", [10, 20, 26, 16, 24, 14, 12, 17, 7, 9, 7, 9]):
    ws.column_dimensions[col].width = w
# GTIN/ID/REF als Text, damit führende Nullen erhalten bleiben
for row in ws.iter_rows(min_row=2, max_row=500):
    for c in (row[0], row[6], row[7]):
        c.number_format = "@"
ws.freeze_panes = "A2"
rng = "A2:L500"
for wert, farbe in (("rot", "F8CBCB"), ("gelb", "FFEFB3"), ("grün", "CDEFD6")):
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'$L2="{wert}"'], fill=PatternFill("solid", fgColor=farbe)))

wb2 = wb.create_sheet("Buchungen")
wb2.append(["Zeitpunkt", "ArtikelID", "Menge", "Art", "Benutzer", "Info"])
for r in BUCHUNGEN:
    wb2.append(list(r))
t2 = Table(displayName="tBuchungen", ref=f"A1:F{len(BUCHUNGEN) + 1}")
t2.tableStyleInfo = TableStyleInfo(name="TableStyleLight9", showRowStripes=True)
wb2.add_table(t2)
for col, w in zip("ABCDEF", [18, 10, 8, 12, 16, 40]):
    wb2.column_dimensions[col].width = w
for row in wb2.iter_rows(min_row=2, max_row=5000):
    row[1].number_format = "@"
wb2.freeze_panes = "A2"

a = wb.create_sheet("Anleitung")
text = [
    ("Implantat-Inventar – Datendatei", True),
    ("", False),
    ("Blatt 'Artikel': Hier werden Artikel, Schrank-Zuordnung, Soll und Mindestbestand gepflegt.", False),
    ("  • Ein Artikel in zwei Schränken = zwei Zeilen mit unterschiedlicher ID.", False),
    ("  • ID muss eindeutig sein und darf nachträglich nicht geändert werden.", False),
    ("  • GTIN = 14-stellige Nummer aus dem UDI-Barcode (01). Wird beim ersten Foto automatisch gelernt.", False),
    ("  • Spalten 'Ist' und 'Status' NICHT überschreiben – sie werden aus den Buchungen berechnet.", False),
    ("", False),
    ("Ampel: grün = Ist ≥ Soll · gelb = unter Soll, aber ≥ Mindest · rot = unter Mindest bzw. 0", False),
    ("", False),
    ("Blatt 'Buchungen': wird von der App gefüllt (Eingang +, Entnahme −, Inventur ±).", False),
    ("  • Korrekturen bitte als neue Zeile (Art 'Korrektur'), nicht alte Zeilen löschen.", False),
    ("", False),
    ("Die Beispielzeilen (A-0001 … A-0003 und deren Buchungen) können gelöscht werden.", False),
    ("Tabellen- und Spaltennamen nicht umbenennen – die App sucht 'tArtikel' und 'tBuchungen'.", False),
]
for i, (t_, bold) in enumerate(text, 1):
    a.cell(row=i, column=1, value=t_).font = Font(bold=bold, size=14 if bold else 11)
a.column_dimensions["A"].width = 110
for r in a.iter_rows():
    r[0].alignment = Alignment(wrap_text=True)

wb.save(OUT)
print("geschrieben:", OUT)
