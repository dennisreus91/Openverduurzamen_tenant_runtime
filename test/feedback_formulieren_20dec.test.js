// Feedback Dennis op de formulieren (20 december 2026): "Kies dit scenario" en
// "Offertes aanvragen" krijgen een eigen formulier, "Rapport mailen" vraagt niet meer naar
// een gesprek, en de klantmail noemt WWW voor vragen, offertes en een adviesgesprek.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { leesRapportWensen, wensenRijen, wensenVoorCentraal, toestemmingUitWensen, rapportVragen } from "../lib/rapport_wensen.js";
import { bouwSnelRapportMail } from "../lib/mail_client.js";

const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");
const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");

test("vragen per bron: geen gesprek bij rapport mailen, wel offertes", () => {
  assert.match(modal, /snel_rapport_download: \["offertes", "scenario"\]/);
  assert.match(modal, /scenario_keuze: \["rapport", "offertes", "scenario"\]/);
  assert.match(modal, /offerte_aanvraag: \["offerteKeuze"\]/);
});

test("volledig rapport: het venster zegt wat het rapport toevoegt", () => {
  assert.match(modal, /alle detailinformatie over het advies en de maatregelen die bij uw woning "/);
  assert.match(modal, /zodat u de vervolgstappen kunt zetten/);
});

test("nieuwe bronnen tellen als vraag om toestemming", () => {
  assert.match(index, /"scenario_keuze",\s*\n\s*"offerte_aanvraag",/);
});

test("scenariokeuze: rapport ja/nee wordt gelezen en staat in de leadmail", () => {
  const w = leesRapportWensen({ rapport: "ja", offertes: "nee", scenario: "Scenario 2" });
  assert.equal(w.rapport, true);
  assert.equal(w.expertGesprek, null);
  const rijen = wensenRijen(w);
  assert.deepEqual(rijen.map((r) => r[0]), ["Volledig rapport per e-mail", "Direct offertes", "Voorkeursscenario"]);
  assert.equal(toestemmingUitWensen(w), false);
  assert.equal(wensenVoorCentraal(w).volledig_rapport, true);
});

test("offerteaanvraag: scenario's en losse maatregelen, telt als ja op offertes", () => {
  const w = leesRapportWensen({ offerteAanvraag: true, scenario: "Scenario 1; Scenario 3", maatregelen: ["Spouwmuurisolatie", "Spouwmuurisolatie", " Zonnepanelen ", ""] });
  assert.equal(w.offertes, true);
  assert.deepEqual(w.maatregelen, ["Spouwmuurisolatie", "Zonnepanelen"]);
  assert.equal(toestemmingUitWensen(w), true);
  const rijen = Object.fromEntries(wensenRijen(w));
  assert.equal(rijen["Offertes voor scenario('s)"], "Scenario 1; Scenario 3");
  assert.equal(rijen["Offertes voor maatregelen"], "Spouwmuurisolatie, Zonnepanelen");
  assert.deepEqual(wensenVoorCentraal(w).offerte_maatregelen, ["Spouwmuurisolatie", "Zonnepanelen"]);
});

test("maatregelenlijst is begrensd", () => {
  const w = leesRapportWensen({ offerteAanvraag: true, maatregelen: Array.from({ length: 50 }, (_, i) => `m${i}${"x".repeat(200)}`) });
  assert.equal(w.maatregelen.length, 30);
  assert.ok(w.maatregelen.every((m) => m.length <= 120));
});

test("vraagteksten voor rapport en offertekeuze bestaan", () => {
  const v = rapportVragen({ brand: { name: "WoonWijzerWinkel" } }, {});
  assert.ok(v.rapport && v.offerteKeuze);
});

test("klantmail snel rapport noemt vragen, offertes en een vrijblijvend adviesgesprek", () => {
  const m = bouwSnelRapportMail({ to: "a@b.nl", pdfBuffer: Buffer.from("x"), filename: "x.pdf", config: { brand: { name: "WoonWijzerWinkel" } }, addressLine: "Straat 1" });
  assert.match(m.html, /Voor vragen, offertes en een vrijblijvend adviesgesprek kunt u terecht bij WoonWijzerWinkel/);
});

test("bekende gegevens: verborgen naam- en telefoonveld blokkeren het versturen niet", () => {
  assert.match(modal, /const kort = vragen;/);
  assert.match(modal, /else if \(rij\) rij\.style\.display = nodig && !tel\.value \? "" : "none";/);
});
