// Straatbeeld (Wouter, WoonWijzerWinkel, 18-12-2026): na het adres een Street View-foto als
// bevestiging. De runtime geeft alleen de bytes van de report-api door, met de rapportsleutel;
// de Google-sleutel komt nooit in de tenant of de browser. Alleen met features.straatbeeld.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-straatbeeld-"));
process.env.ORDERS_DATA_DIR = DATA_DIR;
const { createTenantApp } = await import("../index.js");

async function luister(handler) {
  const s = http.createServer(handler);
  s.keepAliveTimeout = 1;
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return s;
}
async function sluit(s) {
  s.closeAllConnections?.();
  await new Promise((r) => s.close(r));
}

async function opzet(t, { features = { straatbeeld: true }, apiStatus = 200 } = {}) {
  const gezien = [];
  const api = await luister((req, res) => {
    gezien.push({ url: req.url, sleutel: req.headers["x-api-key"] });
    if (apiStatus !== 200) {
      res.writeHead(apiStatus, { "Content-Type": "application/json", Connection: "close" });
      return res.end("{}");
    }
    res.writeHead(200, { "Content-Type": "image/jpeg", Connection: "close" });
    res.end(Buffer.from([255, 216, 255, 1]));
  });
  const oud = { url: process.env.FULL_APP_RENDER_URL, key: process.env.FULL_APP_RENDER_API_KEY };
  process.env.FULL_APP_RENDER_URL = `http://127.0.0.1:${api.address().port}/api/full/render`;
  process.env.FULL_APP_RENDER_API_KEY = "rapportsleutel";
  const app = await luister(createTenantApp({ id: "testtenant", brand: { name: "Test" }, features }));
  t.after(async () => {
    process.env.FULL_APP_RENDER_URL = oud.url ?? "";
    process.env.FULL_APP_RENDER_API_KEY = oud.key ?? "";
    await sluit(app);
    await sluit(api);
  });
  return { basis: `http://127.0.0.1:${app.address().port}`, gezien };
}

test("aan: de foto komt door, met de rapportsleutel naar de report-api", async (t) => {
  const { basis, gezien } = await opzet(t);
  const res = await fetch(`${basis}/api/straatbeeld?postcode=3135%20ha&huisnummer=5&toevoeging=a`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.equal((await res.arrayBuffer()).byteLength, 4);
  assert.equal(gezien.length, 1);
  assert.match(gezien[0].url, /^\/api\/straatbeeld\?postcode=3135HA&huisnummer=5&toevoeging=a$/);
  assert.equal(gezien[0].sleutel, "rapportsleutel");
  const tenant = await (await fetch(`${basis}/api/tenant`)).json();
  assert.equal(tenant.straatbeeld, true);
});

test("uit (standaard): 404 en geen aanroep", async (t) => {
  const { basis, gezien } = await opzet(t, { features: {} });
  const res = await fetch(`${basis}/api/straatbeeld?postcode=3135HA&huisnummer=5`);
  assert.equal(res.status, 404);
  assert.equal(gezien.length, 0);
  const tenant = await (await fetch(`${basis}/api/tenant`)).json();
  assert.equal(tenant.straatbeeld, false);
});

test("onzin-adres: 400 zonder aanroep", async (t) => {
  const { basis, gezien } = await opzet(t);
  assert.equal((await fetch(`${basis}/api/straatbeeld?postcode=xx&huisnummer=5`)).status, 400);
  assert.equal(gezien.length, 0);
});

test("geen opname bij Google: 404, geen fout", async (t) => {
  const { basis } = await opzet(t, { apiStatus: 404 });
  assert.equal((await fetch(`${basis}/api/straatbeeld?postcode=3135HA&huisnummer=5`)).status, 404);
});
