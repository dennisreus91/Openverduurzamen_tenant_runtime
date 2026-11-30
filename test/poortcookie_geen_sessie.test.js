// test/poortcookie_geen_sessie.test.js
//
// De poortcookie is geen adviseurslogin, en andersom.
//
// WAT ER MISGING (gevonden 30 november 2026, beveiligingscheck vóór livegang)
// De poortcookie (`wwwpoort`) krijgt iedereen die het leadformulier verstuurt,
// voor elk e-mailadres, zonder controle. De sessie van een adviseur
// (`wwwintern`) krijg je alleen met een wachtwoord. Beide waren met hetzelfde
// geheim ondertekend en hadden dezelfde vorm. Wie zijn poortcookie onder de
// naam `wwwintern` zette, met het e-mailadres van een adviseur in het
// formulier, was ingelogd als die adviseur.
//
// Deze tests spelen precies die stappen na, en de omgekeerde richting.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.ORDERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-poortsessie-"));
const { createTenantApp } = await import("../index.js");

const INLOG = {
  WWW_INTERNAL_EMAIL: "adviseur@example.nl",
  WWW_INTERNAL_PASSWORD: "een-wachtwoord-voor-de-test",
  WWW_INTERNAL_SESSION_SECRET: "s".repeat(48),
};

async function tenant(t) {
  const oud = { ...process.env };
  Object.assign(process.env, INLOG);
  delete process.env.RESEND_API_KEY;
  process.env.LEAD_EMAIL = "crm@example.nl";

  const echteError = console.error;
  console.error = () => {};

  const server = http.createServer(
    createTenantApp({ id: "testtenant", brand: { name: "Test" }, features: { gegevensPoort: "bij_download" } })
  );
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    console.error = echteError;
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    for (const k of Object.keys(process.env)) if (!(k in oud)) delete process.env[k];
    Object.assign(process.env, oud);
  });

  const basis = `http://127.0.0.1:${server.address().port}`;
  const post = (pad, body, kop = {}) =>
    fetch(`${basis}${pad}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...kop },
      body: JSON.stringify(body),
    });
  const get = (pad, kop = {}) => fetch(`${basis}${pad}`, { headers: kop });

  /** De waarde van een cookie uit een antwoord, zonder naam en attributen. */
  function waarde(antwoord, naam) {
    const regel = (antwoord.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${naam}=`));
    return regel ? regel.split(";")[0].slice(naam.length + 1) : null;
  }

  async function poortcookie(email) {
    const r = await post("/api/lead", {
      firstName: "Iemand",
      lastName: "Anders",
      email,
      phone: "0612345678",
      sourcePage: "rapport_toegang",
      context: { productType: "rapport_toegang" },
      akkoord: true,
    });
    assert.equal(r.status, 200, "de poort hoort te slagen");
    const w = waarde(r, "wwwpoort");
    assert.ok(w, "de poort hoort een cookie te zetten");
    return w;
  }

  async function sessiecookie() {
    const r = await post("/api/internal/login", {
      email: INLOG.WWW_INTERNAL_EMAIL,
      password: INLOG.WWW_INTERNAL_PASSWORD,
    });
    assert.equal(r.status, 200, "de login hoort te slagen");
    const w = waarde(r, "wwwintern");
    assert.ok(w, "de login hoort een cookie te zetten");
    return w;
  }

  return { post, get, poortcookie, sessiecookie };
}

test("een poortcookie met het adres van een adviseur logt niet in als die adviseur", async (t) => {
  const tn = await tenant(t);
  const poort = await tn.poortcookie(INLOG.WWW_INTERNAL_EMAIL);

  const r = await tn.get("/api/internal/quota", { cookie: `wwwintern=${poort}` });
  assert.equal(r.status, 401, "een hernoemde poortcookie mag geen sessie zijn");

  const render = await tn.post("/api/internal/full/render", {}, { cookie: `wwwintern=${poort}` });
  assert.equal(render.status, 401, "ook de interne rapportroute hoort dicht te blijven");
});

test("een echte login werkt nog", async (t) => {
  const tn = await tenant(t);
  const sessie = await tn.sessiecookie();
  const r = await tn.get("/api/internal/quota", { cookie: `wwwintern=${sessie}` });
  assert.equal(r.status, 200);
});

test("een sessiecookie telt niet als doorlopen poort", async (t) => {
  const tn = await tenant(t);
  const sessie = await tn.sessiecookie();
  const r = await tn.post("/api/full/aanvraag", {}, { cookie: `wwwpoort=${sessie}` });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).code, "poort_vereist");
});

test("de poortcookie werkt nog voor de aanvraag van het volledige rapport", async (t) => {
  const tn = await tenant(t);
  const poort = await tn.poortcookie("bezoeker@example.nl");
  // Zonder adres een 400 op de velden: de poort is gepasseerd, de invoer niet.
  const r = await tn.post("/api/full/aanvraag", {}, { cookie: `wwwpoort=${poort}` });
  assert.equal(r.status, 400);
});
