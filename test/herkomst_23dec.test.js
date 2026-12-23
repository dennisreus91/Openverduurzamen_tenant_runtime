// test/herkomst_23dec.test.js
//
// De leadmail zegt onder "Herkomst" waar de lead vandaan komt: zuil, website, adviseur of
// Huislijn (Dennis, 23 december 2026). Deze runtime levert zuil en website.
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { HERKOMST, herkomstVan } from "../lib/herkomst.js";
import { bouwLeadMail } from "../lib/mail_client.js";
import { START } from "../lib/gegevensblok.js";

const CONFIG = { id: "t", brand: { name: "T" }, contact: { email: "p@voorbeeld.nl" } };
const basis = { firstName: "A", lastName: "B", email: "a@b.nl", phone: "0612345678", config: CONFIG, to: "p@voorbeeld.nl" };

test("vier namen, op een plek", () => {
  assert.deepEqual(HERKOMST, { kiosk: "Zuil", website: "Website", adviseur: "Adviseur", huislijn: "Huislijn" });
  assert.equal(herkomstVan({ kanaal: "kiosk" }), "Zuil");
  assert.equal(herkomstVan({ kanaal: "website" }), "Website");
  assert.equal(herkomstVan({}), "Website");
});

test("een tenant kan de naam overschrijven, voor alles of per kanaal", () => {
  assert.equal(herkomstVan({ kanaal: "website", config: { leadMail: { herkomst: "DER" } } }), "DER");
  const per = { leadMail: { herkomst: { website: "Website DER" } } };
  assert.equal(herkomstVan({ kanaal: "website", config: per }), "Website DER");
  assert.equal(herkomstVan({ kanaal: "kiosk", config: per }), "Zuil");
});

test("de leadmail heeft het kopje, in html en in de tekst boven het gegevensblok", () => {
  const m = bouwLeadMail({ ...basis, kanaal: "kiosk" });
  assert.match(m.html, /Herkomst<\/div>\s*<div[^>]*>Zuil<\/div>/);
  const i = m.text.indexOf("HERKOMST\nZuil");
  assert.ok(i > 0 && i < m.text.indexOf(START), "boven het blok, zodat de veldenlijst gelijk blijft");
  assert.doesNotMatch(m.html, /Kanaal/);
});
