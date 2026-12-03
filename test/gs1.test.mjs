import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCode } from "../src/gs1.js";

const GS = "\x1d";

test("GS1 DataMatrix mit GS-Trennzeichen", () => {
  const d = parseCode(`0107612345001003172812311021A0815${GS}21SN12345`);
  assert.equal(d.gtin, "07612345001003");
  assert.equal(d.verfall, "2028-12-31");
  assert.equal(d.charge, "21A0815");
  assert.equal(d.seriennr, "SN12345");
});
test("Tag 00 = Monatsende", () => assert.equal(parseCode("010761234500100317270200").verfall, "2027-02-28"));
test("Klammerschreibweise", () => {
  const d = parseCode("(01)07612345001003(17)290630(10)ABC");
  assert.deepEqual([d.gtin, d.verfall, d.charge], ["07612345001003", "2029-06-30", "ABC"]);
});
test("Scanner-Präfix und <GS>-Text", () => {
  assert.equal(parseCode("]d20107612345001003").gtin, "07612345001003");
  assert.equal(parseCode("0107612345001003109X<GS>21A").seriennr, "A");
});
test("HIBC", () => {
  const d = parseCode("+A123BJC5D6E71G/$$3281231LOT55X");
  assert.equal(d.ref, "BJC5D6E7");
  assert.equal(d.verfall, "2028-12-31");
  assert.equal(d.gtin, "HIBC:A123BJC5D6E7");
});
test("Unsinn", () => assert.equal(parseCode("hallo welt"), null));

test("GS1 DataMatrix mit führendem GS-Zeichen", () => {
  const r = parseCode("\x1d010088902420583317290630101234");
  assert.equal(r.gtin, "00889024205833");
  assert.equal(r.charge, "1234");
});
