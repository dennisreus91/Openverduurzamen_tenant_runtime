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

import { nietAfkappenCss, aantalKaarten } from "./pdf_opmaak.js";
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
  return { delenMet: { naam, email }, vervolg: leesVervolg(f.vervolg, naam), afzender: leesAfzender(f.afzender) };
}

// EEN AFZENDER WAAR DE KLANT OP KAN ANTWOORDEN (Dennis, 29-12 15:37: "We willen het rapport
// uitsturen vanuit een email waar mensen wel op kunnen reageren"). Met `afzender: { email, naam }`
// gaat de klantmail van dat adres, en een antwoord van de klant komt daar terecht. Zonder
// afzender blijft het de no-reply van de tenant en gaat een antwoord naar de labelaar.
function leesAfzender(a) {
  if (!a || typeof a !== "object") return null;
  const email = String(a.email || "").trim();
  if (!EMAIL.test(email)) return null;
  const naam = String(a.naam || "").replace(/[<>"]/g, "").trim();
  return { email, van: naam ? `${naam} <${email}>` : email };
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
    intro: String(v.intro || "").trim(),
  };
  return uit.partij && (uit.telefoon || uit.email || uit.url) ? uit : null;
}

/**
 * Het blok "Uw volgende stap" onderaan de pdf (Dennis, 29-12 15:14):
 * - een korte introductie van de partij (vervolg.intro);
 * - alleen de knop, het telefoonnummer en het e-mailadres;
 * - de knop opent het e-mailprogramma met het adres van de partij (mailto);
 * - heeft de labelaar het vinkje gezet (gedeeld), dan staat erin dat de partij contact kan
 *   opnemen, en dat de klant ook zelf contact kan opnemen.
 */
export function vervolgBlokHtml(vervolg, { gedeeld = false } = {}) {
  if (!vervolg) return "";
  const v = vervolg;
  const p = esc(v.partij);
  const Partij = esc(v.partij.charAt(0).toUpperCase() + v.partij.slice(1));
  const onderwerp = encodeURIComponent("Vraag over mijn verduurzamingsadvies");
  const knop = v.email
    ? `<a href="mailto:${esc(v.email)}?subject=${onderwerp}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:700;padding:11px 20px;border-radius:9px;">Neem contact op met ${p}</a>`
    : "";
  const tel = v.telefoon ? `<span>Telefoon: <a href="tel:${esc(v.telefoon.replace(/[^\d+]/g, ""))}" style="color:#0f172a;text-decoration:none;font-weight:700;">${esc(v.telefoon)}</a></span>` : "";
  const mail = v.email ? `<span>E-mail: <a href="mailto:${esc(v.email)}" style="color:#0f172a;font-weight:700;">${esc(v.email)}</a></span>` : "";
  const deelZin = gedeeld
    ? `<p style="margin:0 0 12px;font-size:13px;line-height:1.55;padding:9px 12px;background:#fff;border-radius:8px;border:1px solid #99f6e4;">Uw energielabelaar heeft dit rapport met uw toestemming gedeeld met ${p}. ${Partij} kan daarom contact met u opnemen over de vervolgstappen. U kunt natuurlijk ook zelf direct contact opnemen.</p>`
    : "";
  return `<div class="ovVervolgWww" style="break-inside:avoid;page-break-inside:avoid;margin:14px 0 0;padding:18px 22px;border:2px solid #0f766e;border-radius:14px;background:#f0fdfa;color:#0f172a;">
<div style="font-size:18px;font-weight:700;margin:0 0 6px;">Uw volgende stap: ${p}</div>
${v.intro ? `<p style="margin:0 0 12px;font-size:13px;line-height:1.55;">${esc(v.intro)}</p>` : ""}
${deelZin}
<div style="display:flex;align-items:center;gap:22px;flex-wrap:wrap;font-size:13px;">${knop}${tel}${mail}</div>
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
export function bouwLabelaarKlantMail({ config, bedrijfsnaam, labelaarEmail, klantEmail, adres, pdfBuffer, filename, vervolg = null, afzender = null }) {
  const merk = config?.brand?.name || "OpenVerduurzamen";
  const from = afzender?.van || config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  const a = String(adres || "").trim();
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;">
<p>Goedendag,</p>
<p>${esc(bedrijfsnaam)} heeft het energielabel van uw woning${a ? ` aan <strong>${esc(a)}</strong>` : ""} opgenomen en stuurt u hierbij het verduurzamingsadvies dat daarop is gebaseerd, als pdf-bijlage.</p>
<p>Het advies laat zien welke maatregelen uw woning een beter label geven, wat ze kosten, welke subsidie erbij hoort en wat u per maand bespaart. Het is een inschatting en een startpunt.</p>
${vervolg ? `<p><strong>Aan de slag met de vervolgstappen?</strong> Neem contact op met ${esc(vervolg.partij)}${[vervolg.telefoon, vervolg.email].filter(Boolean).length ? ` via ${[vervolg.telefoon ? esc(vervolg.telefoon) : "", vervolg.email ? `<a href="mailto:${esc(vervolg.email)}">${esc(vervolg.email)}</a>` : ""].filter(Boolean).join(" of ")}` : ""}${vervolg.url ? ` (<a href="${esc(vervolg.url)}">${esc(vervolg.url.replace(/^https:\/\//, "").replace(/\/$/, ""))}</a>)` : ""}. Zij helpen u vrijblijvend met advies, offertes en de uitvoering.${afzender ? " U kunt hiervoor ook gewoon op deze e-mail reageren." : ""}</p>` : ""}
${afzender
    ? `<p>Vragen over de opname van uw energielabel? Neem contact op met ${esc(bedrijfsnaam)} via <a href="mailto:${esc(labelaarEmail)}">${esc(labelaarEmail)}</a>.</p>`
    : `<p>Vragen over het advies zelf? Beantwoord deze e-mail, dan komt uw bericht bij ${esc(bedrijfsnaam)} (${esc(labelaarEmail)}) terecht.</p>`}
<p>Met vriendelijke groet,<br/>${esc(bedrijfsnaam)}</p>
<p style="color:#94a3b8;font-size:12px;">Dit advies is gemaakt met de tool van ${esc(merk)}.</p>
</div>`;
  return {
    from,
    to: [klantEmail],
    cc: [labelaarEmail],
    replyTo: afzender ? afzender.email : labelaarEmail,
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

/**
 * De pdf voor de klant: een kopie van de scenariopagina (Dennis, 29-12 14:43 en 15:08, "de pdf
 * komt niet overeen met de scenario's").
 *
 * Het gewone pdf-omhulsel (losRapportHtml) is voor de leadmail gemaakt: kleiner lettertype,
 * Arial, een kopregel, en de kaarten vallen er onder de 900 pixels onder elkaar. Hier staat het
 * rapport zoals op het scherm: het lettertype (Inter, zoals de tool sinds 29-12), de achtergrond van de pagina, de drie scenario's naast
 * elkaar op 1440 pixels breed, verkleind tot een liggende A4 (zodat ook hogere kaarten met de kop op pagina 1 passen). Pagina 1: de kop
 * en de scenario's; pagina 2: de toelichting, de woninggegevens en het vervolgblok. Zo breekt
 * geen blok over twee pagina's.
 */
export function labelaarPdfHtml({ adres, rapportHtml, vervolg, gedeeld = false, kolommen = 3 }) {
  // Eén kaart (Rapport mailen met één gekozen scenario, DER en WWW, 30-12) staat in het midden
  // op leesbare breedte in plaats van uitgerekt over de hele pagina.
  const kaartKolommen = kolommen === 1
    ? "grid-template-columns:minmax(0,620px)!important;justify-content:center"
    : `grid-template-columns:repeat(${Math.min(3, Math.max(1, aantalKaarten(rapportHtml) || 3))},minmax(0,1fr))!important`;
  // DE EXPERT IS DE WOONWIJZERWINKEL (Dennis, 29-12 15:09). De slotzin van het snelle rapport
  // noemt de tenant ("bespreek het vrijblijvend met een expert van Softbee"); voor de klant van
  // de labelaar is de vervolgpartij de WoonWijzerWinkel, zoals het blok eronder zegt.
  if (vervolg?.partij) {
    rapportHtml = String(rapportHtml || "").replace(
      /(<div class="mid-afsluiting"[\s\S]*?met )een expert van [^;<]+/,
      (_, voor) => `${voor}een expert van ${esc(vervolg.partij)}`
    );
  }
  const titel = `Verduurzamingsadvies${adres ? ` — ${adres}` : ""}`;
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${esc(titel)}</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Inter:wght@400;500;600;700;800&display=swap');
@page{size:A4 landscape;margin:7mm}
*{box-sizing:border-box}
html{zoom:.72}
body{margin:0;background:#fff;color:#0f172a;font-family:Inter,"DM Sans",system-ui,Arial,sans-serif;font-size:14.5px;line-height:1.55;-webkit-print-color-adjust:exact;print-color-adjust:exact}
#pdfRapport{width:1440px;margin:0 auto}
#pdfRapport .mid-report{max-width:none!important}
#pdfRapport .mid-report .mid-kaarten{${kaartKolommen}}
#pdfRapport .mid-report .mid-kaarten,#pdfRapport .mid-kaart{break-inside:avoid;page-break-inside:avoid}
#pdfRapport .mid-report .mid-kaarten{break-after:page;page-break-after:always}
#pdfRapport .mid-report .mid-grid{display:grid!important}
#pdfRapport .mid-report .mid-mobile-stack{display:none!important}
#pdfRapport .mid-footer,#pdfRapport .mid-footer + div,.rapportActies,.contactCta,.ovKiesScenario{display:none!important}
#pdfRapport .mid-kerngegevens,#pdfRapport .mid-toelichting{break-inside:avoid;page-break-inside:avoid}
${nietAfkappenCss("#pdfRapport")}
</style></head><body>
<div id="pdfRapport">${String(rapportHtml || "")}${vervolgBlokHtml(vervolg, { gedeeld })}</div>
</body></html>`;
}
