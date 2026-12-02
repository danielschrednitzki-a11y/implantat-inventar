"""Legt Demo-Schränke, -Artikel und -Bestand an (nur für Tests/Vorführung).

    python -m scripts.demo_daten
"""
import random
from datetime import date, timedelta

from app import db

random.seed(1)

with db.tx() as con:
    if con.execute("SELECT COUNT(*) FROM schrank").fetchone()[0]:
        raise SystemExit("Datenbank ist nicht leer – Demo-Daten werden nicht angelegt.")
    s1 = con.execute("INSERT INTO schrank(name,standort) VALUES ('Trauma-Schrank 1','OP-Saal 2')").lastrowid
    s2 = con.execute("INSERT INTO schrank(name,standort) VALUES ('Endoprothetik','OP-Saal 4')").lastrowid

    artikel = []
    for i, gr in enumerate(["3,5 x 12 mm", "3,5 x 14 mm", "3,5 x 16 mm", "3,5 x 18 mm", "3,5 x 20 mm"]):
        artikel.append((s1, "DemoMed", "Kortikalisschraube", gr, f"204.{812 + i}", f"0761234500{100 + i:04d}"[-14:], "Kortikalisschrauben 3,5 mm"))
    for i, gr in enumerate(["5 Loch", "7 Loch", "9 Loch"]):
        artikel.append((s1, "DemoMed", "LCP-Platte 3,5", gr, f"223.5{i}5", f"0761234500{200 + i:04d}"[-14:], "Platten"))
    for i, gr in enumerate(["Gr. 2", "Gr. 3", "Gr. 4", "Gr. 5"]):
        artikel.append((s2, "OrthoDemo", "Hüftschaft zementfrei", gr, f"HS-{i + 2:02d}", f"0409876500{300 + i:04d}"[-14:], "Hüftschäfte"))

    heute = date.today()
    for sid, her, bez, gr, ref, gtin, kat in artikel:
        aid = con.execute("INSERT INTO artikel(hersteller,bezeichnung,groesse,ref,gtin,kategorie) VALUES (?,?,?,?,?,?)",
                          (her, bez, gr, ref, gtin.zfill(14), kat)).lastrowid
        soll = random.choice([2, 3, 4])
        con.execute("INSERT INTO soll VALUES (?,?,?,?)", (sid, aid, soll, 1))
        ist = random.choice([0, 1, soll - 1, soll, soll])
        for n in range(ist):
            verfall = heute + timedelta(days=random.choice([20, 200, 400, 800]))
            con.execute("INSERT INTO bestand(artikel_id,schrank_id,charge,seriennr,verfall) VALUES (?,?,?,?,?)",
                        (aid, sid, f"L{random.randint(10000, 99999)}", "", verfall.isoformat()))
print("Demo-Daten angelegt in", db.DB_PATH)
