// Dennis 23-12-2026: in het offerteformulier per scenario alleen de titel, geen maatregelenlijst
// (website en zuil). De maatregelen gaan wel mee in de aanvraag.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");

test("offertekeuze toont alleen de scenariotitel", () => {
  const start = modal.indexOf("function vulOfferteKeuze()");
  const eind = modal.indexOf("notifyHeightChange();", start);
  const blok = modal.slice(start, eind);
  assert.match(blok, /kop\.textContent = d\.naam;/);
  assert.doesNotMatch(blok, /createElement\("ul"\)|createElement\("li"\)/);
});

test("maatregelen gaan nog mee in de aanvraag", () => {
  assert.match(modal, /uit\.maatregelen = d \? d\.maatregelen\.slice\(\) : \[\];/);
});
