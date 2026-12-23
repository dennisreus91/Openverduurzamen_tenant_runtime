// Feedback Dennis op de zuil, 21 december 2026: verbruik voorinvullen bij een schatting,
// offerte voor één volledig scenario, en geen zin over doorgifte bij "Rapport naar uw e-mail".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const lees = (f) => fs.readFileSync(new URL(`../assets/${f}`, import.meta.url), "utf8");
const modal = lees("contact_modal.js");

function energie() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(lees("energierekening.js"), ctx);
  return ctx.window.OVEnergierekening;
}

test("voorinvullen: bewoners verplicht, gas en stroom één keer, teruglevering alleen bij eigen", () => {
  const e = energie();
  const html = e.blokHtml({ waarden: { verbruik_bron: "schatting" }, voorinvullen: true, fouten: { aantal_bewoners: "Vul het aantal bewoners in." }, zuil: false });
  assert.match(html, /data-field="aantal_bewoners"/);
  assert.match(html, /class="wizardField hasError"/);
  assert.match(html, /<span class="req" aria-hidden="true">\*<\/span>/);
  assert.equal((html.match(/data-field="eigen_gas_m3"/g) || []).length, 1);
  assert.equal((html.match(/data-field="eigen_stroom_kwh"/g) || []).length, 1);
  assert.match(html, /data-verbruik-gedeeld style="grid-column:1\/-1;display:none"/);
  assert.match(html, /data-field="verbruik_nagekeken"/);
  assert.doesNotMatch(html, /Optioneel/);
});

test("voorinvullen: met bewoners staan de vooringevulde velden in beeld", () => {
  const html = energie().blokHtml({ waarden: { verbruik_bron: "schatting", aantal_bewoners: 3, eigen_gas_m3: 1150 }, voorinvullen: true, zuil: false });
  assert.match(html, /data-verbruik-gedeeld style="grid-column:1\/-1"/);
  assert.match(html, /Geschat voor 3 bewoner/);
});

test("zonder voorinvullen blijft het blok zoals het was", () => {
  const html = energie().blokHtml({ waarden: {}, zuil: false });
  assert.match(html, /Optioneel/);
  assert.doesNotMatch(html, /data-verbruik-gedeeld/);
  assert.equal((html.match(/data-field="eigen_gas_m3"/g) || []).length, 1);
});

test("bewonersFout: alleen bij de schatting", () => {
  const e = energie();
  assert.match(e.bewonersFout({ verbruik_bron: "schatting" }), /aantal bewoners/);
  assert.match(e.bewonersFout({}), /aantal bewoners/);
  assert.equal(e.bewonersFout({ verbruik_bron: "schatting", aantal_bewoners: "2" }), "");
  assert.equal(e.bewonersFout({ verbruik_bron: "eigen" }), "");
  assert.ok(e.VELDEN.includes("verbruik_nagekeken"));
});

test("de schatting komt via de runtime van de report-api", () => {
  assert.match(lees("energierekening.js"), /fetch\("\/api\/verbruik\/schatting"/);
  assert.match(fs.readFileSync(new URL("../index.js", import.meta.url), "utf8"), /app\.post\("\/api\/verbruik\/schatting"/);
});

test("offerte: volledige scenario's met vinkjes, geen losse maatregelen", () => {
  // 23-12: meerdere scenario's mogen (vinkjes); nog steeds volledige scenario's.
  assert.match(modal, /r\.type = "checkbox";\s*r\.name = "offerteScenario";/);
  assert.doesNotMatch(modal, /offerteMaatregel/);
  assert.match(modal, /het scenario voor de offerte/);
});

test("rapport naar uw e-mail en download: geen zin over doorgifte en contact", () => {
  assert.doesNotMatch(modal, /hieronder kiest voor offertes/);
});

test("telefoonnummer altijd in beeld, optioneel voor offertes of advies", () => {
  assert.match(modal, /if \(rij\) rij\.style\.display = !bekend \|\| !tel\.value \? "" : "none";/);
  assert.match(modal, /\(optioneel, voor offertes of advies\)/);
});

test("volledig rapport: Dennis' tekst met vier punten, zonder zin over doorgifte", () => {
  assert.match(modal, /circa 20 " \+\s*"pagina&rsquo;s, per e-mail\) toont onder andere:/);
  for (const punt of ["inzicht in de specifieke maatregelen", "wat elke maatregel apart kost en oplevert", "een stappenplan per fase", "de subsidies per maatregel en hoe u ze aanvraagt"]) {
    assert.ok(modal.includes(`<li>${punt}</li>`), punt);
  }
  assert.doesNotMatch(modal, /Laat hieronder ook weten wat u wilt/);
  assert.doesNotMatch(modal, /kiest voor een gesprek of voor offertes/);
});

test("Kies dit scenario: geen zin over doorgifte en 'alleen contact bij offertes' (Dennis, 21-12)", () => {
  const blok = modal.slice(modal.indexOf("if (scenarioModus || offerteModus)"), modal.indexOf("if (scenarioModus || offerteModus)") + 900);
  assert.match(blok, /Het scenario dat u koos staat hieronder ingevuld/);
  assert.doesNotMatch(blok, /er wordt alleen contact met u opgenomen/);
  assert.doesNotMatch(modal, /er wordt alleen contact met u opgenomen als u kiest voor offertes/);
});
