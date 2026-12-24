// Dennis 22-12-2026: het snelle rapport per e-mail ook op de website (features.rapportMailen).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { bouwSnelRapportMail } from "../lib/mail_client.js";

const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
const modal = fs.readFileSync(new URL("../assets/contact_modal.js", import.meta.url), "utf8");

test("/api/tenant geeft rapportMailen door", () => {
  assert.match(index, /rapportMailen: config\.features\?\.rapportMailen === true/);
});

test("de lead mailt het rapport ook buiten de zuil als de vlag aan staat", () => {
  assert.match(index, /if \((?:!klAdviseur && )?\(kanaal === "kiosk" \|\| config\?\.features\?\.rapportMailen === true\) && sourcePage === "snel_rapport_download"\)/);
  assert.match(index, /config, addressLine: leadAdres, kanaal \}\)/);
});

test("het venster toont de mailtekst ook op de website met de vlag", () => {
  assert.match(modal, /if \(zuil \|\| \(downloadModus && tenantData && tenantData\.rapportMailen === true\)\)/);
  assert.match(modal, /Wij sturen het u zo snel mogelijk alsnog toe/);
});

test("de mail noemt de website of de winkel", () => {
  const basis = { to: "a@b.nl", pdfBuffer: Buffer.from("x"), filename: "r.pdf", config: { brand: { name: "WWW" } }, addressLine: "Straat 1" };
  assert.match(bouwSnelRapportMail({ ...basis, kanaal: "website" }).html, /op de website hebt bekeken/);
  assert.match(bouwSnelRapportMail({ ...basis, kanaal: "kiosk" }).html, /in de winkel hebt bekeken/);
  assert.match(bouwSnelRapportMail(basis).html, /in de winkel hebt bekeken/);
});
