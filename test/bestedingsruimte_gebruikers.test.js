// test/bestedingsruimte_gebruikers.test.js
//
// De ruimte in de hypotheek per ingelogde gebruiker (kaart fS4BHC30, akkoord
// Dennis 6-12-2026). Wat hier mis kan gaan, en dus getest wordt:
// - een gebruiker op de lijst ziet het in het snelle rapport, maar het
//   volledige rapport (later, buiten de sessie) mist het;
// - iemand die niet op de lijst staat, of niet is ingelogd, krijgt het toch;
// - een tenant zonder lijst stuurt iets anders dan voorheen.
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { leesBestedingsruimteGebruikers, leesBestedingsruimteUit, bestedingsruimteAan, bestedingsruimteVoor, bestedingsruimteVoorIedereen } from "../lib/bestedingsruimte_gebruikers.js";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-bestedingsruimte-"));
process.env.ORDERS_DATA_DIR = DATA_DIR;

// --- De lijst ---------------------------------------------------------------

test("de lijst leest inlognamen en e-mailadressen, zonder hoofdletters en spaties", () => {
  const lijst = leesBestedingsruimteGebruikers({ BESTEDINGSRUIMTE_GEBRUIKERS: " Adviseur@Kantoor.NL ; gebruiker1,\nander@b.nl " });
  assert.deepEqual([...lijst].sort(), ["adviseur@kantoor.nl", "ander@b.nl", "gebruiker1"]);
  assert.equal(bestedingsruimteVoor("ADVISEUR@kantoor.nl", lijst), true);
  assert.equal(bestedingsruimteVoor("Gebruiker1", lijst), true);
  assert.equal(bestedingsruimteVoor("gebruiker2", lijst), false);
  assert.equal(bestedingsruimteVoor(null, lijst), false);
  assert.equal(bestedingsruimteVoor("", lijst), false);
});

test("zonder of met een lege lijst staat het voor niemand aan", () => {
  assert.equal(leesBestedingsruimteGebruikers({}).size, 0);
  assert.equal(leesBestedingsruimteGebruikers({ BESTEDINGSRUIMTE_GEBRUIKERS: " ; , " }).size, 0);
  assert.equal(bestedingsruimteVoor("iemand@b.nl", leesBestedingsruimteGebruikers({})), false);
});

// --- Wat er naar de report-api gaat ------------------------------------------

const INLOG = {
  WWW_INTERNAL_EMAIL: "eigenaar@example.nl",
  WWW_INTERNAL_PASSWORD: "het-vaste-wachtwoord",
  WWW_INTERNAL_SESSION_SECRET: "s".repeat(48),
};

async function listen(handler) {
  const server = http.createServer(handler);
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: server.address().port,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

/**
 * Een draaiende tenant met een nep-report-api die elke body bewaart, per pad.
 * De lijst staat in de omgeving voordat de app wordt gebouwd, net als in
 * Render, waar een wijziging een herstart is.
 */
async function tenant(t, { gebruikers, alle, uit, gastlogins = "gast@kantoor.nl|gastww|20;buiten@kantoor.nl|buitenww|20" } = {}) {
  const ontvangen = {};
  const upstream = await listen((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      (ontvangen[req.url] ||= []).push(JSON.parse(raw || "{}"));
      if (req.url === "/api/mid/stream") {
        res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
        res.end("event: done\ndata: {}\n\n");
        return;
      }
      res.writeHead(500, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ error: "nep" }));
    });
  });
  const oud = { ...process.env };
  Object.assign(process.env, INLOG, {
    GASTLOGINS: gastlogins,
    FULL_APP_RENDER_URL: `http://127.0.0.1:${upstream.port}/api/full/render`,
  });
  if (gebruikers === undefined) delete process.env.BESTEDINGSRUIMTE_GEBRUIKERS;
  else process.env.BESTEDINGSRUIMTE_GEBRUIKERS = gebruikers;
  if (alle === undefined) delete process.env.BESTEDINGSRUIMTE_ALLE;
  else process.env.BESTEDINGSRUIMTE_ALLE = alle;
  if (uit === undefined) delete process.env.BESTEDINGSRUIMTE_UIT;
  else process.env.BESTEDINGSRUIMTE_UIT = uit;
  const { createTenantApp } = await import("../index.js");
  const app = createTenantApp({ id: "testtenant", brand: { name: "Test" }, features: { toegang: true }, report: { profiel: "standaard" } });
  const server = await listen(app);
  t.after(async () => {
    await server.close();
    await upstream.close();
    for (const k of Object.keys(process.env)) if (!(k in oud)) delete process.env[k];
    Object.assign(process.env, oud);
  });
  const basis = `http://127.0.0.1:${server.port}`;
  const inloggen = async (email, password) => {
    const res = await fetch(`${basis}/api/internal/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    return (res.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  };
  const snel = async (cookie) => {
    await fetch(`${basis}/api/mid/stream`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ address: { postalcode: "1234AB", housenumber: "1" } }),
    }).then((r) => r.text());
    return ontvangen["/api/mid/stream"].at(-1).tenant.report;
  };
  const volledig = async (cookie) => {
    await fetch(`${basis}/api/internal/full/render`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        email: "klant@example.nl",
        address: { postalcode: "5654PM", housenumber: "373" },
        confirmed_data: { soort_woning: "tussenwoning", build_year: 1969, floor_area_m2: 135, energy_label: "c" },
      }),
    }).then((r) => r.text());
    // De bestelling wordt kort daarna verwerkt; wacht op de aanroep.
    for (let i = 0; i < 100 && !ontvangen["/api/full/render"]?.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(ontvangen["/api/full/render"]?.length, "het volledige rapport is niet aangevraagd bij de report-api");
    return ontvangen["/api/full/render"].at(-1).tenant.report;
  };
  return { inloggen, snel, volledig };
}

test("snel rapport: een gebruiker op de lijst krijgt het veld, een ander niet", async (t) => {
  const s = await tenant(t, { gebruikers: "gast@kantoor.nl" });
  assert.equal((await s.snel(await s.inloggen("gast@kantoor.nl", "gastww"))).bestedingsruimte, true);
  assert.equal((await s.snel(await s.inloggen("buiten@kantoor.nl", "buitenww"))).bestedingsruimte, undefined);
  assert.equal((await s.snel(null)).bestedingsruimte, undefined, "niet ingelogd: niets");
});

test("ook het vaste account kan op de lijst", async (t) => {
  const s = await tenant(t, { gebruikers: "Eigenaar@Example.nl" });
  assert.equal((await s.snel(await s.inloggen(INLOG.WWW_INTERNAL_EMAIL, INLOG.WWW_INTERNAL_PASSWORD))).bestedingsruimte, true);
});

test("zonder lijst is wat de report-api krijgt precies wat het was", async (t) => {
  const s = await tenant(t, {});
  const report = await s.snel(await s.inloggen("gast@kantoor.nl", "gastww"));
  assert.equal("bestedingsruimte" in report, false);
  assert.equal(report.profiel, "standaard");
});

test("volledig rapport: het account uit de bestelling bepaalt het, ook buiten de sessie", async (t) => {
  const s = await tenant(t, { gebruikers: "gast@kantoor.nl" });
  assert.equal((await s.volledig(await s.inloggen("gast@kantoor.nl", "gastww"))).bestedingsruimte, true);
});

test("volledig rapport: een gebruiker buiten de lijst krijgt het veld niet", async (t) => {
  const s = await tenant(t, { gebruikers: "gast@kantoor.nl" });
  assert.equal((await s.volledig(await s.inloggen("buiten@kantoor.nl", "buitenww"))).bestedingsruimte, undefined);
});

// --- Voor iedere bezoeker (WoonWijzerWinkel, 11-12-2026) ---------------------

test("BESTEDINGSRUIMTE_ALLE staat alleen aan met een duidelijke ja", () => {
  for (const v of ["1", "true", "JA", " aan "]) assert.equal(bestedingsruimteVoorIedereen({ BESTEDINGSRUIMTE_ALLE: v }), true, v);
  for (const v of [undefined, "", "0", "false", "nee", "uit", "tru"]) assert.equal(bestedingsruimteVoorIedereen({ BESTEDINGSRUIMTE_ALLE: v }), false, String(v));
});

// De testtenant staat achter een inlog; een gebruiker buiten de lijst staat
// hier voor elke bezoeker.
test("met BESTEDINGSRUIMTE_ALLE=1 krijgt ook wie niet op de lijst staat het veld", async (t) => {
  const s = await tenant(t, { alle: "1" });
  assert.equal((await s.snel(await s.inloggen("buiten@kantoor.nl", "buitenww"))).bestedingsruimte, true);
});

test("met BESTEDINGSRUIMTE_ALLE=0 blijft het uit", async (t) => {
  const s = await tenant(t, { alle: "0" });
  assert.equal("bestedingsruimte" in (await s.snel(await s.inloggen("buiten@kantoor.nl", "buitenww"))), false);
});

// --- Standaard aan, bewust uit per gebruiker (De Energie Raadgever, 13-12-2026) ---

test("de uit-lijst wint van iedereen-aan en van de aan-lijst", () => {
  const uit = leesBestedingsruimteUit({ BESTEDINGSRUIMTE_UIT: " Buiten@Kantoor.nl ; openverduurzamen236" });
  const gebruikers = new Set(["buiten@kantoor.nl"]);
  assert.equal(bestedingsruimteAan("buiten@kantoor.nl", { iedereen: true, gebruikers, uit }), false);
  assert.equal(bestedingsruimteAan("OpenVerduurzamen236", { iedereen: true, uit }), false);
  assert.equal(bestedingsruimteAan("gast@kantoor.nl", { iedereen: true, uit }), true);
  assert.equal(bestedingsruimteAan(null, { iedereen: true, uit }), true, "iedereen-aan geldt ook zonder inlognaam");
  assert.equal(bestedingsruimteAan("gast@kantoor.nl", { uit }), false, "zonder iedereen-aan en lijst: uit");
});

test("snel rapport: iedereen aan, behalve wie op BESTEDINGSRUIMTE_UIT staat", async (t) => {
  const s = await tenant(t, { alle: "1", uit: "buiten@kantoor.nl" });
  assert.equal((await s.snel(await s.inloggen("gast@kantoor.nl", "gastww"))).bestedingsruimte, true);
  assert.equal("bestedingsruimte" in (await s.snel(await s.inloggen("buiten@kantoor.nl", "buitenww"))), false);
});

test("volledig rapport: wie op BESTEDINGSRUIMTE_UIT staat krijgt het ook later niet", async (t) => {
  const s = await tenant(t, { alle: "1", uit: "buiten@kantoor.nl" });
  assert.equal("bestedingsruimte" in (await s.volledig(await s.inloggen("buiten@kantoor.nl", "buitenww"))), false);
});
