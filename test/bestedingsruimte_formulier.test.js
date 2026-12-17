// test/bestedingsruimte_formulier.test.js
//
// /api/tenant zegt het formulier of het de vraag naar financiering via de
// hypotheek (EBB/EBV) mag stellen (kaart qAw3jcp4). Dezelfde beslissing als
// report.bestedingsruimte richting de report-api: per ingelogde gebruiker,
// want de pagina kan de HttpOnly-sessiecookie niet lezen.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.ORDERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-ebb-"));
const { createTenantApp } = await import("../index.js");

const INLOG = {
  WWW_INTERNAL_EMAIL: "adviseur@example.nl",
  WWW_INTERNAL_PASSWORD: "een-wachtwoord-voor-de-test",
  WWW_INTERNAL_SESSION_SECRET: "s".repeat(48),
};

async function tenant(t, env = {}) {
  const oud = { ...process.env };
  Object.assign(process.env, INLOG, env);
  for (const k of ["BESTEDINGSRUIMTE_ALLE", "BESTEDINGSRUIMTE_GEBRUIKERS", "BESTEDINGSRUIMTE_UIT"]) {
    if (!(k in env)) delete process.env[k];
  }
  const server = http.createServer(createTenantApp({ id: "testtenant", brand: { name: "Test" } }));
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
  const vlag = async (cookie) =>
    (await (await fetch(`${basis}/api/tenant`, { headers: { accept: "application/json", ...(cookie ? { cookie } : {}) } })).json())
      .bestedingsruimte;
  return { login, vlag };
}

test("zonder schakelaar staat de vraag uit", async (t) => {
  const s = await tenant(t);
  assert.equal(await s.vlag(), false);
  assert.equal(await s.vlag(await s.login()), false);
});

test("BESTEDINGSRUIMTE_ALLE zet de vraag aan, BESTEDINGSRUIMTE_UIT wint", async (t) => {
  const aan = await tenant(t, { BESTEDINGSRUIMTE_ALLE: "1" });
  assert.equal(await aan.vlag(await aan.login()), true);
  const uit = await tenant(t, { BESTEDINGSRUIMTE_ALLE: "1", BESTEDINGSRUIMTE_UIT: INLOG.WWW_INTERNAL_EMAIL });
  assert.equal(await uit.vlag(await uit.login()), false);
});

test("per gebruiker: alleen wie ingelogd is en op de lijst staat", async (t) => {
  const s = await tenant(t, { BESTEDINGSRUIMTE_GEBRUIKERS: INLOG.WWW_INTERNAL_EMAIL });
  assert.equal(await s.vlag(), false, "zonder login weet de runtime niet wie het is");
  assert.equal(await s.vlag(await s.login()), true);
});
