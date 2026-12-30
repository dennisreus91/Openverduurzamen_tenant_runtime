// Lijn Softbee (3.58.4-30dec): alleen de regels tegen afkappen en de kolommen.
// Dennis 30-12-2026: in elke pdf van het snelle rapport wordt een scenario of sectie niet halverwege
// afgekapt, met "Alle scenario's" staan de kaarten naast elkaar en met één gekozen scenario staat
// alleen die kaart in de pdf.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { nietAfkappenCss, alleenScenario, aantalKaarten, leadPdfHtml } from "../lib/pdf_opmaak.js";
import { losRapportHtml } from "../lib/advies_aanvraag.js";
import { labelaarPdfHtml } from "../lib/labelaar_rapport.js";

const kaart = (n) => `<article class="mid-kaart" style="x"><div>Scenario ${n}</div><div>naam ${n}</div></article>`;
const RAPPORT = `<div class="mid-report" style="background:#fafbfc;"><div class="mid-header"><div class="mid-sub">3 kansrijke verduurzamingsrichtingen voor deze woning.</div></div><div class="mid-kaarten" style="grid-template-columns:repeat(3,minmax(0,1fr))">${kaart(1)}${kaart(2)}${kaart(3)}</div><div class="mid-kerngegevens"></div></div>`;

test("de regels tegen afkappen staan in alle drie de omhulsels", () => {
  const regel = /\.mid-kaart,[^{]*\.mid-report p\{break-inside:avoid;page-break-inside:avoid\}/;
  assert.match(nietAfkappenCss("#x"), /#x \.mid-report > \*:not\(\.mid-kaarten\),#x \.mid-kaart,/);
  assert.match(leadPdfHtml({ adres: "A", rawHtml: RAPPORT }), regel);
  assert.match(losRapportHtml({ adres: "A", rapportHtml: RAPPORT, tenantNaam: "T" }), regel);
  assert.match(labelaarPdfHtml({ adres: "A", rapportHtml: RAPPORT }), regel);
});

test("alleenScenario houdt één kaart over en past de telling in de kop aan", () => {
  assert.equal(aantalKaarten(RAPPORT), 3);
  const een = alleenScenario(RAPPORT, 1);
  assert.equal(aantalKaarten(een), 1);
  assert.match(een, /Scenario 2/);
  assert.doesNotMatch(een, /Scenario 1|Scenario 3/);
  assert.match(een, /Het scenario dat u koos voor deze woning\./);
  assert.match(een, /mid-kerngegevens/);
  assert.equal(alleenScenario(RAPPORT, 3), null);
  assert.equal(alleenScenario(RAPPORT, -1), null);
});

test("de kaarten naast elkaar: drie bij drie scenario's, twee bij twee, één in het midden", () => {
  assert.match(labelaarPdfHtml({ rapportHtml: RAPPORT }), /\.mid-kaarten\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/);
  const twee = RAPPORT.replace(kaart(3), "");
  assert.match(labelaarPdfHtml({ rapportHtml: twee }), /repeat\(2,minmax\(0,1fr\)\)!important/);
  assert.match(losRapportHtml({ rapportHtml: twee }), /repeat\(2,minmax\(0,1fr\)\)!important/);
  assert.match(labelaarPdfHtml({ rapportHtml: alleenScenario(RAPPORT, 0), kolommen: 1 }), /minmax\(0,620px\)!important;justify-content:center/);
});
