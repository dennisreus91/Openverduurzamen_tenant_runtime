// test/contact_toestemming_23dec.test.js
//
// Toestemming voor contact bij de formulieren (Dennis, 23 december 2026):
// - standaard (WoonWijzerWinkel) een zin boven de knop: versturen is toestemming;
// - DER: een verplicht vinkje, want de tussenpersoon vult het formulier namens de klant in;
// - Softbee: een vrij vinkje, behalve bij "Offertes aanvragen" (zonder contact geen offerte);
// - de teksten noemen "of een van haar partners": bij offertes belt soms direct een partner.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTenantApp } from "../index.js";
import { contactToestemming, toestemmingStand } from "../lib/rapport_wensen.js";

const WORTEL = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODAL = fs.readFileSync(path.join(WORTEL, "assets", "contact_modal.js"), "utf-8");
const INDEX = fs.readFileSync(path.join(WORTEL, "index.js"), "utf-8");
const WWW = { brand: { name: "WoonWijzerWinkel" }, contactToestemming: { naam: "de WoonWijzerWinkel" } };

test("standaard: een verklaring met de naam en 'of een van haar partners'", () => {
  const ct = contactToestemming(WWW);
  assert.equal(ct.stand, "verklaring");
  assert.equal(ct.tekst, "Met het versturen van dit formulier geeft u de WoonWijzerWinkel of een van haar partners toestemming om contact met u op te nemen over uw advies.");
  assert.equal(ct.verklaring, ct.tekst);
  // Zonder eigen naam het merk.
  assert.match(contactToestemming({ brand: { name: "Merk" } }).tekst, /geeft u Merk of een van haar partners/);
});

test("DER: verplicht vinkje voor de tussenpersoon, met de opvolgpartij", () => {
  const ct = contactToestemming({ brand: { name: "DER" }, opvolging: { partner: "de WoonWijzerWinkel" }, contactToestemming: { stand: "vinkje" } });
  assert.equal(ct.stand, "vinkje");
  assert.equal(ct.tekst, "Ik verklaar dat de klant ermee akkoord is dat de WoonWijzerWinkel of een van haar partners contact met de klant opneemt over het advies.");
  // Een andere partij per inlog (OPVOLGPARTNERS) komt via opvolging.partner in de tekst.
  assert.match(contactToestemming({ opvolging: { partner: "De EnergieRaadgever" }, contactToestemming: { stand: "vinkje" } }).tekst, /dat De EnergieRaadgever of een van haar partners/);
  for (const bron of ["scenario_keuze", "offerte_aanvraag", "volledig_rapport", "contact"]) {
    assert.equal(toestemmingStand(ct, bron, bron !== "volledig_rapport"), "vinkje", bron);
  }
  assert.equal(toestemmingStand(ct, "rapport_toegang", false), null, "de poort vraagt geen toestemming");
});

test("Softbee: vrij vinkje, maar bij offertes is versturen het akkoord", () => {
  const ct = contactToestemming({ opvolging: { partner: "de WoonWijzerWinkel" }, contactToestemming: { stand: "optioneel" } });
  assert.equal(ct.tekst, "Ja, de WoonWijzerWinkel of een van haar partners mag contact met mij opnemen over mijn advies.");
  assert.equal(toestemmingStand(ct, "scenario_keuze", true), "optioneel");
  assert.equal(toestemmingStand(ct, "offerte_aanvraag", true), "verklaring");
  assert.equal(toestemmingStand(ct, "volledig_rapport", false), null, "de bestelling blijft zoals hij was");
});

test("WWW: verklaring bij alle formulieren met vragen, oud gedrag zonder", () => {
  const ct = contactToestemming(WWW);
  for (const bron of ["snel_rapport_download", "volledig_rapport", "scenario_keuze", "offerte_aanvraag"]) {
    assert.equal(toestemmingStand(ct, bron, true), "verklaring", bron);
  }
  assert.equal(toestemmingStand(ct, "contact", false), null);
});

test("de leadroute telt de verklaring als toestemming en het vinkje alleen aangevinkt", () => {
  assert.match(INDEX, /const ctGegeven = ctStand === "verklaring" \|\| \(Boolean\(ctStand\) && body\.akkoord === true\);/);
  assert.match(INDEX, /const akkoord = ctGegeven \|\| \(wensen \? toestemmingUitWensen\(wensen\) : body\.akkoord === true\);/);
  assert.match(INDEX, /toestemmingTekst: ctGegeven\s*\? \[ctTekst/);
});

test("het venster: zin boven de knop, vinkje verplicht bij DER, akkoord bij versturen", () => {
  assert.match(MODAL, /verklaring\.setAttribute\("data-contact-verklaring", ""\)/);
  assert.match(MODAL, /verklaring\.style\.display = stand === "verklaring"/);
  assert.match(MODAL, /akkoordRij\.style\.display = poort \|\| stand === "verklaring" \|\| \(!stand && vragen\) \? "none" : ""/);
  assert.match(MODAL, /if \(ctStand === "verklaring"\) data\.akkoord = true;/);
  assert.match(MODAL, /if \(ctStand === "vinkje" && akkoordVak && !vinkjeAan\) missing\.push/);
  assert.match(MODAL, /\[data-contact-akkoord-rij\], \[data-contact-verklaring\], \[data-rapport-vragen\]/);
  assert.match(MODAL, /zij of een van hun partners neemt contact met u op over de offertes/);
});

async function tenant(t, config) {
  const server = http.createServer(createTenantApp({ id: "t", contact: { email: "info@t.nl" }, ...config }));
  server.keepAliveTimeout = 1;
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); });
  return `http://127.0.0.1:${server.address().port}`;
}

test("/api/tenant geeft de stand en de tekst door", async (t) => {
  const basis = await tenant(t, { brand: { name: "DER" }, opvolging: { partner: "de WoonWijzerWinkel" }, contactToestemming: { stand: "vinkje" } });
  const d = await (await fetch(basis + "/api/tenant")).json();
  assert.equal(d.contactToestemming.stand, "vinkje");
  assert.match(d.contactToestemming.tekst, /namens|akkoord is dat de WoonWijzerWinkel/);
});
