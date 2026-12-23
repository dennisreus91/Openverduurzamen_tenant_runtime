// test/opvolgpartners.test.js
//
// Per inlog een andere opvolgpartij (Dennis, 23 december 2026): bij DER voor bepaalde partners
// De EnergieRaadgever in plaats van de WoonWijzerWinkel, met een andere naam en andere
// leadadressen. Zie lib/opvolgpartners.js.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { leesOpvolgpartners, opvolgpartnerVoor, configVoorPartner } from "../lib/opvolgpartners.js";
import { adviesAanvraagMail } from "../lib/advies_aanvraag.js";

process.env.ORDERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-opv-"));
const { createTenantApp } = await import("../index.js");
const INDEX = fs.readFileSync(path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "index.js"), "utf-8");

const ER = JSON.stringify([
  { naam: "De EnergieRaadgever", leadEmail: "leads@er.example; info@er.example", inlogs: ["Adviseur@Example.nl", "gebruiker1"] },
]);
const CONFIG = {
  id: "testtenant",
  brand: { name: "OpenVerduurzamen" },
  contact: { email: "info@tenant.example" },
  report: { adviesPartner: "WoonWijzerWinkel" },
  opvolging: { partner: "de WoonWijzerWinkel", uitleg: "Dit is vrijblijvend: {partner} neemt alleen contact op over wat u hier aangeeft." },
  adviceRequest: { recipient: "standaard@tenant.example", partnerName: "WoonWijzerWinkel" },
};

test("OPVOLGPARTNERS lezen: opgeschoond, en kapotte invoer telt niet", () => {
  const stil = console.warn;
  console.warn = () => {};
  try {
    const [p] = leesOpvolgpartners({ OPVOLGPARTNERS: ER });
    assert.equal(p.naam, "De EnergieRaadgever");
    assert.deepEqual(p.leadEmail, ["leads@er.example", "info@er.example"]);
    assert.deepEqual(p.inlogs, ["adviseur@example.nl", "gebruiker1"]);
    assert.deepEqual(leesOpvolgpartners({}), []);
    assert.deepEqual(leesOpvolgpartners({ OPVOLGPARTNERS: "{kapot" }), []);
    assert.deepEqual(leesOpvolgpartners({ OPVOLGPARTNERS: JSON.stringify([{ naam: "X", inlogs: ["a"] }]) }), [], "zonder leadadres nooit");
  } finally {
    console.warn = stil;
  }
});

test("de partij voor een inlog, anders null; hoofdletters tellen niet", () => {
  const partners = leesOpvolgpartners({ OPVOLGPARTNERS: ER });
  assert.equal(opvolgpartnerVoor(" ADVISEUR@example.nl ", partners).naam, "De EnergieRaadgever");
  assert.equal(opvolgpartnerVoor("iemand@anders.nl", partners), null);
  assert.equal(opvolgpartnerVoor(null, partners), null);
});

test("de config voor de partij: naam en ontvangers van de adviesaanvraag", () => {
  const [p] = leesOpvolgpartners({ OPVOLGPARTNERS: ER });
  const c = configVoorPartner(CONFIG, p);
  assert.equal(c.report.adviesPartner, "De EnergieRaadgever");
  assert.equal(c.opvolging.partner, "De EnergieRaadgever");
  assert.equal(configVoorPartner(CONFIG, null), CONFIG);
  const mail = adviesAanvraagMail({ config: c, firstName: "Jan", lastName: "Jansen", adres: "Straat 1", soort: "volledig_rapport", akkoord: true });
  assert.equal(mail.to, "leads@er.example,info@er.example");
  assert.match(mail.intro, /De EnergieRaadgever/);
  assert.doesNotMatch(mail.intro, /WoonWijzerWinkel/);
});

test("de leadroute stuurt met toestemming naar de partij en noemt haar naam", () => {
  assert.match(INDEX, /config: leadConfig, firstName,/);
  assert.match(INDEX, /: leadPartner && akkoord\s*\? \{ to: leadPartner\.leadEmail\.join\(","\) \}/);
  assert.match(INDEX, /if \(partner\) r\.adviesPartner = partner\.naam;/);
});

const INLOG = {
  WWW_INTERNAL_EMAIL: "adviseur@example.nl",
  WWW_INTERNAL_PASSWORD: "een-wachtwoord-voor-de-test",
  WWW_INTERNAL_SESSION_SECRET: "s".repeat(48),
};

async function tenant(t, env) {
  const oud = { ...process.env };
  Object.assign(process.env, INLOG, env);
  if (!("OPVOLGPARTNERS" in env)) delete process.env.OPVOLGPARTNERS;
  const server = http.createServer(createTenantApp(CONFIG));
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    for (const k of Object.keys(process.env)) if (!(k in oud)) delete process.env[k];
    Object.assign(process.env, oud);
  });
  const basis = `http://127.0.0.1:${server.address().port}`;
  const login = async () => {
    const r = await fetch(`${basis}/api/internal/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: INLOG.WWW_INTERNAL_EMAIL, password: INLOG.WWW_INTERNAL_PASSWORD }),
    });
    return (r.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  };
  const info = async (cookie) =>
    (await fetch(`${basis}/api/tenant`, { headers: { accept: "application/json", ...(cookie ? { cookie } : {}) } })).json();
  return { login, info };
}

test("/api/tenant: de partij voor wie op de lijst staat, de standaard voor de rest", async (t) => {
  const s = await tenant(t, { OPVOLGPARTNERS: ER });
  const ingelogd = await s.info(await s.login());
  assert.equal(ingelogd.adviesPartner, "De EnergieRaadgever");
  assert.equal(ingelogd.opvolging.partner, "De EnergieRaadgever");
  assert.equal(ingelogd.opvolging.uitleg, "Dit is vrijblijvend: De EnergieRaadgever neemt alleen contact op over wat u hier aangeeft.");
  const anoniem = await s.info();
  assert.equal(anoniem.adviesPartner, "WoonWijzerWinkel");
  assert.equal(anoniem.opvolging.uitleg, "Dit is vrijblijvend: de WoonWijzerWinkel neemt alleen contact op over wat u hier aangeeft.");
});

test("zonder OPVOLGPARTNERS verandert er niets", async (t) => {
  const s = await tenant(t, {});
  const d = await s.info(await s.login());
  assert.equal(d.adviesPartner, "WoonWijzerWinkel");
  assert.equal(d.opvolging.partner, "de WoonWijzerWinkel");
});
