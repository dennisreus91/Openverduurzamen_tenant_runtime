import { herkomstVan, herkomstMetBron } from "./herkomst.js";
import { Resend } from "resend";
import { BESTEL_VOORVOEGSEL, adresVanOrder, gegevensblok } from "./gegevensblok.js";
import { wensenRijen } from "./rapport_wensen.js";

function parseBccAddresses() {
  return String(process.env.MAIL_BCC_ADDRESSES || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

function fillTemplate(text, vars = {}) {
  let out = String(text || "");
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{{${k}}}`).join(String(v ?? ""));
  }
  return out;
}

const FALLBACK_EMAIL_HTML = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.6;max-width:680px;">
  <h2 style="margin:0 0 12px;">{{PRODUCT_NAME}}</h2>
  <p>{{BODY_INTRO}}</p>
  {{CONTACT_LINE_HTML}}
  <p>Ordernummer: <b>{{ORDER_ID}}</b></p>
  <p>{{SIGN_OFF_HTML}}</p>
</div>`;

/**
 * Send the report email. Tenant config drives everything except the
 * Resend key, which comes from RESEND_API_KEY env var.
 *
 * config: the tenant config object (passed once at app boot, frozen).
 * emailTemplate: optional pre-loaded HTML string (read by the runtime
 *   from public/templates/email.html if it exists). When absent, the
 *   FALLBACK_EMAIL_HTML inline template is used.
 */
export async function sendReportEmail({ to, orderId, pdfBuffer, filename, config, emailTemplate, downloadUrl, addressLine, extraBcc = [] }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY ontbreekt.");

  const resend = new Resend(apiKey);

  const productName = config?.product?.name || "Volledig Verduurzamingsinzicht";
  const subjectTemplate = config?.mail?.subjectTemplate || "{{PRODUCT_NAME}} – rapport {{ORDER_ID}}";
  const from = config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  // Extra BCC per bestelling (de klantlink: adviseur en opvolgpartij), zonder dubbelen.
  const bcc = [...new Set([...parseBccAddresses(), ...(Array.isArray(extraBcc) ? extraBcc : [])]
    .map((a) => String(a || "").trim()).filter((a) => /^\S+@\S+\.\S+$/.test(a)))];

  const baseVars = {
    TENANT_ID: config?.id || "",
    TENANT_NAME: config?.brand?.name || "",
    TENANT_PHONE: config?.contact?.phone || "",
    TENANT_EMAIL: config?.contact?.email || "",
    TENANT_WEBSITE: config?.contact?.website || "",
    PRODUCT_NAME: productName,
    ORDER_ID: orderId,
    // Validated address line (e.g. "Anne Franklaan 11, 1422HC Uithoorn").
    // Used by the WWW template's "Adres: {{ADDRESS}}" line. Empty when
    // the runtime didn't pass it (older callers).
    ADDRESS: String(addressLine || ""),
    // Public download URL with token, valid for the retention window
    // (default 365 days). Empty when APP_BASE_URL is not configured —
    // the email template can branch on {{DOWNLOAD_URL}} being empty
    // and just omit the "view online" line in that case.
    DOWNLOAD_URL: String(downloadUrl || ""),
    BODY_INTRO:
      config?.mail?.bodyIntro ||
      "Bedankt voor de bestelling. Hierbij het aangevraagde rapport als PDF-bijlage.",
    CONTACT_LINE_HTML: config?.mail?.contactLine ? `<p>${config.mail.contactLine}</p>` : "",
    SIGN_OFF_HTML: String(
      config?.mail?.signOff || `Met vriendelijke groet,\n${config?.brand?.name || ""}`
    ).replace(/\n/g, "<br/>"),
  };

  // Subject uses the same variable set as the body so tenants can
  // reference {{ADDRESS}}, {{TENANT_NAME}}, etc. in subjectTemplate.
  const subject = fillTemplate(subjectTemplate, baseVars);

  const tpl = emailTemplate || FALLBACK_EMAIL_HTML;
  const html = fillTemplate(tpl, baseVars);

  const { error } = await resend.emails.send({
    from,
    to,
    bcc: bcc.length ? bcc : undefined,
    subject,
    html,
    attachments: [{ filename, content: pdfBuffer.toString("base64") }],
  });

  if (error) {
    throw new Error(`Mail verzenden mislukt via Resend: ${error.message || "unknown error"}`);
  }
}

// ---------------------------------------------------------------------------
// Lead email
//
// Sends a contact-form submission from the website to the tenant's
// configured lead inbox. The recipient is taken from the LEAD_EMAIL env
// var (set per tenant in Render). If LEAD_EMAIL is missing we fall back to
// the tenant's config.contact.email so leads aren't silently dropped, but
// we log a warning so it can be fixed.
//
// Inputs are already validated by the caller; we still HTML-escape on the
// way out so anything the user types is harmless inside the email body.
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Optioneel: to, subject, heading en intro overschrijven de standaardwaarden.
// De adviesaanvraag van De Energie Raadgever gebruikt dat om de aanvraag met
// het snelle rapport naar een partner te sturen in plaats van naar LEAD_EMAIL.
/**
 * Stelt de lead-mail samen. Puur: geen netwerk, geen SDK.
 *
 * Apart van het verzenden, zodat het samenstellen te testen is zonder de
 * Resend-SDK na te bootsen. Die nabootsing zou de test koppelen aan de interne
 * opbouw van een pakket dat wij niet beheren, en breekt bij elke update; wat
 * er werkelijk toe doet is of de juiste ontvangers, de juiste bijlage en de
 * BCC in het verzoek staan. Dat is hier na te rekenen.
 *
 * Het verzenden zelf blijft ongetest: dat is één SDK-aanroep, en die toets je
 * met een echte proefmail, niet met een nabootsing.
 */
export function bouwLeadMail({ firstName, lastName, email, phone, adres, message, sourcePage, kanaal, config, reportContext, attachments, wensen, to: toOverride, subject: subjectOverride, heading, intro, bron }) {
  // LEAD_EMAIL accepts a single address or a comma-separated list, e.g.
  //   LEAD_EMAIL=info@woonwijzerwinkel.nl,sales@woonwijzerwinkel.nl
  // All recipients receive the same email (visible to each other on the
  // To: line). If you'd prefer one of them to receive it privately, put
  // them in MAIL_BCC_ADDRESSES instead.
  const rawTo = toOverride || process.env.LEAD_EMAIL || config?.contact?.email || "";
  const to = String(rawTo)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!to.length) throw new Error("LEAD_EMAIL ontbreekt en geen contact e-mail in config.");
  if (!process.env.LEAD_EMAIL) {
    // eslint-disable-next-line no-console
    console.warn("[lead] LEAD_EMAIL is niet gezet — val terug op config.contact.email:", to.join(", "));
  }

  const from = config?.mail?.fromAddress
    || process.env.MAIL_FROM_ADDRESS
    || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";

  const fullName = [firstName, lastName].filter(Boolean).join(" ").trim() || "(naam onbekend)";
  // Waar de lead vandaan komt: zuil of website (lib/herkomst.js, Dennis 23-12-2026).
  // Met de knop waarmee de bezoeker binnenkwam (?bron=, lib/herkomst.js), als die er is.
  const herkomst = herkomstMetBron(herkomstVan({ kanaal, config }), bron);
  const productName = config?.product?.name || "Verduurzamingsinzicht";
  const subject = subjectOverride || `Nieuwe contactaanvraag — ${fullName}`;

  const messageHtml = message
    ? escapeHtml(message).replace(/\r?\n/g, "<br/>")
    : "<em>(geen opmerkingen achtergelaten)</em>";

  const rows = [
    ["Voornaam", firstName],
    ["Achternaam", lastName],
    ["E-mailadres", email],
    ["Telefoonnummer", phone],
    ["Pagina", sourcePage || "(onbekend)"],
    ["Product", productName],
    ["Tenant", config?.brand?.name || config?.id || ""],
  ]
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#475569;white-space:nowrap;">${escapeHtml(k)}</td><td style="padding:4px 0;color:#0f172a;">${escapeHtml(v)}</td></tr>`)
    .join("");

  // Optional report-context section. Built by the route handler from
  // either client-supplied data (mid_report) or the saved order
  // (full_done). reportContext is an object with shape:
  //   {
  //     title: "Mid-rapport details" | "Bestelling: Volledig Rapport",
  //     rows: [ [label, value], ... ],   // simple key/value pairs
  //     downloadUrl?: string,            // shown as a "Bekijk rapport →" link
  //     advice?: string,                 // optional free-form text
  //   }
  // Wat de bezoeker wil (lib/rapport_wensen.js), boven de opmerkingen: dit is waar de
  // partner op belt, dus het hoort bovenaan en niet in de rapportgegevens.
  const wensRijen = wensenRijen(wensen);
  const wensenSection = wensRijen.length
    ? `
  <div style="margin:0 0 6px;font-weight:700;">Wensen van de klant</div>
  <div style="padding:10px 12px;background:#f7f7f7;border-radius:6px;border:1px solid #e5e7eb;margin:0 0 14px;"><table style="border-collapse:collapse;margin:0;">${wensRijen
        .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#475569;white-space:nowrap;vertical-align:top;">${escapeHtml(k)}</td><td style="padding:4px 0;color:#0f172a;font-weight:600;">${escapeHtml(v)}</td></tr>`)
        .join("")}</table></div>`
    : "";

  let reportSection = "";
  if (reportContext && (reportContext.rows?.length || reportContext.downloadUrl || reportContext.advice)) {
    const ctxRows = (reportContext.rows || [])
      .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
      .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#475569;white-space:nowrap;vertical-align:top;">${escapeHtml(k)}</td><td style="padding:4px 0;color:#0f172a;">${escapeHtml(v)}</td></tr>`)
      .join("");
    const link = reportContext.downloadUrl
      ? `<p style="margin:8px 0 0;"><a href="${escapeHtml(reportContext.downloadUrl)}" style="color:#1d4ed8;text-decoration:underline;">Bekijk rapport →</a></p>`
      : "";
    const advice = reportContext.advice
      ? `<div style="margin:8px 0 0;padding:10px 12px;background:#fff;border:1px solid #e5e7eb;border-radius:6px;color:#0f172a;font-size:13px;line-height:1.5;">${escapeHtml(reportContext.advice).replace(/\r?\n/g, "<br/>")}</div>`
      : "";
    reportSection = `
  <div style="margin:14px 0 0;font-weight:700;">${escapeHtml(reportContext.title || "Rapportgegevens")}</div>
  <div style="padding:10px 12px;background:#f7f7f7;border-radius:6px;border:1px solid #e5e7eb;">
    ${ctxRows ? `<table style="border-collapse:collapse;margin:0;">${ctxRows}</table>` : ""}
    ${link}
    ${advice}
  </div>`;
  }

  // GEEN TECHNISCHE REGELS ONDERAAN (vraag Dennis, 4 december 2026).
  // Hier stonden ip, userAgent en tenant. De partner heeft niets aan het ip-adres of de
  // browserregel, en `tenant` was de interne id uit de tenantconfig ("deenergieraadgever"
  // bij DER): een naam die niet meer klopt en die de partner niet kent. Het merk staat al
  // in de tabel bovenaan. `meta` wordt daarom niet meer aangenomen: een veld dat iemand
  // later toevoegt kan zo niet stil in de mail aan de partner belanden.

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.55;max-width:620px;">
  <h2 style="margin:0 0 8px;font-size:18px;">${escapeHtml(heading || "Nieuwe contactaanvraag")}</h2>
  <p style="margin:0 0 14px;color:#475569;">${escapeHtml(intro || "Iemand heeft via de website om contact gevraagd.")}</p>
  <div style="margin:0 0 4px;font-weight:700;">Herkomst</div>
  <div style="margin:0 0 14px;padding:8px 12px;background:#f7f7f7;border-radius:6px;border:1px solid #e5e7eb;font-weight:600;">${escapeHtml(herkomst)}</div>
  <table style="border-collapse:collapse;margin:0 0 16px;">${rows}</table>${wensenSection}
  <div style="margin:0 0 6px;font-weight:700;">${wensRijen.length ? "Aanvullende vragen of opmerkingen" : "Opmerkingen"}</div>
  <div style="padding:10px 12px;background:#f7f7f7;border-radius:6px;border:1px solid #e5e7eb;">${messageHtml}</div>${reportSection}
  <p style="margin:18px 0 0;color:#94a3b8;font-size:12px;">U kunt direct op deze e-mail antwoorden — het Reply-To adres is ingesteld op het e-mailadres van de aanvrager.</p>
</div>`;

  // Resend supports up to 40MB of attachments per email.
  // BCC via MAIL_BCC_ADDRESSES (komma-gescheiden) — zelfde variabele als
  // de rapport-mail, zodat de eigenaar meeleest zonder in het To:-veld
  // zichtbaar te zijn voor het team.
  // De tekstversie is niet voor de lezer maar voor de CRM-import van de partner: zie
  // lib/gegevensblok.js. Een mailclient toont de HTML-versie; een parser leest text/plain.
  // Zo mag de opmaak hierboven veranderen zonder dat die import stilvalt.
  const text = [
    "Nieuwe contactaanvraag via " + (config?.brand?.name || config?.id || "de website") + ".",
    "De opgemaakte versie van deze mail staat in de HTML-bijlage van dit bericht.",
    "",
    // Boven het gegevensblok, niet erin: de veldenlijst daarvan is een afspraak met de
    // centrale dienst (lib/gegevensblok.js).
    "HERKOMST",
    herkomst,
    "",
    gegevensblok({
      Soort: "lead",
      // Leeg: deze runtime mailt de lead voordat de centrale dienst hem een nummer geeft.
      // Matchen gebeurt op het e-mailadres.
      Nummer: "",
      Naam: fullName === "(naam onbekend)" ? "" : fullName,
      "E-mail": email,
      Telefoon: phone,
      Adres: adres,
      Partner: config?.id || "",
      Bron: sourcePage,
      Aangemaakt: new Date().toISOString(),
    }),
  ].join("\n");

  const sendArgs = {
    from,
    to,
    subject,
    html,
    text,
    replyTo: email,
  };
  const bcc = parseBccAddresses();
  if (bcc.length) sendArgs.bcc = bcc;
  if (Array.isArray(attachments) && attachments.length) {
    sendArgs.attachments = attachments
      .filter((a) => a && a.filename && a.content)
      .map((a) => ({
        filename: a.filename,
        content: Buffer.isBuffer(a.content) ? a.content.toString("base64") : String(a.content),
      }));
  }

  return sendArgs;
}

/** Verstuurt wat bouwLeadMail() heeft samengesteld. */
export async function sendLeadEmail(opties) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY ontbreekt.");

  const sendArgs = bouwLeadMail(opties);
  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send(sendArgs);

  if (error) {
    throw new Error(`Lead mail verzenden mislukt via Resend: ${error.message || "unknown error"}`);
  }
}

// ---------------------------------------------------------------------------
// Bestelmelding aan de partner
//
// WAAROM DEZE MAIL BESTAAT
// Een partner die zijn CRM vult uit onze mails kreeg bij een rapportkoop alleen een blind copy
// van de mail aan de klant (MAIL_BCC_ADDRESSES): een brief met een downloadlink en een pdf, nooit
// ontworpen om geparsed te worden. Een import daarop bouwen is bouwen op toeval, en die tekst
// verandert juist zodra de huisstijl komt.
//
// Dit is daarom een eigen melding, in hetzelfde formaat als de leadmail: een tabel voor de lezer
// en het blok uit lib/gegevensblok.js voor de machine. Een koppelvlak in plaats van twee, en de
// mail aan de klant blijft vrij om mooier te worden.
//
// Bewust GEEN rapportinhoud en geen downloadlink: dit gaat over wie er besteld heeft, niet over
// wat erin staat. Wie meeleest met de rapporten houdt daarvoor de BCC.
//
// Opt-in via BESTEL_MELDING_EMAIL (komma-gescheiden). Staat die env-var niet, dan gebeurt er
// niets -- tenants die hem niet zetten merken van deze code helemaal niets.
// ---------------------------------------------------------------------------

function parseBestelMeldingAdressen() {
  return String(process.env.BESTEL_MELDING_EMAIL || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

export function bestelMeldingAan() {
  return parseBestelMeldingAdressen().length > 0;
}

/**
 * Mag deze bestelling gemeld worden bij de partner?
 *
 * TWEE GEVALLEN WAARIN HET MAG, EN VERDER NIET
 * 1. Er is betaald. Dan is dit een zakelijke registratie van een transactie, en die hoort
 *    bij de partner die hem factureert.
 * 2. De klant gaf toestemming om zijn gegevens met de partner te delen.
 *
 * WAAROM DEZE GRENS ER IS
 * Op een tenant waar het volledige rapport GRATIS is, is een "bestelling" niets anders dan
 * een rapportaanvraag. De melding zou dan naam, e-mailadres en adres sturen van iemand die
 * net in beeld las: "Zonder vinkje krijgt u het rapport net zo goed en gaan uw gegevens
 * niet naar hen toe." Precies dezelfde belofte die de leadmail sinds 29 oktober 2026
 * nakomt -- en zonder deze functie zou de bestelmelding hem via een andere deur breken.
 *
 * Een adviseur die zelf een rapport aanvraagt valt hier ook buiten: geen betaling, geen
 * vinkje. Dat is goed, want die werkt bij de partner; die hoeft het zichzelf niet te melden.
 */
export function bestelmeldingMag(order) {
  const bedrag = Number(order?.amount_eur);
  const betaald = Number.isFinite(bedrag) && bedrag > 0 && order?.payment?.status !== "op_rekening";
  if (betaald) return true;
  return order?.source_meta?.toestemming === true;
}

/**
 * Stelt de bestelmelding samen. Puur, zonder netwerk, net als bouwLeadMail().
 */
export function bouwBestelMelding({ order, config }) {
  const to = parseBestelMeldingAdressen();
  if (!to.length) throw new Error("bouwBestelMelding: BESTEL_MELDING_EMAIL ontbreekt.");

  const merk = config?.brand?.name || config?.id || "";
  const productNaam = config?.product?.name || "Volledig Verduurzamingsinzicht";
  const from = config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS
    || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  const adres = adresVanOrder(order);
  const bedrag = Number(order?.amount_eur);
  const bedragTekst = Number.isFinite(bedrag) ? "EUR " + bedrag.toFixed(2).replace(".", ",") : "";

  const rijen = [
    ["Ordernummer", order?.id || ""],
    ["Product", productNaam],
    ["Adres", adres],
    ["E-mailadres", order?.email || ""],
    ["Bedrag", bedragTekst],
    ["Bron", order?.source_meta?.source || ""],
    ["Tenant", merk],
  ]
    .filter(([, v]) => String(v || "").trim() !== "")
    .map(([k, v]) => '<tr><td style="padding:4px 12px 4px 0;color:#475569;white-space:nowrap;">'
      + escapeHtml(k) + '</td><td style="padding:4px 0;color:#0f172a;">' + escapeHtml(v) + "</td></tr>")
    .join("");

  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.55;max-width:620px;">'
    + '<h2 style="margin:0 0 8px;font-size:18px;">Nieuwe bestelling</h2>'
    + '<p style="margin:0 0 14px;color:#475569;">Iemand heeft een ' + escapeHtml(productNaam)
    + " besteld" + (adres ? " voor " + escapeHtml(adres) : "") + ".</p>"
    + '<table style="border-collapse:collapse;margin:0 0 16px;">' + rijen + "</table>"
    + "</div>";

  const text = [
    "Nieuwe bestelling via " + (merk || "de website") + ".",
    "",
    gegevensblok({
      Soort: "bestelling",
      Nummer: order?.id ? BESTEL_VOORVOEGSEL + order.id : "",
      // Een bestelling vraagt geen naam en geen telefoonnummer; alleen een e-mailadres. Die
      // velden blijven dus leeg -- en dat is precies waarom er op het e-mailadres gematcht wordt.
      Naam: "",
      "E-mail": order?.email,
      Telefoon: "",
      Adres: adres,
      Partner: config?.id || "",
      Bron: order?.source_meta?.source,
      Aangemaakt: order?.created_at || new Date().toISOString(),
    }),
  ].join("\n");

  return {
    from,
    to,
    subject: ("Nieuwe bestelling - " + (adres || order?.id || "")).trim(),
    html,
    text,
  };
}

/**
 * Verstuurt de bestelmelding. Gooit nooit: een mislukte melding mag de oplevering niet omgooien.
 */
export async function sendBestelMelding({ order, config }) {
  if (!bestelMeldingAan()) return { sent: false, reason: "no_recipients" };
  if (!bestelmeldingMag(order)) return { sent: false, reason: "geen_toestemming_en_niet_betaald" };
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { sent: false, reason: "no_api_key" };
  try {
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send(bouwBestelMelding({ order, config }));
    if (error) return { sent: false, reason: error.message || "resend_error" };
    return { sent: true };
  } catch (e) {
    return { sent: false, reason: e?.message || String(e) };
  }
}

// ---------------------------------------------------------------------------
// Operationele alerts
//
// Opt-in via ORDER_ALERT_ADDRESSES (komma-gescheiden). Staat die env-var niet,
// dan gebeurt er niets — tenants die hem niet zetten merken van deze code
// helemaal niets.
//
// Waarom dit bestaat: bij een tenant die achteraf factureert is er geen
// betaling meer die bevestigt dat er een aanvraag liep. Mislukt het renderen
// of mailen, dan bleef dat hangen als orderstatus en zag niemand het. De BCC
// op de rapportmail dekt alleen het geval dat het wél goed ging.
// ---------------------------------------------------------------------------

function parseAlertAddresses() {
  return String(process.env.ORDER_ALERT_ADDRESSES || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

export function orderAlertsEnabled() {
  return parseAlertAddresses().length > 0;
}

const ALERT_KINDS = {
  requested: { label: "Aanvraag ontvangen", tone: "#0f766e" },
  failed: { label: "Aanvraag MISLUKT", tone: "#b91c1c" },
};

/**
 * Verstuur een korte operationele mail over één order. Gooit nooit: een
 * mislukte alert mag de orderverwerking niet omgooien.
 *
 * kind: "requested" | "failed"
 */
export async function sendOrderAlertEmail({ kind, order, config, extra = {} }) {
  const to = parseAlertAddresses();
  if (!to.length) return { sent: false, reason: "no_recipients" };

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { sent: false, reason: "no_api_key" };

  const meta = ALERT_KINDS[kind] || ALERT_KINDS.requested;
  const brand = config?.brand?.name || config?.id || "OpenVerduurzamen";
  const addr = order?.address || {};
  const addressLine = [addr.postalcode, addr.housenumber, addr.houseletter, addr.houseaddition]
    .filter(Boolean)
    .join(" ");

  const rows = [
    ["Status", meta.label],
    ["Order", order?.id || "—"],
    ["Adres", addressLine || "—"],
    ["E-mail klant", order?.email || "—"],
    ["Aangevraagd door", order?.source_meta?.internal_user || "—"],
    ["Bron", order?.source_meta?.source || "—"],
    ["Tijd", new Date().toISOString()],
  ];
  if (extra.error) rows.push(["Foutmelding", String(extra.error).slice(0, 500)]);
  if (extra.step) rows.push(["Laatste stap", String(extra.step)]);

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.6;max-width:640px;">
  <p style="margin:0 0 4px;font-weight:700;color:${meta.tone};">${meta.label}</p>
  <p style="margin:0 0 14px;color:#475569;font-size:13px;">${brand} — automatisch bericht, niet beantwoorden.</p>
  <table style="border-collapse:collapse;font-size:13px;">
    ${rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:3px 14px 3px 0;color:#64748b;vertical-align:top;">${k}</td><td style="padding:3px 0;"><b>${String(v)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")}</b></td></tr>`
      )
      .join("")}
  </table>
</div>`;

  try {
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send({
      from: config?.mail?.fromAddress || `${brand} <no-reply@openverduurzamen.nl>`,
      to,
      subject: `[${brand}] ${meta.label} — ${addressLine || order?.id || ""}`.trim(),
      html,
    });
    if (error) return { sent: false, reason: error.message || "resend_error" };
    return { sent: true };
  } catch (e) {
    return { sent: false, reason: e?.message || String(e) };
  }
}

/**
 * Stelt de mail samen voor een bestelling die niet geleverd kon worden.
 *
 * WAAROM DEZE MAIL BESTAAT
 * Een klant die betaalde en geen rapport kreeg, hoorde niets. De afrondpagina
 * toont wel een foutmelding, maar die pagina zegt zelf dat je hem mag sluiten
 * -- en wie dat deed, bleef met een afschrijving en zonder bericht zitten.
 *
 * Puur, zonder netwerk, net als bouwLeadMail(): zo is het samenstellen na te
 * rekenen zonder de Resend-SDK na te bootsen. Dat doet hier extra ter zake,
 * want in deze mail staat een mededeling over geld.
 *
 * `terugbetaling` bepaalt wat er over het bedrag gezegd wordt. Is het geld
 * werkelijk terug, dan staat dat er; is dat mislukt, dan belooft de mail niets
 * maar vraagt hij de klant contact op te nemen. Een belofte die niet
 * waargemaakt is, is erger dan geen belofte.
 */
export function bouwMislukteOrderMail({ order, config, terugbetaling = null }) {
  const to = String(order?.email || "").trim();
  if (!to) throw new Error("bouwMislukteOrderMail: order.email ontbreekt.");

  const merk = config?.brand?.name || config?.id || "OpenVerduurzamen";
  const productNaam = config?.product?.name || "Volledig Verduurzamingsinzicht";
  const from =
    config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  const telefoon = config?.contact?.phone || "";
  const email = config?.contact?.email || "";
  const adres = order?.address || {};
  const adresRegel = [adres.postalcode, adres.housenumber, adres.houseletter, adres.houseaddition]
    .filter(Boolean)
    .join(" ");

  // Wat we over het geld zeggen. Alleen de eerste variant is een mededeling;
  // de andere twee zijn een vraag aan de klant.
  const bedrag = Number(order?.amount_eur);
  const bedragTekst = Number.isFinite(bedrag) ? `&euro;&nbsp;${bedrag.toFixed(2).replace(".", ",")}` : "het betaalde bedrag";
  let geldAlinea;
  // Let op de volgorde: alleen een BEKEND bedrag van nul telt hier. Is het
  // bedrag onbekend (NaN), dan weten we niet of er is betaald en blijven de
  // takken hieronder gelden -- "niets in rekening gebracht" zou dan een
  // bewering zijn die we niet kunnen waarmaken.
  if (order?.payment?.status === "op_rekening" || (Number.isFinite(bedrag) && bedrag <= 0)) {
    // Er is niets afgerekend, dus er valt niets terug te betalen. Twee
    // gevallen: de overdracht via een partner (die factureert achteraf), en
    // een bestelling zonder bedrag -- de interne route, waar het rapport bij
    // de dienstverlening hoort.
    //
    // Dat tweede geval stond hier niet. Een mislukte aanvraag via de tool
    // kwam daardoor in de laatste tak terecht en mailde de klant: "U krijgt
    // EUR 0,00 terug. Neem contact met ons op, dan zorgen wij daarvoor."
    // Gezien in een echte mail op 19 oktober 2026. Dat is geen troost maar
    // een raadsel: het nodigt uit tot bellen over een bedrag dat niet
    // bestaat, op het moment dat er al iets is misgegaan.
    geldAlinea = `<p><strong>Voor deze bestelling wordt niets in rekening gebracht.</strong></p>`;
  } else if (terugbetaling?.gelukt) {
    geldAlinea =
      `<p><strong>Het bedrag van ${bedragTekst} is aan u terugbetaald.</strong> ` +
      `Afhankelijk van uw bank staat het binnen enkele werkdagen op uw rekening.</p>`;
  } else if (terugbetaling?.gepoogd) {
    geldAlinea =
      `<p><strong>U krijgt ${bedragTekst} terug.</strong> De automatische terugbetaling is niet gelukt, ` +
      `dus wij regelen dit met de hand. Neemt u contact op als u binnen vijf werkdagen niets heeft gezien?</p>`;
  } else {
    geldAlinea =
      `<p><strong>U krijgt ${bedragTekst} terug.</strong> Neem contact met ons op, dan zorgen wij daarvoor.</p>`;
  }

  const contactRegel =
    telefoon || email
      ? `<p>U kunt ons bereiken via ${[telefoon, email ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>` : null]
          .filter(Boolean)
          .join(" of ")}. Houd uw ordernummer bij de hand.</p>`
      : "<p>Neem contact met ons op via de contactgegevens op onze website. Houd uw ordernummer bij de hand.</p>";

  const html = [
    `<p>Beste klant,</p>`,
    `<p>Het is ons niet gelukt om uw ${escapeHtml(productNaam)} op te leveren${adresRegel ? ` voor ${escapeHtml(adresRegel)}` : ""}. Onze excuses daarvoor.</p>`,
    geldAlinea,
    contactRegel,
    `<p style="color:#555">Ordernummer: ${escapeHtml(order?.id || "onbekend")}</p>`,
    `<p>Met vriendelijke groet,<br/>${escapeHtml(merk)}</p>`,
  ].join("\n");

  return {
    from,
    to: [to],
    ...(parseBccAddresses().length ? { bcc: parseBccAddresses() } : {}),
    subject: `${productNaam} - bestelling niet geleverd (${order?.id || ""})`.trim(),
    html,
  };
}

/** Verstuurt wat bouwMislukteOrderMail() heeft samengesteld. */
export async function sendMislukteOrderEmail(opties) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY ontbreekt.");

  const sendArgs = bouwMislukteOrderMail(opties);
  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send(sendArgs);
  if (error) {
    throw new Error(`Mail 'niet geleverd' versturen mislukt via Resend: ${error.message || "unknown error"}`);
  }
}


// ---------------------------------------------------------------------------
// Het snelle rapport naar de bezoeker zelf, vanaf de zuil in de winkel
// (feedback WoonWijzerWinkel, 24 november 2026).
//
// Op de website downloadt de bezoeker het snelle rapport. Op de zuil kan dat niet: het
// bestand zou op de schijf van de zuil belanden, bij de volgende bezoeker. Daar vult hij
// hetzelfde formulier in, en gaat het rapport als pdf naar het e-mailadres dat hij net
// opgaf. Alleen dat adres: geen cookie, want de zuil is een gedeeld scherm.
// ---------------------------------------------------------------------------
export function bouwSnelRapportMail({ to, pdfBuffer, filename, config, addressLine, kanaal = "kiosk" }) {
  const merk = config?.brand?.name || "OpenVerduurzamen";
  const from = config?.mail?.fromAddress || process.env.MAIL_FROM_ADDRESS || "OpenVerduurzamen <no-reply@openverduurzamen.nl>";
  const adres = String(addressLine || "").trim();
  const contact = config?.mail?.contactLine ? `<p>${config.mail.contactLine}</p>` : "";
  const groet = escapeHtml(config?.mail?.signOff || `Met vriendelijke groet,\n${merk}`).replace(/\n/g, "<br/>");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937;">
<p>Goedendag,</p>
<p>Hierbij uw snelle verduurzamingsinzicht${adres ? ` voor <strong>${escapeHtml(adres)}</strong>` : ""} als pdf-bijlage, zoals u het ${kanaal === "kiosk" ? "in de winkel" : "op de website"} hebt bekeken.</p>
<p>Het advies is een inschatting en een startpunt. Voor vragen, offertes en een vrijblijvend adviesgesprek kunt u terecht bij ${escapeHtml(merk)}.</p>
${contact}
<p>${groet}</p>
</div>`;
  return {
    from,
    to,
    subject: `Uw snelle verduurzamingsinzicht${adres ? ` – ${adres}` : ""}`,
    html,
    attachments: [{ filename, content: Buffer.isBuffer(pdfBuffer) ? pdfBuffer.toString("base64") : pdfBuffer }],
  };
}

export async function sendSnelRapportEmail(opties) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY ontbreekt.");
  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send(bouwSnelRapportMail(opties));
  if (error) throw new Error(`Mail verzenden mislukt via Resend: ${error.message || "unknown error"}`);
}
