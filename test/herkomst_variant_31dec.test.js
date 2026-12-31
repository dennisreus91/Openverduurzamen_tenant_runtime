// test/herkomst_variant_31dec.test.js
//
// Een variant (lib/varianten.js) kan een eigen herkomst in de leadmail zetten. Zo zie je aan de lead
// van welke site hij kwam: de betaalde consumententool op openverduurzamen.nl of mijnenergieprestatie.nl
// tegenover de gewone WoonWijzerWinkel-tool (Dennis, 31 december 2026).
//
// Run: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { herkomstVan } from "../lib/herkomst.js";
import { configVoorVerzoek } from "../lib/varianten.js";

const CONFIG = {
  id: "t",
  brand: { name: "T" },
  leadMail: { herkomst: "Website" },
  varianten: { betaald: { hosts: ["advies.voorbeeld.nl"], leadMail: { herkomst: "Betaalde tool" } } },
};
const verzoek = (host) => ({ headers: { host }, hostname: host, get: (k) => (k.toLowerCase() === "host" ? host : undefined) });

test("op het adres van de variant geeft de leadmail de herkomst van de variant", () => {
  const cfg = configVoorVerzoek(CONFIG, verzoek("advies.voorbeeld.nl"), {});
  assert.equal(herkomstVan({ kanaal: "website", config: cfg }), "Betaalde tool");
});

test("op het gewone adres blijft alles zoals het was", () => {
  const cfg = configVoorVerzoek(CONFIG, verzoek("gewoon.voorbeeld.nl"), {});
  assert.equal(cfg, CONFIG, "hetzelfde object, geen kopie");
  assert.equal(herkomstVan({ kanaal: "website", config: cfg }), "Website");
});

test("de leadroute geeft de config van de variant aan sendLeadEmail", () => {
  const bron = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const i = bron.indexOf("if (magMailen) await sendLeadEmail({");
  assert.ok(i > 0, "aanroep gevonden");
  const blok = bron.slice(i, bron.indexOf("});", i));
  assert.match(blok, /config: configVoorVerzoek\(config, req\)/);
});
