// Dennis 29-12-2026: bij "Rapport mailen" kiest de bezoeker één scenario of alle scenario's.
// Het gemailde rapport bevat ze alle drie; "Alle scenario's" staat daar op de plek van "Geen voorkeur".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { rapportVragen, ALLE_SCENARIOS, GEEN_VOORKEUR, leesRapportWensen, wensenRijen } from "../lib/rapport_wensen.js";

const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");

test("/api/tenant geeft de tekst voor alle scenario's mee", () => {
  const v = rapportVragen({ brand: { name: "DER" }, features: { rapportVragen: true } });
  assert.equal(v.alleScenarios, "Alle scenario's");
  assert.equal(ALLE_SCENARIOS, "Alle scenario's");
  assert.equal(v.geenVoorkeur, GEEN_VOORKEUR);
});

test("de scenariolijst kent de bron: alleen bij Rapport mailen 'Alle scenario's'", () => {
  const blok = modal.slice(modal.indexOf("function vulScenarios(source)"), modal.indexOf("/** Zet de vragen aan of uit"));
  assert.match(blok, /source === "snel_rapport_download"\s*\?\s*\(tenantData\.rapportVragen\.alleScenarios \|\| "Alle scenario's"\)\s*:\s*\(tenantData\.rapportVragen\.geenVoorkeur \|\| "Geen voorkeur"\)/);
  assert.match(blok, /opties\.concat\(\[slot\]\)/);
  assert.match(modal, /vulScenarios\(source\);/);
});

test("'Alle scenario's' komt zo in de leadmail als voorkeursscenario", () => {
  const w = leesRapportWensen({ offertes: "ja", scenario: ALLE_SCENARIOS });
  assert.deepEqual(wensenRijen(w).find((r) => r[0] === "Voorkeursscenario"), ["Voorkeursscenario", "Alle scenario's"]);
});

// Dennis 30-12-2026: met "Alle scenario's" gaat de pdf mee zoals bij Softbee, drie kaarten naast elkaar.
const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
test("30-12: alle scenario's bij Rapport mailen geeft de pdf met drie kolommen (labelaarPdfHtml)", () => {
  assert.match(index, /const alleScenariosNaastElkaar = sourcePage === "snel_rapport_download" && wensen\?\.scenario === ALLE_SCENARIOS;/);
  assert.match(index, /const pdfHtml = alleScenariosNaastElkaar\s*\? labelaarPdfHtml\(\{ adres: addr, rapportHtml: rawHtml \}\)/);
  assert.match(index, /pdfMetHerhaling\(pdfHtml\) : await htmlToPdfBuffer\(pdfHtml\)/);
});

test("30-12: het omhulsel zet de kaarten in drie kolommen en laat het labelaarsblok weg zonder vervolg", async () => {
  const { labelaarPdfHtml } = await import("../lib/labelaar_rapport.js");
  const k = '<article class="mid-kaart"></article>';
  const html = labelaarPdfHtml({ adres: "Straat 1", rapportHtml: `<div class="mid-report"><div class="mid-kaarten">${k}${k}${k}</div></div>` });
  assert.match(html, /\.mid-kaarten\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/);
  assert.match(html, /@page\{size:A4 landscape/);
  assert.doesNotMatch(html, /WoonWijzerWinkel/);
});
