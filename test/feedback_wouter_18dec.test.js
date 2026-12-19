// Feedback Wouter (WoonWijzerWinkel), 18 december 2026. In de browser nagelopen met
// Playwright (knop zichtbaar na het adres, wist alles, dekt geen knop van de app af; het
// gekozen scenario staat in het venster). Hier de bedrading.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kiosk = fs.readFileSync(new URL("../assets/kiosk.js", import.meta.url), "utf8");
const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");

// De knop is op 19 december 2026 weer weggehaald (Dennis): terug gaat via de stappenbalk.
test("zuil: geen knop Opnieuw beginnen meer, de functie voor de app blijft", () => {
  assert.doesNotMatch(kiosk, /ov-kiosk-reset/);
  assert.doesNotMatch(kiosk, /resetKnop/);
  assert.match(kiosk, /window\.OVKiosk\.opnieuwBeginnen = opnieuwBeginnen;/);
});

test("contactvenster: window.__gekozenScenario vult de scenariokeuze voor, eigen keuze gaat voor", () => {
  assert.match(modal, /else if \(!vorige\) \{\s*const nr = Number\(window\.__gekozenScenario\);/);
});
