// Eén vorm voor de titels van de leadmails (vraag Wouter, WoonWijzerWinkel, 18-12-2026).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { uniformeLeadTitel, leadSoort } from "../lib/lead_titel.js";
import { bouwLeadMail } from "../lib/mail_client.js";

const WWW = { id: "woonwijzerwinkel", brand: { name: "WoonWijzerWinkel" }, leadMail: { uniformeTitels: true } };

test("zonder de vlag blijft alles zoals het was (DER, Softbee)", () => {
  assert.equal(uniformeLeadTitel({ config: { brand: { name: "DER" } }, naam: "Jan" }), null);
});

test("elke soort aanvraag krijgt dezelfde vorm", () => {
  const t = (args) => uniformeLeadTitel({ config: WWW, naam: "Aart Koning", ...args });
  assert.deepEqual(t({}), { subject: "Lead WoonWijzerWinkel — Contactaanvraag — Aart Koning", heading: "Lead WoonWijzerWinkel: Contactaanvraag" });
  assert.equal(t({ geenContactGewenst: true, wensen: { expertGesprek: false, offertes: false } }).subject, "Lead WoonWijzerWinkel — Geen contact gewenst — Aart Koning");
  assert.equal(t({ wensen: { expertGesprek: true, offertes: true } }).subject, "Lead WoonWijzerWinkel — Gesprek en offertes — Aart Koning");
  assert.equal(t({ wensen: { expertGesprek: true, offertes: false } }).subject, "Lead WoonWijzerWinkel — Gesprek gewenst — Aart Koning");
  assert.equal(t({ wensen: { expertGesprek: false, offertes: true } }).subject, "Lead WoonWijzerWinkel — Offertes gewenst — Aart Koning");
  assert.equal(t({ adviesSoort: "volledig_rapport" }).subject, "Lead WoonWijzerWinkel — Volledig rapport — Aart Koning");
});

test("geen naam: het e-mailadres staat in het onderwerp", () => {
  assert.equal(uniformeLeadTitel({ config: WWW, naam: "", email: "a@b.nl" }).subject, "Lead WoonWijzerWinkel — Contactaanvraag — a@b.nl");
  assert.equal(leadSoort({}), "Contactaanvraag");
});

test("de mail neemt onderwerp en kop over", () => {
  process.env.LEAD_EMAIL ||= "crm@voorbeeld.nl";
  const titel = uniformeLeadTitel({ config: WWW, naam: "Jan Jansen", wensen: { expertGesprek: true } });
  const mail = bouwLeadMail({ firstName: "Jan", lastName: "Jansen", email: "jan@voorbeeld.nl", config: WWW, ...titel });
  const args = mail.sendArgs || mail;
  assert.equal(args.subject, "Lead WoonWijzerWinkel — Gesprek gewenst — Jan Jansen");
  assert.match(JSON.stringify(mail), /Lead WoonWijzerWinkel: Gesprek gewenst/);
});

test("de leadroute legt de vaste titel als laatste over de mail heen", () => {
  const src = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(src, /const uniformeTitel = uniformeLeadTitel\(\{/);
  assert.match(src, /: \{\}\),\s*\.\.\.\(uniformeTitel \|\| \{\}\),\s*\}\);/);
});

test("de tenant kiest het begin van de titel zelf (WWW: Rapport aangevraagd)", () => {
  const config = { ...WWW, leadMail: { uniformeTitels: true, titel: "Rapport aangevraagd" } };
  const t = uniformeLeadTitel({ config, naam: "Aart Koning", geenContactGewenst: true });
  assert.equal(t.subject, "Rapport aangevraagd — Geen contact gewenst — Aart Koning");
  assert.equal(t.heading, "Rapport aangevraagd: Geen contact gewenst");
});
