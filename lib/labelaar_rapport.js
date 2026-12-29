// lib/labelaar_rapport.js
//
// HET RAPPORT MAILEN DOOR EEN ENERGIELABELAAR (Dennis, 29 december 2026).
//
// Bij Softbee is de gebruiker van de tool niet de bewoner maar de labelaar: die heeft de
// opname gedaan en zet het advies voor zijn klant klaar. Het gewone venster "Rapport mailen"
// vraagt de bezoeker naar zijn eigen naam en e-mailadres, en dat klopt hier niet: het rapport
// gaat naar de klant, met de labelaar erbij, en de labelaar noemt zijn eigen bedrijf.
//
// Wat er gebeurt:
// - De labelaar vult zijn bedrijfsnaam, zijn eigen e-mailadres en dat van de klant in.
// - Het snelle rapport gaat als pdf naar de klant, met de labelaar in de cc. Antwoordt de
//   klant, dan komt dat bij de labelaar uit (Reply-To), niet bij een no-reply-adres.
// - Een vrij vinkje: de labelaar verklaart dat hij het rapport namens de klant met de
//   opvolgpartij (de WoonWijzerWinkel) mag delen. Alleen dan gaat er een mail met het
//   rapport en de gegevens naar die partij. Zonder vinkje gaat er niets naar een derde.
//
// Aanzetten met `features.labelaarRapport` in de tenantconfig:
//   labelaarRapport: { delenMet: { naam: "de WoonWijzerWinkel", email: ["..."] } }
// LABELAAR_DELEN_EMAIL in de omgeving gaat over de adressen heen.

import { Resend } from "resend";

const esc = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

function adressen(waarde) {
  const lijst = Array.isArray(waarde) ? waarde : String(waarde || "").split(/[;,]/);
  return lijst.map((a) => String(a || "").trim()).filter((a) => EMAIL.test(a));
}

/** De instelling van de tenant, of null als de labelaarsroute uit staat. */
export function labelaarRapportInstelling(config, env = process.env) {
  const f = config?.features?.labelaarRapport;
  if (!f || typeof f !== "object") return null;
  const naam = String(f.delenMet?.naam || "de WoonWijzerWinkel").trim();
  const uitEnv = adressen(env?.LABELAAR_DELEN_EMAIL);
  const email = uitEnv.length ? uitEnv : adressen(f.delenMet?.email);
  return { delenMet: { naam, email } };
}

/** Wat de pagina mag weten: aan of uit, en de naam van de partij. Nooit de adressen. */
export function labelaarRapportPubliek(config) {
  const inst = labelaarRapportInstelling(config);
  return inst ? { delenMet: inst.delenMet.naam } : false;
}

/** De tekst naast het vinkje. Op een plek, zodat venster en mail hetzelfde zeggen. */
export function delenVerklaring(partijNaam) {
  return `Ik heb toestemming van de klant om dit rapport en de contactgegevens namens hem of haar te delen met ${partijNaam}, zodat zij contact kunnen opnemen over de vervolgstappen (optioneel).`;
}

/**
 * De aanvraag uit het formulier, gecontroleerd. Geeft { fouten, waarden }.
 * Labelaar en klant mogen niet hetzelfde adres zijn: dan is er geen klant om naar te mailen.
 */
export function leesLabelaarAanvraag(body) {
  const b = body && typeof body === "object" ? body : {};
  const bedrijfsnaam = String(b.bedrijfsnaam || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const labelaarEmail = String(b.labelaarEmail || "").trim().slice(0, 200);
  const klantEmail = String(b.klantEmail || "").trim().slice(0, 200);
  const delen = b.delenMetPartij === true;
  const fouten = [];
  if (!bedrijfsnaam) fouten.push("Vul uw bedrijfsnaam in.");
  if (!EMAIL.test(labelaarEmail)) fouten.push("Vul een geldig e-mailadres in voor uzelf.");
  if (!EMAIL.test(klantEmail)) fouten.push("Vul een geldig e-mailadres in voor de klant.");
  if (!fouten.length && labelaarEmail.toLowerCase() === klantEmail.toLowerCase()) {
    fouten.push("Het e-mailadres van de klant is hetzelfde als het uwe. Vul het adres van de klant in.");
  }
  return { fouten, waarden: { bedrijfsnaam, labelaarEmail, klantEmail, delen } };
}

/** De mail met het rapport aan de klant, met de labelaar in de cc. */
export function bouwLabelaarKlantMail({ config, bedrijfsnaam, labelaarEmail, klantEmail, adres, pdfBuffer, filename }) {
  const merk = config?.brand?.name || "OpenVerduurzamen";
  const from = config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  const a = String(adres || "").trim();
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;">
<p>Goedendag,</p>
<p>${esc(bedrijfsnaam)} heeft het energielabel van uw woning${a ? ` aan <strong>${esc(a)}</strong>` : ""} opgenomen en stuurt u hierbij het verduurzamingsadvies dat daarop is gebaseerd, als pdf-bijlage.</p>
<p>Het advies laat zien welke maatregelen uw woning een beter label geven, wat ze kosten, welke subsidie erbij hoort en wat u per maand bespaart. Het is een inschatting en een startpunt.</p>
<p>Vragen over het advies? Beantwoord deze e-mail, dan komt uw bericht bij ${esc(bedrijfsnaam)} (${esc(labelaarEmail)}) terecht.</p>
<p>Met vriendelijke groet,<br/>${esc(bedrijfsnaam)}</p>
<p style="color:#94a3b8;font-size:12px;">Dit advies is gemaakt met de tool van ${esc(merk)}.</p>
</div>`;
  return {
    from,
    to: [klantEmail],
    cc: [labelaarEmail],
    replyTo: labelaarEmail,
    subject: `Verduurzamingsadvies voor uw woning${a ? ` – ${a}` : ""} (van ${bedrijfsnaam})`,
    html,
    attachments: [{ filename, content: Buffer.isBuffer(pdfBuffer) ? pdfBuffer.toString("base64") : pdfBuffer }],
  };
}

/**
 * De mail aan de opvolgpartij, alleen met het vinkje. Het rapport erbij en de gegevens als
 * rijen; Reply-To is de klant, want die is het die zij gaan benaderen.
 */
export function bouwLabelaarDeelMail({ config, instelling, bedrijfsnaam, labelaarEmail, klantEmail, adres, rijen = [], pdfBuffer, filename }) {
  const from = config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  const a = String(adres || "").trim();
  const alle = [
    ["Energielabelaar", bedrijfsnaam],
    ["E-mail labelaar", labelaarEmail],
    ["E-mail klant", klantEmail],
    ...(a ? [["Adres", a]] : []),
    ["Toestemming", "De labelaar verklaart namens de klant toestemming te hebben om dit rapport te delen: " + delenVerklaring(instelling.delenMet.naam)],
    ...rijen,
  ];
  const tabel = alle
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#475569;vertical-align:top;">${esc(k)}</td><td style="padding:4px 0;">${esc(v)}</td></tr>`)
    .join("");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;">
<h2 style="margin:0 0 10px;">Rapport gedeeld door een energielabelaar</h2>
<p style="margin:0 0 14px;color:#475569;">${esc(bedrijfsnaam)} heeft het verduurzamingsadvies naar de klant gestuurd en het namens de klant met u gedeeld. Het rapport zit als bijlage bij deze mail.</p>
<div style="margin:0 0 4px;font-weight:700;">Herkomst</div>
<div style="margin:0 0 14px;padding:8px 12px;background:#f7f7f7;border-radius:6px;border:1px solid #e5e7eb;font-weight:600;">Energielabelaar (${esc(config?.brand?.name || config?.id || "")})</div>
<table style="border-collapse:collapse;margin:0 0 16px;">${tabel}</table>
<p style="margin:18px 0 0;color:#94a3b8;font-size:12px;">Antwoorden op deze e-mail gaan naar de klant.</p>
</div>`;
  const text = [
    "Rapport gedeeld door een energielabelaar.",
    ...alle.map(([k, v]) => `${k}: ${v}`),
  ].join("\n");
  return {
    from,
    to: instelling.delenMet.email,
    replyTo: klantEmail,
    subject: `Rapport gedeeld door energielabelaar ${bedrijfsnaam}${a ? ` — ${a}` : ""}`,
    html,
    text,
    ...(pdfBuffer ? { attachments: [{ filename, content: Buffer.isBuffer(pdfBuffer) ? pdfBuffer.toString("base64") : pdfBuffer }] } : {}),
  };
}

/** Verstuurt een mail die hierboven is samengesteld (Resend, zoals de rest van de runtime). */
export async function verstuurLabelaarMail(args) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY ontbreekt.");
  const { error } = await new Resend(apiKey).emails.send(args);
  if (error) throw new Error(`Mail verzenden mislukt via Resend: ${error.message || "unknown error"}`);
}
