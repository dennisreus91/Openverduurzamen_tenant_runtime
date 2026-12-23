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
  assert.match(modal, /uit\.maatregelen = gekozen\.reduce\(/);
});

test("23-12: meerdere scenario's aan te vinken, namen samen met '; ', maatregelen samengevoegd", () => {
  assert.match(modal, /querySelectorAll\("input\[name='offerteScenario'\]:checked"\)/);
  assert.match(modal, /uit\.scenario = gekozen\.map\(function \(d\) \{ return d\.naam; \}\)\.join\("; "\);/);
  assert.match(modal, /U kunt meerdere scenario's aanvinken\./);
});

test("23-12: elk aanvraagformulier begint bovenaan (scrollstand terug naar 0 bij openen)", () => {
  assert.match(modal, /function naarBoven\(\) \{\s*modal\.scrollTop = 0;\s*const d = \$\(modal, "\.contactModal__dialog"\);\s*if \(d\) d\.scrollTop = 0;/);
  const open = modal.slice(modal.indexOf("zetStand(source);"), modal.indexOf("notifyHeightChange();", modal.indexOf("zetStand(source);")));
  assert.match(open, /naarBoven\(\);[\s\S]*focus\(\{ preventScroll: true \}\); naarBoven\(\);/);
});

test("23-12: geen gespreksvraag meer bij het volledige rapport (en nergens anders)", () => {
  const blok = modal.slice(modal.indexOf("const VRAGEN_PER_BRON = {"), modal.indexOf("};", modal.indexOf("const VRAGEN_PER_BRON = {")));
  assert.match(blok, /volledig_rapport: \["offertes", "scenario"\]/);
  assert.match(blok, /mid_report_full_cta: \["offertes", "scenario"\]/);
  assert.doesNotMatch(blok, /"expert"/);
});

test("23-12: volledig rapport: telefoon verplicht en de belzin in venster en bedankt", () => {
  assert.match(modal, /var BELZIN_VOLLEDIG = "Wij nemen telefonisch contact met u op om het rapport met u door te spreken\.";/);
  // Behalve in de betaalde variant (3.59.2): daar is contact een vrije keuze.
  assert.match(modal, /MEERWAARDE_VOLLEDIG \+ \(rapportModus && !betaaldeVariant\(\) \? BELZIN_VOLLEDIG : ""\)/);
  assert.match(modal, /const nodig = !kort \|\| expertJa \|\| volledigBellen;/);
  assert.match(modal, /\(wij bellen u om het rapport door te spreken\)/);
  assert.match(modal, /telefoonNodig = !wensen \|\| wensen\.expertGesprek === "ja"\s*\|\| \(!betaaldeVariant\(\) && \(huidigeBron === "volledig_rapport" \|\| huidigeBron === "mid_report_full_cta"\)\);/);
});
