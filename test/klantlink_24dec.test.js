// test/klantlink_24dec.test.js
//
// De klantlink (Dennis, 23-24 december 2026): een ingelogde adviseur deelt de tool met zijn
// klant via WhatsApp of e-mail; de klant opent een persoonlijke link zonder inlog, voor een
// woning; bij elke aanvraag krijgen klant (BCC adviseur en WoonWijzerWinkel), opvolgpartij en
// adviseur (kopie met het financieringsblok) hun mail. Zie lib/klantlinks.js.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  klantlinkAan, maakKlantlinkOpslag, controleerAdres, adresSleutel, telefoonVoorWhatsapp,
  whatsappUrl, uitnodigingTekst, klantTeksten, leesScenarioSamenvatting,
} from "../lib/klantlinks.js";
import { bouwKlantBevestiging, bouwAdviseurKopie, bouwUitnodigingMail, aanvraagSoort, dossierNummer } from "../lib/klantlink_mail.js";
import { leesGastlogins } from "../lib/gastlogins.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX = fs.readFileSync(path.join(ROOT, "index.js"), "utf-8");
const MODAL = fs.readFileSync(path.join(ROOT, "assets", "contact_modal.js"), "utf-8");
const ASSET = fs.readFileSync(path.join(ROOT, "assets", "klantlink.js"), "utf-8");

process.env.ORDERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-klantlink-"));
const { createTenantApp } = await import("../index.js");

const ADVISEUR = { email: "jan@kantoor.nl", naam: "Jan Jansen", kantoor: "Hypotheekkantoor X" };

// ── Losse onderdelen ─────────────────────────────────────────────────────────

test("klantlink staat alleen aan met features.klantlink", () => {
  assert.equal(klantlinkAan({}), false);
  assert.equal(klantlinkAan({ features: { klantlink: true } }), true);
  assert.equal(klantlinkAan({ features: { klantlink: { aan: true, geldigDagen: 30 } } }), true);
  assert.equal(klantlinkAan({ features: { klantlink: { aan: false } } }), false);
});

test("GASTLOGINS: veld 5 is kantoor, veld 6 naam (optioneel); oude regels blijven werken", () => {
  const { accounts, klachten } = leesGastlogins({
    GASTLOGINS: "jan@kantoor.nl|Geheim1|20/maand|beide|Hypotheekkantoor X|Jan Jansen; oud@b.nl|Geheim2; k@c.nl|Geheim3|20/maand|beide|Kantoor Y",
  });
  assert.deepEqual(klachten, []);
  assert.equal(accounts[0].naam, "Jan Jansen");
  assert.equal(accounts[0].kantoor, "Hypotheekkantoor X");
  assert.equal(accounts[1].naam, "");
  assert.equal(accounts[1].kantoor, "");
  assert.equal(accounts[2].kantoor, "Kantoor Y");
  assert.equal(accounts[2].naam, "");
  const t = klantTeksten({ adviseur: accounts[2] });
  assert.match(t.balk, /^Uw hypotheekadviseur van Kantoor Y heeft u exclusief toegang/);
  assert.match(t.akkoord, /gedeeld met uw hypotheekadviseur van Kantoor Y voor uw financieringsadvies en met de WoonWijzerWinkel/);
});

test("telefoonnummer voor WhatsApp: Nederlands nummer krijgt landcode", () => {
  assert.equal(telefoonVoorWhatsapp("06 12345678"), "31612345678");
  assert.equal(telefoonVoorWhatsapp("+31 6 1234 5678"), "31612345678");
  assert.equal(telefoonVoorWhatsapp("0031612345678"), "31612345678");
  assert.equal(telefoonVoorWhatsapp("+31 (0)6 12345678"), "31612345678");
  assert.equal(telefoonVoorWhatsapp("12"), "");
  assert.match(whatsappUrl("0612345678", "Hallo daar"), /^https:\/\/wa\.me\/31612345678\?text=Hallo%20daar$/);
});

test("de teksten noemen de adviseur, de opvolgpartij, de financiering en de volgende stap", () => {
  const t = klantTeksten({ adviseur: ADVISEUR, partner: "de WoonWijzerWinkel" });
  assert.match(t.balk, /Uw hypotheekadviseur Jan Jansen \(Hypotheekkantoor X\) heeft u exclusief toegang/);
  assert.match(t.balk, /verzoek van uw adviseur/);
  assert.match(t.balk, /financiering/);
  // Drie partijen met elk hun doel (Dennis 29-12-2026).
  assert.match(t.akkoord, /U ontvangt uw rapport zelf per e-mail/);
  assert.match(t.akkoord, /gedeeld met uw hypotheekadviseur Jan Jansen \(Hypotheekkantoor X\) voor uw financieringsadvies en met de WoonWijzerWinkel voor offertes en een eventuele opvolging/);
  assert.match(t.gedeeld, /voor uw financieringsadvies en met de WoonWijzerWinkel voor offertes en een eventuele opvolging/);
  assert.match(t.akkoord, /nergens aan vast/);
  assert.match(t.akkoord, /akkoord/);
  assert.match(t.volgendeStap, /neemt contact met u op om de financieringsmogelijkheden/);
  // Zonder naam bij de gastlogin: gewoon "uw hypotheekadviseur".
  assert.match(klantTeksten({ adviseur: { email: "x@y.nl" } }).balk, /^Uw hypotheekadviseur heeft u/);
  assert.match(uitnodigingTekst({ klantNaam: "Piet", adviseur: ADVISEUR, url: "https://x/k/abc" }), /Beste Piet,[\s\S]*https:\/\/x\/k\/abc[\s\S]*Jan Jansen \(Hypotheekkantoor X\)/);
});

test("opslag: token alleen als hash, adres bindt bij het eerste gebruik, ander adres geweigerd", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kl-opslag-"));
  let nu = Date.parse("2026-12-24T10:00:00Z");
  const opslag = maakKlantlinkOpslag(dir, { now: () => nu });
  const { link, token } = opslag.maak({ adviseurEmail: "Jan@Kantoor.nl", kanaal: "whatsapp", klantNaam: "Piet", klantTelefoon: "0612345678" });
  assert.equal(link.adviseur_email, "jan@kantoor.nl");
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "klantlinks.json"), "utf-8"), new RegExp(token));
  assert.equal(opslag.vindOpToken(token).id, link.id);
  assert.equal(opslag.vindOpToken("x".repeat(30)), null);

  const l = opslag.vind(link.id);
  assert.deepEqual(controleerAdres(opslag, l, { postalcode: "1234 ab", housenumber: "7" }), { ok: true, gebonden: true });
  const l2 = opslag.vind(link.id);
  assert.equal(l2.adres_sleutel, "1234AB|7|");
  assert.equal(controleerAdres(opslag, l2, { postalcode: "1234AB", housenumber: "7" }).ok, true);
  const ander = controleerAdres(opslag, l2, { postalcode: "1234AB", housenumber: "9" });
  assert.equal(ander.ok, false);
  assert.equal(ander.code, "klantlink_ander_adres");

  // Verlopen en intrekken.
  nu += 31 * 86400000;
  assert.equal(opslag.vindOpToken(token), null, "na 30 dagen verlopen");
  const { link: l3, token: t3 } = opslag.maak({ adviseurEmail: "jan@kantoor.nl", kanaal: "email" });
  opslag.werkBij(l3.id, (x) => { x.ingetrokken_op = new Date(nu).toISOString(); });
  assert.equal(opslag.vindOpToken(t3), null, "ingetrokken");
});

test("adressleutel: spaties en hoofdletters tellen niet", () => {
  assert.equal(adresSleutel({ postalcode: "1234 ab", housenumber: " 7 ", houseaddition: "a" }), "1234AB|7|A");
  assert.equal(adresSleutel({ postalcode: "", housenumber: "7" }), "");
});

// ── De mails ─────────────────────────────────────────────────────────────────

const SCENARIOS = leesScenarioSamenvatting([
  { naam: "Isolatie en warmtepomp", labels: "D naar A", investering: "€ 18.500", gekozen: true,
    regels: [["Besparing per maand", "€ 140"], ["Netto per maand met lening", "€ 25"], ["Waardestijging", "€ 21.000"]] },
  { naam: "Alleen isolatie", labels: "D naar B", investering: "€ 9.000", regels: [["Waardestijging", "€ 12.000"]] },
]);

test("bevestiging aan de klant: adviseur en WoonWijzerWinkel in BCC, met de volgende stap", () => {
  const m = bouwKlantBevestiging({
    config: { brand: { name: "OpenVerduurzamen" } }, adviseur: ADVISEUR, partner: "de WoonWijzerWinkel",
    klantNaam: "Piet Klant", klantEmail: "piet@klant.nl", adres: "Straat 7, 1234AB Plaats",
    bron: "offerte_aanvraag", dossier: "D-ABC123", bcc: ["jan@kantoor.nl", "leads@www.nl", "jan@kantoor.nl", "geen-adres"],
    bijlagen: [{ filename: "snel.pdf", content: "UERG" }],
  });
  assert.equal(m.to, "piet@klant.nl");
  assert.deepEqual(m.bcc, ["jan@kantoor.nl", "leads@www.nl"]);
  assert.equal(m.cc, undefined, "de klant ziet de andere adressen niet");
  assert.equal(m.reply_to, "jan@kantoor.nl");
  assert.match(m.subject, /Offerteaanvraag – Straat 7, 1234AB Plaats \(D-ABC123\)/);
  assert.match(m.html, /gedeeld met uw hypotheekadviseur Jan Jansen \(Hypotheekkantoor X\) voor uw financieringsadvies en met de WoonWijzerWinkel voor offertes en een eventuele opvolging/);
  assert.match(m.html, /neemt contact met u op om de financieringsmogelijkheden/);
  assert.equal(m.attachments.length, 1);
});

test("kopie aan de adviseur: financieringsblok met de verwachte woningwaardestijging", () => {
  const m = bouwAdviseurKopie({
    config: {}, adviseur: ADVISEUR, partner: "de WoonWijzerWinkel", klantNaam: "Piet Klant", klantEmail: "piet@klant.nl",
    klantTelefoon: "0612345678", adres: "Straat 7", bron: "scenario_keuze", wensen: { rapport: "ja", scenario: "Isolatie en warmtepomp" },
    dossier: "D-ABC123", scenarios: SCENARIOS,
  });
  assert.equal(m.to, "jan@kantoor.nl");
  assert.equal(m.reply_to, "piet@klant.nl");
  assert.match(m.subject, /^Kopie: Gekozen scenario en volledig rapport van Piet Klant/);
  assert.match(m.html, /Voor het financieringsadvies/);
  assert.match(m.html, /Waardestijging<\/td><td [^>]*>€ 21\.000/);
  assert.match(m.html, /Netto per maand met lening/);
  assert.match(m.html, /gekozen door de klant/);
  assert.doesNotMatch(m.html, /Alleen isolatie/, "met een gekozen scenario alleen dat scenario");
  const zonderKeuze = bouwAdviseurKopie({ config: {}, adviseur: ADVISEUR, partner: "WWW", klantEmail: "p@k.nl", bron: "offerte_aanvraag", dossier: "D-1", scenarios: SCENARIOS.map((s) => ({ ...s, gekozen: false })) });
  assert.match(zonderKeuze.html, /Alleen isolatie/);
});

test("uitnodiging per e-mail: namens de adviseur, met de knop naar de link", () => {
  const m = bouwUitnodigingMail({ config: {}, adviseur: ADVISEUR, klantNaam: "Piet", klantEmail: "piet@klant.nl", url: "https://der.example/k/abc" });
  assert.equal(m.reply_to, "jan@kantoor.nl");
  assert.deepEqual(m.bcc, ["jan@kantoor.nl"]);
  assert.match(m.subject, /Jan Jansen \(Hypotheekkantoor X\)/);
  assert.match(m.html, /href="https:\/\/der\.example\/k\/abc"/);
});

test("soort aanvraag en dossiernummer", () => {
  assert.equal(aanvraagSoort("snel_rapport_download"), "Rapport per e-mail");
  assert.equal(aanvraagSoort("mid_report_full_cta"), "Volledig rapport");
  assert.match(dossierNummer(), /^D-[A-Z2-9]{6}$/);
});

test("scenario's van de pagina worden opgeschoond en begrensd", () => {
  const s = leesScenarioSamenvatting([{ naam: "x".repeat(500), regels: [["a", "b"], "kapot", ["", "c"]] }, null]);
  assert.equal(s.length, 1);
  assert.equal(s[0].naam.length, 120);
  assert.deepEqual(s[0].regels, [["a", "b"]]);
  assert.deepEqual(leesScenarioSamenvatting("geen lijst"), []);
});

// ── De routes ────────────────────────────────────────────────────────────────

const ENV = {
  WWW_INTERNAL_EMAIL: "eigenaar@der.example",
  WWW_INTERNAL_PASSWORD: "een-wachtwoord-voor-de-test",
  WWW_INTERNAL_SESSION_SECRET: "s".repeat(48),
  GASTLOGINS: "jan@kantoor.nl|Geheim-voor-test|20/maand|beide|Hypotheekkantoor X|Jan Jansen",
};
const CONFIG = {
  id: "dertest",
  brand: { name: "OpenVerduurzamen" },
  contact: { email: "info@der.example" },
  features: { toegang: true, eenTool: true, rapportVragen: ["scenario_keuze", "offerte_aanvraag"], klantlink: { aan: true } },
  opvolging: { partner: "de WoonWijzerWinkel", uitleg: "Vrijblijvend." },
  contactToestemming: { stand: "vinkje" },
  report: { adviesPartner: "WoonWijzerWinkel" },
  adviceRequest: { recipient: "leads@www.example", partnerName: "WoonWijzerWinkel" },
};

async function tenant(t, config = CONFIG) {
  const oud = { ...process.env };
  Object.assign(process.env, ENV);
  delete process.env.RESEND_API_KEY;
  delete process.env.APP_BASE_URL;
  const server = http.createServer(createTenantApp(config));
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    for (const k of Object.keys(process.env)) if (!(k in oud)) delete process.env[k];
    Object.assign(process.env, oud);
  });
  const basis = `http://127.0.0.1:${server.port || server.address().port}`;
  const koek = (r) => (r.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  const login = async () => koek(await fetch(`${basis}/api/internal/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "jan@kantoor.nl", password: "Geheim-voor-test" }),
  }));
  const post = (pad, body, cookie) => fetch(`${basis}${pad}`, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
  });
  const get = (pad, cookie, extra = {}) => fetch(`${basis}${pad}`, { redirect: "manual", headers: { accept: "application/json", ...(cookie ? { cookie } : {}), ...extra } });
  return { basis, koek, login, post, get };
}

test("adviseur maakt een WhatsApp-link; de klant opent hem zonder inlog", async (t) => {
  const s = await tenant(t);
  const adviseur = await s.login();
  assert.ok(adviseur);

  const info = await (await s.get("/api/tenant", adviseur)).json();
  assert.equal(info.klantlink.modus, "adviseur");
  assert.equal(info.klantlink.adviseur.naam, "Jan Jansen");

  // Zonder naam of geldig nummer: geweigerd.
  const fout = await s.post("/api/klantlink", { kanaal: "whatsapp", naam: "", telefoon: "12" }, adviseur);
  assert.equal(fout.status, 400);

  const r = await s.post("/api/klantlink", {
    kanaal: "whatsapp", naam: "Piet Klant", telefoon: "06 12345678",
    address: { postalcode: "1234AB", housenumber: "7" },
  }, adviseur);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.match(j.url, /\/k\/[A-Za-z0-9_-]{20,}$/);
  assert.match(j.whatsapp_url, /^https:\/\/wa\.me\/31612345678\?text=/);
  assert.match(decodeURIComponent(j.whatsapp_url), /Beste Piet Klant,/);
  assert.match(decodeURIComponent(j.whatsapp_url), new RegExp(j.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  // Zonder inlog en zonder link: dicht.
  assert.equal((await s.get("/api/mid/lookup")).status === 401 || (await s.post("/api/mid/lookup", { postalcode: "1234AB", housenumber: "7" })).status === 401, true);

  // De klant opent de link.
  const open = await s.get(new URL(j.url).pathname);
  assert.equal(open.status, 302);
  assert.equal(open.headers.get("location"), "/");
  const klant = s.koek(open);
  assert.match(klant, /^wwwklant=/);

  // De tool laadt, en /api/tenant geeft de klantstand.
  const pagina = await s.get("/", klant, { accept: "text/html" });
  assert.notEqual(pagina.headers.get("location"), "/intern", "geen omleiding naar de inlog");
  const zonder = await s.get("/", null, { accept: "text/html" });
  assert.equal(zonder.headers.get("location"), "/intern", "zonder link wel");
  const ki = await (await s.get("/api/tenant", klant)).json();
  assert.equal(ki.klantlink.modus, "klant");
  assert.equal(ki.klantlink.adviseur.weergave, "Jan Jansen (Hypotheekkantoor X)");
  assert.deepEqual(ki.klantlink.adres, { postalcode: "1234AB", housenumber: "7", houseaddition: "" });
  assert.match(ki.klantlink.balk, /exclusief toegang/);
  assert.match(ki.klantlink.volgendeStap, /financieringsmogelijkheden/);
  assert.equal(ki.contactToestemming.stand, "verklaring", "versturen is akkoord, met de tekst erbij");
  assert.match(ki.contactToestemming.verklaring, /uw hypotheekadviseur Jan Jansen \(Hypotheekkantoor X\) voor uw financieringsadvies en met de WoonWijzerWinkel voor offertes/);
  assert.equal(ki.rapportMailen, true, "rapport mailen in plaats van downloaden");
  assert.equal(typeof ki.rapportVragen, "object");
  assert.equal(ki.rapportVragen.bronnen, undefined, "vragen bij alle vier de knoppen");

  // Een ander adres: geweigerd door de server, nog voor de betaalde aanroep.
  const ander = await s.post("/api/mid/lookup", { postalcode: "1234AB", housenumber: "9" }, klant);
  assert.equal(ander.status, 403);
  assert.equal((await ander.json()).code, "klantlink_ander_adres");
  const anderStroom = await s.post("/api/mid/stream", { address: { postalcode: "9999ZZ", housenumber: "1" } }, klant);
  assert.equal(anderStroom.status, 403);
  const anderVol = await s.post("/api/internal/full/render", { email: "p@k.nl", address: { postalcode: "9999ZZ", housenumber: "1" }, confirmed_data: {} }, klant);
  assert.ok([400, 403].includes(anderVol.status));

  // Uploads en adviseursroutes niet.
  assert.equal((await s.post("/api/epa/ingest", {}, klant)).status, 403);
  assert.equal((await s.post("/api/klantlink", { kanaal: "link" }, klant)).status, 401);
  assert.equal((await s.get("/api/internal/quota", klant)).status, 401, "de pagina ziet geen adviseur");

  // De adviseur ziet zijn link en kan hem intrekken; daarna werkt de klantcookie niet meer.
  const mijn = await (await s.get("/api/klantlink/mijn", adviseur)).json();
  assert.equal(mijn.links.length, 1);
  assert.ok(mijn.links[0].geopend_op);
  assert.equal((await s.post(`/api/klantlink/${mijn.links[0].id}/intrekken`, {}, adviseur)).status, 200);
  const naIntrekken = await (await s.get("/api/tenant", klant)).json();
  assert.equal(naIntrekken.klantlink, false);
  assert.equal((await s.get(new URL(j.url).pathname)).status, 404);
});

test("een onbekende link geeft een nette pagina, en zonder de schakelaar bestaat niets", async (t) => {
  const s = await tenant(t);
  const r = await s.get("/k/" + "a".repeat(32), null, { accept: "text/html" });
  assert.equal(r.status, 404);
  assert.match(await r.text(), /Deze link werkt niet meer/);
});

test("zonder features.klantlink: geen deelknop en geen route", async (t) => {
  const { klantlink, ...features } = CONFIG.features;
  const s = await tenant(t, { ...CONFIG, features });
  const adviseur = await s.login();
  const info = await (await s.get("/api/tenant", adviseur)).json();
  assert.equal(info.klantlink, false);
  assert.equal((await s.post("/api/klantlink", { kanaal: "link" }, adviseur)).status, 404);
});

// ── Bedrading die alleen in de bron te zien is ────────────────────────────────

test("de leadroute stuurt bij een klantlink de drie mails, met het dossiernummer in de leadmail", () => {
  assert.match(INDEX, /const config = configVoorKlant\(req\);\n      const body = req\.body \|\| \{\};/);
  assert.match(INDEX, /reportContext\.rows\.push\(\["Dossiernummer", dossier\]\)/);
  assert.match(INDEX, /bouwKlantBevestiging\(\{[\s\S]{0,300}bcc: \[klAdviseur\.email, \.\.\.opvolgAdressenVoor\(req\)\]/);
  assert.match(INDEX, /bouwAdviseurKopie\(\{[\s\S]{0,300}scenarios: leesScenarioSamenvatting\(ctxIn\.scenarioSamenvatting\)/);
  assert.match(INDEX, /extraBcc: Array\.isArray\(order\.source_meta\?\.klantlink_bcc\)/);
});

test("het venster zet de volgende stap onder de bedankregel; de pagina laadt klantlink.js", () => {
  assert.match(MODAL, /kl\.modus === "klant" && kl\.volgendeStap/);
  assert.match(ASSET, /"\/api\/klantlink"/);
  assert.match(ASSET, /window\.open\("", "_blank"\)/, "WhatsApp-venster in de klik zelf");
  assert.match(ASSET, /Link kopi\\u00ebren/);
  assert.match(ASSET, /openContactModal\("snel_rapport_download"\)/);
});

test("klantmodus: de downloadknop heet 'Rapport mailen' (Dennis 24-12, tekst 28-12)", () => {
  const js = fs.readFileSync(new URL("../assets/klantlink.js", import.meta.url), "utf-8");
  assert.ok(js.includes('b.textContent = "Rapport mailen"'));
  assert.ok(!js.includes('b.textContent = "Rapport naar uw e-mail"'));
});

test("deelvenster: e-mail in de groene knopstijl, WhatsApp als 'Offertes aanvragen' (Dennis 28-12)", () => {
  const js = fs.readFileSync(new URL("../assets/klantlink.js", import.meta.url), "utf-8");
  assert.match(js, /class: "btn ovDeelVenster__kanaal", "data-kanaal": "email"/);
  assert.match(js, /class: "btn secondary ovDeelVenster__kanaal", "data-kanaal": "whatsapp"/);
  // Geen eigen kleuren meer die de hover van de tenant overschrijven.
  const regel = js.split("\n").find((r) => r.includes('".ovDeelVenster__kanaal{'));
  assert.ok(regel && !/background|color/.test(regel), regel);
});

test("deelvenster: derde optie 'Link kopiëren' zonder verplichte gegevens (Dennis 28-12)", () => {
  const js = fs.readFileSync(new URL("../assets/klantlink.js", import.meta.url), "utf-8");
  assert.match(js, /"data-kanaal": "link", "aria-pressed": "false" \}, "Link kopi\\u00ebren"\)/);
  assert.match(js, /if \(kanaal === "link"\) \{ kopieerLink\(verstuur\); return; \}/);
  assert.match(js, /"Naam klant \(optioneel\)"/);
});
