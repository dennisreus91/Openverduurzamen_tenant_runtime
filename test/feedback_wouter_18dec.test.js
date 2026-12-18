// Feedback Wouter (WoonWijzerWinkel), 18 december 2026. In de browser nagelopen met
// Playwright (knop zichtbaar na het adres, wist alles, dekt geen knop van de app af; het
// gekozen scenario staat in het venster). Hier de bedrading.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kiosk = fs.readFileSync(new URL("../assets/kiosk.js", import.meta.url), "utf8");
const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");

test("zuil: knop Opnieuw beginnen, linksonder, alleen voorbij het adresformulier", () => {
  assert.match(kiosk, /Opnieuw beginnen/);
  assert.match(kiosk, /\.ov-kiosk-reset\{position:fixed;left:18px;bottom:18px;/);
  assert.match(kiosk, /html\.ov-kiosk--bezig \.ov-kiosk-reset\{display:inline-flex/);
  assert.match(kiosk, /resetKnop\.addEventListener\("click"[\s\S]*?opnieuwBeginnen\(\)/);
});

test("contactvenster: window.__gekozenScenario vult de scenariokeuze voor, eigen keuze gaat voor", () => {
  assert.match(modal, /else if \(!vorige\) \{\s*const nr = Number\(window\.__gekozenScenario\);/);
});
