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

// ?bron= per knop (Dennis, 31 december 2026).
import { schoonBron, herkomstMetBron } from "../lib/herkomst.js";
import { bouwLeadMail } from "../lib/mail_client.js";

test("de bron wordt opgeschoond: alleen tekst, hooguit 80 tekens", () => {
  assert.equal(schoonBron("makelaars-hero"), "makelaars-hero");
  assert.equal(schoonBron("pagina=makelaars&knop=hero"), "pagina=makelaars, knop=hero");
  assert.equal(schoonBron('<script>alert("x")</script>'), "scriptalertxscript");
  assert.equal(schoonBron("a".repeat(200)).length, 80);
  assert.equal(schoonBron(undefined), "");
});

test("de herkomst krijgt de knop erachter, zonder bron blijft hij gelijk", () => {
  assert.equal(herkomstMetBron("Website OpenVerduurzamen", "makelaars-hero"), "Website OpenVerduurzamen · makelaars-hero");
  assert.equal(herkomstMetBron("Website", ""), "Website");
});

test("de leadmail toont de knop onder Herkomst", () => {
  const m = bouwLeadMail({ firstName: "A", lastName: "B", email: "a@b.nl", config: CONFIG, to: "p@voorbeeld.nl", bron: "home-hero" });
  assert.match(m.html, /Website · home-hero/);
});

test("de tool stuurt de bron mee met elke lead", () => {
  const cm = readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");
  assert.match(cm, /bron: ovBron\(\),/);
  const rb = readFileSync(new URL("../assets/rapportbetaling.js", import.meta.url), "utf8");
  assert.match(rb, /bron: \(function/);
  const idx = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(idx, /bron: body\.bron,/);
});
