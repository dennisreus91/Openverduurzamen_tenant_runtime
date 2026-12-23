// test/betaald_advies_23dec.test.js
//
// De betaalde variant (Dennis, 23 december 2026): op het adres van een variant met
// betaalVoorAdvies betaalt de bezoeker voor het scenario-advies (lib/varianten.js,
// lib/advies_orders.js, assets/betaalpoort.js).
//
// De eis van Dennis staat voorop: het gewone adres merkt hier niets van. De server draait
// in deze tests op 127.0.0.1; "127.0.0.1" is het adres van de variant, "localhost" het
// gewone adres. Mollie en de report-api zijn nagebootst.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTenantApp } from "../index.js";
import { variantVoorHost, configVoorVariant, configVoorVerzoek, hostsUitEnv, betaalVoorAdvies } from "../lib/varianten.js";
import { leesAdviesStroom, statusUitMollie, publiekeAdviesView, tokenKlopt } from "../lib/advies_orders.js";

const CONFIG = {
  id: "testtenant",
  brand: { name: "Test" },
  contactToestemming: { naam: "Test" },
  features: { rapportVragen: true, rapportMailen: true },
  report: { fullReportAccess: "included" },
  varianten: {
    betaald: {
      hosts: ["advies.voorbeeld.nl"],
      betaalVoorAdvies: { priceEur: 25, omschrijving: "Persoonlijk verduurzamingsadvies" },
      contactToestemming: { stand: "optioneel" },
      brand: { accentColor: "#16a34a" },
    },
  },
};

// --- lib/varianten.js ------------------------------------------------------

test("een onbekend adres geeft exact de tenantconfig terug", () => {
  const req = { hostname: "woonwijzerwinkel.openverduurzamen.nl", headers: {} };
  assert.equal(configVoorVerzoek(CONFIG, req, {}), CONFIG);
  assert.equal(configVoorVerzoek({ id: "zonder" }, req, {}).id, "zonder");
  assert.equal(variantVoorHost({ id: "x" }, "advies.voorbeeld.nl", {}), null);
});

test("het adres van de variant geeft de variant, met de afwijkingen erover", () => {
  assert.equal(variantVoorHost(CONFIG, "Advies.Voorbeeld.nl:443", {}), "betaald");
  const v = configVoorVariant(CONFIG, "betaald");
  assert.equal(v.variant, "betaald");
  assert.equal(v.contactToestemming.stand, "optioneel");
  assert.equal(v.contactToestemming.naam, "Test", "diep samengevoegd");
  assert.equal(v.hosts, undefined);
  assert.deepEqual(betaalVoorAdvies(v), { priceEur: 25, omschrijving: "Persoonlijk verduurzamingsadvies" });
  assert.equal(betaalVoorAdvies(CONFIG), null, "de tenantconfig zelf betaalt niet");
  assert.equal(CONFIG.contactToestemming.stand, undefined, "de tenantconfig blijft ongemoeid");
});

test("extra hosts uit VARIANT_HOSTS", () => {
  const env = { VARIANT_HOSTS: "betaald=a.onrender.com, B.nl;ander=c.nl" };
  assert.deepEqual(hostsUitEnv(env), { betaald: ["a.onrender.com", "b.nl"], ander: ["c.nl"] });
  assert.equal(variantVoorHost(CONFIG, "b.nl", env), "betaald");
});

// --- lib/advies_orders.js --------------------------------------------------

test("de stroom van de report-api wordt dezelfde html als in de browser", () => {
  const sse = 'event: status\ndata: {"message":"x"}\n\nevent: delta\ndata: {"delta":"<p>a"}\n\nevent: delta\ndata: {"delta":"b</p>"}\n\nevent: done\ndata: {}\n\n';
  assert.deepEqual(leesAdviesStroom(sse), { klaar: true, html: "<p>ab</p>", fout: null });
  const vervang = 'event: delta\ndata: {"delta":"oud"}\n\nevent: replace\ndata: {"html":"<p>nieuw</p>"}\n\nevent: done\ndata: {}\n\n';
  assert.equal(leesAdviesStroom(vervang).html, "<p>nieuw</p>");
  assert.equal(leesAdviesStroom('event: error\ndata: {"message":"stuk"}\n\n').klaar, false);
  assert.equal(leesAdviesStroom('event: delta\ndata: {"delta":"x"}\n\n').klaar, false, "zonder done niet klaar");
});

test("Mollie-status naar orderstatus", () => {
  assert.equal(statusUitMollie("paid", "payment_created"), "betaald");
  assert.equal(statusUitMollie("paid", "klaar"), "klaar", "een tweede webhook zet niets terug");
  assert.equal(statusUitMollie("canceled", "payment_created"), "canceled");
  assert.equal(statusUitMollie("open", "payment_created"), "payment_created");
});

test("de publieke weergave toont nooit invoer of token voordat het rapport klaar is", () => {
  const o = { id: "adv_1", token: "geheim", status: "betaald", invoer: { address: {} }, klant: { email: "a@b.nl" } };
  const v = publiekeAdviesView(o);
  assert.equal(v.token, undefined);
  assert.equal(v.invoer, undefined);
  assert.equal(v.klant, undefined);
  assert.equal(tokenKlopt(o, "geheim"), true);
  assert.equal(tokenKlopt(o, "geheiM"), false);
  assert.equal(tokenKlopt(o, ""), false);
});

// --- de routes -------------------------------------------------------------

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

const INVOER = {
  request_id: "r1",
  address: { postalcode: "2253 vm", housenumber: "29" },
  confirmed_data: { build_year: 1970, floor_area_m2: 100, soort_woning: "tussenwoning" },
  kanaal: "website",
};
const KLANT = { voornaam: "Jan", achternaam: "Jansen", email: "jan@voorbeeld.nl", telefoon: "0612345678" };
const AANVRAAG = { invoer: INVOER, klant: KLANT, akkoord_voorwaarden: true, contact_gewenst: false };

async function wachtOp(s, ref, status) {
  for (let i = 0; i < 100; i++) {
    const v = await (await s.haal(`${s.variant}/api/mid/advies/${ref.id}?t=${ref.token}`)).json();
    if (v.status === status) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`status ${status} niet bereikt`);
}

test("het gewone adres merkt niets: geen variantvelden, geen betaalpoort, geen betaalroute", async (t) => {
  const s = await opzet(t);
  const tenant = await (await s.haal(`${s.gewoon}/api/tenant`)).json();
  assert.equal("variant" in tenant, false);
  assert.equal("betaalVoorAdvies" in tenant, false);
  assert.notEqual(tenant.contactToestemming?.stand, "optioneel");
  const stroom = await s.post(s.gewoon, "/api/mid/stream", INVOER);
  assert.notEqual(stroom.status, 402);
  assert.match(await stroom.text(), /Uw scenario/, "het snelle rapport komt gewoon");
  assert.equal((await s.post(s.gewoon, "/api/mid/betaling", AANVRAAG)).status, 404);
  assert.equal(Object.keys(s.mollie.betalingen).length, 0);
});

test("op het adres van de variant geeft /api/tenant de prijs en de vrije contactkeuze", async (t) => {
  const s = await opzet(t);
  const tenant = await (await s.haal(`${s.variant}/api/tenant`)).json();
  assert.equal(tenant.variant, "betaald");
  assert.equal(tenant.betaalVoorAdvies.priceEur, 25);
  assert.equal(tenant.contactToestemming.stand, "optioneel");
});

test("op het adres van de variant weigert /api/mid/stream zonder betaling", async (t) => {
  const s = await opzet(t);
  const res = await s.post(s.variant, "/api/mid/stream", INVOER);
  assert.equal(res.status, 402);
  assert.equal((await res.json()).code, "betaling_vereist");
  assert.equal(s.api.aanroepen, 0, "de report-api is niet aangeroepen");
});

test("de betaalstap: alleen e-mail en akkoord voorwaarden verplicht (3.59.4/3.59.5)", async (t) => {
  const s = await opzet(t);
  const res = await s.post(s.variant, "/api/mid/betaling", { invoer: INVOER, klant: { email: "x" } });
  assert.equal(res.status, 400);
  const { field_errors } = await res.json();
  for (const v of ["email", "akkoord_voorwaarden"]) assert.ok(field_errors[v], v);
  for (const v of ["voornaam", "achternaam", "telefoon"]) assert.equal(field_errors[v], undefined, v);
  assert.equal(field_errors.akkoord_levering, undefined);
  const poort = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.doesNotMatch(poort, /herroepingsrecht|akkoord_levering/);
  assert.equal(Object.keys(s.mollie.betalingen).length, 0);
});

test("betalen, webhook, rapport met de opgeslagen invoer, en ophalen met het token", async (t) => {
  const s = await opzet(t);
  const res = await s.post(s.variant, "/api/mid/betaling", AANVRAAG);
  assert.equal(res.status, 200);
  const ref = await res.json();
  assert.match(ref.checkout_url, /^https:\/\/mollie\.test\//);

  const betaling = Object.values(s.mollie.betalingen)[0];
  assert.equal(betaling.amount.value, "25.00");
  assert.equal(betaling.metadata.advies_id, ref.id);
  assert.ok(betaling.redirectUrl.startsWith(`${s.variant}/?advies=${ref.id}&t=`), "terug naar het adres van de variant");
  assert.equal(betaling.webhookUrl, `${s.variant}/api/mid/webhook/mollie`);

  // Voor de betaling: wachten, geen rapport.
  let v = await (await s.haal(`${s.variant}/api/mid/advies/${ref.id}?t=${ref.token}`)).json();
  assert.equal(v.status, "payment_created");
  assert.equal(v.html, undefined);
  assert.equal(s.api.aanroepen, 0);

  betaling.status = "paid";
  await s.post(s.variant, "/api/mid/webhook/mollie", { id: betaling.id });
  v = await wachtOp(s, ref, "klaar");
  assert.match(v.html, /Uw scenario/);
  assert.equal(v.invoer.address.postalcode, "2253VM");
  assert.equal(s.api.laatste.address.housenumber, "29", "de report-api kreeg de opgeslagen invoer");
  assert.equal(s.api.laatste.tenant.id, "testtenant", "met het merkprofiel van de tenant");
  assert.equal(s.api.laatste.tenant.brand.accentColor, "#16a34a", "in de kleuren van de variant (3.59.7)");
  assert.equal(s.api.laatste.tenant.brand.name, "Test", "de merknaam blijft die van de tenant");

  // Een fout token geeft niets.
  assert.equal((await s.haal(`${s.variant}/api/mid/advies/${ref.id}?t=fout`)).status, 404);

  // Opnieuw ophalen berekent niets opnieuw.
  const voor = s.api.aanroepen;
  await s.haal(`${s.variant}/api/mid/advies/${ref.id}?t=${ref.token}`);
  assert.equal(s.api.aanroepen, voor);
});

test("terug uit Mollie voor de webhook: de status wordt bij Mollie opgevraagd", async (t) => {
  const s = await opzet(t);
  const ref = await (await s.post(s.variant, "/api/mid/betaling", AANVRAAG)).json();
  Object.values(s.mollie.betalingen)[0].status = "paid";
  const v = await wachtOp(s, ref, "klaar");
  assert.match(v.html, /Uw scenario/);
});

test("een afgebroken betaling geeft geen rapport", async (t) => {
  const s = await opzet(t);
  const ref = await (await s.post(s.variant, "/api/mid/betaling", AANVRAAG)).json();
  const b = Object.values(s.mollie.betalingen)[0];
  b.status = "canceled";
  await s.post(s.variant, "/api/mid/webhook/mollie", { id: b.id });
  const v = await wachtOp(s, ref, "canceled");
  assert.equal(v.html, undefined);
  assert.equal(s.api.aanroepen, 0);
});

test("mislukt het rapport twee keer, dan wordt er terugbetaald", { timeout: 20000 }, async (t) => {
  const s = await opzet(t, { reportApi: () => 'event: error\ndata: {"message":"stuk"}\n\n' });
  const ref = await (await s.post(s.variant, "/api/mid/betaling", AANVRAAG)).json();
  const b = Object.values(s.mollie.betalingen)[0];
  b.status = "paid";
  await s.post(s.variant, "/api/mid/webhook/mollie", { id: b.id });
  for (let i = 0; i < 200; i++) {
    const v = await (await s.haal(`${s.variant}/api/mid/advies/${ref.id}?t=${ref.token}`)).json();
    if (v.status === "terugbetaald") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(s.mollie.terugbetalingen, [b.id]);
  assert.equal(s.api.aanroepen, 2);
});

test("een webhook van het volledige rapport raakt de adviesorders niet, en andersom", async (t) => {
  const s = await opzet(t);
  const ref = await (await s.post(s.variant, "/api/mid/betaling", AANVRAAG)).json();
  const res = await s.post(s.variant, "/api/full/webhook/mollie", { id: Object.keys(s.mollie.betalingen)[0] });
  assert.equal(res.status, 200);
  assert.equal(fs.existsSync(path.join(process.env.ORDERS_DATA_DIR, "advies_orders.json")), true);
  const volPad = path.join(process.env.ORDERS_DATA_DIR, "full_orders.json");
  const vol = fs.existsSync(volPad) ? JSON.parse(fs.readFileSync(volPad, "utf8")) : { orders: [] };
  assert.equal(vol.orders.length, 0, "geen adviesorder tussen de volledige rapporten");
  assert.ok(ref.id.startsWith("adv_"));
});

test("de lead bij een betaald advies wordt maar een keer verwerkt", async (t) => {
  const s = await opzet(t);
  const ref = await (await s.post(s.variant, "/api/mid/betaling", AANVRAAG)).json();
  Object.values(s.mollie.betalingen)[0].status = "paid";
  await wachtOp(s, ref, "klaar");
  const lead = {
    firstName: "Jan", lastName: "Jansen", email: "jan@voorbeeld.nl", phone: "0612345678",
    sourcePage: "snel_rapport_download", akkoord: false,
    wensen: { expertGesprek: "nee", offertes: "nee" },
    context: { productType: "mid_report", address: INVOER.address, confirmedData: INVOER.confirmed_data },
    adviesOrder: { id: ref.id, t: "fout" },
  };
  assert.equal((await s.post(s.variant, "/api/lead", lead)).status, 404, "fout token");
  // Zonder RESEND_API_KEY faalt de mail; de route geeft dan 500 en de order blijft ongemeld.
  const eerste = await s.post(s.variant, "/api/lead", { ...lead, adviesOrder: { id: ref.id, t: ref.token } });
  assert.equal(eerste.status, 500);
  const v = await (await s.haal(`${s.variant}/api/mid/advies/${ref.id}?t=${ref.token}`)).json();
  assert.equal(v.lead_verstuurd, false);
});

test("betaalpoort.js doet niets zonder betaalVoorAdvies, en opent Mollie nooit in het frame", () => {
  const js = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.match(js, /t\.betaalVoorAdvies && t\.betaalVoorAdvies\.priceEur > 0/);
  assert.match(js, /if \(!aan\) return false;/, "hervat alleen op het adres van de variant");
  assert.match(js, /window\.open\("", "_blank"\)/);
  assert.doesNotMatch(js, /<iframe/);
});

test("de vinkjes in het betaalvenster houden hun eigen maat (3.59.1)", () => {
  const js = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.match(js, /width:18px !important;height:18px !important/);
  assert.match(js, /t\.contactToestemming && t\.contactToestemming\.partner/);
});

test("na betaling: geen 'wij bellen u' bij het volledige rapport, gegevens vooringevuld, betaalvenster sluit (3.59.2)", () => {
  const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");
  const js = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.match(modal, /return Boolean\(tenantData && tenantData\.betaalVoorAdvies\);/);
  assert.match(modal, /const volledigBellen = kort && !betaaldeVariant\(\) &&/);
  assert.match(modal, /rapportModus && !betaaldeVariant\(\) \? BELZIN_VOLLEDIG/);
  assert.match(js, /sessionStorage\.setItem\("ov_poort_gegevens"/);
  assert.match(js, /if \(window\.opener\) setTimeout\(function \(\) \{ try \{ window\.close\(\);/);
});

test("PDFBolt één tegelijk: herhaling en dezelfde pdf voor de leadmail (3.59.3)", () => {
  const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(index, /async function pdfMetHerhaling\(html, pogingen = 4\)/);
  assert.match(index, /adviesPdf\.set\(order\.id, belofte\);/);
  assert.match(index, /betaaldAdvies \? await pdfMetHerhaling\(standalone\) : await htmlToPdfBuffer\(standalone\)/);
});

test("betaalknop: hover in tenantstijl, geen 'Niet verplicht'-zin (3.59.4)", () => {
  const poort = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.match(poort, /\.ovBetaalKnop:hover:not\(:disabled\)\{background:var\(--brand-active,/);
  assert.doesNotMatch(poort, /Niet verplicht/);
});

test("introtekst betaalvenster volgens Dennis (3.59.5)", () => {
  const poort = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.match(poort, /met investering, subsidie, rendement en het nieuwe energielabel\. Na betaling ziet u het direct en krijgt u het ook per e-mail\."/);
  assert.doesNotMatch(poort, /offertes vraagt u daarna gratis aan/);
});

test("betalen kan met alleen een e-mailadres; lead daarna zonder naam of telefoon (3.59.5)", async (t) => {
  const s = await opzet(t);
  const res = await s.post(s.variant, "/api/mid/betaling", { ...AANVRAAG, klant: { email: "alleen@example.nl" }, contact_gewenst: true });
  assert.equal(res.status, 200);
  const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(index, /const telefoonVerplicht = !betaaldAdvies && /);
  const poort = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.match(poort, /veld\("naam", "Naam \(optioneel\)"/);
  assert.doesNotMatch(poort, /Achternaam/);
});

test("hervatten alleen vanuit de Mollie-url; daarna wordt de url leeggemaakt (3.59.6)", () => {
  const poort = fs.readFileSync(new URL("../assets/betaalpoort.js", import.meta.url), "utf8");
  assert.doesNotMatch(poort, /ref = bewaard\(\)/);
  assert.match(poort, /function schoonAdres\(\)/);
  assert.match(poort, /weg\(\);\s*schoonAdres\(\);\s*onRapport\(v\);/);
});
