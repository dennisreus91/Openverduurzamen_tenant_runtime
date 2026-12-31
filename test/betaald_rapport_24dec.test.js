// test/betaald_rapport_24dec.test.js
//
// De betaalde variant, tweede vorm (Dennis, 24 december 2026): de scenario's zijn gratis,
// het VOLLEDIGE rapport kost geld (betaalVoorRapport in lib/varianten.js, /api/full/betaling,
// assets/rapportbetaling.js). Het gewone adres merkt er niets van: "127.0.0.1" is de
// variant, "localhost" het gewone adres. Mollie en de report-api zijn nagebootst.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTenantApp } from "../index.js";
import { betaalVoorRapport, configVoorVariant } from "../lib/varianten.js";

const CONFIG = {
  id: "testtenant",
  brand: { name: "Test" },
  contactToestemming: { naam: "Test" },
  features: { rapportVragen: true, rapportMailen: true },
  report: { fullReportAccess: "included" },
  varianten: {
    betaald: {
      hosts: ["advies.voorbeeld.nl"],
      betaalVoorRapport: { priceEur: 25, omschrijving: "Volledig verduurzamingsrapport" },
      contactToestemming: { stand: "optioneel" },
    },
  },
};

test("betaalVoorRapport leest prijs en omschrijving; zonder prijs niets", () => {
  assert.deepEqual(betaalVoorRapport(configVoorVariant(CONFIG, "betaald")), { priceEur: 25, omschrijving: "Volledig verduurzamingsrapport" });
  assert.equal(betaalVoorRapport(CONFIG), null);
  assert.equal(betaalVoorRapport({ betaalVoorRapport: { priceEur: 0 } }), null);
});

async function opzet(t, { reportApi } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "advies-"));
  const oud = { ...process.env };
  const echteFetch = globalThis.fetch;
  const mollie = { betalingen: {}, terugbetalingen: [] };

  // Nagebootste report-api.
  const api = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      api.laatste = JSON.parse(body || "{}");
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(reportApi ? reportApi(api) : 'event: delta\ndata: {"delta":"<div class=\\"mid-report\\">Uw scenario\'s</div>"}\n\nevent: done\ndata: {}\n\n');
    });
  });
  api.aanroepen = 0;
  api.on("request", () => api.aanroepen++);
  await new Promise((r) => api.listen(0, "127.0.0.1", r));

  Object.assign(process.env, {
    ORDERS_DATA_DIR: dir,
    MOLLIE_API_KEY: "test_x",
    FULL_APP_RENDER_URL: `http://127.0.0.1:${api.address().port}/api/full/render`,
    VARIANT_HOSTS: "betaald=127.0.0.1",
  });
  delete process.env.RESEND_API_KEY;
  delete process.env.APP_BASE_URL;

  // Nagebootste Mollie (alleen api.mollie.com; al het andere gaat gewoon door).
  globalThis.fetch = async (url, opties = {}) => {
    const u = String(url);
    if (!u.startsWith("https://api.mollie.com/")) return echteFetch(url, opties);
    const antwoord = (j, status = 200) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
    if (u.endsWith("/payments") && opties.method === "POST") {
      const b = JSON.parse(opties.body);
      const id = `tr_${Object.keys(mollie.betalingen).length + 1}`;
      mollie.betalingen[id] = { id, status: "open", amount: b.amount, metadata: b.metadata, redirectUrl: b.redirectUrl, webhookUrl: b.webhookUrl };
      return antwoord({ ...mollie.betalingen[id], _links: { checkout: { href: `https://mollie.test/${id}` } } }, 201);
    }
    const m = u.match(/\/payments\/([^/]+)(\/refunds)?$/);
    if (m && m[2]) {
      mollie.terugbetalingen.push(m[1]);
      return antwoord({ id: "re_1", status: "pending" }, 201);
    }
    if (m) return antwoord({ ...mollie.betalingen[m[1]], amountRemaining: mollie.betalingen[m[1]].amount });
    return antwoord({ detail: "onbekend" }, 404);
  };

  const app = createTenantApp(CONFIG);
  const server = http.createServer(app);
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    globalThis.fetch = echteFetch;
    server.closeAllConnections?.();
    api.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    await new Promise((r) => api.close(r));
    for (const k of Object.keys(process.env)) if (!(k in oud)) delete process.env[k];
    Object.assign(process.env, oud);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const poort = server.address().port;
  const variant = `http://127.0.0.1:${poort}`;
  const gewoon = `http://localhost:${poort}`;
  const post = (basis, pad, body) => echteFetch(`${basis}${pad}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { variant, gewoon, post, mollie, api, haal: (u) => echteFetch(u) };
}

const AANVRAAG = {
  email: "jan@voorbeeld.nl",
  naam: "Jan",
  telefoon: "",
  akkoord_voorwaarden: true,
  contact_gewenst: true,
  request_id: "r1",
  address: { postalcode: "2253 vm", housenumber: "29" },
  confirmed_data: { build_year: 1970, floor_area_m2: 100, soort_woning: "tussenwoning", energy_label: "C" },
};

test("alleen de variant vraagt geld voor het volledige rapport; de scenario's zijn gratis", async (t) => {
  const s = await opzet(t);
  const v = await (await s.haal(`${s.variant}/api/tenant`)).json();
  assert.deepEqual(v.betaalVoorRapport, { priceEur: 25, omschrijving: "Volledig verduurzamingsrapport" });
  assert.equal(v.betaalVoorAdvies, false, "het scenario-advies is gratis");
  const g = await (await s.haal(`${s.gewoon}/api/tenant`)).json();
  assert.equal(g.betaalVoorRapport, undefined);
  assert.equal(g.variant, undefined);
  assert.equal((await s.post(s.gewoon, "/api/full/betaling", AANVRAAG)).status, 404, "op het gewone adres bestaat de route niet");
});

test("de gratis aanvraag is in de variant dicht (402), op het gewone adres niet", async (t) => {
  const s = await opzet(t);
  const r = await s.post(s.variant, "/api/full/aanvraag", { email: "a@b.nl", address: AANVRAAG.address, confirmed_data: AANVRAAG.confirmed_data });
  assert.equal(r.status, 402);
  assert.equal((await r.json()).code, "betaling_vereist");
  const g = await s.post(s.gewoon, "/api/full/aanvraag", { email: "a@b.nl", address: AANVRAAG.address, confirmed_data: AANVRAAG.confirmed_data });
  assert.notEqual(g.status, 402);
});

test("betalen: alleen e-mail en voorwaarden verplicht; Mollie € 25 en terug naar de variant", async (t) => {
  const s = await opzet(t);
  const fout = await s.post(s.variant, "/api/full/betaling", { ...AANVRAAG, email: "x", akkoord_voorwaarden: false });
  assert.equal(fout.status, 400);
  const { field_errors } = await fout.json();
  assert.ok(field_errors.email && field_errors.akkoord_voorwaarden);
  assert.equal(Object.keys(s.mollie.betalingen).length, 0);

  const r = await s.post(s.variant, "/api/full/betaling", { ...AANVRAAG, naam: "" });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.match(d.checkout_url, /^https:\/\/mollie\.test\//);
  const p = Object.values(s.mollie.betalingen)[0];
  assert.equal(p.amount.value, "25.00");
  assert.equal(p.redirectUrl, `${s.variant}/?rapport=${d.id}&t=${d.token}`);
  assert.equal(p.metadata.order_id, d.id);
});

test("de stand: token verplicht, wacht op betaling, daarna betaald en de lead een keer", async (t) => {
  const s = await opzet(t);
  const d = await (await s.post(s.variant, "/api/full/betaling", AANVRAAG)).json();
  assert.equal((await s.haal(`${s.variant}/api/full/betaling/${d.id}?t=fout${d.token.slice(4)}`)).status, 404);
  let v = await (await s.haal(`${s.variant}/api/full/betaling/${d.id}?t=${d.token}`)).json();
  assert.equal(v.stand, "wacht_op_betaling");

  const lead = { firstName: "Jan", email: AANVRAAG.email, sourcePage: "volledig_rapport", akkoord: true,
    wensen: { expertGesprek: "ja", offertes: "nee" }, context: { productType: "advies_aanvraag", soort: "volledig_rapport", address: AANVRAAG.address },
    rapportOrder: { id: d.id, t: d.token } };
  assert.equal((await s.post(s.variant, "/api/lead", lead)).status, 404, "geen lead voor de betaling binnen is");

  // Betaald bij Mollie, de webhook is er nog niet: de statusvraag haalt het zelf op.
  Object.values(s.mollie.betalingen)[0].status = "paid";
  v = await (await s.haal(`${s.variant}/api/full/betaling/${d.id}?t=${d.token}`)).json();
  assert.equal(v.stand, "betaald");
  assert.equal(v.email, undefined, "geen e-mailadres in het antwoord");

  // Zonder RESEND_API_KEY faalt de mail; de route geeft dan 500 en de order blijft ongemeld,
  // zodat een volgende poging het opnieuw probeert (zelfde gedrag als bij het betaalde advies).
  const l1 = await s.post(s.variant, "/api/lead", lead);
  assert.equal(l1.status, 500);
  v = await (await s.haal(`${s.variant}/api/full/betaling/${d.id}?t=${d.token}`)).json();
  assert.equal(v.lead_verstuurd, false);
  assert.equal((await s.post(s.variant, "/api/lead", { ...lead, rapportOrder: { id: d.id, t: "x" } })).status, 404, "fout token");
});

test("rapportbetaling.js: alleen actief met betaalVoorRapport; Mollie buiten het frame; al aangevraagd", () => {
  const js = fs.readFileSync(new URL("../assets/rapportbetaling.js", import.meta.url), "utf8");
  assert.match(js, /t\.betaalVoorRapport && t\.betaalVoorRapport\.priceEur > 0/);
  assert.match(js, /var popup = ingebed\(\) \? window\.open\("", "_blank"\) : null;/);
  assert.match(js, /Volledig rapport al aangevraagd/);
  assert.match(js, /rapportOrder: \{ id: ref\.id, t: ref\.t \}/);
});

test("de scenario's en het volledige rapport in de merkkleuren van de variant (3.60.1)", () => {
  const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(index, /function metVariantMerk\(payload, vcfg\) \{\s*return vcfg && vcfg !== config && vcfg\.brand \? \{ \.\.\.payload, brand: vcfg\.brand \} : payload;/);
  assert.match(index, /tenant: metVariantMerk\(buildBrandPayload\((?:readInternalSession\(req\)\?\.email \|\| null|adviseurEmailVoor\(req\))\), configVoorVerzoek\(config, req\)\)/);
  assert.match(index, /order\.source_meta\?\.variant \? configVoorVariant\(config, order\.source_meta\.variant\) : null/);
});

test("rapportbetaling.js: ingebed betaalvenster gesloten zonder betaling geeft een eerlijke melding", () => {
  const js = fs.readFileSync(new URL("../assets/rapportbetaling.js", import.meta.url), "utf8");
  assert.match(js, /wacht\(ref, popup\)/);
  assert.match(js, /venster && venster\.closed && !gesloten/);
  assert.match(js, /Het betaalvenster is gesloten/);
});

test("rapportbetaling.js: het aanvraagvenster is een popup zoals het contactvenster", () => {
  const js = fs.readFileSync(new URL("../assets/rapportbetaling.js", import.meta.url), "utf8");
  assert.match(js, /"class": "contactModal is-open ovRapportBetaal", role: "dialog", "aria-modal": "true"/);
  assert.match(js, /contactModal__backdrop/);
  assert.match(js, /contactModal__dialog/);
  assert.match(js, /contactModal__close/);
  assert.match(js, /document\.body\.appendChild\(achter\)/);
  assert.match(js, /ov-zicht-vraag/);
  assert.match(js, /e\.key === "Escape"/);
  assert.doesNotMatch(js, /plek\.insertBefore\(achter/);
});

test("rapportbetaling.js: bij stand verklaring geen vinkje maar de zin, versturen = contact", () => {
  const js = fs.readFileSync(new URL("../assets/rapportbetaling.js", import.meta.url), "utf8");
  assert.match(js, /var metVerklaring = !toest\.stand \|\| toest\.stand === "verklaring";/);
  assert.match(js, /\{ cb: \{ checked: true \}, blok: el\("p", \{ "class": "contactModal__verklaring"/);
  assert.match(js, /: vinkje\("contact_gewenst"/);
});

// Testmodus (Dennis 31-12-2026: "de mollie testmodus mag aan blijven staan"). Een testbetaling
// is gratis, het rapport niet: het dagplafond telt elke testbetaling, en de bezoeker ziet het.
test("testmodus: de variant meldt het, elke testbetaling telt voor het dagplafond", async (t) => {
  const s = await opzet(t);
  process.env.MOLLIE_TESTMODE = "1";
  process.env.MOLLIE_API_KEY_TEST = "test_y";
  process.env.INTERN_DAGPLAFOND = "1";
  const v = await (await s.haal(`${s.variant}/api/tenant`)).json();
  assert.equal(v.betaalTestmodus, true);
  const g = await (await s.haal(`${s.gewoon}/api/tenant`)).json();
  assert.equal(g.betaalTestmodus, undefined, "het gewone adres heeft geen betaling");
  const eerste = await s.post(s.variant, "/api/full/betaling", AANVRAAG);
  assert.equal(eerste.status, 200);
  assert.equal((await eerste.json()).testmodus, true);
  const tweede = await s.post(s.variant, "/api/full/betaling", AANVRAAG);
  assert.equal(tweede.status, 429);
  assert.equal((await tweede.json()).code, "dagplafond_bereikt");
  assert.equal(Object.keys(s.mollie.betalingen).length, 1, "na het plafond geen nieuwe betaling");
});

test("zonder testmodus geen melding en geen plafond op de betaling", async (t) => {
  const s = await opzet(t);
  delete process.env.MOLLIE_TESTMODE;
  process.env.INTERN_DAGPLAFOND = "1";
  const v = await (await s.haal(`${s.variant}/api/tenant`)).json();
  assert.equal(v.betaalTestmodus, undefined);
  assert.equal((await s.post(s.variant, "/api/full/betaling", AANVRAAG)).status, 200);
  assert.equal((await s.post(s.variant, "/api/full/betaling", AANVRAAG)).status, 200, "echt geld remt zelf");
});

test("rapportbetaling.js: in testmodus staat de testmelding boven de betaalknop", () => {
  const js = fs.readFileSync(new URL("../assets/rapportbetaling.js", import.meta.url), "utf8");
  assert.match(js, /if \(t\.betaalTestmodus\)/);
  assert.match(js, /testbetaling\. Er wordt niets afgeschreven/);
  assert.match(js, /form\.insertBefore\([\s\S]*?, knop\)/);
});
