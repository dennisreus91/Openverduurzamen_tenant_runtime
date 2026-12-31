// test/epa_variant_31dec.test.js
//
// Het .epa-vak per variant (Dennis, 31 december 2026): de tool voor openverduurzamen.nl, een
// variant van de WoonWijzerWinkel-tool, toont alle drie de routes (adres, label-pdf en .epa).
// De gewone WoonWijzerWinkel-tool houdt zijn eigen keuze. "127.0.0.1" is hier de variant,
// "localhost" het gewone adres.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTenantApp } from "../index.js";

function opzetPublic() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "epa-variant-"));
  fs.mkdirSync(path.join(dir, "templates"));
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(path.join(dir, "templates", "mid_start.html"), '<section data-epa-upload="{{EPA_UPLOAD}}"></section>');
  return dir;
}

async function haalStart(t, config, host) {
  const oud = { ...process.env };
  process.env.VARIANT_HOSTS = "openverduurzamen=127.0.0.1";
  delete process.env.EPA_UPLOAD;
  const app = createTenantApp(config);
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  t.after(() => { server.close(); process.env = oud; });
  const res = await fetch(`http://${host}:${server.address().port}/`);
  return res.text();
}

const CONFIG = (publicDir) => ({
  id: "testtenant",
  publicDir,
  brand: { name: "Test" },
  report: { profiel: "standaard" },
  varianten: { openverduurzamen: { hosts: [], report: { epaUpload: true } } },
});

test("op het adres van de variant staat het .epa-vak aan", async (t) => {
  const html = await haalStart(t, CONFIG(opzetPublic()), "127.0.0.1");
  assert.match(html, /data-epa-upload="1"/);
});

test("op het gewone adres blijft het .epa-vak uit", async (t) => {
  const html = await haalStart(t, CONFIG(opzetPublic()), "localhost");
  assert.match(html, /data-epa-upload=""/);
});
