// lib/klantlink_mail.js
//
// De drie mails van de klantlink (Dennis, 24 december 2026), als pure functies zodat ze zonder
// Resend te testen zijn. Versturen gebeurt in index.js.
//
// 1. De uitnodiging aan de klant, als de adviseur kiest voor delen per e-mail. Namens de
//    adviseur: antwoorden gaan naar hem (reply-to), hij staat zelf in BCC.
// 2. De bevestiging aan de klant bij elke aanvraag (offertes, scenario, rapport mailen,
//    volledig rapport), met het rapport als bijlage. De adviseur en de opvolgpartij (de
//    WoonWijzerWinkel) staan in BCC: "het voelt als een proces", zonder dat de klant de
//    adressen van anderen ziet.
// 3. De kopie aan de adviseur, met het blok "Voor het financieringsadvies": per scenario de
//    investering, de besparing, de netto maandlast en de verwachte woningwaardestijging.
//
// De leadmail aan de opvolgpartij (voor het CRM) blijft daarnaast de bestaande mail uit
// mail_client.js; die vorm is met de centrale dienst afgesproken.

import { adviseurWeergave, uwAdviseur, klantTeksten, uitnodigingTekst } from "./klantlinks.js";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function afzender(config) {
  return config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
}

const geldigAdres = (a) => /^\S+@\S+\.\S+$/.test(String(a || "").trim());
const uniek = (lijst) => [...new Set(lijst.map((a) => String(a || "").trim()).filter(geldigAdres))];

/** Een kort dossiernummer, hetzelfde in de onderwerpen van alle mails van een aanvraag. */
export function dossierNummer(rand = Math.random) {
  const tekens = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i += 1) s += tekens[Math.floor(rand() * tekens.length)];
  return `D-${s}`;
}

/** Wat de klant aanvroeg, in woorden. */
export function aanvraagSoort(bron, wensen) {
  if (bron === "offerte_aanvraag") return "Offerteaanvraag";
  if (bron === "scenario_keuze") return wensen?.rapport === "ja" || wensen?.rapport === true ? "Gekozen scenario en volledig rapport" : "Gekozen scenario";
  if (bron === "snel_rapport_download") return "Rapport per e-mail";
  if (bron === "volledig_rapport" || bron === "mid_report_full_cta") return "Volledig rapport";
  return "Aanvraag";
}

const KOMT_VOLLEDIG = new Set(["volledig_rapport", "mid_report_full_cta"]);

/** De uitnodigingsmail aan de klant (delen per e-mail). */
export function bouwUitnodigingMail({ config, adviseur, klantNaam, klantEmail, url }) {
  const wie = adviseurWeergave(adviseur) || "Uw hypotheekadviseur";
  const tekst = uitnodigingTekst({ klantNaam, adviseur, url });
  const alinea = (t) => `<p>${escapeHtml(t)}</p>`;
  const delen = tekst.split("\n\n");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;max-width:640px;">
${delen.map((d) => (d.trim() === url
    ? `<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;background:${escapeHtml(config?.brand?.accentColor || "#159a5b")};color:#fff;border-radius:8px;text-decoration:none;font-weight:700;">Bekijk het advies voor uw woning</a></p><p style="font-size:12px;color:#6b7280;">Werkt de knop niet? Kopieer dan deze link: ${escapeHtml(url)}</p>`
    : alinea(d).replace(/\n/g, "<br/>"))).join("\n")}
</div>`;
  return {
    from: afzender(config),
    to: klantEmail,
    ...(geldigAdres(adviseur?.email) ? { reply_to: adviseur.email, bcc: [adviseur.email] } : {}),
    subject: `${wie}: het verduurzamingsadvies voor uw woning`,
    html,
    text: tekst,
  };
}

/** De bevestiging aan de klant, met adviseur en opvolgpartij in BCC. */
export function bouwKlantBevestiging({ config, adviseur, partner, klantNaam, klantEmail, adres, bron, wensen, dossier, bijlagen = [], bcc = [] }) {
  const t = klantTeksten({ adviseur, partner });
  const soort = aanvraagSoort(bron, wensen);
  const naam = String(klantNaam || "").trim();
  const volledig = KOMT_VOLLEDIG.has(bron) || wensen?.rapport === "ja" || wensen?.rapport === true;
  const heeftBijlage = bijlagen.length > 0;
  const regels = [
    `<p>${naam ? `Beste ${escapeHtml(naam)},` : "Goedendag,"}</p>`,
    `<p>Dank u wel. Wij hebben uw aanvraag ontvangen: <strong>${escapeHtml(soort)}</strong>${adres ? ` voor <strong>${escapeHtml(adres)}</strong>` : ""}.</p>`,
    heeftBijlage ? "<p>Uw snelle verduurzamingsinzicht zit als pdf in de bijlage.</p>" : "",
    volledig ? "<p>Het volledige rapport wordt nu gemaakt en komt binnen enkele minuten in een aparte mail.</p>" : "",
    `<p>${escapeHtml(`Uw rapport is gedeeld met ${uwAdviseur(adviseur)} en ${partner}, zodat het kan worden meegenomen in uw financiering en een eventuele uitvoering. U zit nergens aan vast.`)}</p>`,
    `<p><strong>${escapeHtml(t.volgendeStap)}</strong></p>`,
    `<p style="font-size:12px;color:#6b7280;">Dossiernummer: ${escapeHtml(dossier)}</p>`,
  ].filter(Boolean);
  return {
    from: afzender(config),
    to: klantEmail,
    ...(uniek(bcc).length ? { bcc: uniek(bcc) } : {}),
    ...(geldigAdres(adviseur?.email) ? { reply_to: adviseur.email } : {}),
    subject: `${soort}${adres ? ` – ${adres}` : ""} (${dossier})`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;max-width:640px;">\n${regels.join("\n")}\n</div>`,
    ...(heeftBijlage ? { attachments: bijlagen } : {}),
  };
}

/** De rijen van het financieringsblok voor een scenario. */
function scenarioBlok(s) {
  const rijen = [];
  if (s.labels) rijen.push(["Label", s.labels]);
  if (s.investering) rijen.push(["Investering", s.investering]);
  for (const [k, v] of s.regels || []) rijen.push([k, v]);
  return rijen;
}

/** De kopie aan de adviseur, met het blok voor het financieringsadvies. */
export function bouwAdviseurKopie({ config, adviseur, partner, klantNaam, klantEmail, klantTelefoon, adres, bron, wensen, dossier, scenarios = [], bijlagen = [], namensKlant = false }) {
  const soort = aanvraagSoort(bron, wensen);
  const naam = String(klantNaam || "").trim() || klantEmail;
  const gekozen = scenarios.find((s) => s.gekozen) || null;
  const voorkeur = String(wensen?.scenario || "").trim();
  const td = 'style="padding:4px 10px 4px 0;vertical-align:top;color:#6b7280;"';
  const tdw = 'style="padding:4px 0;vertical-align:top;font-weight:600;"';
  const tabel = (rijen) => `<table style="border-collapse:collapse;font-size:13px;">${rijen
    .map(([k, v]) => `<tr><td ${td}>${escapeHtml(k)}</td><td ${tdw}>${escapeHtml(v)}</td></tr>`).join("")}</table>`;
  const klantRijen = [
    ["Klant", naam],
    ["E-mail", klantEmail],
    ...(klantTelefoon ? [["Telefoon", klantTelefoon]] : []),
    ...(adres ? [["Adres", adres]] : []),
    ["Aanvraag", soort],
    ...(voorkeur ? [["Voorkeursscenario", voorkeur]] : []),
    ["Dossiernummer", dossier],
  ];
  const blokken = (gekozen ? [gekozen] : scenarios).map((s) => `
<h3 style="margin:16px 0 6px;font-size:14px;">${escapeHtml(s.naam || "Scenario")}${s.gekozen ? " (gekozen door de klant)" : ""}</h3>
${tabel(scenarioBlok(s))}`).join("");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;max-width:680px;">
<p>Beste ${escapeHtml(String(adviseur?.naam || "").trim() || "adviseur")},</p>
<p>${namensKlant ? "U heeft namens uw klant een aanvraag gedaan" : "Uw klant heeft via uw persoonlijke link een aanvraag gedaan"}. ${escapeHtml(partner)} heeft de aanvraag ontvangen voor de opvolging en de klant een bevestiging. Neem contact op met de klant om de financieringsmogelijkheden door te nemen.</p>
${tabel(klantRijen)}
<h2 style="margin:22px 0 4px;font-size:16px;">Voor het financieringsadvies</h2>
${blokken || "<p>Er zijn geen scenario's meegestuurd; zie het rapport in de bijlage.</p>"}
<p style="font-size:12px;color:#6b7280;margin-top:16px;">Bedragen uit het snelle verduurzamingsinzicht: een inschatting, geen offerte. De woningwaardestijging is een verwachting op basis van landelijk onderzoek naar verkochte woningen.</p>
</div>`;
  return {
    from: afzender(config),
    to: adviseur.email,
    ...(geldigAdres(klantEmail) ? { reply_to: klantEmail } : {}),
    subject: `Kopie: ${soort} van ${naam}${adres ? ` – ${adres}` : ""} (${dossier})`,
    html,
    ...(bijlagen.length ? { attachments: bijlagen } : {}),
  };
}

export default { dossierNummer, aanvraagSoort, bouwUitnodigingMail, bouwKlantBevestiging, bouwAdviseurKopie };
