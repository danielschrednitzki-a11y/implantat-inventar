from app.gs1 import parse_code, merge_codes

GS = "\x1d"


def test_gs1_datamatrix_mit_gs():
    d = parse_code(f"0107612345001003172812311021A0815{GS}21SN12345")
    assert d["gtin"] == "07612345001003"
    assert d["verfall"] == "2028-12-31"
    assert d["charge"] == "21A0815"
    assert d["seriennr"] == "SN12345"


def test_gs1_tag_00_ist_monatsende():
    assert parse_code("010761234500100317270200")["verfall"] == "2027-02-28"


def test_gs1_klammern():
    d = parse_code("(01)07612345001003(17)290630(10)ABC")
    assert d["gtin"] == "07612345001003" and d["verfall"] == "2029-06-30" and d["charge"] == "ABC"


def test_scanner_praefix():
    assert parse_code("]d20107612345001003")["gtin"] == "07612345001003"


def test_gs1_128_zwei_zeilen():
    d = merge_codes(["0107612345001003", "172812311099887"])
    assert d["gtin"] == "07612345001003" and d["verfall"] == "2028-12-31" and d["charge"] == "99887"


def test_hibc():
    d = parse_code("+A123BJC5D6E71G/$$3281231LOT55X")
    assert d["format"] == "HIBC"
    assert d["verfall"] == "2028-12-31"
    assert d["ref"] == "BJC5D6E7"


def test_unsinn():
    assert parse_code("hallo welt") is None
