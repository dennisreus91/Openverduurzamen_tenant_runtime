// test/labelaar_rapport_29dec.test.js
//
// "Rapport mailen" door een energielabelaar (Dennis, 29 december 2026; Softbee). De labelaar
// geeft zijn bedrijfsnaam, zijn eigen e-mailadres en dat van de klant; het rapport gaat naar de
// klant met de labelaar in de cc, en alleen met het vinkje ook naar de opvolgpartij.
//
// Het versturen zelf is een SDK-aanroep en blijft hier ongetest (zoals bij de leadmail). Wat
// wel vastligt: wie er in de mails staat, wat er zonder vinkje NIET gebeurt, en de controles.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.ORDERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-labelaar-"));
const L = await import("../lib/labelaar_rapport.js");
const { createTenantApp } = await import("../index.js");

const WWW = { naam: "de WoonWijzerWinkel", email: ["a@woonwijzerwinkel.nl", "b@voorbeeld.nl"] };
const CONFIG = { id: "softbee", brand: { name: "Softbee" }, features: { labelaarRapport: { delenMet: WWW } } };

test("uit zonder features.labelaarRapport; /api/tenant geeft dan false", () => {
  assert.equal(L.labelaarRapportInstelling({ features: {} }), null);
  assert.equal(L.labelaarRapportPubliek({ features: {} }), false);
});

test("/api/tenant noemt de partij, nooit de adressen", () => {
  assert.deepEqual(L.labelaarRapportPubliek(CONFIG), { delenMet: "de WoonWijzerWinkel" });
});

test("LABELAAR_DELEN_EMAIL gaat over de adressen uit de config heen", () => {
  const i = L.labelaarRapportInstelling(CONFIG, { LABELAAR_DELEN_EMAIL: "x@voorbeeld.nl; fout" });
  assert.deepEqual(i.delenMet.email, ["x@voorbeeld.nl"]);
  assert.deepEqual(L.labelaarRapportInstelling(CONFIG, {}).delenMet.email, WWW.email);
});

test("de aanvraag: drie verplichte velden, het vinkje alleen bij true", () => {
  const goed = L.leesLabelaarAanvraag({ bedrijfsnaam: "  Label  BV ", labelaarEmail: "l@label.nl", klantEmail: "k@klant.nl", delenMetPartij: "true" });
  assert.deepEqual(goed.fouten, []);
  assert.equal(goed.waarden.bedrijfsnaam, "Label BV");
  assert.equal(goed.waarden.delen, false, "alleen een echte true telt als toestemming");
  assert.equal(L.leesLabelaarAanvraag({ labelaarEmail: "l@label.nl", klantEmail: "k@klant.nl" }).fouten.length, 1);
  assert.equal(L.leesLabelaarAanvraag({ bedrijfsnaam: "X", labelaarEmail: "geen", klantEmail: "k@klant.nl" }).fouten.length, 1);
  assert.equal(L.leesLabelaarAanvraag({ bedrijfsnaam: "X", labelaarEmail: "l@label.nl", klantEmail: "a@b.nl,c@d.nl" }).fouten.length, 1, "geen lijst als klantadres");
  assert.match(L.leesLabelaarAanvraag({ bedrijfsnaam: "X", labelaarEmail: "L@label.nl", klantEmail: "l@label.nl" }).fouten[0], /hetzelfde/);
});

test("de klantmail: naar de klant, labelaar in cc en als Reply-To, met de pdf", () => {
  const m = L.bouwLabelaarKlantMail({ config: CONFIG, bedrijfsnaam: "Label <BV>", labelaarEmail: "l@label.nl", klantEmail: "k@klant.nl", adres: "Straat 1, 1234 AB Plaats", pdfBuffer: Buffer.from("pdf"), filename: "r.pdf" });
  assert.deepEqual(m.to, ["k@klant.nl"]);
  assert.deepEqual(m.cc, ["l@label.nl"]);
  assert.equal(m.replyTo, "l@label.nl");
  assert.equal(m.attachments[0].filename, "r.pdf");
  assert.match(m.html, /Label &lt;BV&gt;/);
  assert.doesNotMatch(m.html, /<BV>/);
});

test("de deelmail: naar de opvolgpartij, Reply-To de klant, met de toestemmingstekst", () => {
  const instelling = L.labelaarRapportInstelling(CONFIG, {});
  const m = L.bouwLabelaarDeelMail({ config: CONFIG, instelling, bedrijfsnaam: "Label BV", labelaarEmail: "l@label.nl", klantEmail: "k@klant.nl", adres: "", pdfBuffer: Buffer.from("pdf"), filename: "r.pdf" });
  assert.deepEqual(m.to, WWW.email);
  assert.equal(m.replyTo, "k@klant.nl");
  assert.match(m.text, /E-mail klant: k@klant.nl/);
  assert.match(m.text, /toestemming van de klant/);
});

test("venster en server gebruiken dezelfde toestemmingstekst", () => {
  const js = fs.readFileSync(new URL("../assets/labelaar_rapport.js", import.meta.url), "utf8");
  const zin = L.delenVerklaring("X").replace(" X, ", '" + naam + ", ');
  assert.ok(js.includes(zin.slice(0, 60)), "begin van de zin staat in het venster");
  assert.ok(js.includes("zodat zij contact kunnen opnemen over de vervolgstappen (optioneel)."));
});

// ── De route ────────────────────────────────────────────────────────────────

async function server(t, config) {
  const oud = { ...process.env };
  delete process.env.RESEND_API_KEY;
  const s = http.createServer(createTenantApp(config));
  s.keepAliveTimeout = 1;
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  t.after(async () => {
    s.closeAllConnections?.();
    await new Promise((r) => s.close(r));
    for (const k of Object.keys(process.env)) if (!(k in oud)) delete process.env[k];
    Object.assign(process.env, oud);
  });
  const basis = `http://127.0.0.1:${s.address().port}`;
  return {
    post: (body) => fetch(`${basis}/api/labelaar/rapport`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    tenant: () => fetch(`${basis}/api/tenant`).then((r) => r.json()),
  };
}

test("route: 404 bij een tenant zonder de schakelaar", async (t) => {
  const s = await server(t, { id: "x", brand: { name: "X" } });
  const r = await s.post({});
  assert.equal(r.status, 404);
  assert.equal((await s.tenant()).labelaarRapport, false);
});

test("route: 400 met de veldfouten, en 400 zonder rapport", async (t) => {
  const s = await server(t, CONFIG);
  assert.deepEqual((await s.tenant()).labelaarRapport, { delenMet: "de WoonWijzerWinkel" });
  const r1 = await s.post({ bedrijfsnaam: "", labelaarEmail: "l@label.nl", klantEmail: "k@klant.nl" });
  assert.equal(r1.status, 400);
  assert.match((await r1.json()).error, /bedrijfsnaam/);
  const r2 = await s.post({ bedrijfsnaam: "Label BV", labelaarEmail: "l@label.nl", klantEmail: "k@klant.nl", context: {} });
  assert.equal(r2.status, 400);
  assert.match((await r2.json()).error, /geen rapport/);
});

test("route: de honeypot krijgt ok zonder dat er iets gebeurt", async (t) => {
  const s = await server(t, CONFIG);
  const r = await s.post({ website: "spam" });
  assert.equal(r.status, 200);
});

test("vervolgblok: knop en contactgegevens van de WoonWijzerWinkel, drie kolommen, geen bestelvoet", () => {
  const cfg = { ...CONFIG, features: { labelaarRapport: { delenMet: WWW, vervolg: { partij: "de WoonWijzerWinkel", telefoon: "(010) 747 01 47", email: "info@woonwijzerwinkel.nl", url: "https://www.woonwijzerwinkel.nl/contact", adres: "Straat 8, 1234 AB Plaats" } } } };
  const inst = L.labelaarRapportInstelling(cfg, {});
  const blok = L.vervolgBlokHtml(inst.vervolg);
  assert.match(blok, /Uw volgende stap: de WoonWijzerWinkel/);
  // De knop opent het e-mailprogramma met het adres van de WoonWijzerWinkel (Dennis, 29-12 15:14).
  assert.match(blok, /href="mailto:info@woonwijzerwinkel\.nl\?subject=[^"]+"[^>]*>Neem contact op met de WoonWijzerWinkel<\/a>/);
  assert.match(blok, /href="tel:0107470147"/);
  // Alleen knop, telefoon en e-mail: geen website en geen adres.
  assert.doesNotMatch(blok, /woonwijzerwinkel\.nl\/contact/);
  assert.doesNotMatch(blok, /Straat 8/);
  // Zonder vinkje geen zin over delen; met vinkje wel, en dat de klant zelf contact kan opnemen.
  assert.doesNotMatch(blok, /met uw toestemming gedeeld/);
  const met = L.vervolgBlokHtml(inst.vervolg, { gedeeld: true });
  assert.match(met, /met uw toestemming gedeeld met de WoonWijzerWinkel\. De WoonWijzerWinkel kan daarom contact met u opnemen/);
  assert.match(met, /ook zelf direct contact opnemen/);
  const pdf = L.labelaarPdfHtml({ adres: "A", rapportHtml: '<div class="mid-report"><div class="mid-kaarten"></div></div>', vervolg: inst.vervolg });
  assert.match(pdf, /DM\+Sans/, "het lettertype van het scherm");
  assert.match(pdf, /font-family:Inter/, "Inter, zoals de tool (29-12)");
  assert.match(pdf, /\.mid-kaarten\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important\}/, "drie kolommen");
  assert.match(pdf, /\.mid-kaarten\{break-after:page/, "scenario's op pagina 1");
  assert.match(pdf, /#pdfRapport \.mid-footer,#pdfRapport \.mid-footer \+ div,/, "geen bestelvoet");
  assert.ok(pdf.indexOf("mid-kaarten") < pdf.lastIndexOf("Uw volgende stap"), "vervolgblok onder het rapport");
  const mail = L.bouwLabelaarKlantMail({ config: cfg, bedrijfsnaam: "L", labelaarEmail: "l@l.nl", klantEmail: "k@k.nl", adres: "", pdfBuffer: Buffer.from("x"), filename: "r.pdf", vervolg: inst.vervolg });
  assert.match(mail.html, /Aan de slag met de vervolgstappen\?/);
});

test("vervolgblok: geen http-link en niets zonder instelling", () => {
  assert.equal(L.vervolgBlokHtml(null), "");
  const inst = L.labelaarRapportInstelling({ features: { labelaarRapport: { vervolg: { partij: "X", url: "javascript:alert(1)" } } } }, {});
  assert.equal(inst.vervolg, null, "zonder geldig contact geen blok");
});

test("de slotzin noemt in de pdf de WoonWijzerWinkel als expert, niet de tenant", () => {
  const html = '<div class="mid-report"><div class="mid-afsluiting" style="x"><strong>Dit advies is een inschatting.</strong> Bespreek het daarom vrijblijvend met een expert van Softbee; samen bepaalt u ...</div></div>';
  const pdf = L.labelaarPdfHtml({ adres: "", rapportHtml: html, vervolg: { partij: "de WoonWijzerWinkel", telefoon: "1" } });
  assert.match(pdf, /met een expert van de WoonWijzerWinkel; samen bepaalt u/);
  assert.doesNotMatch(pdf, /expert van Softbee/);
});

// Dennis 29-12 15:37: de klantmail van een adres waar de klant op kan antwoorden.
test("met een afzender gaat de klantmail van dat adres en kan de klant erop reageren", () => {
  const config = { brand: { name: "OpenVerduurzamen" }, features: { labelaarRapport: { delenMet: { email: ["a@b.nl"] }, vervolg: { partij: "de WoonWijzerWinkel", telefoon: "010", email: "info@woonwijzerwinkel.nl" }, afzender: { email: "info@openverduurzamen.nl", naam: "OpenVerduurzamen" } } } };
  const inst = L.labelaarRapportInstelling(config, {});
  assert.deepEqual(inst.afzender, { email: "info@openverduurzamen.nl", van: "OpenVerduurzamen <info@openverduurzamen.nl>" });
  const m = L.bouwLabelaarKlantMail({ config, bedrijfsnaam: "Bureau", labelaarEmail: "l@x.nl", klantEmail: "k@x.nl", adres: "", pdfBuffer: Buffer.from("x"), filename: "a.pdf", vervolg: inst.vervolg, afzender: inst.afzender });
  assert.equal(m.from, "OpenVerduurzamen <info@openverduurzamen.nl>");
  assert.equal(m.replyTo, "info@openverduurzamen.nl");
  assert.deepEqual(m.cc, ["l@x.nl"]);
  assert.match(m.html, /U kunt hiervoor ook gewoon op deze e-mail reageren/);
  assert.match(m.html, /mailto:l@x\.nl/);
  // Zonder afzender: zoals het was, antwoord naar de labelaar.
  const oud = L.bouwLabelaarKlantMail({ config, bedrijfsnaam: "Bureau", labelaarEmail: "l@x.nl", klantEmail: "k@x.nl", adres: "", pdfBuffer: Buffer.from("x"), filename: "a.pdf", vervolg: inst.vervolg });
  assert.equal(oud.replyTo, "l@x.nl");
  assert.doesNotMatch(oud.html, /op deze e-mail reageren/);
});
