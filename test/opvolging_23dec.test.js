// test/opvolging_23dec.test.js
//
// "Kies dit scenario" en "Offertes aanvragen" ook in DER en Softbee (Dennis, 23 december 2026).
// Twee dingen die daarvoor nodig zijn:
// - features.rapportVragen als lijst: de vragen alleen bij die knoppen, zodat de bestelling of
//   aanvraag van het volledige rapport bij die tenants blijft zoals hij was;
// - `opvolging` in de tenantconfig: wie het advies opvolgt (standaard de WoonWijzerWinkel) en
//   een uitleg dat het optioneel is, in plaats van het merk op de pagina.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTenantApp } from "../index.js";
import { rapportVragenAan, rapportVragenBronnen, rapportVragen, opvolging } from "../lib/rapport_wensen.js";

const WORTEL = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODAL = fs.readFileSync(path.join(WORTEL, "assets", "contact_modal.js"), "utf-8");
const BRONNEN = ["scenario_keuze", "offerte_aanvraag"];
const CONFIG = { id: "testtenant", brand: { name: "Softbee" }, contact: { email: "info@tenant.nl" } };

test("rapportVragen als lijst: aan, met alleen die knoppen", () => {
  assert.equal(rapportVragenAan({ features: { rapportVragen: BRONNEN } }), true);
  assert.equal(rapportVragenAan({ features: { rapportVragen: [] } }), false);
  assert.equal(rapportVragenAan({ features: { rapportVragen: true } }), true);
  assert.deepEqual(rapportVragenBronnen({ features: { rapportVragen: BRONNEN } }), BRONNEN);
  assert.equal(rapportVragenBronnen({ features: { rapportVragen: true } }), null);
  assert.deepEqual(rapportVragen({ ...CONFIG, features: { rapportVragen: BRONNEN } }).bronnen, BRONNEN);
  assert.equal("bronnen" in rapportVragen({ ...CONFIG, features: { rapportVragen: true } }), false);
});

test("opvolging: partner en uitleg, of null", () => {
  assert.equal(opvolging(CONFIG), null);
  assert.deepEqual(opvolging({ opvolging: { partner: " WoonWijzerWinkel ", uitleg: "Dit is optioneel." } }), {
    partner: "WoonWijzerWinkel", uitleg: "Dit is optioneel.",
  });
  assert.deepEqual(opvolging({ opvolging: { partner: "WoonWijzerWinkel" } }), { partner: "WoonWijzerWinkel" });
});

test("het venster kijkt naar de lijst en noemt de opvolgpartij", () => {
  assert.match(MODAL, /bronnen\.indexOf\(source\) < 0\) return false/);
  assert.match(MODAL, /vragenAan\(\) && vragenBron\(source\) && \(downloadModus/);
  assert.match(MODAL, /const wie = \(opv && opv\.partner\) \|\| merk;/);
  assert.match(MODAL, /Uw aanvraag gaat naar " \+ escapeHtml\(wie\)/);
});

async function tenant(t, extra) {
  const app = createTenantApp({ ...CONFIG, ...extra });
  const server = http.createServer(app);
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  });
  const basis = `http://127.0.0.1:${server.address().port}`;
  return {
    haal: (pad) => fetch(basis + pad),
    post: (pad, body) => fetch(basis + pad, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  };
}

test("/api/tenant geeft bronnen en opvolging door", async (t) => {
  const app = await tenant(t, {
    features: { rapportVragen: BRONNEN },
    opvolging: { partner: "WoonWijzerWinkel", uitleg: "Optioneel." },
  });
  const d = await (await app.haal("/api/tenant")).json();
  assert.deepEqual(d.rapportVragen.bronnen, BRONNEN);
  assert.deepEqual(d.opvolging, { partner: "WoonWijzerWinkel", uitleg: "Optioneel." });
  const zonder = await (await (await tenant(t, {})).haal("/api/tenant")).json();
  assert.equal(zonder.opvolging, null);
});

test("buiten de lijst geldt het oude formulier: naam en telefoon verplicht", async (t) => {
  const oud = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  t.after(() => { if (oud !== undefined) process.env.RESEND_API_KEY = oud; });
  const echteError = console.error;
  console.error = () => {};
  t.after(() => { console.error = echteError; });
  const app = await tenant(t, { features: { rapportVragen: BRONNEN } });
  // Volledig rapport zonder achternaam en telefoon: bij deze tenant geen vragen, dus het oude formulier.
  const r = await app.post("/api/lead", {
    firstName: "Jan", email: "jan@voorbeeld.nl", sourcePage: "volledig_rapport",
    wensen: { offertes: "ja", scenario: "Geen voorkeur" },
  });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /Achternaam is verplicht/);
  // Bij "Offertes aanvragen" gelden de vragen wel: alleen een e-mailadres is genoeg.
  const o = await app.post("/api/lead", {
    firstName: "Jan", email: "jan@voorbeeld.nl", sourcePage: "offerte_aanvraag",
    wensen: { offerteAanvraag: true, scenario: "Naar label A" },
  });
  assert.notEqual(o.status, 400);
});

test("rapportVragen als object: per knop de vragen (Softbee zonder de rapportvraag)", async (t) => {
  const v = { scenario_keuze: ["offertes", "scenario"], offerte_aanvraag: ["offerteKeuze"] };
  assert.equal(rapportVragenAan({ features: { rapportVragen: v } }), true);
  assert.equal(rapportVragenAan({ features: { rapportVragen: {} } }), false);
  assert.deepEqual(rapportVragenBronnen({ features: { rapportVragen: v } }), ["scenario_keuze", "offerte_aanvraag"]);
  const d = await (await (await tenant(t, { features: { rapportVragen: v } })).haal("/api/tenant")).json();
  assert.deepEqual(d.rapportVragen.perBron, v);
  assert.deepEqual(d.rapportVragen.bronnen, ["scenario_keuze", "offerte_aanvraag"]);
  assert.match(MODAL, /const welke = Array\.isArray\(eigen\) \? eigen : \(VRAGEN_PER_BRON\[source\] \|\| \[\]\);/);
});

test("zonder rapportvraag noemt de uitleg bij Kies dit scenario alleen de offertes", () => {
  assert.match(MODAL, /vraagtRapport\(source\)\s*\? "Geef aan of u het volledige rapport/);
  assert.match(MODAL, /: "Geef aan of u offertes wilt\."\)/);
});

test("opvolging.offerteUitleg: false laat de partnerzin in het offerteformulier weg (Dennis 24-12)", () => {
  assert.deepEqual(opvolging({ opvolging: { partner: "WWW", uitleg: "Vrijblijvend: {partner}.", offerteUitleg: false } }),
    { partner: "WWW", uitleg: "Vrijblijvend: WWW.", offerteUitleg: false });
  const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf-8");
  assert.match(modal, /opv\.offerteUitleg === false \? "" : " Uw aanvraag gaat naar "/);
  assert.match(modal, /offerteModus && opv && opv\.offerteUitleg === false \? "" : uitleg/);
});
