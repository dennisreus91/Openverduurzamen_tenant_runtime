// Dennis 22-12-2026 (zuil): tip boven de maatregelen, en vóór het openen van een maatregel eerst
// de vraag om het rapport te mailen of offertes aan te vragen. Gedrag in de browser is met
// Playwright nagelopen; hier de vaste onderdelen.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const k = fs.readFileSync(new URL("../assets/kiosk.js", import.meta.url), "utf8");

test("een maatregel opent pas na vraagEerst", () => {
  const blok = k.slice(k.indexOf('a.classList.contains("mid-maatregel-link")'), k.indexOf("// 4. Elke andere link"));
  assert.match(blok, /vraagEerst\(function \(\) \{[\s\S]*openVenster\(url, titel\);[\s\S]*\}, a\);/);
});

test("de vraag biedt rapport mailen, offertes, doorgaan en terug", () => {
  for (const t of ["Eerst uw advies bewaren?", "Rapport mailen", "Offertes aanvragen", "Toch naar de maatregel", "Terug naar het advies"]) {
    assert.ok(k.includes(t), t);
  }
  assert.match(k, /openContactModal\("snel_rapport_download"\)/);
  assert.match(k, /openContactModal\("offerte_aanvraag"\)/);
});

test("na een verstuurd rapport of offerteaanvraag geen vraag meer", () => {
  assert.match(k, /if \(adviesVeilig \|\| typeof window\.openContactModal !== "function"\) return doorgaan\(\);/);
  assert.match(k, /bron === "snel_rapport_download" \|\| bron === "offerte_aanvraag"/);
});

test("tip boven de maatregelen", () => {
  assert.match(k, /Tik op een maatregel voor meer informatie, producten en prijzen\./);
  assert.match(k, /\.ov-kiosk-maatregeltip\{/);
});
