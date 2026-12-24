// test/gastlogin.test.js
//
// Een tweede inlog naast het vaste account, om de tool aan iemand te kunnen
// laten zien.
//
// WAAROM DEZE TEST ER TOE DOET
// Een extra inlog is pas iets waard als hij ook weer dicht kan, en als hij
// niet per ongeluk meer mag dan de bedoeling is. Drie dingen moeten daarom
// kloppen, en ze falen alle drie stil:
//
//   1. de gast komt binnen -- anders sta je met een klant aan de lijn;
//   2. hij komt NIET verder dan zijn eigen rapportlimiet, want elk volledig
//      rapport kost ongeveer EUR 1,35 en is achter de login gratis;
//   3. zijn cookie werkt niet meer zodra de regel uit GASTLOGINS weg is.
//      Zonder punt 3 is intrekken geen intrekken maar wachten tot de cookie
//      van zeven dagen verloopt.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { leesGastlogins, leesLimiet, tegoedStand } from "../lib/gastlogins.js";
import { getMaandGebruikVoorAccount } from "../lib/internal_quota.js";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-gast-"));
process.env.ORDERS_DATA_DIR = DATA_DIR;

const INLOG = {
  WWW_INTERNAL_EMAIL: "eigenaar@example.nl",
  WWW_INTERNAL_PASSWORD: "het-vaste-wachtwoord",
  WWW_INTERNAL_SESSION_SECRET: "s".repeat(48),
};

const AANVRAAG = {
  email: "klant@example.nl",
  address: { postalcode: "5654PM", housenumber: "373" },
  confirmed_data: { soort_woning: "tussenwoning", build_year: 1969, floor_area_m2: 135, energy_label: "c" },
};

/**
 * Een draaiende tenant met de poort aan.
 *
 * `gastlogins` is de inhoud van de omgevingsvariabele. Die wordt bij het
 * opstarten gelezen, dus hij moet staan voordat de app wordt gebouwd --
 * precies zoals in Render, waar een wijziging een herstart is.
 */
async function tenant(t, { gastlogins = "", features = { toegang: true } } = {}) {
  const oud = { ...process.env };
  Object.assign(process.env, INLOG, { GASTLOGINS: gastlogins });
  const { createTenantApp } = await import("../index.js");
  const server = http.createServer(
    createTenantApp({ id: "testtenant", brand: { name: "Test" }, features })
  );
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    delete process.env.GASTLOGINS;
    Object.assign(process.env, oud);
  });

  const basis = `http://127.0.0.1:${server.address().port}`;
  const inloggen = async (email, password) => {
    const res = await fetch(`${basis}/api/internal/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const cookie = (res.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
    return { status: res.status, cookie };
  };
  return {
    basis,
    inloggen,
    render: (cookie) =>
      fetch(`${basis}/api/internal/full/render`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(AANVRAAG),
      }),
    quota: (cookie) => fetch(`${basis}/api/internal/quota`, { headers: { cookie } }),
    // Het opzoeken van een woning. Zonder FULL_APP_RENDER_URL loopt de
    // aanroep erna stuk op een 500; waar het hier om gaat is of de weigering
    // ervoor komt, en die is een 429.
    lookup: (cookie, huisnummer = "7") =>
      fetch(`${basis}/api/mid/lookup`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
        body: JSON.stringify({ postalcode: "1234AB", housenumber: huisnummer }),
      }),
    // Of de poort opengaat. Een testtenant heeft geen paginasjablonen, dus
    // wie binnen is krijgt een 404 en geen 200; waar het om gaat is dat hij
    // NIET naar de inlogpagina wordt gestuurd.
    poort: (cookie) =>
      fetch(`${basis}/full_start.html`, {
        redirect: "manual",
        headers: { accept: "text/html", ...(cookie ? { cookie } : {}) },
      }),
  };
}

/** Binnen betekent: niet teruggestuurd naar de inlogpagina. */
function verwachtBinnen(res, bericht = "hoort binnen te zijn") {
  assert.notEqual(res.status, 302, bericht);
  assert.notEqual(res.status, 401, bericht);
}

// --- Het lezen van de omgevingsvariabele ------------------------------------

test("een regel met drie velden levert een account met eigen limiet", () => {
  const { accounts, klachten } = leesGastlogins({ GASTLOGINS: "Demo@Klant.NL|Wacht|2" });
  assert.deepEqual(accounts, [{ email: "demo@klant.nl", wachtwoord: "Wacht", dagmax: 2, maandmax: null, telt: "beide", naam: "", kantoor: "" }]);
  assert.deepEqual(klachten, []);
});

test("zonder derde veld geldt de standaardlimiet, en die is te verzetten", () => {
  assert.equal(leesGastlogins({ GASTLOGINS: "a@b.nl|w" }).accounts[0].dagmax, 3);
  assert.equal(leesGastlogins({ GASTLOGINS: "a@b.nl|w", GASTLOGIN_DAGMAX: "7" }).accounts[0].dagmax, 7);
});

test("meerdere accounts, gescheiden door een regeleinde of een puntkomma", () => {
  const { accounts } = leesGastlogins({ GASTLOGINS: "a@b.nl|w1|1\nc@d.nl|w2|2 ; e@f.nl|w3" });
  assert.deepEqual(accounts.map((a) => a.email), ["a@b.nl", "c@d.nl", "e@f.nl"]);
});

test("een wachtwoord met een dubbele punt erin blijft heel", () => {
  // Daarom is de streep het scheidingsteken en niet de dubbele punt: in een
  // gegenereerd wachtwoord komt die gewoon voor.
  const { accounts } = leesGastlogins({ GASTLOGINS: "a@b.nl|aB3:xY7:qq|1" });
  assert.equal(accounts[0].wachtwoord, "aB3:xY7:qq");
});

test("een onleesbare regel wordt overgeslagen en gemeld, zonder het wachtwoord", () => {
  const { accounts, klachten } = leesGastlogins({ GASTLOGINS: "kapot-zonder-streep\ngoed@b.nl|w|1" });
  assert.deepEqual(accounts.map((a) => a.email), ["goed@b.nl"]);
  assert.equal(klachten.length, 1);
  assert.doesNotMatch(klachten[0], /kapot-zonder-streep/, "geen hele regel in het log");
});

test("een regel zonder wachtwoord levert geen account op", () => {
  // Anders zou een lege tweede kolom een account zonder wachtwoord maken.
  assert.equal(leesGastlogins({ GASTLOGINS: "a@b.nl|" }).accounts.length, 0);
  assert.equal(leesGastlogins({ GASTLOGINS: "a@b.nl" }).accounts.length, 0);
});

// --- De inlog zelf ----------------------------------------------------------

test("een gast komt binnen met zijn eigen wachtwoord, en niet met dat van de eigenaar", async (t) => {
  const s = await tenant(t, { gastlogins: "gast@klant.nl|gastwachtwoord|2" });

  const gast = await s.inloggen("gast@klant.nl", "gastwachtwoord");
  assert.equal(gast.status, 200);
  await verwachtBinnen(await s.poort(gast.cookie), "de poort gaat voor hem open");

  const verkeerd = await s.inloggen("gast@klant.nl", INLOG.WWW_INTERNAL_PASSWORD);
  assert.equal(verkeerd.status, 401, "het vaste wachtwoord hoort niet op een gastaccount te werken");
});

test("het vaste account verandert niet", async (t) => {
  const s = await tenant(t, { gastlogins: "gast@klant.nl|gastwachtwoord|2" });
  const eigenaar = await s.inloggen(INLOG.WWW_INTERNAL_EMAIL, INLOG.WWW_INTERNAL_PASSWORD);
  assert.equal(eigenaar.status, 200);
  await verwachtBinnen(await s.poort(eigenaar.cookie));
});

test("zonder GASTLOGINS verandert er niets", async (t) => {
  const s = await tenant(t);
  assert.equal((await s.inloggen("gast@klant.nl", "gastwachtwoord")).status, 401);
  assert.equal((await s.inloggen(INLOG.WWW_INTERNAL_EMAIL, INLOG.WWW_INTERNAL_PASSWORD)).status, 200);
});

test("de regel weghalen sluit een lopende sessie af", async (t) => {
  // Het hart van de zaak: intrekken moet NU werken, niet als de cookie over
  // zeven dagen verloopt.
  const met = await tenant(t, { gastlogins: "tijdelijk@klant.nl|w|2" });
  const sessie = await met.inloggen("tijdelijk@klant.nl", "w");
  assert.equal(sessie.status, 200);
  await verwachtBinnen(await met.poort(sessie.cookie));

  // Zelfde sessiegeheim, dus de handtekening klopt nog; alleen het account
  // bestaat niet meer.
  const zonder = await tenant(t, { gastlogins: "" });
  const na = await zonder.poort(sessie.cookie);
  assert.equal(na.status, 302, "die cookie hoort nu naar de inlogpagina te leiden");
  assert.equal(na.headers.get("location"), "/intern");
});

// --- De eigen rapportlimiet -------------------------------------------------

test("een gast loopt tegen zijn eigen limiet aan, de eigenaar niet", async (t) => {
  const s = await tenant(t, {
    gastlogins: "limiet@klant.nl|w|1|volledig",
    features: { toegang: true, dagplafond: 100 },
  });
  const gast = (await s.inloggen("limiet@klant.nl", "w")).cookie;

  assert.equal((await s.render(gast)).status, 200, "het eerste rapport gaat door");

  const tweede = await s.render(gast);
  assert.equal(tweede.status, 429);
  const uit = await tweede.json();
  assert.equal(uit.code, "accountlimiet_bereikt");
  assert.equal(uit.dagmax, 1);
  assert.match(uit.error, /1 volledig rapport per dag/);

  // De teller van de tenant staat nu op 1 en het plafond op 100, dus de
  // eigenaar mag nog gewoon. De limiet van de gast is van hem alleen.
  const eigenaar = (await s.inloggen(INLOG.WWW_INTERNAL_EMAIL, INLOG.WWW_INTERNAL_PASSWORD)).cookie;
  assert.equal((await s.render(eigenaar)).status, 200);
});

test("het dagplafond van de tenant gaat voor de ruimte van een gast", async (t) => {
  // Een gast met een royale limiet mag nooit door het plafond van de tenant
  // heen; daarom staat zijn controle NA die van het plafond.
  const s = await tenant(t, {
    gastlogins: "royaal@klant.nl|w|50",
    features: { toegang: true, dagplafond: 2 },
  });
  const gast = (await s.inloggen("royaal@klant.nl", "w")).cookie;
  // De dagteller van deze map staat al op 2 door de vorige test.
  const res = await s.render(gast);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, "dagplafond_bereikt");
});

test("een gast ziet zijn eigen stand en niet de omzet van de tenant", async (t) => {
  const s = await tenant(t, { gastlogins: "kijker@klant.nl|w|4" });
  const gast = (await s.inloggen("kijker@klant.nl", "w")).cookie;
  const q = await (await s.quota(gast)).json();
  assert.equal(q.account, "kijker@klant.nl");
  assert.equal(q.dagmax, 4);
  assert.equal(q.dag_resterend, 4);
  assert.equal(q.history, undefined, "de maandgeschiedenis van de tenant is niets voor een gast");
  assert.equal(q.kosten_schatting, undefined, "en het kostenplaatje al helemaal niet");

  const eigenaar = (await s.inloggen(INLOG.WWW_INTERNAL_EMAIL, INLOG.WWW_INTERNAL_PASSWORD)).cookie;
  const qe = await (await s.quota(eigenaar)).json();
  assert.ok(qe.history, "de eigenaar ziet wel alles");
  assert.ok(qe.kosten_schatting);
});

// --- Waar het tegoed voor geldt (4 november 2026) ---------------------------
//
// HET GAT. Tot nu toe telde alleen het volledige rapport mee en was het
// snelle advies onbeperkt. Dat klopte niet met de rekening: het opzoeken van
// een woning doet vijf betaalde adresaanroepen, circa een euro, en dat
// gebeurt al bij het snelle advies. Een gast kon dus de hele dag woningen
// opzoeken zonder dat er ergens een teller liep.
//
// Waar het tegoed voor geldt staat nu per account in het vierde veld van
// GASTLOGINS. Deze tests leggen alle drie de standen vast, want een stand die
// stil de verkeerde kant op valt kost geld of blokkeert een demo.

test("het vierde veld bepaalt waar het tegoed voor geldt", () => {
  const lees = (regel, env = {}) => leesGastlogins({ GASTLOGINS: regel, ...env }).accounts[0];
  assert.equal(lees("a@b.nl|w|3|snel").telt, "snel");
  assert.equal(lees("a@b.nl|w|3|volledig").telt, "volledig");
  assert.equal(lees("a@b.nl|w|3|BEIDE").telt, "beide", "hoofdletters horen niet uit te maken");

  // Weggelaten: de standaard, en die is in te stellen voor alle accounts.
  assert.equal(lees("a@b.nl|w|3").telt, "beide");
  assert.equal(lees("a@b.nl|w|3", { GASTLOGIN_TELT: "volledig" }).telt, "volledig");
  assert.equal(lees("a@b.nl|w|3", { GASTLOGIN_TELT: "onzin" }).telt, "beide",
    "een onleesbare standaard valt terug op beide en niet op niets");
});

test("een onleesbare keuze wordt gemeld en niet stil genegeerd", () => {
  // Een typefout in een omgevingsvariabele hoort niet te eindigen in een
  // account dat stiekem iets anders doet dan er staat.
  const { accounts, klachten } = leesGastlogins({ GASTLOGINS: "a@b.nl|w|3|alleen-snel" });
  assert.equal(accounts[0].telt, "beide");
  assert.equal(klachten.length, 1);
  assert.match(klachten[0], /alleen-snel/);
  assert.match(klachten[0], /beide, snel of volledig/);
});

test("met 'beide' gaat het tegoed ook op aan het opzoeken", async (t) => {
  const s = await tenant(t, {
    gastlogins: "beide@klant.nl|w|2|beide",
    features: { toegang: true, dagplafond: 100 },
  });
  const gast = (await s.inloggen("beide@klant.nl", "w")).cookie;

  // Twee opzoekingen passen er precies in. Dat ze daarna stuklopen op een
  // ontbrekende report-api is prima -- ze zijn langs de poort gekomen.
  assert.notEqual((await s.lookup(gast, "1")).status, 429, "de eerste opzoeking hoort te mogen");
  assert.notEqual((await s.lookup(gast, "2")).status, 429, "de tweede ook");

  const derde = await s.lookup(gast, "3");
  assert.equal(derde.status, 429, "de derde gaat over het tegoed heen");
  const uit = await derde.json();
  assert.equal(uit.code, "accountlimiet_bereikt");
  assert.match(uit.error, /2 rapporten per dag/);
  assert.equal(uit.telt, "beide");

  // En het volledige rapport is dan ook op: een tegoed, niet twee.
  assert.equal((await s.render(gast)).status, 429, "het tegoed is gedeeld");
});

test("met 'volledig' blijft het opzoeken onbeperkt", async (t) => {
  // Zoals het was. Wie dit zo instelt moet dezelfde tool houden als voor
  // 4 november 2026.
  const s = await tenant(t, {
    gastlogins: "alleenvol@klant.nl|w|1|volledig",
    features: { toegang: true, dagplafond: 100 },
  });
  const gast = (await s.inloggen("alleenvol@klant.nl", "w")).cookie;

  for (const nr of ["1", "2", "3", "4"]) {
    assert.notEqual((await s.lookup(gast, nr)).status, 429, `opzoeking ${nr} hoort vrij te zijn`);
  }
  assert.equal((await s.render(gast)).status, 200, "het eerste volledige rapport gaat door");
  assert.equal((await s.render(gast)).status, 429, "het tweede niet");
});

test("met 'snel' telt het volledige rapport niet mee", async (t) => {
  // DE VAL DIE HIER ZAT. De teller voor een volledig rapport liep altijd,
  // ongeacht de instelling. Een account op 'snel' raakte daardoor stil zijn
  // tegoed kwijt aan een rapport dat niet hoorde mee te tellen.
  const s = await tenant(t, {
    gastlogins: "alleensnel@klant.nl|w|2|snel",
    features: { toegang: true, dagplafond: 100 },
  });
  const gast = (await s.inloggen("alleensnel@klant.nl", "w")).cookie;

  assert.equal((await s.render(gast)).status, 200, "een volledig rapport mag");
  const na = await (await s.quota(gast)).json();
  assert.equal(na.dag_gebruik, 0, "en het hoort niets van het tegoed op te maken");

  assert.notEqual((await s.lookup(gast, "1")).status, 429);
  assert.notEqual((await s.lookup(gast, "2")).status, 429);
  assert.equal((await s.lookup(gast, "3")).status, 429, "het opzoeken telt wel");
});

test("de quotaroute vertelt waar het tegoed voor geldt", async (t) => {
  // De balk in de tool en de badge op de intakepagina schrijven deze zin
  // over. Stond hij in de sjablonen, dan had je vier kopieen die uit elkaar
  // lopen -- en dan denkt iemand dat het om twee tegoeden gaat.
  const s = await tenant(t, { gastlogins: "zin@klant.nl|w|3|beide" });
  const gast = (await s.inloggen("zin@klant.nl", "w")).cookie;
  const uit = await (await s.quota(gast)).json();
  assert.equal(uit.telt, "beide");
  assert.match(uit.telt_uitleg, /Elke woning die u opzoekt/);
  assert.equal(uit.dagmax, 3);
  assert.equal(uit.dag_resterend, 3);
});

test("een bezoeker zonder sessie merkt niets van het tegoed", async (t) => {
  // De publieke route van een tenant zonder toegangspoort mag hier niet door
  // geraakt worden: die heeft geen account en dus geen tegoed.
  const s = await tenant(t, { gastlogins: "iemand@klant.nl|w|0|beide", features: { toegang: false } });
  assert.notEqual((await s.lookup("", "9")).status, 429);
});

// --- Per maand (3 december 2026) --------------------------------------------
//
// Vraag Dennis: een maximum aantal rapporten per maand voor een gastlogin.
// Het derde veld krijgt een eenheid; een kaal getal blijft per dag, zodat de
// regels die nu in Render staan niets veranderen.

/** Zet eerder gebruik van deze maand in het tellerbestand, op een andere dag dan vandaag. */
function eerderDezeMaand(email, aantal) {
  const bestand = path.join(DATA_DIR, "internal_quota.json");
  const data = fs.existsSync(bestand) ? JSON.parse(fs.readFileSync(bestand, "utf-8")) : { version: 1 };
  const nu = new Date();
  const vandaag = nu.toISOString().slice(0, 10);
  // De eerste van de maand, of de tweede als het vandaag de eerste is: het
  // gaat erom dat dit gebruik NIET op de dagteller van vandaag staat.
  const dag = `${vandaag.slice(0, 8)}${vandaag.endsWith("-01") ? "02" : "01"}`;
  data.per_account = data.per_account || {};
  data.per_account[dag] = { ...(data.per_account[dag] || {}), [email]: aantal };
  // En een dag van vorige maand, die niet mag meetellen.
  const vorige = new Date(Date.UTC(nu.getUTCFullYear(), nu.getUTCMonth() - 1, 15)).toISOString().slice(0, 10);
  data.per_account[vorige] = { ...(data.per_account[vorige] || {}), [email]: 99 };
  fs.writeFileSync(bestand, JSON.stringify(data));
}

test("het derde veld kent een eenheid: dag, maand of allebei", () => {
  assert.deepEqual(leesLimiet("3"), { dagmax: 3, maandmax: null }, "kaal getal blijft per dag");
  assert.deepEqual(leesLimiet("3/dag"), { dagmax: 3, maandmax: null });
  assert.deepEqual(leesLimiet("20/maand"), { dagmax: null, maandmax: 20 });
  assert.deepEqual(leesLimiet("3/dag,20/maand"), { dagmax: 3, maandmax: 20 });
  assert.deepEqual(leesLimiet("20 / maand + 3"), { dagmax: 3, maandmax: 20 });
  assert.equal(leesLimiet("veel"), null);
  assert.equal(leesLimiet("3/dag,4/dag"), null, "twee daglimieten is een typefout");

  const [a] = leesGastlogins({ GASTLOGINS: "a@b.nl|w|20/maand|volledig" }).accounts;
  assert.equal(a.dagmax, null);
  assert.equal(a.maandmax, 20);
  assert.equal(a.telt, "volledig");

  const { accounts, klachten } = leesGastlogins({ GASTLOGINS: "a@b.nl|w|20/week" });
  assert.equal(accounts[0].dagmax, 3, "een onleesbare limiet valt terug op de standaard");
  assert.match(klachten[0], /niet te lezen/);
  assert.doesNotMatch(klachten[0], /\bw\b\|/, "en het wachtwoord staat niet in de klacht");
});

test("GASTLOGIN_MAANDMAX is de standaard voor een regel zonder limiet", () => {
  const lees = (env) => leesGastlogins({ GASTLOGINS: "a@b.nl|w", ...env }).accounts[0];
  assert.deepEqual([lees({}).dagmax, lees({}).maandmax], [3, null], "zonder iets: 3 per dag");
  const m = lees({ GASTLOGIN_MAANDMAX: "25" });
  assert.deepEqual([m.dagmax, m.maandmax], [null, 25], "een maandstandaard vervangt de 3 per dag");
  const b = lees({ GASTLOGIN_MAANDMAX: "25", GASTLOGIN_DAGMAX: "5" });
  assert.deepEqual([b.dagmax, b.maandmax], [5, 25]);
  assert.equal(leesGastlogins({ GASTLOGINS: "a@b.nl|w|2", GASTLOGIN_MAANDMAX: "25" }).accounts[0].maandmax, null,
    "een eigen limiet op de regel gaat voor de standaard");
});

test("de krapste limiet remt, en de zin zegt welke", () => {
  const dec = new Date(Date.UTC(2026, 11, 3));
  const acc = { dagmax: 3, maandmax: 20, telt: "beide" };
  assert.equal(tegoedStand(acc, { dagGebruik: 1, maandGebruik: 5, date: dec }).periode, "dag");
  const maand = tegoedStand(acc, { dagGebruik: 1, maandGebruik: 19, date: dec });
  assert.equal(maand.periode, "maand");
  assert.equal(maand.tekst, "nog 1 rapport deze maand, daarna tot 1 januari op");
  const op = tegoedStand({ maandmax: 10, dagmax: null, telt: "volledig" }, { maandGebruik: 10, date: dec });
  assert.equal(op.tekst, "maandtegoed op — op 1 januari weer 10");
  assert.match(op.op_tekst, /geen storing/);
  assert.equal(tegoedStand({ dagmax: null, maandmax: null }), null, "geen limiet, geen stand");
});

test("een gast met een maandlimiet loopt vast op wat hij deze maand al deed", async (t) => {
  eerderDezeMaand("maand@klant.nl", 2);
  assert.equal(getMaandGebruikVoorAccount(DATA_DIR, "maand@klant.nl"), 2, "vorige maand telt niet mee");

  const s = await tenant(t, {
    gastlogins: "maand@klant.nl|w|3/maand|volledig",
    features: { toegang: true, dagplafond: 1000 },
  });
  const gast = (await s.inloggen("maand@klant.nl", "w")).cookie;

  const voor = await (await s.quota(gast)).json();
  assert.equal(voor.dagmax, null, "geen daglimiet");
  assert.equal(voor.maandmax, 3);
  assert.equal(voor.maand_gebruik, 2);
  assert.equal(voor.maand_resterend, 1);
  assert.equal(voor.tegoed.periode, "maand");
  assert.match(voor.tegoed.tekst, /^nog 1 volledig rapport deze maand/);

  assert.equal((await s.render(gast)).status, 200, "de derde van de maand mag nog");
  const vierde = await s.render(gast);
  assert.equal(vierde.status, 429, "de vierde niet, ook al is het vandaag pas de eerste");
  const uit = await vierde.json();
  assert.equal(uit.code, "accountlimiet_bereikt");
  assert.equal(uit.periode, "maand");
  assert.match(uit.error, /3 volledige rapporten per maand\. Dat tegoed is deze maand op; vanaf 1 \w+ kan het weer\./);
});

test("dag en maand samen: de daglimiet remt eerst, de maand daarna", async (t) => {
  eerderDezeMaand("samen@klant.nl", 4);
  const s = await tenant(t, {
    gastlogins: "samen@klant.nl|w|2/dag,5/maand|volledig",
    features: { toegang: true, dagplafond: 1000 },
  });
  const gast = (await s.inloggen("samen@klant.nl", "w")).cookie;
  // Maand: 4 van 5 gebruikt, dag: 0 van 2. De maand is krapper.
  assert.equal((await s.render(gast)).status, 200);
  const res = await s.render(gast);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).periode, "maand", "de dag had nog ruimte; de maand niet");
});

test("een bestaande regel met een kaal getal werkt als voorheen", async (t) => {
  const s = await tenant(t, {
    gastlogins: "oud@klant.nl|w|1|volledig",
    features: { toegang: true, dagplafond: 1000 },
  });
  const gast = (await s.inloggen("oud@klant.nl", "w")).cookie;
  const q = await (await s.quota(gast)).json();
  assert.equal(q.dagmax, 1);
  assert.equal(q.maandmax, null);
  assert.equal(q.tegoed.periode, "dag");
  assert.equal((await s.render(gast)).status, 200);
  const tweede = await s.render(gast);
  assert.equal(tweede.status, 429);
  assert.match((await tweede.json()).error, /1 volledig rapport per dag/);
});

// --- Een gebruikersnaam als inlognaam (4 december 2026) ----------------------
//
// Vraag Dennis: "gebruiker1|wachtwoord|..." moet ook werken. Tot nu toe werd
// zo'n regel stil overgeslagen omdat er geen @ in stond, en kon die gast niet
// inloggen.

test("een gebruikersnaam zonder @ is een geldige inlognaam", () => {
  const { accounts, klachten } = leesGastlogins({ GASTLOGINS: "Gebruiker1|w|20/maand\ngebruiker2|w2" });
  assert.deepEqual(klachten, []);
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0].email, "gebruiker1", "net als een e-mailadres zonder hoofdletters");
  assert.equal(accounts[0].maandmax, 20);
});

test("een inlognaam met een spatie wordt overgeslagen, met een klacht zonder wachtwoord", () => {
  const { accounts, klachten } = leesGastlogins({ GASTLOGINS: "gebruiker een|geheim123|3" });
  assert.equal(accounts.length, 0);
  assert.match(klachten[0], /spatie/);
  assert.doesNotMatch(klachten[0], /geheim123/);
});

test("een gast logt in met zijn gebruikersnaam en houdt zijn eigen tegoed", async (t) => {
  const s = await tenant(t, {
    gastlogins: "gebruiker7|w7|1/maand|volledig",
    features: { toegang: true, dagplafond: 1000 },
  });
  assert.equal((await s.inloggen("Gebruiker7", "fout")).status, 401);
  const inlog = await s.inloggen("Gebruiker7", "w7");
  assert.equal(inlog.status, 200, "hoofdletters in de inlognaam maken niet uit");
  verwachtBinnen(await s.poort(inlog.cookie), "de poort gaat open");

  const q = await (await s.quota(inlog.cookie)).json();
  assert.equal(q.account, "gebruiker7");
  assert.equal(q.maandmax, 1);

  assert.equal((await s.render(inlog.cookie)).status, 200);
  assert.equal((await s.render(inlog.cookie)).status, 429, "het maandtegoed geldt ook hier");
});
