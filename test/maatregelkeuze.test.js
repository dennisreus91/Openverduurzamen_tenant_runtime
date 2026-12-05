// test/maatregelkeuze.test.js
//
// De vraag naar een specifieke maatregel (WoonWijzerWinkel, 22 november 2026).
// Gedeeld bij de runtime, net als energierekening.js. Aan per tenant met
// report.maatregelKeuze; de rekenregel zit in de report-api
// (lib/voorkeursmaatregel.js).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createTenantApp } from "../index.js";

const WORTEL = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BRON = fs.readFileSync(path.join(WORTEL, "assets", "maatregelkeuze.js"), "utf-8");

function laad() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(BRON, ctx);
  return ctx.window.OVMaatregelkeuze;
}

// De keuzes van VOORKEURSMAATREGELEN in de report-api. Deze lijst is de
// afspraak: een waarde die de report-api niet kent valt daar stil weg.
const KEUZES = ["warmtepomp", "zonnepanelen", "dakisolatie", "gevelisolatie", "vloerisolatie", "hr_glas"];

test("de keuzes zijn die van de report-api, in de volgorde van het formulier", () => {
  assert.deepEqual(Array.from(laad().KEUZES, (k) => k.waarde), KEUZES);
  assert.deepEqual(Array.from(laad().VELDEN), ["maatregel_behoefte", "voorkeursmaatregel"]);
});

test("eerst ja/nee; de maatregelen staan pas in beeld na ja", () => {
  const html = laad().blokHtml({ waarden: {} });
  assert.match(html, /Hebt u behoefte aan specifieke maatregelen\?/);
  assert.match(html, /data-field="maatregel_behoefte" value="ja"/);
  assert.match(html, /data-field="maatregel_behoefte" value="nee"/);
  assert.match(html, /data-maatregelkeuze-opties style="margin-top:8px;display:none"/);
  for (const k of KEUZES) assert.match(html, new RegExp(`data-maatregelkeuze-vink value="${k}"`));
});

test("meerkeuze (24 november 2026): vinkjes zonder data-field, een onzichtbaar veld met data-field", () => {
  const html = laad().blokHtml({ waarden: {} });
  const vinkjes = html.match(/<input type="checkbox" data-maatregelkeuze-vink/g) || [];
  assert.equal(vinkjes.length, KEUZES.length);
  // De apps lezen een data-field als een enkele waarde: alleen het onzichtbare
  // veld draagt hem, met de kommalijst of "geen".
  const velden = html.match(/data-field="voorkeursmaatregel"/g) || [];
  assert.equal(velden.length, 1);
  assert.match(html, /vink uit wat u niet wilt/);
});

test("meer gekozen maatregelen komen terug als vinkjes en als kommalijst in het veld", () => {
  const html = laad().blokHtml({ waarden: { voorkeursmaatregel: "dakisolatie,warmtepomp,onzin" } });
  assert.match(html, /value="ja" checked/);
  assert.match(html, /value="warmtepomp" checked/);
  assert.match(html, /value="dakisolatie" checked/);
  assert.doesNotMatch(html, /value="zonnepanelen" checked/);
  assert.match(html, /data-field="voorkeursmaatregel" value="warmtepomp,dakisolatie" data-maatregelkeuze-veld checked/);
});

test("lijst en naam kennen een of meer keuzes", () => {
  const m = laad();
  assert.deepEqual(Array.from(m.lijst(["hr_glas", "warmtepomp", "x"])), ["warmtepomp", "hr_glas"]);
  assert.deepEqual(Array.from(m.lijst("geen")), []);
  assert.equal(m.naam("warmtepomp"), "Warmtepomp");
  assert.equal(m.naam("warmtepomp,zonnepanelen,dakisolatie"), "Warmtepomp, Zonnepanelen en Dakisolatie");
  assert.equal(m.naam("geen"), "");
});

test("een gekozen maatregel komt terug, met ja aangevinkt en de opties open", () => {
  const html = laad().blokHtml({ waarden: { voorkeursmaatregel: "warmtepomp" } });
  assert.match(html, /value="ja" checked/);
  assert.match(html, /value="warmtepomp" checked/);
  assert.match(html, /data-maatregelkeuze-opties style="margin-top:8px"/);
});

test("nee komt terug als nee, met de opties dicht", () => {
  const html = laad().blokHtml({ waarden: { maatregel_behoefte: "nee", voorkeursmaatregel: "geen" } });
  assert.match(html, /value="nee" checked/);
  assert.match(html, /display:none/);
});

test("zonder argumenten valt het blok niet om", () => {
  assert.ok(laad().blokHtml().includes("data-maatregelkeuze"));
});

async function tenant(t, report = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-maatregelkeuze-"));
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  const server = http.createServer(createTenantApp({ id: "testtenant", brand: { name: "Test" }, publicDir: dir, report }));
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("de runtime serveert het blok", async (t) => {
  const basis = await tenant(t);
  const res = await fetch(`${basis}/assets/maatregelkeuze.js`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /OVMaatregelkeuze/);
});

test("/api/tenant zegt of de vraag aan staat", async (t) => {
  const uit = await (await fetch(`${await tenant(t)}/api/tenant`)).json();
  assert.equal(uit.maatregelKeuze, false);
  const aan = await (await fetch(`${await tenant(t, { maatregelKeuze: true })}/api/tenant`)).json();
  assert.equal(aan.maatregelKeuze, true);
});

// Een kleine nep-DOM: genoeg om de gedelegeerde change-afhandeling te draaien.
function laadMetDom() {
  const vinkjes = KEUZES.map((w) => ({ value: w, checked: false, hasAttribute: (a) => a === "data-maatregelkeuze-vink" }));
  const meldingen = [];
  const veld = { value: "geen", checked: false, dispatchEvent: (ev) => meldingen.push({ type: ev.type, value: veld.value }) };
  const opties = { style: { display: "none" } };
  const sectie = {
    isConnected: true,
    querySelector: (s) => (s === "[data-maatregelkeuze-veld]" ? veld : s === "[data-maatregelkeuze-opties]" ? opties : null),
    querySelectorAll: (s) => (s === "[data-maatregelkeuze-vink]" ? vinkjes : []),
  };
  let handler = null;
  const document = {
    addEventListener: (type, fn) => { if (type === "change") handler = fn; },
    querySelector: () => sectie,
  };
  const ctx = { window: {}, document, Event: class { constructor(type) { this.type = type; } } };
  vm.createContext(ctx);
  vm.runInContext(BRON, ctx);
  const radio = (value) => ({ name: "maatregel_behoefte", value, hasAttribute: () => false, closest: () => sectie });
  const kies = (value) => handler({ target: radio(value) });
  const vink = (w, aan) => {
    const v = vinkjes.find((x) => x.value === w);
    v.checked = aan;
    handler({ target: Object.assign(v, { closest: () => sectie }) });
  };
  return { vinkjes, veld, opties, meldingen, kies, vink };
}

test("ja vinkt standaard alle maatregelen aan (5 december 2026); uitvinken haalt er een af", () => {
  const d = laadMetDom();
  d.kies("ja");
  assert.equal(d.opties.style.display, "");
  assert.ok(d.vinkjes.every((v) => v.checked));
  assert.equal(d.veld.value, KEUZES.join(","));
  assert.equal(d.veld.checked, true);
  assert.equal(d.meldingen.at(-1).value, KEUZES.join(","));

  d.vink("zonnepanelen", false);
  assert.equal(d.veld.value, KEUZES.filter((k) => k !== "zonnepanelen").join(","));
});

test("nee zet alles uit; weer ja vinkt opnieuw alles aan", () => {
  const d = laadMetDom();
  d.kies("ja");
  d.kies("nee");
  assert.equal(d.opties.style.display, "none");
  assert.ok(d.vinkjes.every((v) => !v.checked));
  assert.equal(d.veld.value, "geen");
  d.kies("ja");
  assert.ok(d.vinkjes.every((v) => v.checked));
  assert.equal(d.veld.value, KEUZES.join(","));
});

test("een eerdere eigen keuze blijft staan als ja opnieuw gekozen wordt", () => {
  const d = laadMetDom();
  for (const v of d.vinkjes) v.checked = v.value === "warmtepomp";
  d.kies("ja");
  assert.deepEqual(d.vinkjes.filter((v) => v.checked).map((v) => v.value), ["warmtepomp"]);
  assert.equal(d.veld.value, "warmtepomp");
});
