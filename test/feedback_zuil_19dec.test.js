// Feedback Dennis op de zuil (19 december 2026). Het gedrag in de browser (keuzelijsten,
// toetsenbord onder het veld, venster in beeld bij een meegroeiende iframe) is met
// Playwright nagelopen op 1080x1920; hier de bedrading en de html van de blokken.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const lees = (f) => fs.readFileSync(new URL(`../assets/${f}`, import.meta.url), "utf8");
const kiosk = lees("kiosk.js");

function laad(bestand, window = {}) {
  const ctx = { window };
  vm.createContext(ctx);
  vm.runInContext(lees(bestand), ctx);
  return ctx.window;
}

test("stilte: standaard 5 minuten voordat de zuil schoon opnieuw begint", () => {
  assert.match(kiosk, /parseInt\(params\.get\("kioskIdle"\), 10\) \|\| 300\)/);
});

test("getallen krijgen een keuzelijst; vrije velden het toetsenbord van de zuil zelf (19-12 avond)", () => {
  for (const veld of ["build_year", "floor_area_m2", "solar_panels_count", "aantal_bewoners", "eigen_gas_m3", "eigen_stroom_kwh", "eigen_teruglevering_kwh", "isolatiejaar"]) {
    assert.match(kiosk, new RegExp(`${veld}: function`), veld);
  }
  // Geen eigen toetsenbord en geen "zelf typen" meer; het systeemtoetsenbord blijft aan.
  assert.doesNotMatch(kiosk, /Of typ zelf een getal/);
  assert.doesNotMatch(kiosk, /ov-kiosk-tb/);
  assert.doesNotMatch(kiosk, /"inputmode", "none"/);
  // Een keuze telt als typen: input en change, zodat de app hem opslaat.
  assert.match(kiosk, /function zetWaarde[\s\S]*?meld\(input, "input"\);\s*meld\(input, "change"\);/);
  assert.match(kiosk, /!\(el\.closest && el\.closest\("\.contactModal"\)\)\) maakKeuzelijst\(el\)/);
});

test("meegroeiend vak (?groei=1): binnen de iframe scrolt niets, dus geen verspringen", () => {
  assert.match(kiosk, /params\.get\("groei"\) === "1"\) document\.documentElement\.classList\.add\("ov-kiosk--ingebed"\)/);
  assert.match(kiosk, /html\.ov-kiosk\.ov-kiosk--ingebed body\{overflow:hidden\}/);
});

test("de keuzelijsten lopen van een zinnige onder- tot bovengrens", () => {
  const blok = kiosk.slice(kiosk.indexOf("var KEUZELIJSTEN"), kiosk.indexOf("var EENHEID"));
  const ctx = { DIT_JAAR: 2026, reeks(van, tot, stap) { const u = []; if (stap > 0) for (let v = van; v <= tot; v += stap) u.push(v); else for (let w = van; w >= tot; w += stap) u.push(w); return u; }, plus: (a, b) => a.concat(b) };
  vm.createContext(ctx);
  vm.runInContext(blok.replace("var KEUZELIJSTEN", "this.K"), ctx);
  const K = ctx.K;
  assert.equal(K.build_year()[0], 2026);
  assert.equal(K.build_year().at(-1), 1850);
  assert.deepEqual([K.aantal_bewoners()[0], K.aantal_bewoners().at(-1)], [1, 8]);
  assert.ok(K.floor_area_m2().includes(86) && K.floor_area_m2().includes(500));
  assert.ok(K.solar_panels_count().includes(0));
});

test("venster met de maatregelpagina komt in beeld bij een meegroeiende iframe", () => {
  assert.match(kiosk, /naarOuder\(\{ type: "ov-zicht-vraag" \}\)/);
  assert.match(kiosk, /dit\.style\.position = "absolute";/);
});

test("energierekening op de zuil: geen links naar inlogpagina's, wel waar je het verbruik vindt", () => {
  const zuil = laad("energierekening.js", { OVKiosk: { actief: true } }).OVEnergierekening.blokHtml({ waarden: { verbruik_bron: "eigen" } });
  assert.doesNotMatch(zuil, /<a href=/);
  assert.match(zuil, /Op uw jaarafrekening of in de app van uw energieleverancier/);
  // De dubbele zin eronder is weg (Dennis, 19 december 2026, ronde 3).
  assert.doesNotMatch(zuil, /Uw verbruik vindt u bij uw energieleverancier/);
  assert.doesNotMatch(zuil, /energierekeningLinks/);
  const site = laad("energierekening.js").OVEnergierekening.blokHtml({ waarden: { verbruik_bron: "eigen" } });
  assert.match(site, /<a href="https:\/\/www\.eneco\.nl/);
  assert.doesNotMatch(site, /data-verbruik-zuil/);
});

test("maatregelkeuze: 'Nee, laat mij alle mogelijkheden zien' staat standaard aan", () => {
  const html = laad("maatregelkeuze.js").OVMaatregelkeuze.blokHtml({ waarden: {} });
  assert.match(html, /data-field="maatregel_behoefte" value="nee" checked/);
  assert.doesNotMatch(html, /value="ja" checked/);
});

test("maatregelkeuze: geen 'Kiest u niets'-zin meer, er staat altijd een keuze aan", () => {
  const html = laad("maatregelkeuze.js").OVMaatregelkeuze.blokHtml({ waarden: {} });
  assert.doesNotMatch(html, /Kiest u niets/);
  assert.match(html, /afgestemd op uw woning\./);
});

test("volledig rapport aanvragen: het venster zegt wat het volledige rapport toevoegt", () => {
  const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");
  assert.match(modal, /var MEERWAARDE_VOLLEDIG =/);
  assert.match(modal, /wat elke maatregel apart kost en oplevert/);
  // Beide wegen naar het volledige rapport (met en zonder rapportvragen) tonen de lijst.
  assert.equal((modal.match(/\? MEERWAARDE_VOLLEDIG \+/g) || []).length, 2);
});
