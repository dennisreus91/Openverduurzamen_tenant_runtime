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
  return { delenMet: { naam, email }, vervolg: leesVervolg(f.vervolg, naam) };
}

// DE VERVOLGSTAP IN HET RAPPORT VOOR DE KLANT (Dennis, 29 december 2026). Het rapport dat de
// labelaar deelt, moet de klant duidelijk naar de WoonWijzerWinkel wijzen: een knop en de
// contactgegevens, zodat hij weet waar hij voor de vervolgstappen terecht kan. Dit staat los
// van het vinkje: dat gaat over het delen van de gegevens van de klant, dit over wat de klant
// zelf kan doen.
function leesVervolg(v, standaardNaam) {
  if (!v || typeof v !== "object") return null;
  const veilig = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || "").trim()) ? String(u).trim() : "");
  const uit = {
    partij: String(v.partij || standaardNaam || "").trim(),
    telefoon: String(v.telefoon || "").trim(),
    email: EMAIL.test(String(v.email || "").trim()) ? String(v.email).trim() : "",
    url: veilig(v.url),
    adres: String(v.adres || "").trim(),
  };
  return uit.partij && (uit.telefoon || uit.email || uit.url) ? uit : null;
}

/**
 * Het blok "Vervolgstappen" onderaan het rapport in de pdf, met de knop en de contactgegevens.
 * Verbergt ook de voet van het snelle rapport (de bestelling van het volledige rapport), die
 * bij de labelaarsroute niet aangeboden wordt.
 */
export function vervolgBlokHtml(vervolg) {
  if (!vervolg) return "";
  const v = vervolg;
  const tel = v.telefoon ? `<a href="tel:${esc(v.telefoon.replace(/[^\d+]/g, ""))}" style="color:#0f172a;text-decoration:none;"><strong>${esc(v.telefoon)}</strong></a>` : "";
  const mail = v.email ? `<a href="mailto:${esc(v.email)}" style="color:#0f172a;"><strong>${esc(v.email)}</strong></a>` : "";
  const knopUrl = v.url || (v.email ? `mailto:${v.email}` : "");
  const knop = knopUrl
    ? `<a href="${esc(knopUrl)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:8px;">Neem contact op met ${esc(v.partij)}</a>`
    : "";
  const regels = [
    tel ? `Bel ${tel}` : "",
    mail ? `mail ${mail}` : "",
    v.url ? `of kijk op <a href="${esc(v.url)}" style="color:#0f172a;">${esc(v.url.replace(/^https:\/\//, "").replace(/\/$/, ""))}</a>` : "",
  ].filter(Boolean).join(", ");
  // De drie scenario's NAAST ELKAAR, zoals op het scherm (Dennis, 29-12 14:43). De renderer zet
  // ze onder de 900 pixels onder elkaar, en de pdf-dienst rekent met een smallere pagina; hier
  // dus vast drie kolommen. De voet met de bestelling en "Inclusief btw" gaan weg.
  return `<style>
#pdfRapport .mid-report .mid-kaarten{grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:10px!important}
#pdfRapport .mid-report .mid-kaart{break-inside:avoid;page-break-inside:avoid;padding:12px 14px!important}
#pdfRapport .mid-footer,#pdfRapport .mid-footer + div{display:none!important}
</style>
<div class="ovVervolgWww" style="break-inside:avoid;page-break-inside:avoid;margin:14px 0 0;padding:14px 18px;border:2px solid #0f766e;border-radius:10px;background:#f0fdfa;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
<div style="font-size:16px;font-weight:700;margin:0 0 6px;">Uw volgende stap: ${esc(v.partij)}</div>
<p style="margin:0 0 10px;font-size:12.5px;line-height:1.5;">Wilt u met dit advies aan de slag? ${esc(v.partij)} helpt u verder met de vervolgstappen: een persoonlijk advies, offertes van installateurs en begeleiding bij de uitvoering en de subsidie. Vrijblijvend.</p>
<div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;font-size:12.5px;">${knop}<span>${regels}${v.adres ? `<br/><span style="color:#475569;">${esc(v.adres)}</span>` : ""}</span></div>
</div>`;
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
export function bouwLabelaarKlantMail({ config, bedrijfsnaam, labelaarEmail, klantEmail, adres, pdfBuffer, filename, vervolg = null }) {
  const merk = config?.brand?.name || "OpenVerduurzamen";
  const from = config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  const a = String(adres || "").trim();
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;">
<p>Goedendag,</p>
<p>${esc(bedrijfsnaam)} heeft het energielabel van uw woning${a ? ` aan <strong>${esc(a)}</strong>` : ""} opgenomen en stuurt u hierbij het verduurzamingsadvies dat daarop is gebaseerd, als pdf-bijlage.</p>
<p>Het advies laat zien welke maatregelen uw woning een beter label geven, wat ze kosten, welke subsidie erbij hoort en wat u per maand bespaart. Het is een inschatting en een startpunt.</p>
${vervolg ? `<p><strong>Aan de slag met de vervolgstappen?</strong> Neem contact op met ${esc(vervolg.partij)}${[vervolg.telefoon, vervolg.email].filter(Boolean).length ? ` via ${[vervolg.telefoon ? esc(vervolg.telefoon) : "", vervolg.email ? `<a href="mailto:${esc(vervolg.email)}">${esc(vervolg.email)}</a>` : ""].filter(Boolean).join(" of ")}` : ""}${vervolg.url ? ` (<a href="${esc(vervolg.url)}">${esc(vervolg.url.replace(/^https:\/\//, "").replace(/\/$/, ""))}</a>)` : ""}. Zij helpen u vrijblijvend met advies, offertes en de uitvoering.</p>` : ""}
<p>Vragen over het advies zelf? Beantwoord deze e-mail, dan komt uw bericht bij ${esc(bedrijfsnaam)} (${esc(labelaarEmail)}) terecht.</p>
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
