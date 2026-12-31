// @openverduurzamen/tenant-runtime — entrypoint
//
// Usage from a tenant app:
//
//   import { createTenantApp } from "@openverduurzamen/tenant-runtime";
//   import config from "./tenant.config.js";
//
//   const app = createTenantApp(config);
//   app.listen(process.env.PORT || 3000);
//
// One Render service = one tenant. No host-based routing, no per-tenant
// env-var suffixing. The tenant identity is implicit: it's whichever
// service this code is running inside.

import express from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { Agent, fetch as undiciFetch } from "undici";

import {
  initOrdersStore,
  createOrder,
  getOrderById,
  getOrderByPaymentId,
  updateOrder,
  mergeOrder,
  buildOrderPublicView,
  newOrderId,
  newOrderToken,
  listOrders,
} from "./lib/orders_store.js";
import { createMolliePayment, getMolliePayment, mollieTestmodus, refundMolliePayment } from "./lib/mollie_client.js";
import { htmlToPdfBuffer } from "./lib/pdfbolt_client.js";
import { Resend } from "resend";
import { runtimeVersie } from "./lib/runtime_versie.js";
import { adviesAanvraagMail, losRapportHtml } from "./lib/advies_aanvraag.js";
import { sendReportEmail, sendSnelRapportEmail, sendLeadEmail, sendOrderAlertEmail, orderAlertsEnabled, sendMislukteOrderEmail, sendBestelMelding, bestelMeldingAan } from "./lib/mail_client.js";
import { initPrefillStore, createPrefillSession, getPrefillSession, updatePrefillSession, findPrefillSession } from "./lib/prefill_store.js";
import {
  overdrachtAan, sleutelUitVerzoek, sleutelKlopt, terugHosts, valideerOverdracht, maskeerEmail,
  webhookAan, bouwMelding, verstuurMelding, OVERDRACHT_DOELLABELS,
} from "./lib/overdracht.js";
import { initFeedbackStore, appendFeedback, listFeedback, feedbackStats } from "./lib/feedback_store.js";
import { centraalAan, kiesTeMelden, meldBestelling, meldLead, meldPostcode } from "./lib/centraal.js";
import { rapportprofiel } from "./lib/rapportprofiel.js";
import { legPostcodeVast, leesPostcodes, postcodeOverzicht, alsCsv, normaliseerPostcode } from "./lib/postcode_log.js";
import { telGebeurtenis, leesTelling, maandOverzicht, maandOverzichtCsv, maakDoneWaarnemer } from "./lib/maandtelling.js";
import { alleenScenario, leadPdfHtml } from "./lib/pdf_opmaak.js";
import { ALLE_SCENARIOS, rapportVragenAan, rapportVragen, rapportVragenBronnen, opvolging, contactToestemming, toestemmingStand, leesRapportWensen, toestemmingUitWensen, toestemmingsTekstUitWensen, gesprekInDienstAan } from "./lib/rapport_wensen.js";
import { uniformeLeadTitel } from "./lib/lead_titel.js";
import { labelaarRapportInstelling, labelaarRapportPubliek, leesLabelaarAanvraag, bouwLabelaarKlantMail, bouwLabelaarDeelMail, verstuurLabelaarMail, labelaarPdfHtml } from "./lib/labelaar_rapport.js";
import {
  getCurrentMonthUsage,
  incrementInternalQuota,
  readQuotaState,
  getQuotaMax,
  getDagGebruik,
  getDagGebruikVoorAccount,
  getMaandGebruikVoorAccount,
  verhoogDagteller,
  verhoogAccountteller,
} from "./lib/internal_quota.js";
import { leesOpvolgpartners, opvolgpartnerVoor, configVoorPartner } from "./lib/opvolgpartners.js";
import { klantlinkAan, klantlinkInstellingen, maakKlantlinkOpslag, controleerAdres, klantTeksten, adviseurWeergave, uitnodigingTekst, whatsappUrl, telefoonVoorWhatsapp, leesScenarioSamenvatting } from "./lib/klantlinks.js";
import { dossierNummer, bouwUitnodigingMail, bouwKlantBevestiging, bouwAdviseurKopie } from "./lib/klantlink_mail.js";
import { leesBestedingsruimteGebruikers, leesBestedingsruimteUit, bestedingsruimteAan, bestedingsruimteVoorIedereen } from "./lib/bestedingsruimte_gebruikers.js";
import { leesGastlogins, teltSnel, teltVolledig, teltUitleg, limietTekst, tegoedStand, volgendeMaandTekst } from "./lib/gastlogins.js";
import { maakSnelheidsgrens } from "./lib/snelheidsgrens.js";
import { configVoorVerzoek, configVoorVariant, betaalVoorAdvies, betaalVoorRapport } from "./lib/varianten.js";
import { nieuwAdviesId, nieuwAdviesToken, maakAdviesOrder, adviesOrder, wijzigAdviesOrder, tokenKlopt, statusUitMollie, publiekeAdviesView, leesAdviesStroom } from "./lib/advies_orders.js";

// ---------------------------------------------------------------------------
// Long-running fetch dispatcher for the report-api render call.
// ---------------------------------------------------------------------------
const LONG_FETCH_HARD_CAP_MS = Number(process.env.FULL_APP_RENDER_TIMEOUT_MS || 1500000);

// Hoeveel bestellingen de herstelronde per keer bij de centrale database
// meldt. Drie aanroepen per bestelling, dus bij een achterstand loopt een
// ronde anders vol; de volgende ronde pakt de rest.
const CENTRAAL_PER_RONDE = Number(process.env.CENTRAAL_PER_RONDE || 25);
const longFetchAgent = new Agent({
  connect: { timeout: 20000 },
  headersTimeout: 0,
  bodyTimeout: 0,
  keepAliveTimeout: 60000,
  keepAliveMaxTimeout: LONG_FETCH_HARD_CAP_MS,
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// De map van de runtime zelf. Hieronder staat `templates/`, met de sjablonen
// die ELKE tenant krijgt zolang hij er geen eigen versie van meelevert -- nu
// alleen de privacyverklaring. Zie de toelichting bij `templates.privacy`.
const RUNTIME_DIR = path.dirname(fileURLToPath(import.meta.url));

function nowIso() { return new Date().toISOString(); }

function fillTemplate(text, vars = {}) {
  let out = String(text || "");
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{{${k}}}`).join(String(v ?? ""));
  }
  return out;
}

/**
 * De partij die de bezoeker opvolgt, als dat een ANDER is dan de tenant zelf.
 *
 * Bij OpenVerduurzamen is dat WoonWijzerWinkel: de bezoeker geeft toestemming
 * om zijn gegevens met hen te delen. Bij een tenant zonder `adviesPartner`
 * gaat er niets naar buiten, en dan hoort de privacyverklaring dat ook niet te
 * beweren. Vandaar null in plaats van "val terug op de merknaam": die
 * terugval is goed voor een zin in het contactvenster, maar fout in een
 * verklaring over doorgifte.
 */
function opvolgPartner(config) {
  const partner = String(config?.report?.adviesPartner || "").trim();
  if (!partner) return null;
  if (partner.toLowerCase() === String(config?.brand?.name || "").trim().toLowerCase()) return null;
  return partner;
}

function htmlVeilig(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function privacyVars(config) {
  const partner = opvolgPartner(config);
  const p = htmlVeilig(partner || "");
  // Mollie staat er alleen als deze tenant ook werkelijk kan innen. De
  // Energie Raadgever factureert achteraf en heeft geen Mollie-sleutel; daar
  // zou de regel een verwerking noemen die niet plaatsvindt.
  const mollie = Boolean(String(process.env.MOLLIE_API_KEY || "").trim());
  return {
    PRIVACY_PARTNER_ROW: partner
      ? `<tr><td>${p}</td><td>uw naam, e-mailadres, telefoonnummer, het adres en het snelle rapport</td>` +
        `<td>opvolging — <strong>alleen</strong> als u daar toestemming voor geeft</td></tr>`
      : "",
    PRIVACY_PARTNER_BULLET: partner
      ? `<li><strong>Het rapport met onze partner bespreken.</strong> Als u daar bij de aanvraag ` +
        `toestemming voor geeft, ontvangt ${p} uw gegevens en neemt contact met u op. ` +
        `Grondslag: uw toestemming, die u altijd kunt intrekken.</li>`
      : `<li><strong>Niet doorgeven aan derden voor opvolging.</strong> Uw contactgegevens gaan ` +
        `niet naar een andere partij om u te benaderen.</li>`,
    PRIVACY_MOLLIE_ROW: mollie
      ? `<tr><td>Mollie</td><td>uw betaalgegevens en het bedrag</td><td>de betaling van het ` +
        `volledige rapport afhandelen</td></tr>`
      : "",
  };
}

function templateVars(config, extra = {}) {
  return {
    TENANT_ID: config?.id || "",
    TENANT_NAME: config?.brand?.name || "",
    TENANT_LEGAL_NAME: config?.brand?.legalName || config?.brand?.name || "",
    TENANT_ACCENT: config?.brand?.accentColor || "",
    TENANT_LOGO: config?.brand?.logoPath ? `/assets/${String(config.brand.logoPath).replace(/^\/+/, "")}` : "",
    TENANT_PHONE: config?.contact?.phone || "",
    TENANT_EMAIL: config?.contact?.email || "",
    TENANT_WEBSITE: config?.contact?.website || "",
    TENANT_ADDRESS: [config?.contact?.address1, config?.contact?.address2]
      .map((s) => String(s || "").trim()).filter(Boolean).join(", "),
    // De drie plekken in de gedeelde privacyverklaring die per tenant
    // verschillen. fillTemplate() kent geen "als", dus wat voorwaardelijk is
    // wordt hier uitgerekend en als kant-en-klaar stukje html doorgegeven.
    //
    // Ze staan hier en niet in de sjabloon omdat een privacyverklaring geen
    // dingen mag beweren die voor deze tenant niet gebeuren: een tenant die
    // niet doorgeeft aan een opvolgpartij hoort die regel niet te hebben, en
    // een tenant zonder Mollie-sleutel int geen betalingen.
    ...privacyVars(config),
    // Mag deze tenant een energielabel als PDF laten uploaden? Leeg betekent
    // nee. Hiermee kan het formulier het uploadvak verbergen in plaats van het
    // te tonen en daarna een 403 te vangen.
    //
    // Dit is NIET de afscherming: die zit in de report-api, die zonder de vlag
    // weigert. Dit is alleen de nette vorm -- een knop die niet werkt hoort er
    // niet te staan.
    LABEL_PDF_UPLOAD: extra.labelPdfUpload === true ? "1" : "",
    // Idem voor het .epa-bestand van een adviseur (de 0-meting). Zelfde vorm,
    // zelfde bedoeling: het vak verbergen in plaats van het te tonen en
    // daarna te laten mislukken.
    EPA_UPLOAD: extra.epaUpload === true ? "1" : "",
    PRODUCT_NAME: config?.product?.name || "Volledig Verduurzamingsinzicht",
    TERMS_PATH: config?.product?.termsPath || "/algemene-voorwaarden.html",
    ...extra,
  };
}

function safeAssetPath(assetsDir, requestedPath) {
  if (!assetsDir) return null;
  const cleaned = String(requestedPath || "").replace(/^\/+/, "");
  if (!cleaned) return null;
  const abs = path.normalize(path.join(assetsDir, cleaned));
  if (!abs.startsWith(path.normalize(assetsDir + path.sep))) return null;
  return fs.existsSync(abs) ? abs : null;
}

function readFileIfExists(p) {
  if (!p) return null;
  try { return fs.existsSync(p) ? fs.readFileSync(p, "utf-8") : null; } catch { return null; }
}

function logOrderPhase(orderId, phase, meta = {}) {
  const safeMeta = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined));
  console.log(`[tenant-runtime][${orderId}] ${phase}${Object.keys(safeMeta).length ? ` ${JSON.stringify(safeMeta)}` : ''}`);
}

function normalizeAddressInput(input = {}) {
  return {
    postalcode: String(input.postalcode || "").toUpperCase().replace(/\s+/g, ""),
    housenumber: String(input.housenumber || "").trim(),
    houseaddition: String(input.houseaddition || "").trim(),
  };
}

/**
 * Het adres als één regel, voor een mailonderwerp, een kop of een
 * bestandsnaam.
 *
 * Stond als geneste functie binnen de contactroute, en was daardoor nergens
 * anders te gebruiken: de pdf-route van het snelle rapport had hem nodig en
 * kreeg stil `undefined` -- iets wat `node --check` niet ziet en pas bij de
 * eerste aanroep omvalt. Hier staat hij op modulehoogte, zodat beide
 * ingangen hetzelfde adres opschrijven.
 */
function formatAddress(addr) {
  if (!addr || typeof addr !== "object") return "";
  if (addr.addr_line) return String(addr.addr_line);
  const num = [addr.housenumber, addr.houseaddition].filter(Boolean).map(String).map((s) => s.trim()).join("");
  return [addr.postalcode, num].filter(Boolean).join(" ").trim();
}

function validateEmail(email) { return /^.+@.+\..+$/.test(String(email || "").trim()); }

function validateConfirmedDataBasic(data = {}) {
  const errors = {};
  const soort = String(data.soort_woning || "").trim();
  const label = String(data.energy_label || "").trim();
  const buildYear = Number(data.build_year);
  const floorArea = Number(data.floor_area_m2);
  const currentYear = new Date().getFullYear();
  if (!soort) errors.soort_woning = "Kies het soort woning.";
  if (!Number.isInteger(buildYear) || buildYear < 1800 || buildYear > currentYear) {
    errors.build_year = `Vul een geldig bouwjaar in tussen 1800 en ${currentYear}.`;
  }
  if (!Number.isFinite(floorArea) || floorArea < 10 || floorArea > 1000) {
    errors.floor_area_m2 = "Vul een geldig woonoppervlak in tussen 10 en 1000 m².";
  }
  if (!label) errors.energy_label = "Kies het huidige energielabel.";
  return errors;
}

// Grenzen op publiek bereikbare invoer. confirmed_data komt uit een formulier
// en belandt ook op de order, dus het mag niet onbeperkt groeien. Ruim boven
// wat het formulier stuurt (elf velden), zodat een nieuw veld er vanzelf
// doorheen komt.
const MAX_CONFIRMED_VELDEN = 40;
const MAX_CONFIRMED_TEKST = 200;
const MAX_CONFIRMED_LIJST = 50;

/**
 * confirmed_data klaarmaken voor de report-api en voor de order.
 *
 * WAAROM HIER GEEN EIGEN LIJST MEER STAAT
 * Dit was een handmatige witte lijst, en de kop van
 * test/confirmed_data_doorgifte.test.js legt uit waarom dat misging: wat er
 * niet in stond viel stil weg. Het snelle rapport geeft de body ongewijzigd
 * door, het volledige loopt langs deze functie -- dus kreeg dezelfde woning
 * twee rapporten die van elkaar verschilden. Twee keer gerepareerd door een
 * veld toe te voegen, ligging_appartement en verduurzamingsdoel, en beide
 * keren pas nadat het verschil al in rapporten zat.
 *
 * Een tweede lijst bijhouden is de fout; de beste manier om twee lijsten
 * synchroon te houden is er één hebben. De report-api bepaalt welke velden
 * bestaan en welke waarden mogen: validateConfirmedData() toetst tegen
 * lib/allowed.js, normaliseert bouwjaar en oppervlak, ontdubbelt de
 * maatregelen, en wijst af met veldfouten. Een veld dat daar bij komt
 * bereikt het volledige rapport nu vanzelf, en een onbekend veld geeft een
 * 400 in plaats van stilte.
 *
 * Wat hier overblijft is wat déze kant nodig heeft en de report-api niet kan
 * weten: het is publiek bereikbare invoer die ook bewaard wordt, dus begrensd
 * in aantal en omvang. Verder niets interpreteren.
 */
function normalizeConfirmedDataInput(data = {}) {
  const uit = {};
  let velden = 0;
  for (const [sleutel, waarde] of Object.entries(data || {})) {
    if (waarde === null || waarde === undefined || waarde === "") continue;
    if (++velden > MAX_CONFIRMED_VELDEN) break;
    if (Array.isArray(waarde)) {
      const lijst = Array.from(
        new Set(waarde.filter((x) => typeof x === "string" || typeof x === "number").map((x) => String(x).trim().slice(0, MAX_CONFIRMED_TEKST))),
      ).filter(Boolean);
      if (lijst.length) uit[sleutel] = lijst.slice(0, MAX_CONFIRMED_LIJST);
      continue;
    }
    // EEN PLATTE TABEL VAN GETALLEN MAG WEL, en zonder dit viel er stil een
    // veld weg. `isolatiedikte_mm` is zo'n tabel: { dakisolatie: 120 }. Die
    // vorm is geen lijst en geen tekst, dus hij belandde hier en werd
    // overgeslagen -- het snelle rapport (dat de body ongewijzigd doorgeeft)
    // rekende mét de opgegeven dikte en het volledige zonder. Precies het
    // verschil dat deze functie niet meer hoort te maken; zie de kop
    // hierboven en test/confirmed_data_doorgifte.test.js.
    //
    // Alleen één niveau diep en alleen getallen: dat is wat de report-api in
    // dit veld toelaat (lib/confirmed_data.js), en het houdt de order klein.
    if (typeof waarde === "object") {
      const tabel = {};
      let sleutels = 0;
      for (const [k, v] of Object.entries(waarde)) {
        if (++sleutels > MAX_CONFIRMED_LIJST) break;
        const getal = Number(v);
        if (v === null || v === "" || !Number.isFinite(getal)) continue;
        tabel[String(k).trim().slice(0, MAX_CONFIRMED_TEKST)] = getal;
      }
      if (Object.keys(tabel).length) uit[sleutel] = tabel;
      continue;
    }
    if (typeof waarde === "number" || typeof waarde === "boolean") {
      uit[sleutel] = waarde;
      continue;
    }
    const tekst = String(waarde).trim().slice(0, MAX_CONFIRMED_TEKST);
    if (!tekst) continue;
    // Een formulier levert getallen als tekst aan ("10"). Dat als getal
    // bewaren houdt de order leesbaar, en het is typewerk zonder kennis van
    // veldnamen -- precies wat hier wél thuishoort. Alleen als de tekst
    // exact terugkomt, zodat "007" een string blijft en geen 7 wordt.
    uit[sleutel] = String(Number(tekst)) === tekst ? Number(tekst) : tekst;
  }
  return uit;
}

// ---------------------------------------------------------------------------
// The factory: build a full Express app from a tenant config object.
// ---------------------------------------------------------------------------
/**
 * Het antwoord van POST /api/full/render uitlezen.
 *
 * Sinds de report-api het rapport ook bewaart, staan er twee velden bij:
 * `rapport_url` (de blijvende downloadlink) en `pdf_base64` (de pdf, zodat
 * deze tenant hem als bijlage kan versturen zonder zelf PDFBolt te bellen).
 * Een oudere report-api, of een sleutel zonder partnernaam, stuurt ze niet
 * mee -- dan blijven ze leeg en valt de verwerking terug op het oude pad.
 */
export function leesRenderAntwoord(json) {
  return {
    html: json?.html || json?.html_document || "",
    meta: json?.meta || null,
    rapportUrl: typeof json?.rapport_url === "string" ? json.rapport_url : "",
    pdfBytes: typeof json?.pdf_base64 === "string" && json.pdf_base64
      ? Buffer.from(json.pdf_base64, "base64")
      : null,
    pdfBestandsnaam: typeof json?.pdf_bestandsnaam === "string" ? json.pdf_bestandsnaam : "",
  };
}

/**
 * Welke downloadlink in de mail komt.
 *
 * De link van de report-api gaat voor: die overleeft het opschorten of
 * hernoemen van deze tenant, en de eigen /r/-link niet -- bij twee tenants is
 * dat al gebeurd. Is er geen centrale link, dan de eigen, zodat de klant
 * altijd iets krijgt. Is er geen van beide, dan een lege string; het
 * mailsjabloon laat het blok dan weg.
 */
export function kiesDownloadLink({ rapportUrl, basisUrl, orderId, downloadToken }) {
  const centraal = String(rapportUrl || "").trim();
  if (/^https:\/\//.test(centraal)) return centraal;
  const basis = String(basisUrl || "").trim().replace(/\/+$/, "");
  if (!basis || !orderId || !downloadToken) return "";
  return `${basis}/r/${orderId}?t=${downloadToken}`;
}

/**
 * De bestandsnaam van het rapport in de mail: verduurzamingsrapport-<adres>.pdf
 *
 * WAAROM DIT HET ADRES IS
 * Dit heette `<ordernummer>-<productnaam>.pdf`, bijvoorbeeld
 * "ord_8f2c1a-volledig-verduurzamingsrapport.pdf". Een ordernummer zegt de
 * bewoner niets, en wie twee woningen laat doorrekenen houdt twee bestanden
 * over die hij niet uit elkaar kan houden. De WoonWijzerWinkel-adviseur
 * noemde zijn pdf al naar het adres; dit trekt de ingangen gelijk
 * (opmerking Dennis, 15 oktober 2026).
 *
 * Het volledige adres komt uit meta.address_line van de report-api ("De
 * Savornin Lohmanplantsoen 29, 2253VM Voorschoten"). Ontbreekt dat, dan
 * postcode plus huisnummer uit de bestelling -- genoeg om de woning te
 * herkennen. Is er helemaal niets, dan "woning": een bestand zonder naam is
 * erger dan een vage naam.
 */
export function rapportBestandsnaam(order, renderMeta = null) {
  const nummer = [order?.address?.housenumber, order?.address?.houseaddition]
    .filter(Boolean).map((x) => String(x).trim()).join("");
  const adres = String(
    renderMeta?.address_line
    || order?.address?.addr_line
    || [order?.address?.postalcode, nummer].filter(Boolean).join(" ")
    || ""
  );
  const slug = adres
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `verduurzamingsrapport-${slug || "woning"}.pdf`;
}

export function createTenantApp(config) {
  if (!config || typeof config !== "object") throw new Error("createTenantApp: config object required");
  if (!config.id) throw new Error("createTenantApp: config.id is required");

  // The "publicDir" is where the tenant repo keeps its templates and
  // assets. Tenant repos pass an absolute path; if absent we look for a
  // ./public next to the tenant repo's server.js.
  const publicDir = config.publicDir || path.join(process.cwd(), "public");
  const templatesDir = path.join(publicDir, "templates");
  const assetsDir = path.join(publicDir, "assets");

  // Pre-load templates once at boot. Tenants change templates rarely;
  // re-reading on every request would be wasteful.
  const templates = {
    fullStart:    readFileIfExists(path.join(templatesDir, "full_start.html")),
    fullDone:     readFileIfExists(path.join(templatesDir, "full_done.html")),
    terms:        readFileIfExists(path.join(templatesDir, "algemene-voorwaarden.html")),
    // De privacyverklaring is het ENIGE sjabloon met een gedeelde terugval.
    //
    // Waarom: het toestemmingsvinkje zegt "zie de privacyverklaring", en op
    // 17 oktober 2026 had geen van de vier tenants die pagina. De bezoeker gaf
    // naam, e-mailadres en telefoonnummer af onder een akkoord dat naar een
    // document verwees dat niet bestond. Met een terugval kan dat niet meer
    // gebeuren bij een tenant die er niet aan denkt -- en de keten die de
    // verklaring beschrijft is voor alle tenants dezelfde.
    //
    // Wat per tenant verschilt (merknaam, adres, opvolgpartner, Mollie) vult
    // privacyVars() in. Een tenant die een eigen tekst nodig heeft zet die
    // gewoon in zijn eigen templates-map; die gaat voor.
    privacy:      readFileIfExists(path.join(templatesDir, "privacyverklaring.html"))
                  || readFileIfExists(path.join(RUNTIME_DIR, "templates", "privacyverklaring.html")),
    email:        readFileIfExists(path.join(templatesDir, "email.html")),
    // Mid landing page — the free short report. When present, becomes
    // the default landing route at "/". Tenants who don't want a Mid
    // funnel just don't ship this template; "/" then falls through to
    // /full_start.html as before.
    midStart:     readFileIfExists(path.join(templatesDir, "mid_start.html")),
    // Onepager landing page — the single-A4-summary flow. When present,
    // takes precedence over Mid/Full at "/". This is what the
    // Energiepresatie tenant ships. The page POSTs to
    // /api/onepager/render and renders the returned html_fragment
    // inline (see the runtime's onepager proxy further down).
    onepagerStart: readFileIfExists(path.join(templatesDir, "onepager_start.html")),
    // Internal-flow templates (WoonWijzerWinkel staff-only, served at
    // /intern and /intern/full_start.html). Optional per tenant — if
    // absent, the /intern routes return 404 and the internal endpoints
    // do nothing useful. WWW ships both; other tenants won't.
    internLogin:     readFileIfExists(path.join(templatesDir, "intern_login.html")),
    internFullStart: readFileIfExists(path.join(templatesDir, "intern_full_start.html")),
  };

  // Storage paths
  const dataDir = process.env.ORDERS_DATA_DIR || "/var/data";
  const pdfDir = path.join(dataDir, "pdfs");
  fs.mkdirSync(pdfDir, { recursive: true });

  initOrdersStore();
  initPrefillStore();
  initFeedbackStore();

  const app = express();
  // Hoeveel proxies er VOOR ons staan. Stond op `true`, en dat betekent
  // "vertrouw elke hop": req.ip werd dan de EERSTE waarde uit
  // X-Forwarded-For, en die zet de client zelf. Elke begrenzing per IP --
  // de rem op het raden van het wachtwoord, de leadlimiet -- was daarmee te
  // omzeilen met een headerregel. Render zet er precies een hop voor; met
  // een getal neemt Express de waarde die Render zelf heeft toegevoegd.
  // Zelfde reparatie als in de report-api, 18 oktober 2026.
  // Op 1 gezet, en dat was ook mis -- andersom. Gemeten op de live dienst
  // (18 oktober 2026): Render zet CLOUDFLARE voor elke service
  // (`Server: cloudflare`, `CF-RAY`, `x-render-origin-server: Render`), dus
  // er staan er TWEE. Met 1 wees req.ip naar een adres van de edge, en dat
  // verspringt per verzoek: 108 aanroepen op een rij liepen langs een rem
  // die op 20 stond. Een telling die niets telt is erger dan geen telling --
  // hij ziet eruit alsof hij er is.
  app.set("trust proxy", Number(process.env.AANTAL_PROXIES || 2));
  // EPA-carrying routes accept larger bodies: a base64 .epa inflates ~33% and
  // zipped 0-metingen can be several MB. Path-scoped parsers run BEFORE the
  // global 5mb parser; body-parser skips already-parsed bodies, so every other
  // endpoint keeps the tighter limit.
  app.use("/api/epa/ingest", express.json({ limit: "20mb" }));
  // Het energielabelrapport als PDF. Gemeten op drie echte labels: 600 kB tot
  // 940 kB, en base64 maakt dat ~33% groter. Ruim onder de 20mb, maar de
  // globale 5mb-parser zou een label met veel afbeeldingen alsnog kunnen
  // weigeren -- en dat zou eruitzien als een kapot bestand in plaats van een
  // te strakke limiet.
  app.use("/api/label-pdf/ingest", express.json({ limit: "20mb" }));
  app.use("/api/mid/stream", express.json({ limit: "20mb" }));
  // De betaalstap van de betaalde variant draagt dezelfde invoer als /api/mid/stream.
  app.use("/api/mid/betaling", express.json({ limit: "20mb" }));
  // De downloadknop stuurt het gerenderde rapport terug om er een pdf van te
  // maken. Dat is al snel enkele honderden kilobytes en de route weigert zelf
  // alles boven 1,5 MB; deze parser moet daar dus ruim boven zitten, want een
  // 413 van de globale parser zou de knop stil laten falen.
  app.use("/api/mid/pdf", express.json({ limit: "20mb" }));
  app.use("/api/mid/full-report-handoff", express.json({ limit: "20mb" }));
  app.use("/api/full/handoff", express.json({ limit: "20mb" }));
  // De overdracht van een partner draagt het ruwe .epa als base64.
  app.use("/api/epa/overdracht", express.json({ limit: "20mb" }));
  // Een geparste opname is groter dan het gewone formulier; met de standaard
  // van 5 MB zou een .epa met veel bouwdelen hier op een 413 stuiten.
  app.use("/api/internal/full/render", express.json({ limit: "20mb" }));
  app.use(express.json({ limit: "5mb" }));
  app.use(express.urlencoded({ extended: false }));

  // -------------------------------------------------------------------------
  // Internal helpers that close over `config`
  // -------------------------------------------------------------------------
  function getBaseUrl(req) {
    const configured = String(process.env.APP_BASE_URL || "").trim();
    if (configured) return configured.replace(/\/$/, "");
    const proto = req.headers["x-forwarded-proto"] || req.protocol || "https";
    const host = req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000";
    return `${proto}://${host}`;
  }

  function requireHandoffKey(req, res, next) {
    const key = String(process.env.FULL_HANDOFF_API_KEY || "").trim();
    if (!key) return next();
    if (String(req.header("x-api-key") || "").trim() !== key) return res.status(401).json({ error: "Unauthorized" });
    next();
  }

  function requireAdminKey(req, res, next) {
    const key = String(process.env.ADMIN_API_KEY || "").trim();
    if (!key) return next();
    if (String(req.header("x-api-key") || "").trim() !== key) return res.status(401).json({ error: "Unauthorized" });
    next();
  }

  // ---------------------------------------------------------------------
  // Internal-flow auth (WoonWijzerWinkel staff use)
  //
  // Plain email + password from env, HMAC-signed cookie. Cookie expires
  // after 7 days. The session secret rotates the signing key — rotate
  // it to invalidate all sessions at once.
  // ---------------------------------------------------------------------
  const INTERNAL_COOKIE_NAME = "wwwintern";
  const INTERNAL_COOKIE_TTL_MS = 1000 * 60 * 60 * 24 * 7;

  function getInternalSecret() {
    const s = String(process.env.WWW_INTERNAL_SESSION_SECRET || "").trim();
    // Don't fall back to an empty secret — that would let anyone forge
    // cookies. If the secret isn't set we deliberately produce signatures
    // that will never verify.
    return s || crypto.randomBytes(48).toString("hex");
  }

  // WAARVOOR EEN COOKIE IS, 30 november 2026.
  //
  // Twee cookies worden met hetzelfde geheim ondertekend: de sessie van een
  // adviseur (na een wachtwoord) en de poortcookie (na het leadformulier,
  // voor elk e-mailadres, zonder controle). Tot vandaag waren ze verder gelijk
  // van vorm -- {email, exp} met een handtekening -- en controleerde het lezen
  // alleen die handtekening. Wie zijn poortcookie onder de naam `wwwintern`
  // zette, was dan ingelogd als het account met dat e-mailadres: het
  // leadformulier met het adres van een adviseur was genoeg. Gevonden in de
  // beveiligingscheck vóór de livegang, lokaal nagespeeld.
  //
  // Het doel zit nu IN de handtekening (domeinscheiding): een poortcookie is
  // als sessie niet geldig, wat er ook in de inhoud staat. Daarnaast staat het
  // doel in de inhoud en wordt het bij het lezen vergeleken, zodat het ook bij
  // het nalezen van een cookie zichtbaar is. Gevolg bij de uitrol: alle
  // bestaande sessies en poortcookies vervallen eenmalig; een adviseur logt
  // opnieuw in, een bezoeker vult de poort opnieuw in.
  // "klant": de cookie van de klantlink (lib/klantlinks.js), 24 december 2026.
  const COOKIE_DOELEN = new Set(["sessie", "poort", "klant"]);

  function cookieHandtekening(doel, body) {
    if (!COOKIE_DOELEN.has(doel)) throw new Error(`Onbekend cookiedoel: ${doel}`);
    return crypto.createHmac("sha256", getInternalSecret()).update(`${doel}.${body}`).digest("base64url");
  }

  function signInternalCookie(payload, doel) {
    const body = Buffer.from(JSON.stringify({ ...payload, doel })).toString("base64url");
    return `${body}.${cookieHandtekening(doel, body)}`;
  }

  function verifyInternalCookie(cookieValue, doel) {
    if (!cookieValue || typeof cookieValue !== "string") return null;
    const parts = cookieValue.split(".");
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    const expected = cookieHandtekening(doel, body);
    // Constant-time compare to avoid leaking bytes via timing.
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    let payload;
    try { payload = JSON.parse(Buffer.from(body, "base64url").toString("utf-8")); }
    catch { return null; }
    if (!payload || typeof payload !== "object") return null;
    if (payload.doel !== doel) return null;
    if (!Number.isFinite(payload.exp) || payload.exp < Date.now()) return null;
    return payload;
  }

  function parseCookies(cookieHeader) {
    const out = {};
    if (!cookieHeader) return out;
    for (const part of String(cookieHeader).split(";")) {
      const [k, ...rest] = part.split("=");
      if (!k) continue;
      out[k.trim()] = decodeURIComponent((rest.join("=") || "").trim());
    }
    return out;
  }

  // ── De poortcookie ──────────────────────────────────────────────────────
  //
  // Bewijs dat deze browser de gegevenspoort is gelopen. Nodig omdat het volledige
  // rapport daarna zonder adviseurslogin aangevraagd mag worden: zonder bewijs aan de
  // SERVERkant is "ik heb mijn gegevens gegeven" een bewering van de pagina, en dan is de
  // route een gratis rapportautomaat voor iedereen die hem vindt.
  //
  // DRIE GRENZEN ZITTEN IN HET ONTWERP
  // 1. Het e-mailadres komt UIT de cookie, niet uit het verzoek. Anders kan iemand een
  //    rapport naar een willekeurig adres laten mailen op onze rekening.
  // 2. De route staat in DURE_ROUTES, dus de rem per IP geldt, en het dagplafond erboven.
  // 3. Twaalf uur geldig. Lang genoeg voor een bezoek, kort genoeg om niet een week lang
  //    een sleutel in iemands browser te laten staan.
  //
  // SameSite=None, en dat is hier geen slordigheid: de tool staat in een iframe op de site
  // van de partner, en met Lax stuurt de browser de cookie bij zo'n verzoek niet mee --
  // dan werkt de aanvraag alleen op onze eigen hostnaam. Wat een vervalst verzoek zou
  // kunnen bereiken is een rapport naar het adres van de bezoeker zelf; dat kost ons geld
  // en daar staan grens 2 en 3 voor, maar het lekt niets.
  const POORT_COOKIE = "wwwpoort";
  const POORT_COOKIE_TTL_MS = 1000 * 60 * 60 * 12;

  function zetPoortCookie(res, { email, naam }) {
    const waarde = signInternalCookie({ email, naam: naam || "", exp: Date.now() + POORT_COOKIE_TTL_MS }, "poort");
    res.setHeader("Set-Cookie",
      `${POORT_COOKIE}=${encodeURIComponent(waarde)}; ` +
      `Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${Math.floor(POORT_COOKIE_TTL_MS / 1000)}`
    );
  }

  function leesPoort(req) {
    const cookies = parseCookies(req.headers.cookie || "");
    const payload = verifyInternalCookie(cookies[POORT_COOKIE], "poort");
    return payload && validateEmail(payload.email) ? payload : null;
  }

  function readInternalSession(req) {
    const cookies = parseCookies(req.headers.cookie || "");
    const payload = verifyInternalCookie(cookies[INTERNAL_COOKIE_NAME], "sessie");
    if (!payload) return null;
    // Een geldig ondertekende cookie is niet genoeg: het account moet nog
    // bestaan. Anders zou het intrekken van een gastlogin pas werken als
    // diens cookie van zeven dagen verloopt, en dat is geen intrekken.
    const account = vindAccount(payload.email);
    if (!account) return null;
    return { ...payload, account };
  }

  function requireInternalSession(req, res, next) {
    const session = readInternalSession(req);
    if (!session) {
      // For HTML page requests, redirect to login. For JSON / API
      // requests, return 401 so the front-end can react cleanly.
      const wantsHtml = String(req.headers.accept || "").includes("text/html");
      if (wantsHtml) return res.redirect("/intern");
      return res.status(401).json({ error: "Niet ingelogd.", code: "internal_session_missing" });
    }
    req.internalSession = session;
    next();
  }

  // --- Wie er mag inloggen -------------------------------------------------
  //
  // Twee soorten account, achter dezelfde cookie en dezelfde poort:
  //
  //   vast   WWW_INTERNAL_EMAIL + WWW_INTERNAL_PASSWORD. Het account van de
  //          eigenaar. Alleen het dagplafond van de tenant remt hem.
  //   gast   een regel in GASTLOGINS. Dezelfde rechten, maar met een eigen
  //          dagelijkse rapportlimiet, en in te trekken door die ene regel
  //          weg te halen -- zonder het vaste wachtwoord te wijzigen en
  //          zonder iemand anders buiten te sluiten.
  //
  // Waarom een gast evenveel mag zien: de tool achter de poort IS het
  // product. Een demo die het volledige rapport niet laat zien, laat het
  // deel niet zien waar het om gaat. De limiet zit daarom op het aantal, niet
  // op de mogelijkheden. Zie lib/gastlogins.js voor formaat en afweging.
  //
  // De lijst wordt eenmaal gelezen, bij het opstarten. Een wijziging in het
  // Render-dashboard herstart de dienst, dus dat is hetzelfde moment.
  const gastlogins = leesGastlogins();
  for (const klacht of gastlogins.klachten) {
    console.warn(`[tenant-runtime] GASTLOGINS: ${klacht}`);
  }

  // Wie de ruimte in de hypotheek ziet (lib/bestedingsruimte_gebruikers.js).
  // Net als de gastlogins eenmaal gelezen bij het opstarten; een wijziging in
  // Render is een herstart. In de log alleen het aantal: de namen staan al bij
  // de gastlogins, en het vaste account hoort daar niet bij.
  const bestedingsruimteGebruikers = leesBestedingsruimteGebruikers();
  // Per inlog een andere opvolgpartij (OPVOLGPARTNERS in Render, lib/opvolgpartners.js).
  const opvolgpartners = leesOpvolgpartners();

  // ── De klantlink (lib/klantlinks.js, Dennis 23-24 december 2026) ─────────
  //
  // Een ingelogde adviseur deelt de tool met zijn klant. De klant opent een persoonlijke
  // link (/k/<token>) en krijgt daarmee een KLANTSESSIE: een cookie met het id van de link,
  // ondertekend met hetzelfde geheim als de adviseurssessie maar met een eigen doel, zodat
  // hij nooit als adviseurssessie geldt. Wat de klant mag, staat in de link: een woning, een
  // begrensd aantal doorrekeningen en volledige rapporten, op naam van de adviseur.
  //
  // De adviseur wordt bij elk verzoek opnieuw opgezocht. Wordt zijn gastlogin ingetrokken,
  // dan werken zijn links niet meer -- dezelfde regel als bij de sessie.
  const klantlinks = maakKlantlinkOpslag(dataDir);
  const KLANT_COOKIE = "wwwklant";

  function readKlantSessie(req) {
    if (!klantlinkAan(config)) return null;
    const cookies = parseCookies(req.headers.cookie || "");
    const p = verifyInternalCookie(cookies[KLANT_COOKIE], "klant");
    if (!p?.lid) return null;
    const link = klantlinks.vind(String(p.lid));
    const adviseur = link ? vindAccount(link.adviseur_email) : null;
    return link && adviseur ? { link, adviseur } : null;
  }

  /** De klantsessie, maar alleen als er geen adviseur is ingelogd (die gaat voor). */
  function klantModus(req) {
    return readInternalSession(req) ? null : readKlantSessie(req);
  }

  /** Het e-mailadres van de adviseur achter dit verzoek: de sessie, of de klantlink. */
  function adviseurEmailVoor(req) {
    return readInternalSession(req)?.email || klantModus(req)?.adviseur?.email || null;
  }

  /** De adressen van de opvolgpartij voor deze adviseur: OPVOLGPARTNERS, anders adviceRequest. */
  function opvolgAdressenVoor(req) {
    const partner = opvolgpartnerVoor(adviseurEmailVoor(req), opvolgpartners);
    if (partner) return partner.leadEmail;
    return String(config.adviceRequest?.recipient || process.env.LEAD_EMAIL || "")
      .split(/[;,]/).map((a) => a.trim()).filter((a) => /^\S+@\S+\.\S+$/.test(a));
  }

  /** De naam van de opvolgpartij voor deze adviseur (OPVOLGPARTNERS of de standaard). */
  function opvolgNaamVoor(req) {
    const pcfg = configVoorPartner(config, opvolgpartnerVoor(adviseurEmailVoor(req), opvolgpartners));
    return opvolging(pcfg)?.partner || String(pcfg.report?.adviesPartner || "de WoonWijzerWinkel");
  }

  /**
   * De tenantconfig zoals hij voor een klant via de link geldt.
   *
   * - De vragen bij alle vier de knoppen (offertes, scenario, rapport mailen, volledig rapport),
   *   zoals op de site van de WoonWijzerWinkel.
   * - Het snelle rapport per e-mail in plaats van als download.
   * - Toestemming als verklaring boven de verstuurknop, met de tekst dat het rapport gedeeld
   *   wordt met de hypotheekadviseur en de opvolgpartij (Dennis 24-12: expliciet benoemen).
   *   Bij de adviseur zelf blijft het verplichte vinkje van de tussenpersoon.
   */
  function configVoorKlant(req) {
    const k = klantModus(req);
    if (!k) return config;
    const teksten = klantTeksten({ adviseur: k.adviseur, partner: opvolgNaamVoor(req) });
    return {
      ...config,
      features: { ...(config.features || {}), rapportVragen: true, rapportMailen: true },
      contactToestemming: { ...(config.contactToestemming || {}), stand: "verklaring", verklaring: teksten.akkoord },
    };
  }

  /** Mag de klant van deze link dit adres gebruiken? Antwoordt zelf met een fout als dat niet zo is. */
  function klantAdresMag(req, res, adres) {
    const k = klantModus(req);
    if (!k) return true;
    const uit = controleerAdres(klantlinks, k.link, adres);
    if (uit.ok) return true;
    res.status(403).json({ error: uit.error, code: uit.code });
    return false;
  }

  function zetKlantCookie(res, link) {
    const exp = Math.min(Number(new Date(link.verloopt_op)), Date.now() + 1000 * 60 * 60 * 24 * 60);
    const waarde = signInternalCookie({ lid: link.id, exp }, "klant");
    res.setHeader("Set-Cookie",
      `${KLANT_COOKIE}=${encodeURIComponent(waarde)}; ` +
      `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(60, Math.floor((exp - Date.now()) / 1000))}`
    );
  }

  async function verstuurMail(args, wat) {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new Error("RESEND_API_KEY ontbreekt.");
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send(args);
    if (error) throw new Error(`${wat} verzenden mislukt via Resend: ${error.message || "unknown error"}`);
  }
  const bestedingsruimteIedereen = bestedingsruimteVoorIedereen();
  const bestedingsruimteUit = leesBestedingsruimteUit();
  if (bestedingsruimteIedereen) {
    console.log(`[tenant-runtime] bestedingsruimte aan voor iedere bezoeker (BESTEDINGSRUIMTE_ALLE), uitgezet voor ${bestedingsruimteUit.size} gebruiker(s)`);
  } else if (bestedingsruimteGebruikers.size) {
    console.log(`[tenant-runtime] bestedingsruimte aan voor ${bestedingsruimteGebruikers.size} gebruiker(s)`);
  }

  function vastAccountEmail() {
    const email = String(process.env.WWW_INTERNAL_EMAIL || "").trim().toLowerCase();
    const wachtwoord = String(process.env.WWW_INTERNAL_PASSWORD || "");
    // Zonder allebei bestaat het vaste account niet; dat was al zo en blijft zo.
    return email && wachtwoord ? email : "";
  }

  if (gastlogins.accounts.length) {
    const vast = vastAccountEmail();
    const botsing = gastlogins.accounts.find((a) => a.email === vast);
    if (botsing) {
      console.warn(
        `[tenant-runtime] GASTLOGINS: ${botsing.email} is ook het vaste account; ` +
        "de gastregel wordt genegeerd (het vaste wachtwoord en geen rapportlimiet)."
      );
    }
    console.log(
      `[tenant-runtime] ${gastlogins.accounts.length} gastlogin(s) actief: ` +
      gastlogins.accounts.map((a) => `${a.email} (max ${limietTekst(a)}, telt: ${a.telt})`).join(", ")
    );
  }

  /**
   * Het account bij dit e-mailadres, of null.
   *
   * Het vaste account wint bij gelijke namen: anders zou een regel in
   * GASTLOGINS de eigenaar een rapportlimiet kunnen opleggen.
   */
  function vindAccount(email) {
    const wie = String(email || "").trim().toLowerCase();
    if (!wie) return null;
    // Naam en kantoor (voor de klantlink): bij een gast velden 5 en 6 van GASTLOGINS, bij het
    // vaste account WWW_INTERNAL_NAAM en WWW_INTERNAL_KANTOOR.
    if (wie === vastAccountEmail()) {
      return {
        email: wie, soort: "vast", dagmax: 0,
        naam: String(process.env.WWW_INTERNAL_NAAM || "").trim(),
        kantoor: String(process.env.WWW_INTERNAL_KANTOOR || "").trim(),
      };
    }
    const gast = gastlogins.accounts.find((a) => a.email === wie);
    return gast
      ? { email: gast.email, soort: "gast", dagmax: gast.dagmax, maandmax: gast.maandmax, telt: gast.telt, naam: gast.naam || "", kantoor: gast.kantoor || "" }
      : null;
  }

  /** Vergelijking in constante tijd; lengteverschil lekt niet via de tijd. */
  function gelijkInConstanteTijd(a, b) {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ba.length !== bb.length) {
      // Toch een vergelijking doen, anders is een lengteverschil aan de
      // responstijd te merken.
      crypto.timingSafeEqual(ba, ba);
      return false;
    }
    return crypto.timingSafeEqual(ba, bb);
  }

  /**
   * Kloppen deze gegevens? Geeft het account terug, of null.
   *
   * Gaf tot 18 oktober 2026 een boolean; de aanroeper moet nu weten WELK
   * account het is, voor de eigen limiet van een gast.
   */
  function checkInternalCredentials(email, password) {
    const inputPassword = String(password || "");
    const account = vindAccount(email);
    if (!account) {
      // Een onbekend e-mailadres hoort niet sneller te antwoorden dan een
      // bekend adres met een fout wachtwoord -- anders is de lijst met
      // accounts uit te proberen.
      gelijkInConstanteTijd(inputPassword, "x".repeat(32));
      return null;
    }
    const verwacht = account.soort === "vast"
      ? String(process.env.WWW_INTERNAL_PASSWORD || "")
      : (gastlogins.accounts.find((a) => a.email === account.email)?.wachtwoord || "");
    if (!verwacht) return null;
    return gelijkInConstanteTijd(inputPassword, verwacht) ? account : null;
  }

  function getReportRenderUrl() {
    return String(process.env.FULL_APP_RENDER_URL || config.reportApi?.renderUrl || "").trim();
  }

  function getReportLookupUrl() {
    const explicit = String(process.env.FULL_APP_LOOKUP_URL || config.reportApi?.lookupUrl || "").trim();
    if (explicit) return explicit;
    const renderUrl = getReportRenderUrl();
    if (!renderUrl) return "";
    return renderUrl.replace(/\/api\/full\/render$/i, "/api/mid/lookup");
  }

  // ── Onder welke partner komen onze rapporten binnen? ────────────────────
  //
  // WAAROM DIT IN /health STAAT
  // Op 29 oktober 2026 bleek dat op deze tenant nog nooit een volledig rapport geleverd
  // was. De sleutel in FULL_APP_RENDER_API_KEY was de GEDEELDE tenant-sleutel, en die
  // draagt geen partnernaam. De runtime stuurt bij elk rapport `bewaar_rapport` mee, en
  // bewaren eist juist een naam -- dus elke aanvraag strandde op een 400.
  //
  // Het snelle rapport bewaart niets en werkte wel. De fout trof dus alleen het product
  // dat verkocht wordt, en was pas zichtbaar als iemand het bestelde: de klant kreeg een
  // mail dat het niet gelukt was, en de reden stond in een logregel die niemand las.
  //
  // De report-api kan die vraag zelf beantwoorden (/api/wie-ben-ik). Door het antwoord in
  // /health te zetten is een verkeerd gezette sleutel van buiten af te zien, voordat er
  // iemand op stuit. Een keer opgehaald bij de eerste /health en daarna onthouden: de
  // sleutel verandert niet zonder herstart.
  let rapportPartnerBelofte = null;

  function rapportPartnerStand() {
    if (rapportPartnerBelofte) return rapportPartnerBelofte;
    const basis = getReportRenderUrl().replace(/\/api\/full\/render$/i, "");
    rapportPartnerBelofte = (async () => {
      if (!basis) return { partner: null, kan_bewaren: false, reden: "geen_render_url" };
      try {
        const res = await fetch(`${basis}/api/wie-ben-ik`, { headers: buildReportApiHeaders() });
        if (!res.ok) return { partner: null, kan_bewaren: false, reden: `http_${res.status}` };
        const d = await res.json();
        return { partner: d?.partner ?? null, kan_bewaren: d?.kan_bewaren === true };
      } catch (e) {
        return { partner: null, kan_bewaren: false, reden: "onbereikbaar" };
      }
    })();
    return rapportPartnerBelofte;
  }

  function buildReportApiHeaders() {
    const headers = { "Content-Type": "application/json" };
    const key = String(process.env.FULL_APP_RENDER_API_KEY || "").trim();
    if (key) headers["x-api-key"] = key;
    return headers;
  }

  /**
   * Build the brand-payload sent to report-api on every render call.
   * report-api is stateless: this is everything it needs to theme the
   * output. Keep keys flat and stable so changes to the runtime don't
   * silently break the renderer.
   */
  /**
   * Mag deze tenant een energielabel als PDF laten uploaden?
   *
   * Twee plekken kunnen het zeggen, en de omgeving wint:
   *
   *   LABEL_PDF_UPLOAD=1   aan,  ongeacht de config
   *   LABEL_PDF_UPLOAD=0   uit,  ongeacht de config
   *   niet gezet           dan telt `report.labelPdfUpload` uit tenant.config.js
   *
   * Waarom de omgeving voorgaat: een env-variabele is in het Render-dashboard
   * om te zetten zonder commit en zonder uitrol. Dat is precies wat je wil bij
   * een functie die je per tenant wilt kunnen aan- en uitzetten, en zeker bij
   * uitzetten -- als er iets mis is met de upload wil je hem binnen een minuut
   * weg hebben, niet na een deploy.
   *
   * Expliciet uit moet daarom ook kunnen, niet alleen aan. Zou alleen "1"
   * iets doen, dan kon je een tenant die het in zijn config heeft staan niet
   * meer stilleggen zonder code te wijzigen.
   *
   * Deze ene functie voedt beide kanten: het `report`-blok dat naar de
   * report-api gaat (die de route afschermt) en de placeholder waarmee het
   * formulier het uploadvak toont of verbergt. Twee bronnen zouden hier
   * betekenen dat het vak zichtbaar is terwijl de route weigert.
   */
  function labelPdfAan() {
    const env = String(process.env.LABEL_PDF_UPLOAD ?? "").trim().toLowerCase();
    if (["1", "true", "ja", "aan", "on", "yes"].includes(env)) return true;
    if (["0", "false", "nee", "uit", "off", "no"].includes(env)) return false;
    // Via het opgeloste profiel, niet rechtstreeks uit de config: sinds
    // 14 oktober 2026 staat `labelPdfUpload` in het gedeelde profiel en niet
    // meer in elke tenantconfig. Deze regel las het veld letterlijk en gaf
    // daardoor false, waarmee het uploadvak stilletjes verdween.
    return rapportprofiel(config).labelPdfUpload === true;
  }

  /**
   * Of het uploadvak voor een .epa-bestand (de 0-meting van een adviseur) aan
   * staat. Zelfde vorm als labelPdfAan(), met dezelfde reden: een
   * omgevingsvariabele die de config overstemt, zodat een ingang binnen een
   * minuut dicht kan zonder deploy.
   *
   * NIET in het gedeelde rapportprofiel. De report-api schermt deze route
   * niet per tenant af -- Softbee gebruikt haar al zonder vlag -- dus dit is
   * puur de vraag welk invoervak de tenant toont. Een tenant die hem wil, zet
   * `report.epaUpload: true` in zijn eigen config.
   */
  function epaUploadAan(req = null) {
    const env = String(process.env.EPA_UPLOAD ?? "").trim().toLowerCase();
    if (["1", "true", "ja", "aan", "on", "yes"].includes(env)) return true;
    if (["0", "false", "nee", "uit", "off", "no"].includes(env)) return false;
    // Met de variant op dit adres (lib/varianten.js): de tool voor openverduurzamen.nl toont het
    // .epa-vak, de gewone WoonWijzerWinkel-tool niet (Dennis, 31-12-2026). Zonder variant is dit
    // de tenantconfig zelf.
    return rapportprofiel(req ? configVoorVerzoek(config, req) : config).epaUpload === true;
  }

  /**
   * Hoeveel volledige rapporten deze tenant op een dag intern mag maken.
   *
   * 0 of niet gezet betekent geen plafond -- dan verandert er niets voor de
   * tenants die dit nooit gevraagd hebben. De maandteller die er al was telt
   * alleen; hij houdt niets tegen.
   */
  /**
   * Wat een volledig rapport ongeveer kost, in euro's.
   *
   * WAAROM DIT HIER STAAT
   * Het dagplafond houdt een ontsporing tegen, maar zegt niets over geld. Je
   * zag het verbruik pas op de rekening. Een teller zonder bedrag is een
   * waarschuwing die je niet kunt wegen: 40 rapporten op een dag kan prima
   * zijn of een ramp, en dat hangt van de prijs af.
   *
   * HET IS EEN SCHATTING EN DAT HOORT ZO TE STAAN
   * Een adresrapport kost vijf betaalde adresaanroepen (circa EUR 0,20 per
   * stuk) plus het taalmodel (circa EUR 0,35). Een rapport uit een opname
   * slaat de meeste van die aanroepen over en kost dus veel minder, maar de
   * bestelling weet hier niet welke route het was. We rekenen daarom met de
   * DUURSTE route: liever een bedrag dat te hoog is dan een dat gerust stelt.
   *
   * Te verzetten met INTERN_KOSTEN_PER_RAPPORT zodra de werkelijke tarieven
   * veranderen; dat hoeft geen release te zijn.
   */
  function kostenPerRapport() {
    const env = Number(process.env.INTERN_KOSTEN_PER_RAPPORT);
    return Number.isFinite(env) && env >= 0 ? env : 1.35;
  }

  function dagplafond() {
    const env = Number(process.env.INTERN_DAGPLAFOND);
    if (Number.isFinite(env) && env >= 0) return Math.floor(env);
    const uit = Number(config.features?.dagplafond);
    return Number.isFinite(uit) && uit > 0 ? Math.floor(uit) : 0;
  }

  /**
   * `inlognaam`: wie deze aanvraag doet, of null. Alleen nodig voor wat per
   * gebruiker verschilt: de ruimte in de hypotheek (6-12-2026, kaart
   * fS4BHC30). Zonder inlognaam, of zonder BESTEDINGSRUIMTE_GEBRUIKERS, is de
   * payload precies wat hij was.
   */
  // Het merk (kleuren) van een variant over het merkprofiel heen (lib/varianten.js). Op het
  // gewone adres is vcfg de tenantconfig zelf en verandert er niets.
  function metVariantMerk(payload, vcfg) {
    return vcfg && vcfg !== config && vcfg.brand ? { ...payload, brand: vcfg.brand } : payload;
  }

  function buildBrandPayload(inlognaam = null) {
    return {
      id: config.id,
      brand: config.brand || {},
      contact: config.contact || {},
      followUp: config.followUp || { enabled: false },
      product: { name: config.product?.name || "Volledig Verduurzamingsinzicht", fullReportUrl: config.product?.fullReportUrl || "" },
      prompts: config.prompts || {},
      // Rapportregels van de tenant (doellabels, focus, of het volledige
      // rapport in de dienstverlening zit). Zonder dit veld leest de
      // report-api zijn eigen defaults en blijft een tenant-specifiek
      // rapportprofiel onzichtbaar: de config stond dan wel in de tenant,
      // maar bereikte de renderer nooit. Tenants zonder `report` sturen een
      // leeg object en houden exact het oude gedrag.
      // De effectieve waarde van de upload-vlag, met twee eisen die elkaar
      // bijten als je er een vergeet:
      //
      // 1. Staat de upload UIT, dan moet de sleutel WEG -- niet op false. Een
      //    tenant zonder rapportprofiel hoort `{}` te sturen, want dat lege
      //    object is het signaal "geen profiel" waar de report-api zijn eigen
      //    defaults overheen legt. Een bestaande test bewaakt dat en viel hier
      //    terecht om.
      // 2. Maar hem alleen TOEVOEGEN volstaat niet: staat `labelPdfUpload:
      //    true` in de config en zet de omgeving hem op 0, dan kopieert de
      //    spread die true gewoon mee en doet het uitzetten niets. Daarom
      //    expliciet verwijderen.
      report: (() => {
        const r = { ...(config.report || {}) };
        if (labelPdfAan()) r.labelPdfUpload = true;
        else delete r.labelPdfUpload;
        // Aan voor iedereen (BESTEDINGSRUIMTE_ALLE) of per gebruiker, behalve
        // wie op BESTEDINGSRUIMTE_UIT staat. Anders geldt de tenantconfig
        // (bij alle tenants nu: niets, dus uit).
        if (bestedingsruimteAan(inlognaam, { iedereen: bestedingsruimteIedereen, gebruikers: bestedingsruimteGebruikers, uit: bestedingsruimteUit })) r.bestedingsruimte = true;
        // Een andere opvolgpartij voor deze inlog: haar naam in het rapport (OPVOLGPARTNERS).
        const partner = opvolgpartnerVoor(inlognaam, opvolgpartners);
        if (partner) r.adviesPartner = partner.naam;
        return r;
      })(),
    };
  }

  // Een fout van de bezoeker (4xx van de report-api) blijft een 4xx, met de code en de keuzes erbij; alleen wat bij ons of bij
  // de report-api zelf misgaat is een 500. Zie fetchLookupFromReportApi().
  function lookupFout(res, e) {
    const status = Number(e?.status);
    if (status >= 400 && status < 500) {
      const p = e.payload || {};
      return res.status(status).json({
        error: p.error || e.message,
        ...(p.code ? { code: p.code } : {}),
        ...(Array.isArray(p.toevoegingen) ? { toevoegingen: p.toevoegingen } : {}),
      });
    }
    return res.status(500).json({ error: e?.message || String(e) });
  }

  async function fetchLookupFromReportApi(address) {
    const url = getReportLookupUrl();
    if (!url) throw new Error("FULL_APP_LOOKUP_URL ontbreekt.");
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), Number(process.env.FULL_APP_LOOKUP_TIMEOUT_MS || 45000));
    try {
      const res = await undiciFetch(url, {
        method: "POST",
        headers: buildReportApiHeaders(),
        body: JSON.stringify({ ...address, tenant: buildBrandPayload() }),
        signal: ac.signal,
        dispatcher: longFetchAgent,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        // DE STATUS EN DE CODE VAN DE REPORT-API GAAN MEE (stap 9.12, 26-11-2026). Hier werd elke fout een kale Error, en de
        // route maakte daar een 500 van. Ook "adres niet gevonden" (404) en "kies een toevoeging" (404, code kies_toevoeging,
        // met de lijst toevoegingen) kwamen zo als serverfout bij het formulier aan; live gezien bij een huisnummer met 29A en
        // 29B. Het formulier toont bij kies_toevoeging een knop per toevoeging.
        const err = new Error(json?.error || `Lookup mislukt (${res.status})`);
        err.status = res.status;
        err.payload = json || null;
        throw err;
      }
      return json;
    } finally {
      clearTimeout(t);
    }
  }

  async function fetchFullReportHtml({ order }) {
    const url = getReportRenderUrl();
    if (!url) throw new Error("FULL_APP_RENDER_URL ontbreekt.");

    const reqBody = {
      address: order.address,
      confirmed_data: order.confirmed_data,
      response_mode: "json",
      // Wie het rapport aanvroeg, uit de bestelling: dit draait later en
      // buiten de sessie. Zo toont het volledige rapport dezelfde ruimte in de
      // hypotheek als het snelle rapport ervoor.
      tenant: metVariantMerk(
        buildBrandPayload(order.source_meta?.internal_user || null),
        order.source_meta?.variant ? configVoorVariant(config, order.source_meta.variant) : null
      ),
      generation_options: { enable_photo_analysis: false, enable_web_search: true },
      // De report-api bewaart het rapport en geeft er een link bij. Op het
      // bestelnummer, zodat een herpoging na een storing dezelfde link geeft
      // en er niet opnieuw gerekend wordt.
      //
      // Waarom daar en niet hier: een link die aan de hostnaam van deze tenant
      // hangt sterft zodra de tenant wordt opgeschort of hernoemd, en dat is
      // bij twee tenants al gebeurd. De report-api is gedeeld en blijft staan.
      bewaar_rapport: order.id,
    };
    // EPA-driven orders (e.g. Softbee): send the parsed 0-meting so report-api
    // builds the full report from the measured assessment instead of an
    // EP-Online/BAG lookup.
    if (order.epa_model) reqBody.epa_model = order.epa_model;
    // WAT DE ADVISEUR CORRIGEERDE aan ons uitlezen van zijn .epa. Apart van
    // het model en niet erin verwerkt: zo blijft bewaard wat de opname zei
    // EN wat de adviseur ervan maakte. De report-api legt ze over het model
    // voordat hij rekent, dus het volledige rapport komt op dezelfde
    // getallen uit als het snelle rapport dat hij op het scherm zag.
    if (order.opname_correcties && Object.keys(order.opname_correcties).length) {
      reqBody.opname_correcties = order.opname_correcties;
    }

    const t0 = Date.now();
    const ac = new AbortController();
    const hardCap = setTimeout(() => ac.abort(), LONG_FETCH_HARD_CAP_MS);

    let lastProgressLogAt = 0;
    const progressInterval = setInterval(() => {
      const elapsed = Date.now() - t0;
      if (elapsed - lastProgressLogAt >= 30000) {
        logOrderPhase(order.id, "render_html_waiting", { elapsed_ms: elapsed });
        lastProgressLogAt = elapsed;
      }
    }, 30000);
    try { progressInterval.unref?.(); } catch {}

    let res, rawText = "";
    try {
      logOrderPhase(order.id, "render_html_fetch_start", { url });
      res = await undiciFetch(url, {
        method: "POST",
        headers: buildReportApiHeaders(),
        body: JSON.stringify(reqBody),
        signal: ac.signal,
        dispatcher: longFetchAgent,
      });
      rawText = await res.text();
      logOrderPhase(order.id, "render_html_body_received", { status: res.status, bytes: rawText.length, elapsed_ms: Date.now() - t0 });
    } catch (fetchErr) {
      const elapsed = Date.now() - t0;
      const cause = fetchErr?.cause?.code || fetchErr?.code || fetchErr?.cause?.name || fetchErr?.name;
      const err = new Error(`Fetch naar report-api mislukt na ${Math.round(elapsed / 1000)}s: ${fetchErr?.message || String(fetchErr)}${cause ? ` (${cause})` : ""}`);
      err.context = { step: "render_html_fetch", url, elapsed_ms: elapsed, cause, original_message: fetchErr?.message || String(fetchErr), aborted: ac.signal.aborted };
      throw err;
    } finally {
      clearTimeout(hardCap);
      clearInterval(progressInterval);
    }

    let json = null;
    try { json = rawText ? JSON.parse(rawText) : null; } catch {}

    if (!res.ok) {
      const err = new Error(json?.error || rawText || `Full report render mislukt (${res.status})`);
      err.context = { step: "render_html", http_status: res.status, response_json: json, response_text_preview: String(rawText || "").slice(0, 1200), request_preview: reqBody };
      throw err;
    }

    const html = json?.html || json?.html_document || "";
    if (!html) {
      const err = new Error("Report-api gaf geen HTML terug.");
      err.context = { step: "render_html", http_status: res.status, response_json: json, response_text_preview: String(rawText || "").slice(0, 1200), request_preview: reqBody };
      throw err;
    }
    return leesRenderAntwoord(json);
  }

  function appendStep(orderId, step, extra = {}) {
    return mergeOrder(orderId, (current) => ({
      ...current,
      last_step: step,
      step_log: [...(Array.isArray(current.step_log) ? current.step_log : []), { at: nowIso(), step, ...extra }],
    }));
  }

  /**
   * De correcties van de adviseur uit een verzoek, als platte tabel.
   *
   * Alleen de VORM wordt hier bewaakt -- paden, grenzen en keuzelijsten
   * controleert de report-api (lib/epa_correcties.js), die ook de enige is
   * die weet welke velden bestaan. Hier blijft het bij: het moet een object
   * zijn met eenvoudige waarden, en niet eindeloos groot.
   */
  function leesOpnameCorrecties(bron) {
    if (!bron || typeof bron !== "object" || Array.isArray(bron)) return null;
    const uit = {};
    for (const [pad, waarde] of Object.entries(bron).slice(0, 80)) {
      if (!/^[a-z_]+(\.[a-z0-9_]+){1,3}$/i.test(pad)) continue;
      const soort = typeof waarde;
      if (waarde === null || soort === "string" || soort === "number" || soort === "boolean") {
        uit[pad] = soort === "string" ? waarde.slice(0, 80) : waarde;
      }
    }
    return Object.keys(uit).length ? uit : null;
  }

  // `afwijkend` (betaalde variant, /api/full/betaling): eigen bedrag, omschrijving en
  // terugkeeradres. Zonder dat argument precies het oude gedrag.
  async function createPaymentOrder({ req, email, address, confirmedData, sourceMeta = null, epaModel = null, opnameCorrecties = null, afwijkend = null }) {
    const baseUrl = getBaseUrl(req);
    const orderId = newOrderId();
    const downloadToken = newOrderToken();
    const amount = Number(afwijkend?.amountEur || config?.payment?.priceEur || 30);
    const productName = config?.product?.name || "Volledig Verduurzamingsinzicht";
    const description = afwijkend?.description
      ? `${afwijkend.description} ${orderId}`.slice(0, 255)
      : fillTemplate(
        config?.payment?.description || "{{PRODUCT_NAME}} {{ORDER_ID}}",
        { PRODUCT_NAME: productName, ORDER_ID: orderId }
      );
    const redirectPath = config?.product?.redirectAfterPaymentPath || "/full_done.html";

    const payment = await createMolliePayment({
      amountEur: amount,
      description,
      redirectUrl: afwijkend?.redirectUrl ? afwijkend.redirectUrl(orderId) : `${baseUrl}${redirectPath}?order_id=${encodeURIComponent(orderId)}`,
      webhookUrl: `${baseUrl}/api/full/webhook/mollie`,
      metadata: { order_id: orderId, tenant_id: config.id },
    });

    createOrder({
      id: orderId,
      tenant_id: config.id,
      download_token: downloadToken,
      status: "payment_created",
      created_at: nowIso(),
      updated_at: nowIso(),
      amount_eur: amount,
      email,
      address,
      confirmed_data: confirmedData,
      epa_model: epaModel || null,
      opname_correcties: opnameCorrecties || null,
      payment: { id: payment.id, status: payment.status, checkout_url: payment.checkout_url },
      report_html: "",
      pdf_filename: "",
      download_path: "",
      paid_at: null,
      mailed_at: null,
      processing_lock: false,
      error: "",
      source_meta: { ...(sourceMeta || {}), invoer: invoerSoort(sourceMeta?.source, epaModel) },
    });

    return {
      order_id: orderId,
      checkout_url: payment.checkout_url,
      done_url: `${baseUrl}${redirectPath}?order_id=${encodeURIComponent(orderId)}`,
      status_url: `${baseUrl}/api/full/order/${encodeURIComponent(orderId)}`,
    };
  }

  /**
   * Waar de woninggegevens van deze bestelling vandaan komen.
   *
   * Sinds oktober 2026 zijn dat er drie: een adres (openbare bronnen), een
   * geupload energielabelrapport en een .epa-opname. Aan de bestelling zelf
   * was dat niet te zien, en dat is precies wat je wilt weten als een rapport
   * er vreemd uitziet -- de drie routes voeden de rekenkern verschillend.
   *
   * De `source` komt uit de handoff (de frontend zet hem); het model zegt of
   * er werkelijk een opname bij zat.
   */
  function invoerSoort(source, epaModel) {
    if (!epaModel) return "adres";
    return String(source || "").trim().toLowerCase() === "label_pdf" ? "label_pdf" : "epa";
  }

  /**
   * Internal-flow order creation — same as createPaymentOrder but skips
   * Mollie entirely. The order is born with status "paid" so the
   * existing processOrderById flow immediately runs render → PDF →
   * mail. Used by /api/internal/full/render for WoonWijzerWinkel staff.
   */
  /**
   * `sourceMeta.toestemming` bepaalt of deze bestelling bij de partner gemeld mag worden
   * (zie bestelmeldingMag in lib/mail_client.js). Bij een gratis rapport is een bestelling
   * niets anders dan een aanvraag, en dan is het vinkje het enige dat die melding
   * rechtvaardigt.
   */
  async function createInternalOrder({ req, email, address, confirmedData, epaModel = null, sourceMeta = null, opnameCorrecties = null }) {
    const baseUrl = getBaseUrl(req);
    const orderId = newOrderId();
    const downloadToken = newOrderToken();
    const redirectPath = config?.product?.redirectAfterPaymentPath || "/full_done.html";
    const monthUsage = incrementInternalQuota(dataDir);
    // Het e-mailadres van het account, niet dat van de bewoner: dit is de
    // teller waar de eigen limiet van een gastlogin op rust.
    //
    // ALLEEN ALS HET VOLLEDIGE RAPPORT VOOR DIT ACCOUNT MEETELT. Staat zijn
    // instelling op "snel", dan gaat zijn tegoed op aan het opzoeken en hoort
    // het rapport dat daarna komt er niet nog eens af te gaan. Zonder deze
    // voorwaarde zou dat stil toch gebeuren, want deze regel telde altijd.
    // De dagteller van de tenant loopt hoe dan ook door -- die telt
    // rapporten, ongeacht wie ze aanvraagt.
    const accountVoorTelling = (() => {
      const wie = req?.internalSession?.account || null;
      // Alleen een GAST wordt hier overgeslagen; voor het vaste account
      // blijft de telling gewoon lopen, want die is er voor de boekhouding
      // en niet voor een limiet.
      if (wie?.soort === "gast" && !teltVolledig(wie)) return null;
      return req?.internalSession?.email || null;
    })();
    const dagGebruik = verhoogDagteller(dataDir, new Date(), accountVoorTelling);

    createOrder({
      id: orderId,
      tenant_id: config.id,
      download_token: downloadToken,
      // We mark it "paid" so the existing recovery sweep + processing
      // pipeline treats it identically to a Mollie-paid order. The
      // payment block stays empty so it's clear in audit logs that
      // this was an internal render.
      status: "paid",
      created_at: nowIso(),
      updated_at: nowIso(),
      amount_eur: 0,
      email,
      address,
      confirmed_data: confirmedData,
      // De opname, wanneer de adviseur een .epa of een energielabelrapport
      // heeft geupload. fetchFullReportHtml() stuurt hem mee naar de
      // report-api, die dan met de gemeten schil rekent in plaats van met
      // schattingen uit openbare bronnen.
      epa_model: epaModel || null,
      opname_correcties: opnameCorrecties || null,
      payment: { id: null, status: "internal", checkout_url: null },
      report_html: "",
      pdf_filename: "",
      download_path: "",
      paid_at: nowIso(),
      mailed_at: null,
      processing_lock: false,
      error: "",
      source_meta: {
        ...(sourceMeta || {}),
        source: "internal_full_start",
        invoer: invoerSoort(sourceMeta?.invoer, epaModel),
        // Ook bij /api/full/aanvraag, die de sessie zelf leest en
        // req.internalSession niet zet. fetchFullReportHtml() leest dit veld
        // voor de ruimte in de hypotheek.
        internal_user: req?.internalSession?.email || readInternalSession(req)?.email || null,
        month_usage_after: monthUsage,
        dag_gebruik_na: dagGebruik,
      },
    });

    // Zonder betaalstap is dit het enige moment waarop iemand kan zien dat
    // er een aanvraag loopt. Opt-in via ORDER_ALERT_ADDRESSES.
    if (orderAlertsEnabled()) {
      sendOrderAlertEmail({
        kind: "requested",
        order: getOrderById(orderId) || { id: orderId, address, email },
        config,
      }).catch(() => {});
    }

    triggerBackgroundProcessing(orderId);

    return {
      order_id: orderId,
      done_url: `${baseUrl}${redirectPath}?order_id=${encodeURIComponent(orderId)}`,
      status_url: `${baseUrl}/api/full/order/${encodeURIComponent(orderId)}`,
      month_usage: monthUsage,
      month_max: getQuotaMax(),
    };
  }

  /**
   * Bestelling uit een overdracht (lib/overdracht.js): op rekening van de
   * partner, dus zonder Mollie. Net als de interne bestelling begint hij als
   * "paid", zodat de gewone verwerking en de herstelronde hem oppakken; aan
   * `payment.status` ("op_rekening") is te zien dat er niets is afgerekend.
   *
   * `amount_eur` is wat wij de partner voor dit rapport rekenen
   * (OVERDRACHT_PRIJS_EUR, anders de gewone prijs). De adviseur ziet dat
   * bedrag niet: de partner bepaalt zelf wat hij doorrekent.
   */
  function createOverdrachtOrder({ req, sessie, doel = "", voorkeuren = {} }) {
    const baseUrl = getBaseUrl(req);
    const orderId = newOrderId();
    const od = sessie.overdracht || {};
    // Deze bestelling kost ons evenveel als elke andere -- het taalmodel en
    // de rapportbouw draaien gewoon -- en werd tot 18 oktober 2026 nergens
    // geteld. Daardoor zag je op /api/internal/quota een rustige dag terwijl
    // er tientallen rapporten op rekening uitgingen, en gold het dagplafond
    // er niet voor. Het factuuroverzicht per maand
    // (GET /api/epa/overdrachten) blijft de bron voor wat we de partner
    // rekenen; dit gaat over onze eigen kosten en het vangnet.
    const monthUsage = incrementInternalQuota(dataDir);
    const dagGebruik = verhoogDagteller(dataDir);
    const prijs = Number(process.env.OVERDRACHT_PRIJS_EUR || config?.payment?.priceEur || 30);
    // ALLE VOORKEUREN, NIET ALLEEN HET DOEL.
    //
    // Hier stond alleen het doel. De adviseur vult op het scherm ook een
    // maximumbudget, een gemeentelijke subsidie en de vraag naar een geplande
    // verbouwing in, en het snelle rapport dat hij op datzelfde scherm ziet
    // rekent daar wél mee (epa_app.js stuurt ze naar /api/mid/stream). Het
    // volledige rapport dat hij hier bestelt kreeg ze niet. Twee documenten
    // over dezelfde woning, met andere scenario's -- en niets dat dat meldt.
    //
    // De velden zelf worden hier niet gekeurd: dat doet de report-api
    // (lib/confirmed_data.js), die een bedrag buiten zijn grenzen weglaat in
    // plaats van klemt. Hier alleen doorgeven wat er binnenkwam.
    const confirmedData = normalizeConfirmedDataInput({
      ...(doel ? { verduurzamingsdoel: doel } : {}),
      ...voorkeuren,
    });

    createOrder({
      id: orderId,
      tenant_id: config.id,
      download_token: newOrderToken(),
      status: "paid",
      created_at: nowIso(),
      updated_at: nowIso(),
      amount_eur: Number.isFinite(prijs) ? prijs : 0,
      email: od.adviseur_email,
      address: sessie.address || {},
      confirmed_data: confirmedData,
      epa_model: sessie.epa_model || null,
      // Wat de adviseur aan ons uitlezen corrigeerde, op het scherm waar hij
      // net vandaan komt. Zonder dit rekent het volledige rapport met de
      // oorspronkelijke uitlezing en staat er iets anders in dan hij zag.
      opname_correcties: leesOpnameCorrecties(req.body?.opname_correcties),
      payment: { id: null, status: "op_rekening", checkout_url: null },
      report_html: "",
      pdf_filename: "",
      download_path: "",
      paid_at: nowIso(),
      mailed_at: null,
      processing_lock: false,
      error: "",
      source_meta: {
        source: "overdracht",
        tenant_id: config.id,
        invoer: "epa",
        overdracht_id: od.id || null,
        adviseur_id: od.adviseur_id || null,
        dossier_id: od.dossier_id || null,
        op_rekening: true,
        month_usage_after: monthUsage,
        dag_gebruik_na: dagGebruik,
      },
    });

    if (orderAlertsEnabled()) {
      sendOrderAlertEmail({ kind: "requested", order: getOrderById(orderId), config }).catch(() => {});
    }
    meldOverdracht(orderId, "rapport.besteld").catch(() => {});
    triggerBackgroundProcessing(orderId);

    return {
      order_id: orderId,
      status_url: `${baseUrl}/api/full/order/${encodeURIComponent(orderId)}`,
    };
  }

  /**
   * De mailinstellingen voor deze bestelling. Een rapport uit een overdracht
   * gaat naar de adviseur, niet naar de bewoner; de tenant kan daar een eigen
   * openingszin voor zetten (`mail.bodyIntroOverdracht`).
   */
  function mailConfigVoor(order) {
    if (order?.source_meta?.source !== "overdracht" || !config?.mail?.bodyIntroOverdracht) return config;
    return { ...config, mail: { ...config.mail, bodyIntro: config.mail.bodyIntroOverdracht } };
  }

  /**
   * Een bestelling die definitief niet geleverd kan worden: de klant bericht
   * en zijn geld terug.
   *
   * WAAROM ALLEEN BIJ "error"
   * isRecoverableStatus() hieronder pakt paid, processing, report_generated,
   * pdf_created en mail_failed opnieuw op -- de herstelronde probeert die
   * gewoon nog eens. Alleen "error" is een eindstand. Zou je bij een
   * herstelbare stand al terugbetalen, dan betaal je terug terwijl het rapport
   * even later alsnog aankomt.
   *
   * EEN KEER, EN NIET VAKER
   * `refund` op de order is de afscherming. Staat er al een poging in, dan
   * doet deze functie niets meer. De herstelronde kan dezelfde order immers
   * meerdere keren langs de foutafhandeling sturen, en dan zou een klant twee
   * keer terugbetaald worden.
   *
   * DE MAIL GAAT ALTIJD, OOK ALS DE TERUGBETALING MISLUKT
   * Dat is de kern: wie de afrondpagina sloot, hoort anders niets. Mislukt de
   * terugbetaling, dan belooft de mail niets maar vraagt hij de klant contact
   * op te nemen -- en de operationele alert vertelt ons dat er met de hand
   * iets moet gebeuren.
   */
  async function meldMislukkingEnBetaalTerug(orderId) {
    const order = getOrderById(orderId);
    if (!order) return;
    if (order.status !== "error") return;
    if (order.refund) return; // al afgehandeld

    const betaald = order?.payment?.id && String(order?.mollie_status || order?.payment?.status) === "paid";
    let terugbetaling = { gepoogd: false, gelukt: false };

    if (betaald) {
      terugbetaling.gepoogd = true;
      try {
        const r = await refundMolliePayment({
          paymentId: order.payment.id,
          amountEur: Number(order.amount_eur),
          description: `Rapport niet geleverd (order ${orderId})`,
        });
        terugbetaling = { gepoogd: true, gelukt: true, id: r.id, status: r.status, bedrag_eur: r.bedrag_eur };
        logOrderPhase(orderId, "terugbetaald", { refund_id: r.id, bedrag_eur: r.bedrag_eur });
      } catch (e) {
        terugbetaling.error = String(e?.message || e).slice(0, 200);
        logOrderPhase(orderId, "terugbetaling_mislukt", { error: terugbetaling.error });
      }
    }

    // Eerst vastleggen, dan mailen: zo kan een mislukte mail niet leiden tot
    // een tweede terugbetaling bij de volgende herstelronde.
    updateOrder(orderId, { refund: { ...terugbetaling, at: nowIso() } });
    appendStep(orderId, terugbetaling.gelukt ? "refunded" : "refund_skipped", {
      betaald,
      error: terugbetaling.error || null,
    });

    try {
      await sendMislukteOrderEmail({ order: getOrderById(orderId), config, terugbetaling });
      appendStep(orderId, "failure_mail_sent", { to: order.email });
      logOrderPhase(orderId, "mislukking_gemeld", { to: order.email });
    } catch (e) {
      appendStep(orderId, "failure_mail_failed", { message: String(e?.message || e).slice(0, 200) });
      logOrderPhase(orderId, "mislukking_melden_faalde", { error: String(e?.message || e).slice(0, 160) });
    }
  }

  function isRecoverableStatus(status) {
    return ["paid", "processing", "report_generated", "pdf_created", "mail_failed"].includes(String(status || ""));
  }

  function triggerBackgroundProcessing(orderId) {
    setTimeout(async () => { try { await processOrderById(orderId); } catch {} }, 50);
  }

  /**
   * De bestelling melden bij de centrale database, na de oplevering.
   *
   * Gooit niet en blokkeert niets: de administratie mag de klant niet raken.
   * Lukt het niet, dan blijft centraal_gemeld_at leeg en pikt de herstelronde
   * hem later op -- dezelfde ronde die ook een vastgelopen render oppakt.
   */
  async function meldAanCentraal(order) {
    if (!centraalAan() || !order?.id || order.centraal_gemeld_at) return;
    const uit = await meldBestelling(order, config);
    if (uit.gemeld) {
      updateOrder(order.id, { centraal_gemeld_at: nowIso(), centraal_id: uit.id ?? null, centraal_fout: "" });
      appendStep(order.id, "centraal_gemeld", {
        id: uit.id ?? null,
        status_bijgewerkt: uit.status_bijgewerkt !== false,
        // Staat de bestelling er wel in maar liep een overgang vast, dan is
        // dat hier te zien. Zonder dit blijft "gemeld" een half verhaal.
        ...(uit.geweigerd_bij ? { geweigerd_bij: uit.geweigerd_bij, stand: uit.stand ?? null } : {}),
      });
      return;
    }
    // Wel vastleggen waarom, want de gateway noemt in zijn afwijzing de
    // toegestane waarden -- dat is de snelste weg naar een juiste koppeling.
    updateOrder(order.id, { centraal_fout: `${uit.reden}${uit.fouten ? `: ${JSON.stringify(uit.fouten).slice(0, 300)}` : ""}` });
    appendStep(order.id, "centraal_mislukt", { reden: uit.reden });
    console.warn(`[tenant-runtime] centraal: melden mislukt (${uit.reden}) voor bestelling ${order.id}`);
  }

  // Hoe vaak de herstelronde een melding aan de partner nog opnieuw probeert.
  // Per poging zijn dat er drie (lib/overdracht.js); daarna staat hij in de
  // bestelling en in het maandoverzicht, en is het handwerk.
  const OVERDRACHT_MAX_POGINGEN = Number(process.env.OVERDRACHT_WEBHOOK_MAX_POGINGEN || 30);

  /**
   * Een melding aan de partner over een bestelling uit een overdracht.
   *
   * Eén keer per soort: wat verzonden is, staat op de bestelling en gaat niet
   * nog eens. Gooit niet; een mislukte melding blijft staan voor de
   * herstelronde.
   */
  async function meldOverdracht(orderId, type) {
    if (!webhookAan()) return;
    const order = getOrderById(orderId);
    if (!order || order.source_meta?.source !== "overdracht") return;
    const eerder = order.overdracht_meldingen?.[type];
    if (eerder?.verzonden_op || (eerder?.pogingen || 0) >= OVERDRACHT_MAX_POGINGEN) return;

    const basisUrl = String(process.env.APP_BASE_URL || "").trim().replace(/\/$/, "");
    const rapportUrl = type === "rapport.geleverd"
      ? kiesDownloadLink({ rapportUrl: order.rapport_url, basisUrl, orderId: order.id, downloadToken: order.download_token })
      : "";
    const melding = bouwMelding(type, order, { rapportUrl });
    const uit = await verstuurMelding(melding);

    mergeOrder(orderId, (current) => {
      const vorige = current.overdracht_meldingen?.[type] || {};
      return {
        ...current,
        overdracht_meldingen: {
          ...(current.overdracht_meldingen || {}),
          [type]: {
            id: melding.id,
            verzonden_op: uit.gelukt ? nowIso() : null,
            pogingen: (vorige.pogingen || 0) + uit.pogingen,
            fout: uit.gelukt ? "" : uit.fout || "",
          },
        },
      };
    });
    if (!uit.gelukt) console.warn(`[tenant-runtime] overdracht: melding ${type} voor bestelling ${orderId} mislukt (${uit.fout})`);
  }

  /** Welke meldingen deze bestelling nog moet versturen, gezien haar stand. */
  function openOverdrachtMeldingen(order) {
    if (order?.source_meta?.source !== "overdracht") return [];
    const nodig = ["rapport.besteld"];
    if (order.status === "mailed") nodig.push("rapport.geleverd");
    if (order.status === "error") nodig.push("rapport.mislukt");
    return nodig.filter((t) => {
      const m = order.overdracht_meldingen?.[t];
      return !m?.verzonden_op && (m?.pogingen || 0) < OVERDRACHT_MAX_POGINGEN;
    });
  }

  // Of de eerste ronde al een regel in het log heeft gezet.
  let centraalGemeld = false;

  async function recoverPendingOrders() {
    const candidates = listOrders(200).filter((o) => isRecoverableStatus(o.status) && !o.processing_lock);
    for (const order of candidates) triggerBackgroundProcessing(order.id);
    // Meldingen aan de partner die eerder niet aankwamen. Na de bestelling,
    // zodat een vastgelopen melding nooit een bestelling ophoudt.
    if (webhookAan()) {
      for (const order of listOrders(10000)) {
        for (const type of openOverdrachtMeldingen(order)) await meldOverdracht(order.id, type);
      }
    }
    // Opgeleverde bestellingen die de centrale database nog niet kent. Dit is
    // de wachtrij die het doorsturen losmaakt van het bestelpad: een storing
    // bij de administratie kost hooguit vertraging, geen bestelling.
    if (!centraalAan()) return;
    // Hier een ruime schijf, net als bij het opruimen van pdf's, en niet de
    // 200 nieuwste van hierboven. Die grens hoort bij een vastgelopen render:
    // dat is altijd iets van vandaag. Een bestelling die de centrale database
    // nog niet kent kan juist oud zijn -- bij het eerste aanzetten is dat de
    // hele geschiedenis -- en zou voorbij plek 200 nooit meer aan de beurt
    // komen. Niet stil overslaan dus, maar per ronde een hap, zodat een
    // achterstand geleidelijk wegloopt en één ronde niet minutenlang duurt.
    const alle = listOrders(10000);
    const teMelden = kiesTeMelden(alle, CENTRAAL_PER_RONDE);

    // Eén regel in het log, want van buiten is niet te zien of er historie
    // wacht. "Er kwam niets binnen bij de centrale database" kan twee dingen
    // betekenen -- er was niets, of het melden klemt -- en zonder dit
    // onderscheid staar je naar een leeg overzicht zonder te weten waarom.
    // De eerste ronde na het starten meldt zich altijd, ook bij nul; daarna
    // alleen als er werkelijk iets te doen is. Een aantal, geen gegevens: dit
    // hoort in het log van de tenant, niet in een openbaar /health.
    const wachtrij = kiesTeMelden(alle, Number.MAX_SAFE_INTEGER).length;
    if (!centraalGemeld || wachtrij > 0) {
      console.log(`[tenant-runtime] centraal: ${wachtrij} bestelling(en) te melden, ${teMelden.length} deze ronde`);
    }
    centraalGemeld = true;

    for (const order of teMelden) await meldAanCentraal(order);
  }

  // PDF retention cleanup. Walks every order, deletes the PDF file
  // for any order whose mailed_at is older than PDF_RETENTION_DAYS
  // (default 365), and marks the order so the download route can
  // explain "this report has expired" instead of returning a bare
  // 404. The order JSON itself is kept indefinitely — it's tiny and
  // useful for support/debugging.
  function cleanupExpiredPdfs() {
    const retentionDays = Number(process.env.PDF_RETENTION_DAYS || 365);
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) return;
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;

    // Pull a generous slice — at WWW volume (a handful of orders per
    // day) we'd hit 10,000 only after ~10 years, well past any
    // retention window.
    const orders = listOrders(10000);
    let removed = 0;
    let errors = 0;
    for (const order of orders) {
      if (order.pdf_deleted_at) continue;
      if (!order.download_path) continue;
      // We use mailed_at as the anchor — that's when the customer
      // received the link. If for some reason mailed_at is missing,
      // fall back to created_at so we still clean up eventually.
      const anchor = order.mailed_at || order.created_at;
      if (!anchor) continue;
      const anchorMs = Date.parse(anchor);
      if (!Number.isFinite(anchorMs) || anchorMs > cutoffMs) continue;

      try {
        if (fs.existsSync(order.download_path)) {
          fs.unlinkSync(order.download_path);
        }
        updateOrder(order.id, {
          pdf_deleted_at: nowIso(),
          // We deliberately leave download_path / pdf_filename in
          // place — they're useful as an audit trail of what the
          // file was named when it existed.
        });
        removed++;
      } catch (err) {
        errors++;
        console.error(`PDF retention cleanup failed for order ${order.id}:`, err?.message || err);
      }
    }
    if (removed > 0 || errors > 0) {
      console.log(`PDF retention cleanup: removed=${removed} errors=${errors} retention=${retentionDays}d`);
    }
  }

  // Run cleanup once on boot, then every 24h. Render restarts the
  // service occasionally, so on-boot guarantees we don't drift past
  // retention even if the 24h timer never fires.
  function scheduleCleanup() {
    try { cleanupExpiredPdfs(); } catch (err) { console.error("cleanup error", err); }
    // unref(): in een draaiende tenant houdt de luisterende HTTP-server het
    // proces in leven, dus deze opruiming loopt gewoon door. Zonder unref
    // houdt de timer het event-loop óók bezig als er geen server luistert —
    // dan eindigt een proces dat alleen createTenantApp() aanroept nooit,
    // en blijft een testrun na de laatste assertie hangen.
    setInterval(() => {
      try { cleanupExpiredPdfs(); } catch (err) { console.error("cleanup error", err); }
    }, 24 * 60 * 60 * 1000).unref();
  }

  async function processOrderById(orderId) {
    let order = getOrderById(orderId);
    if (!order) throw new Error("Order niet gevonden.");
    if (["mailed", "done"].includes(order.status)) return order;
    if (order.processing_lock) return order;

    order = mergeOrder(orderId, (current) => ({
      ...current,
      processing_lock: true,
      status: isRecoverableStatus(current.status) ? "processing" : current.status,
      last_step: "processing_started",
      error: "",
      field_errors: null,
      render_debug: null,
    }));
    appendStep(orderId, "processing_started");

    try {
      appendStep(orderId, "render_html_started");
      const renderResult = order.report_html
        ? { html: order.report_html, meta: order.full_app_meta || null,
            rapportUrl: order.rapport_url || "", pdfBytes: null }
        : await fetchFullReportHtml({ order });
      const html = renderResult.html;
      order = updateOrder(orderId, {
        status: "report_generated",
        report_html: html,
        full_app_meta: renderResult.meta || null,
        // De link van de report-api bewaren, anders raakt een herpoging hem
        // kwijt: die hergebruikt de opgeslagen html en doet geen render meer.
        rapport_url: renderResult.rapportUrl || order.rapport_url || "",
        last_step: "render_html_done",
      });
      appendStep(orderId, "render_html_done", { html_chars: String(html || "").length });

      let pdfPath = order.download_path;
      let filename = order.pdf_filename;
      let pdfBuffer;

      if (pdfPath && fs.existsSync(pdfPath)) {
        pdfBuffer = fs.readFileSync(pdfPath);
      } else {
        appendStep(orderId, "pdf_started");
        // De report-api maakt de pdf nu zelf en stuurt hem mee. Lukt dat niet
        // -- een oudere report-api, of een sleutel zonder partnernaam -- dan
        // valt deze tenant terug op zijn eigen PDFBolt, zodat een betaalde
        // bestelling nooit blijft hangen op een configuratiefout. Die terugval
        // logt wel, anders blijft zo'n fout onzichtbaar.
        if (renderResult.pdfBytes) {
          pdfBuffer = renderResult.pdfBytes;
        } else {
          console.warn(
            `[tenant-runtime] order ${orderId}: geen pdf van de report-api, terugval op eigen PDFBolt. ` +
            "Controleer FULL_APP_RENDER_API_KEY en EPA_API_KEYS (zie /api/wie-ben-ik)."
          );
          pdfBuffer = await htmlToPdfBuffer(html);
        }
        // De report-api benoemt het bestand; zo heet de bijlage hetzelfde als
        // wat er achter de downloadlink vandaan komt. Geeft hij geen naam,
        // dan bepaalt deze tenant hem zelf, met dezelfde regel.
        filename = renderResult.pdfBestandsnaam || rapportBestandsnaam(order, renderResult.meta);
        pdfPath = path.join(pdfDir, filename);
        fs.writeFileSync(pdfPath, pdfBuffer);
        order = updateOrder(orderId, { status: "pdf_created", pdf_filename: filename, download_path: pdfPath, last_step: "pdf_done" });
        appendStep(orderId, "pdf_done", { filename });
      }

      try {
        appendStep(orderId, "mail_started", { to: order.email });
        // Build the public download URL using APP_BASE_URL. When it's
        // not configured we pass an empty string and the email template
        // omits the "view online" line. The link points at the short
        // /r/:id alias, which validates the token and streams the PDF.
        const baseUrlConfigured = String(process.env.APP_BASE_URL || "").trim().replace(/\/$/, "");
        // De link van de report-api gaat voor: die overleeft het opschorten of
        // hernoemen van deze tenant, en de eigen /r/-link niet. Heeft de
        // report-api er geen gegeven, dan de eigen link, zodat de klant altijd
        // iets krijgt.
        const downloadUrl = kiesDownloadLink({
          rapportUrl: renderResult.rapportUrl,
          basisUrl: baseUrlConfigured,
          orderId: order.id,
          downloadToken: order.download_token,
        });
        // Build a human-readable address line from whatever fields are
        // present. Tenants can use {{ADDRESS}} in their email template
        // and subject template. Format: "<postcode> <huisnummer><toevoeging>"
        // — toevoeging is concatenated to the housenumber without a space
        // (Dutch convention: "11A", not "11 A"). Falls back to addr_line
        // if a future caller stores the resolved BAG street/city line.
        const numberWithAddition = [order.address?.housenumber, order.address?.houseaddition]
          .filter(Boolean)
          .map((s) => String(s).trim())
          .join("");
        // De volledige adresregel komt uit de report-api ("Langekamp 9, 3848DX
        // Harderwijk"); de bestelling kent alleen postcode en huisnummer.
        // Daardoor stond er in de mail "Adres: 3848DX 9" terwijl het volledige
        // adres gewoon beschikbaar was -- en de bestandsnaam van de bijlage
        // gebruikte die bron al wel (eerste echte bestelling, 15 oktober 2026).
        const addressLine = renderResult.meta?.address_line
          || order.address?.addr_line
          || [order.address?.postalcode, numberWithAddition]
              .filter(Boolean).join(" ").trim()
          || "";
        await sendReportEmail({
          to: order.email,
          orderId: order.id,
          pdfBuffer,
          filename,
          config: mailConfigVoor(order),
          emailTemplate: templates.email,
          downloadUrl,
          addressLine,
          // De klantlink: adviseur en opvolgpartij in BCC (lib/klantlinks.js).
          extraBcc: Array.isArray(order.source_meta?.klantlink_bcc) ? order.source_meta.klantlink_bcc : [],
        });
      } catch (mailErr) {
        order = updateOrder(orderId, { status: "mail_failed", processing_lock: false, last_step: "mail_failed", render_debug: mailErr?.context || null, error: mailErr?.message || String(mailErr) });
        appendStep(orderId, "mail_failed", { message: mailErr?.message || String(mailErr) });
        throw mailErr;
      }

      order = updateOrder(orderId, { status: "mailed", mailed_at: nowIso(), processing_lock: false, last_step: "mail_done", error: "" });
      appendStep(orderId, "mail_done", { to: order.email });
      await meldAanCentraal(order);
      // Bestelmelding aan de partner (opt-in via BESTEL_MELDING_EMAIL), zodat zijn CRM een
      // rapportkoop uit hetzelfde formaat leest als een lead in plaats van uit de blind copy van
      // de klantmail. Fire-and-forget: een mislukte melding mag de oplevering niet omgooien.
      if (bestelMeldingAan()) {
        const bestelOrder = order;
        sendBestelMelding({ order: bestelOrder, config: mailConfigVoor(bestelOrder) })
          .then((uit) => {
            appendStep(bestelOrder.id, uit.sent ? "bestelmelding_verstuurd" : "bestelmelding_mislukt",
              uit.sent ? {} : { reden: uit.reason });
            if (!uit.sent) console.warn(`[tenant-runtime] bestelmelding mislukt (${uit.reason}) voor ${bestelOrder.id}`);
          })
          .catch(() => {});
      }
      // Fire-and-forget: de melding herhaalt een paar keer met pauzes, en dat
      // hoort de verwerking niet op te houden. Mislukt hij, dan pakt de
      // herstelronde hem op.
      meldOverdracht(orderId, "rapport.geleverd").catch(() => {});
      return order;
    } catch (e) {
      const current = getOrderById(orderId);
      const keepStatus = current?.status === "mail_failed" ? "mail_failed"
        : current?.status === "pdf_created" ? "pdf_created"
        : current?.status === "report_generated" ? "report_generated"
        : "error";
      logOrderPhase(orderId, "failed", { status: keepStatus, message: e?.message || String(e), step: e?.context?.step || current?.last_step || "error" });
      updateOrder(orderId, {
        status: keepStatus, processing_lock: false,
        last_step: e?.context?.step || current?.last_step || "error",
        field_errors: e?.context?.response_json?.field_errors || null,
        render_debug: e?.context || null,
        error: e?.message || String(e),
      });
      appendStep(orderId, e?.context?.step ? `${e.context.step}_failed` : "error", { message: e?.message || String(e) });
      // Operationele alert (opt-in via ORDER_ALERT_ADDRESSES). Bewust
      // fire-and-forget: een mislukte alert mag de foutafhandeling niet
      // overschrijven, en de order is hierboven al bijgewerkt.
      if (orderAlertsEnabled()) {
        sendOrderAlertEmail({
          kind: "failed",
          order: getOrderById(orderId) || { id: orderId },
          config,
          extra: { error: e?.message || String(e), step: e?.context?.step || current?.last_step || "error" },
        }).catch(() => {});
      }
      // Alleen bij de eindstand: de klant bericht en zijn geld terug. Bij een
      // herstelbare stand doet deze functie zelf niets, want de herstelronde
      // gaat het nog eens proberen. Fire-and-forget, zoals de alert: een
      // mislukte melding mag de foutafhandeling niet overschrijven.
      meldMislukkingEnBetaalTerug(orderId).catch(() => {});
      if (keepStatus === "error") meldOverdracht(orderId, "rapport.mislukt").catch(() => {});
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // Pages — read from this tenant's public/templates/ folder.
  // -------------------------------------------------------------------------
  // ── De cachemarkering komt uit het bestand ──────────────────────────────
  //
  // In de sjablonen staat ?v=20261029b achter /assets/mid_app.js en vrienden. Die
  // markering moest met de hand mee veranderen, en dat ging twee keer op een dag mis: het
  // bestand was nieuw, de markering niet, en een bezoeker die hier eerder was hield de
  // oude versie uit zijn cache. Op 29 oktober 2026 betekende dat de gegevenspoort voor
  // terugkerende bezoekers niet bestond, op een tenant die net publiek was gegaan -- en
  // van buiten was er niets aan te zien.
  //
  // Een markering die je met de hand bijhoudt is geen bewaking maar een herinnering, en
  // herinneringen falen precies op drukke dagen. Nu wordt hij uit de INHOUD van het
  // bestand afgeleid: verandert het bestand, dan verandert de url, en kan de cache niet
  // meer achterlopen. De waarde in het sjabloon doet er niet meer toe; hij blijft staan
  // als terugval voor een bestand dat niet gevonden wordt.
  //
  // Per boot berekend en onthouden: de bestanden veranderen niet tijdens het draaien, en
  // bij elke pagina opnieuw hashen zou werk zijn zonder opbrengst.
  const assetMarkeringen = new Map();

  function assetMarkering(bestandsnaam) {
    if (assetMarkeringen.has(bestandsnaam)) return assetMarkeringen.get(bestandsnaam);
    const abs =
      safeAssetPath(assetsDir, bestandsnaam) || safeAssetPath(gedeeldeAssetsDir, bestandsnaam);
    let markering = null;
    if (abs) {
      try {
        markering = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex").slice(0, 10);
      } catch {
        markering = null;
      }
    }
    assetMarkeringen.set(bestandsnaam, markering);
    return markering;
  }

  const ASSET_MARKERING_RE = /(\/assets\/([A-Za-z0-9_.\/-]+?)\?v=)([A-Za-z0-9._-]+)/g;

  function metVerseMarkeringen(html) {
    return String(html).replace(ASSET_MARKERING_RE, (heel, kop, naam, oud) => {
      const nieuw = assetMarkering(naam);
      return nieuw ? kop + nieuw : heel;
    });
  }

  function serveTemplatedPage(req, res, key, fallback) {
    const tpl = templates[key];
    if (!tpl) return res.status(404).type("text/plain").send(fallback);
    const html = fillTemplate(tpl, templateVars(config, {
      BASE_URL: getBaseUrl(req),
      HANDOFF_TOKEN: String(req.query.handoff || ""),
      ORDER_ID: String(req.query.order_id || ""),
      // Via `extra`, omdat templateVars() buiten createTenantApp staat en de
      // omgevingsoverride daar niet kan zien. Zo blijft er EEN plek die
      // bepaalt of de upload aan staat.
      labelPdfUpload: labelPdfAan(),
      epaUpload: epaUploadAan(req),
    }));
    res.type("text/html; charset=utf-8").send(metVerseMarkeringen(html));
  }

  // -------------------------------------------------------------------------
  // Toegangspoort: de hele tenant achter de adviseurslogin
  //
  // Aan te zetten per tenant met `features.toegang: true`. Bedoeld voor een
  // tenant die nog niet publiek is: De Energie Raadgever wordt voorlopig
  // alleen door adviseurs bediend, samen met de bewoner.
  //
  // HERGEBRUIKT DE BESTAANDE SESSIE
  // Dezelfde cookie en dezelfde WWW_INTERNAL_*-gegevens als de interne flow.
  // Een tweede inlogmechanisme ernaast zou twee keer onderhouden moeten
  // worden en twee keer fout kunnen gaan, voor dezelfde groep mensen.
  //
  // FAALT DICHT
  // Ontbreekt WWW_INTERNAL_SESSION_SECRET, dan tekent getInternalSecret() met
  // een willekeurige sleutel en verifieert geen enkele cookie. De site staat
  // dan op slot in plaats van open. Daarom hieronder een waarschuwing bij het
  // starten: dichtstaan zonder dat iemand kan inloggen is ook stuk.
  //
  // WAT OPEN BLIJFT, EN WAAROM
  // Standaard gaat alles dicht, zodat een nieuwe pagina niet per ongeluk
  // buiten de poort valt. De uitzonderingen zijn stuk voor stuk dingen die
  // hun eigen slot hebben of die van buiten moeten blijven werken:
  //   - /health            toezicht
  //   - /intern…           de inlogpagina zelf, anders kun je niet naar binnen
  //   - /assets/…          de loginpagina heeft zijn stijl en logo nodig
  //   - /api/tenant        merkgegevens die diezelfde pagina ophaalt
  //   - /api/full/webhook/ Mollie meldt zich server-naar-server, zonder cookie
  //   - /r/… en /api/full/order/…  de downloadlink van 365 dagen; wie al
  //                        betaald heeft moet bij zijn rapport kunnen,
  //                        ook lang nadat de poort dichtging
  //   - /api/full/handoff…, /api/mid/full-report-handoff, /api/full/prefill/…
  //                        overdracht van een partner, met een eigen sleutel
  //                        of een token in het pad
  //   - /api/epa/overdracht…, /api/admin/  eigen sleutel (de uploads niet: die
  //                        horen achter de login)
  //
  // LET OP: met de poort aan kan een bezoeker die via een partneroverdracht
  // binnenkomt de bestelpagina niet laden -- die staat achter de login. Voor
  // een tenant mét overdrachtspartners (Softbee) hoort deze schakelaar dus
  // uit te staan.
  // -------------------------------------------------------------------------
  const TOEGANG_OPEN = [
    "/health",
    // Je leest een privacyverklaring VOORDAT je gegevens achterlaat, en een
    // bezoeker die het vinkje aanklikt heeft geen inlog. Achter de poort zou
    // de link in het toestemmingsvinkje op een inlogscherm uitkomen.
    "/privacyverklaring.html",
    "/algemene-voorwaarden.html",
    "/api/tenant",
    "/api/internal/login",
    "/api/internal/logout",
  ];
  const TOEGANG_OPEN_PREFIX = [
    "/intern",
    // De persoonlijke link van een klant (lib/klantlinks.js): die opent zonder inlog.
    "/k/",
    "/assets/",
    "/r/",
    "/api/full/webhook/",
    "/api/full/order/",
    "/api/full/handoff",
    "/api/full/prefill/",
    "/api/mid/full-report-handoff",
    "/api/mid/full-handoff-config",
    // Alleen de overdracht uit de partnersoftware, die een eigen sleutel heeft
    // (vereisOverdrachtSleutel). Hier stonden tot 29 december 2026 heel /api/epa/
    // en /api/label-pdf/ open, en daarmee ook de uploads /api/epa/ingest en
    // /api/label-pdf/ingest: die hebben geen sleutel en kosten een aanroep van de
    // report-api. Met de poort dicht kon een bezoeker zonder login dus nog steeds
    // een .epa of label laten verwerken -- gezien bij Softbee, toen Dennis de tool
    // "alleen nog met een inlog" wilde.
    "/api/epa/overdracht",
    "/api/admin/",
  ];

  function toegangAan() {
    return Boolean(config.features?.toegang);
  }

  if (toegangAan() && !String(process.env.WWW_INTERNAL_SESSION_SECRET || "").trim()) {
    console.warn(
      `[tenant-runtime] LET OP: features.toegang staat aan voor '${config.id}' maar ` +
      "WWW_INTERNAL_SESSION_SECRET ontbreekt. De site staat dan volledig op slot: " +
      "inloggen lukt niemand."
    );
  }

  app.use((req, res, next) => {
    if (!toegangAan()) return next();
    const pad = req.path || "";
    if (TOEGANG_OPEN.includes(pad)) return next();
    if (TOEGANG_OPEN_PREFIX.some((p) => pad.startsWith(p))) return next();
    if (readInternalSession(req)) return next();
    // Een klant met een geldige persoonlijke link (lib/klantlinks.js). Wat hij mag, bewaken de
    // routes zelf: een woning, begrensde tellers, geen uploads en niets onder /intern.
    if (readKlantSessie(req)) return next();
    const wilHtml = String(req.headers.accept || "").includes("text/html");
    if (wilHtml) return res.redirect("/intern");
    return res.status(401).json({ error: "Niet ingelogd.", code: "toegang_vereist" });
  });

  // --- Een rem op de routes die geld kosten -------------------------------
  //
  // Zie lib/snelheidsgrens.js voor wat dit wel en niet is. Kort: een tenant
  // zonder toegangspoort laat deze routes voor iedereen open, en ze kosten
  // per aanroep geld (Altum, het taalmodel, de report-api). Er stond nergens
  // een grens.
  //
  // Wie is ingelogd gaat vrijuit. Een adviseur die achter elkaar tien
  // woningen doorrekent hoort geen rem tegen te komen; het gaat om de
  // aanroeper zonder formulier en zonder account.
  const DURE_ROUTES = [
    // De publieke aanvraag van het volledige rapport. Die kost het meest van alles op
    // deze lijst -- data plus taalmodel -- en is sinds 29 oktober 2026 zonder login te
    // bereiken.
    "/api/full/aanvraag",
    "/api/mid/lookup",
    "/api/full/lookup-address",
    "/api/mid/stream",
    // De betaalstap van de betaalde variant (lib/varianten.js): elke aanroep maakt een betaling bij Mollie.
    "/api/mid/betaling",
    "/api/mid/listing-extract",
    "/api/epa/ingest",
    "/api/label-pdf/ingest",
  ];
  const DURE_PER_UUR = Number(process.env.TENANT_DURE_AANROEPEN_PER_UUR || 20);
  const dureGrens = maakSnelheidsgrens({ perVenster: DURE_PER_UUR, vensterMs: 60 * 60 * 1000 });

  // Wat een klant met een persoonlijke link NIET mag: uploads en de betaalstap. Die horen bij
  // de adviseur; de klant werkt met het adres van zijn link.
  const KLANT_DICHT = new Set(["/api/mid/betaling", "/api/mid/listing-extract", "/api/epa/ingest", "/api/label-pdf/ingest"]);

  app.use(DURE_ROUTES, (req, res, next) => {
    if (klantModus(req)) {
      // De klant heeft geen rem per IP maar de tellers van zijn link (in de routes zelf).
      const pad = `${req.baseUrl || ""}${req.path === "/" ? "" : req.path || ""}`;
      if (KLANT_DICHT.has(pad) || KLANT_DICHT.has(req.baseUrl)) {
        return res.status(403).json({ error: "Dit kan niet via de persoonlijke link. Neem contact op met uw adviseur.", code: "klantlink_niet_toegestaan" });
      }
      return next();
    }
    if (DURE_PER_UUR <= 0) return next();
    if (readInternalSession(req)) return next();
    const uit = dureGrens.tel(getClientIp(req) || "onbekend");
    if (uit.toegestaan) return next();
    res.setHeader("Retry-After", String(uit.wachtS));
    return res.status(429).json({
      error: "Te veel aanvragen vanaf dit adres. Probeer het over een uur opnieuw.",
      code: "te_veel_aanvragen",
    });
  });

  // Root route: precedence is onepagerStart → midStart → fullStart. The
  // first template the tenant ships becomes the landing page.
  app.get("/", (req, res) => {
    if (templates.onepagerStart) return serveTemplatedPage(req, res, "onepagerStart", "Pagina niet beschikbaar.");
    if (templates.midStart) return serveTemplatedPage(req, res, "midStart", "Pagina niet beschikbaar.");
    return res.redirect("/full_start.html");
  });
  app.get("/onepager_start.html", (req, res) => serveTemplatedPage(req, res, "onepagerStart", "Onepager niet beschikbaar voor deze tenant."));
  app.get("/mid_start.html", (req, res) => serveTemplatedPage(req, res, "midStart", "Mid-rapport niet beschikbaar voor deze tenant."));
  app.get("/full_start.html", (req, res) => serveTemplatedPage(req, res, "fullStart", "Pagina niet beschikbaar."));
  app.get("/full_done.html",  (req, res) => serveTemplatedPage(req, res, "fullDone",  "Pagina niet beschikbaar."));
  app.get("/algemene-voorwaarden.html", (req, res) => serveTemplatedPage(req, res, "terms", "Algemene voorwaarden niet beschikbaar."));
  // De privacyverklaring waar het toestemmingsvinkje naar verwijst. Zonder
  // deze pagina stond er in dat vinkje "zie de privacyverklaring" zonder link
  // -- een akkoord dat verwijst naar een document dat er niet is.
  app.get("/privacyverklaring.html", (req, res) => serveTemplatedPage(req, res, "privacy", "Privacyverklaring niet beschikbaar."));

  // -------------------------------------------------------------------------
  // Internal flow (WoonWijzerWinkel staff)
  // -------------------------------------------------------------------------
  // /intern                       → login page (or redirect to /intern/full_start.html if signed in)
  // /intern/full_start.html       → cookie-protected full-report intake page
  // POST /api/internal/login      → email + password → set cookie
  // POST /api/internal/logout     → clear cookie
  // POST /api/internal/full/render → cookie-protected, skip Mollie, render+mail
  // GET  /api/internal/quota      → returns { used, max, month, remaining }

  /**
   * Een tenant met EEN tool in plaats van twee ingangen.
   *
   * De interne flow had een eigen intakepagina (/intern/full_start.html) naast
   * de publieke tool op /. Twee formulieren voor dezelfde woning, die uit
   * elkaar liepen: de publieke kreeg de upload van een energielabel, het
   * aantal zonnepanelen en de advertentie erbij, de interne niet.
   *
   * Staat deze schakelaar aan, dan is / de enige tool en is /intern nog
   * uitsluitend de inlogpagina. WoonWijzerWinkel houdt de oude indeling: daar
   * IS de interne pagina de werkplek van de adviseur, los van de publieke.
   */
  function eenToolAan() {
    return Boolean(config.features?.eenTool);
  }

  /**
   * De gegevenspoort: de bezoeker laat eerst naam, e-mail en telefoonnummer achter,
   * daarna is hij vrij om het snelle en het volledige rapport aan te vragen.
   *
   * WAAROM DIT BESTAAT
   * Een publieke tenant heeft geen inlog, en elk ingevuld adres kost ons circa een euro
   * aan Altum-data. De poort zet daar een naam bij voordat die rekening loopt. En hij
   * levert precies de groep die we willen kunnen matchen: iemand die zijn gegevens
   * achterlaat en zich later op eigen initiatief bij de partner meldt, is factureerbaar
   * (besluit Dennis, 28-10-2026).
   *
   * WAT DE POORT NIET IS
   * Geen toestemming. De poort vraagt gegevens om de dienst te kunnen leveren; de
   * toestemming om die gegevens met de partner te delen is een eigen, expliciete stap bij
   * elke rapportaanvraag. Die twee door elkaar halen levert een toestemming op die je moet
   * geven om de dienst te krijgen, en dat is geen vrije toestemming -- zie de
   * privacyverklaring die deze runtime zelf bedient ("opvolging -- ALLEEN als u daar
   * toestemming voor geeft").
   *
   * EEN INGELOGDE ADVISEUR GAAT VRIJUIT, net als bij de rem op de dure routes: Maurice en
   * Wouter testen met hun gastlogin en horen geen leadformulier voor zichzelf te zien.
   */
  function gegevensPoortAan() {
    return poortPlaats() !== false;
  }

  /**
   * WAAR de poort staat, niet alleen OF hij er is.
   *
   * - "vooraf"       voor de eerste aanroep die geld kost (het adres opzoeken). Zo staat
   *                  er een naam bij voordat de rekening loopt.
   * - "bij_download" pas bij de download van het snelle rapport of de aanvraag van het
   *                  volledige. Lagere drempel, maar het opzoeken is dan al betaald.
   *
   * Dennis verwacht naar "bij_download" te gaan zodra het snelle rapport goedkoper kan
   * (29 oktober 2026). Daarom is dit een instelling en geen tak in de code: de
   * omschakeling is dan één regel in de tenantconfiguratie.
   *
   * `true` blijft "vooraf" lezen, zodat een config die dat al zet niet verandert.
   */
  function poortPlaats() {
    const waarde = config.features?.gegevensPoort;
    if (waarde === true) return "vooraf";
    if (waarde === "vooraf" || waarde === "bij_download") return waarde;
    return false;
  }

  /** Waar een ingelogde adviseur hoort uit te komen. */
  function naLogin() {
    return eenToolAan() ? "/" : "/intern/full_start.html";
  }

  app.get("/intern", (req, res) => {
    // If already signed in, skip the login page and go straight to the
    // intake form. The intake page is itself cookie-protected so an
    // expired session bounces back here.
    if (readInternalSession(req)) return res.redirect(naLogin());
    return serveTemplatedPage(req, res, "internLogin", "Interne login niet beschikbaar voor deze tenant.");
  });

  // Common-typo aliases — different staff members try slightly different
  // URLs on first login, so we fold them all back to /intern. No magic
  // logic, just redirects.
  app.get("/intern/", (req, res) => res.redirect("/intern"));
  app.get("/intern.html", (req, res) => res.redirect("/intern"));
  app.get("/intern-login", (req, res) => res.redirect("/intern"));
  app.get("/intern-login.html", (req, res) => res.redirect("/intern"));
  app.get("/intern/login", (req, res) => res.redirect("/intern"));
  app.get("/intern/login.html", (req, res) => res.redirect("/intern"));

  app.get("/intern/full_start.html", requireInternalSession, (req, res) => {
    // Met een tool bestaat deze pagina niet meer. Een adviseur met een oude
    // bladwijzer hoort geen 404 te krijgen maar de tool.
    if (eenToolAan()) return res.redirect("/");
    return serveTemplatedPage(req, res, "internFullStart", "Interne pagina niet beschikbaar voor deze tenant.");
  });

  // --- Rem op het raden van het wachtwoord ---------------------------------
  //
  // De login vergelijkt in constante tijd en de cookie is HttpOnly, Secure en
  // SameSite=Lax -- maar er was niets dat het ONBEPERKT PROBEREN tegenhield.
  // Eén gedeeld wachtwoord plus onbeperkte pogingen is te raden op HTTP-snelheid.
  //
  // Alleen MISLUKTE pogingen tellen. Een adviseur die tien keer per dag
  // inlogt hoort zichzelf niet buiten te sluiten; iemand die staat te raden
  // haalt per definitie alleen mislukkingen.
  //
  // Zelfde vorm als leadCheckRate() hierboven, inclusief het opruimen: de
  // sleutel is een IP-adres, dus zonder opruimen groeit de map mee met elk
  // nieuw adres.
  const LOGIN_MAX_MISLUKT = Number(process.env.LOGIN_MAX_MISLUKT_PER_KWARTIER || 10);
  const LOGIN_VENSTER_MS = 15 * 60 * 1000;
  const loginMislukt = new Map(); // ip -> array of epoch_ms

  function loginTeVaakMis(ip) {
    if (!ip) return false;
    const grens = Date.now() - LOGIN_VENSTER_MS;
    const lijst = (loginMislukt.get(ip) || []).filter((t) => t > grens);
    loginMislukt.set(ip, lijst);
    return lijst.length >= LOGIN_MAX_MISLUKT;
  }

  function loginMisluktGeteld(ip) {
    if (!ip) return;
    const grens = Date.now() - LOGIN_VENSTER_MS;
    const lijst = (loginMislukt.get(ip) || []).filter((t) => t > grens);
    lijst.push(Date.now());
    loginMislukt.set(ip, lijst);
    if (loginMislukt.size > 500) {
      for (const [k, ts] of loginMislukt) {
        if (!ts.some((t) => t > grens)) loginMislukt.delete(k);
      }
    }
  }

  app.post("/api/internal/login", (req, res) => {
    const ip = getClientIp(req);
    if (loginTeVaakMis(ip)) {
      // Geen aparte melding: wie staat te raden hoort niet te weten of hij
      // op het wachtwoord of op de rem stuit.
      return res.status(429).json({ error: "Te veel pogingen. Probeer het over een kwartier opnieuw." });
    }
    const email = String(req.body?.email || "");
    const password = String(req.body?.password || "");
    const account = checkInternalCredentials(email, password);
    if (!account) {
      loginMisluktGeteld(ip);
      return res.status(401).json({ error: "Onjuiste inlognaam of wachtwoord." });
    }
    const exp = Date.now() + INTERNAL_COOKIE_TTL_MS;
    // `soort` staat erbij om het te kunnen lezen zonder de lijst erbij te
    // halen; wat een account MAG wordt bij elk verzoek opnieuw opgezocht
    // (zie readInternalSession), zodat de cookie geen rechten vastlegt.
    const cookieValue = signInternalCookie({ email: account.email, soort: account.soort, exp }, "sessie");
    // Cookie attributes:
    //   HttpOnly  — JS can't read it, so an XSS hole can't steal the
    //               session even if one exists.
    //   Secure    — only sent over HTTPS, which Render always provides.
    //   SameSite=Lax — sent on top-level navigations + GETs, blocks the
    //               cookie on cross-site POSTs (mild CSRF protection).
    //   Path=/    — the cookie is needed for both /intern* pages and
    //               /api/internal/* requests.
    res.setHeader("Set-Cookie",
      `${INTERNAL_COOKIE_NAME}=${encodeURIComponent(cookieValue)}; ` +
      `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(INTERNAL_COOKIE_TTL_MS / 1000)}`
    );
    return res.json({ ok: true, redirect: naLogin() });
  });

  app.post("/api/internal/logout", (req, res) => {
    res.setHeader("Set-Cookie", `${INTERNAL_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    return res.json({ ok: true });
  });

  // ── De klantlink: delen en openen (lib/klantlinks.js) ───────────────────
  //
  // POST /api/klantlink               adviseur: maak een link en deel hem per WhatsApp of e-mail
  // GET  /api/klantlink/mijn          adviseur: zijn links, met de stand
  // POST /api/klantlink/:id/intrekken adviseur: een eigen link intrekken
  // GET  /k/:token                    klant: de link openen (zet de klantcookie, naar de tool)
  const klantlinkGrens = maakSnelheidsgrens({ perVenster: Number(process.env.KLANTLINKS_PER_UUR || 60), vensterMs: 60 * 60 * 1000 });

  app.post("/api/klantlink", requireInternalSession, async (req, res) => {
    if (!klantlinkAan(config)) return res.status(404).json({ error: "Niet beschikbaar." });
    const adviseur = req.internalSession.account;
    if (!klantlinkGrens.tel(adviseur.email).toegestaan) {
      return res.status(429).json({ error: "Te veel links in korte tijd. Probeer het over een uur opnieuw.", code: "te_veel_aanvragen" });
    }
    const body = req.body || {};
    const kanaal = ["whatsapp", "email", "link"].includes(body.kanaal) ? body.kanaal : "";
    const naam = String(body.naam || "").trim().slice(0, 120);
    const telefoon = String(body.telefoon || "").trim().slice(0, 40);
    const klantEmail = String(body.email || "").trim().slice(0, 200);
    const errors = {};
    if (!kanaal) errors.kanaal = "Kies WhatsApp of e-mail.";
    if (kanaal !== "link" && !naam) errors.naam = "Vul de naam van de klant in.";
    if (kanaal === "whatsapp" && !telefoonVoorWhatsapp(telefoon)) errors.telefoon = "Vul een geldig mobiel nummer in, bijvoorbeeld 06 12345678.";
    if (kanaal === "email" && !validateEmail(klantEmail)) errors.email = "Vul een geldig e-mailadres in.";
    const adresIn = body.address && typeof body.address === "object" ? normalizeAddressInput(body.address) : null;
    const adres = adresIn && adresIn.postalcode && adresIn.housenumber ? adresIn : null;
    if (Object.keys(errors).length) return res.status(400).json({ error: "Controleer de gegevens.", field_errors: errors });

    const { geldigDagen } = klantlinkInstellingen(config);
    const { link, token } = klantlinks.maak({
      adviseurEmail: adviseur.email,
      kanaal,
      klantNaam: naam,
      klantTelefoon: kanaal === "whatsapp" ? telefoon : "",
      klantEmail: kanaal === "email" ? klantEmail : "",
      adres,
      confirmedData: adres && body.confirmed_data && typeof body.confirmed_data === "object" ? normalizeConfirmedDataInput(body.confirmed_data) : null,
      geldigDagen,
    });
    const url = `${getBaseUrl(req)}/k/${token}`;
    const bericht = uitnodigingTekst({ klantNaam: naam, adviseur, url });
    let gemaild = false;
    let mailFout = "";
    if (kanaal === "email") {
      try {
        await verstuurMail(bouwUitnodigingMail({ config, adviseur, klantNaam: naam, klantEmail, url }), "Uitnodiging");
        gemaild = true;
      } catch (e) {
        mailFout = "De e-mail kon niet worden verstuurd. Kopieer de link en stuur hem zelf.";
        // eslint-disable-next-line no-console
        console.warn("[klantlink] uitnodiging mailen mislukt:", e?.message || e);
      }
    }
    return res.json({
      ok: true,
      id: link.id,
      url,
      bericht,
      verloopt_op: link.verloopt_op,
      ...(kanaal === "whatsapp" ? { whatsapp_url: whatsappUrl(telefoon, bericht) } : {}),
      ...(kanaal === "email" ? { gemaild, ...(mailFout ? { mail_fout: mailFout } : {}) } : {}),
    });
  });

  app.get("/api/klantlink/mijn", requireInternalSession, (req, res) => {
    if (!klantlinkAan(config)) return res.status(404).json({ error: "Niet beschikbaar." });
    const links = klantlinks.vanAdviseur(req.internalSession.email).map((l) => ({
      id: l.id, kanaal: l.kanaal, klant_naam: l.klant_naam, adres: l.adres, aangemaakt_op: l.aangemaakt_op,
      verloopt_op: l.verloopt_op, geopend_op: l.geopend_op, ingetrokken_op: l.ingetrokken_op, geldig: l.geldig,
      doorrekeningen: l.doorrekeningen || 0, volledig: l.volledig || 0, aanvragen: (l.aanvragen || []).length,
    }));
    return res.json({ links });
  });

  app.post("/api/klantlink/:id/intrekken", requireInternalSession, (req, res) => {
    if (!klantlinkAan(config)) return res.status(404).json({ error: "Niet beschikbaar." });
    const id = String(req.params.id || "");
    const eigen = klantlinks.vanAdviseur(req.internalSession.email).some((l) => l.id === id);
    if (!eigen) return res.status(404).json({ error: "Link niet gevonden." });
    klantlinks.werkBij(id, (l) => { l.ingetrokken_op = l.ingetrokken_op || new Date().toISOString(); });
    return res.json({ ok: true });
  });

  app.get("/k/:token", (req, res) => {
    const link = klantlinkAan(config) ? klantlinks.vindOpToken(String(req.params.token || "")) : null;
    const adviseur = link ? vindAccount(link.adviseur_email) : null;
    if (!link || !adviseur) {
      res.status(404).setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(`<!DOCTYPE html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link niet geldig</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:60px auto;padding:0 20px;color:#1f2937;line-height:1.55;">
<h1 style="font-size:22px;">Deze link werkt niet meer</h1>
<p>De persoonlijke link is verlopen of ingetrokken. Neem contact op met uw hypotheekadviseur; die kan u een nieuwe link sturen.</p>
</body></html>`);
    }
    if (!link.geopend_op) klantlinks.werkBij(link.id, (l) => { l.geopend_op = new Date().toISOString(); });
    zetKlantCookie(res, link);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    return res.redirect(302, "/");
  });

  /**
   * Mag dit gastaccount nog, voor deze soort rapport?
   *
   * EEN PLEK, EN DIE GELDT VOOR ALLEBEI DE SOORTEN. Tot 4 november 2026 stond
   * deze controle twee keer uitgeschreven bij de volledige-rapportroutes, en
   * helemaal niet bij het opzoeken. Dat laatste was het gat: het opzoeken van
   * een woning doet vijf betaalde adresaanroepen -- circa een euro -- en dat
   * gebeurt al bij het snelle advies. Een gast kon dus de hele dag woningen
   * opzoeken zonder dat er ergens een teller liep.
   *
   * Waarvoor het tegoed geldt staat per account in GASTLOGINS (vierde veld:
   * beide, snel of volledig). Geldt het niet voor deze soort, dan doet deze
   * functie niets -- geen weigering en geen plek.
   *
   * PER AANVRAAG EN NIET PER WONING, en dat is een bewuste keuze. Ik heb het
   * eerst per woning gebouwd -- dan kost een woning van begin tot eind een
   * plek -- maar dat klopt niet met de rekening: een volledig rapport kost
   * elke keer opnieuw een modelaanroep, ook voor een adres dat al eens is
   * opgezocht. Staat de instelling op "beide", dan gaan er dus twee plekken
   * af als een gast van het snelle advies doorgaat naar het volledige
   * rapport. Dat is de bedoeling; de ruimte zet je met dagmax.
   *
   * ALLEEN CONTROLEREN, NIET TELLEN. Het volledige rapport telt zichzelf al
   * mee in createInternalOrder(); zou deze functie dat ook doen, dan ging er
   * twee af. Het opzoeken heeft zo'n plek niet en telt daarom in de route
   * zelf, met verhoogAccountteller().
   *
   * @param {object|null} account  uit de sessie
   * @param {"snel"|"volledig"} soort
   * @returns {object|null} null = doorgaan; anders de body voor een 429.
   */
  function gastTegoedBlokkeert(account, soort) {
    if (account?.soort !== "gast") return null;
    if (!(soort === "snel" ? teltSnel(account) : teltVolledig(account))) return null;

    // PER DAG EN/OF PER MAAND (3 december 2026). Welke van de twee remt en
    // hoe de zin luidt staat in tegoedStand() (lib/gastlogins.js), zodat de
    // melding hier en de teller op het scherm hetzelfde zeggen.
    const nu = new Date();
    const dagGebruik = getDagGebruikVoorAccount(dataDir, account.email, nu);
    const maandGebruik = getMaandGebruikVoorAccount(dataDir, account.email, nu);
    const stand = tegoedStand(account, { dagGebruik, maandGebruik, date: nu });
    if (!stand || stand.resterend > 0) return null;

    // De eenheid volgt de instelling, want "volledige rapporten" is
    // misleidend zodra het opzoeken ook meetelt -- dan is de gast door zijn
    // tegoed heen zonder ooit een volledig rapport te hebben aangevraagd.
    const een = stand.max === 1;
    const eenheid = teltSnel(account) && teltVolledig(account)
      ? (een ? "1 rapport" : `${stand.max} rapporten`)
      : teltSnel(account)
        ? (een ? "1 woning" : `${stand.max} woningen`)
        : (een ? "1 volledig rapport" : `${stand.max} volledige rapporten`);
    const perDag = stand.periode === "dag";
    return {
      error: stand.max === 0
        ? "Dit account kan geen rapporten aanvragen."
        : perDag
          ? `Dit account mag ${eenheid} per dag. Dat tegoed is vandaag op; morgen kan het weer.`
          : `Dit account mag ${eenheid} per maand. Dat tegoed is deze maand op; vanaf ${volgendeMaandTekst(nu)} kan het weer.`,
      code: "accountlimiet_bereikt",
      periode: stand.periode,
      dagmax: account.dagmax ?? null,
      dag_gebruik: dagGebruik,
      maandmax: account.maandmax ?? null,
      maand_gebruik: maandGebruik,
      telt: account.telt,
      telt_uitleg: teltUitleg(account),
    };
  }


  // De adviseur, of een klant met een persoonlijke link (lib/klantlinks.js). Voor de klant is
  // "de sessie" die van zijn adviseur: het rapport telt mee voor diens tegoed, en de ruimte in
  // de hypotheek volgt diens instelling. Wat de klant extra niet mag, staat in de route.
  function requireInternalOfKlant(req, res, next) {
    const klant = klantModus(req);
    if (!klant) return requireInternalSession(req, res, next);
    req.internalSession = { email: klant.adviseur.email, account: klant.adviseur, klantlink: klant.link };
    return next();
  }

  app.post("/api/internal/full/render", requireInternalOfKlant, async (req, res) => {
    try {
      const klantLink = req.internalSession?.klantlink || null;
      // Een klant uploadt geen opname; hij werkt met het adres van zijn link.
      const epaModel = !klantLink && req.body?.epa_model && typeof req.body.epa_model === "object" ? req.body.epa_model : null;
      // Met een opname is het adres van de opname leidend en zijn de
      // formuliervelden aanvullend -- dezelfde regel als op de publieke
      // handoff (handleMidHandoff). Zonder deze gelijkschakeling kon een
      // adviseur een .epa wel in het snelle rapport gebruiken maar niet in
      // het volledige.
      const address = normalizeAddressInput(req.body?.address || (epaModel ? epaModel.address : null) || req.body || {});
      const email = String(req.body?.email || "").trim();
      const confirmedData = normalizeConfirmedDataInput(req.body?.confirmed_data || {});
      const errors = {};
      if (!validateEmail(email)) errors.email = "Geldig e-mailadres is verplicht.";
      if (!epaModel) {
        if (!address.postalcode) errors.postalcode = "Postcode is verplicht.";
        if (!address.housenumber) errors.housenumber = "Huisnummer is verplicht.";
        Object.assign(errors, validateConfirmedDataBasic(confirmedData));
      }
      if (Object.keys(errors).length) return res.status(400).json({ error: "Ongeldige invoer.", field_errors: errors });
      if (klantLink) {
        if (!klantAdresMag(req, res, address)) return;
        const { maxVolledig } = klantlinkInstellingen(config);
        if ((klantLink.volledig || 0) >= maxVolledig) {
          return res.status(429).json({ error: "Het volledige rapport voor uw woning is al aangevraagd. U ontvangt het per e-mail; neem bij vragen contact op met uw adviseur.", code: "klantlink_limiet" });
        }
      }

      // Het dagplafond. Pas hier, na de veldcontrole: een afgekeurd formulier
      // hoort geen plek van vandaag op te maken.
      const plafond = dagplafond();
      if (plafond > 0 && getDagGebruik(dataDir) >= plafond) {
        return res.status(429).json({
          error: `Er zijn vandaag al ${plafond} rapporten aangevraagd. Probeer het morgen opnieuw.`,
          code: "dagplafond_bereikt",
          dagplafond: plafond,
        });
      }

      // En de eigen limiet van een gastlogin. Die staat NA het dagplafond,
      // zodat een gast nooit meer ruimte heeft dan de tenant zelf, en hij
      // meldt het aantal erbij: een demo die zonder uitleg stopt lijkt stuk.
      const geweigerd = gastTegoedBlokkeert(req.internalSession?.account || null, "volledig");
      if (geweigerd) return res.status(429).json(geweigerd);

      const payload = await createInternalOrder({
        req, email, address, confirmedData, epaModel,
        opnameCorrecties: leesOpnameCorrecties(req.body?.opname_correcties),
        sourceMeta: {
          tenant_id: config.id,
          request_id: String(req.body?.request_id || "").trim(),
          invoer: klantLink ? "klantlink" : String(req.body?.source || "").trim(),
          toestemming: klantLink ? true : req.body?.akkoord === true,
          // DE KLANTLINK (24-12-2026): het volledige rapport aan de klant gaat in BCC naar de
          // adviseur en de opvolgpartij, net als de bevestiging van de aanvraag.
          ...(klantlinkAan(config)
            ? { klantlink: klantLink?.id || null, klantlink_bcc: [req.internalSession?.email, ...opvolgAdressenVoor(req)].filter(Boolean) }
            : {}),
        },
      });
      if (klantLink) klantlinks.werkBij(klantLink.id, (l) => { l.volledig = (l.volledig || 0) + 1; });
      postcodeVastleggen(address.postalcode, "volledig_aangevraagd");
      telGebeurtenis({ gebeurtenis: "volledig_rapport", tenant: config.id });
      return res.json(payload);
    } catch (e) {
      return res.status(500).json({ error: e?.message || String(e) });
    }
  });

  // Dezelfde body als /api/internal/full/render; alleen de toegang is anders.
  app.use("/api/full/aanvraag", express.json({ limit: "20mb" }));

  /**
   * Het volledige rapport aanvragen zonder adviseurslogin.
   *
   * WAAROM DEZE ROUTE BESTAAT
   * De gratis renderroute zat achter de adviseurslogin, en daardoor kon een bezoeker op de
   * site van de partner het volledige rapport niet krijgen: de knop werd een
   * contactverzoek. Met de gegevenspoort ervoor is dat niet meer nodig -- we weten wie hij
   * is voordat er een euro aan data loopt. Besluit Dennis, 29 oktober 2026.
   *
   * WIE ER LANGS MAG
   * De poortcookie, of een adviseurssessie. Die tweede staat erbij zodat Maurice en Wouter
   * dezelfde knop gebruiken als een bezoeker en dus hetzelfde testen; hun eigen dagmax
   * geldt dan nog steeds.
   *
   * HET E-MAILADRES KOMT UIT DE COOKIE. Niet uit de body: anders laat iemand een rapport
   * naar een willekeurig adres mailen op onze rekening.
   *
   * GEEN TWEEDE ALTUM-AANROEP. Deze route stuurt adres en `confirmed_data` door, net als de
   * interne; de report-api haalt de bronnen op uit zijn eigen cache (lib/bron_cache.js,
   * standaard een halfuur). De bezoeker vraagt het volledige rapport minuten na het
   * snelle, dus dat valt binnen die termijn. Wie dat zeker wil stellen zet
   * BRON_CACHE_TTL_MS hoger bij de report-api.
   *
   * WAT DE BEZOEKER ZELF CORRIGEERDE gaat mee: `confirmed_data` is precies de invoer
   * waarmee het snelle rapport is gemaakt, dus beide rapporten rekenen met hetzelfde.
   */
  app.post("/api/full/aanvraag", async (req, res) => {
    try {
      const sessie = readInternalSession(req);
      // In de betaalde variant kost het volledige rapport geld: daar loopt het via
      // /api/full/betaling, niet via deze gratis aanvraag.
      if (!sessie && betaalVoorRapport(configVoorVerzoek(config, req))) {
        return res.status(402).json({ error: "Het volledige rapport vraagt u hier aan met een betaling.", code: "betaling_vereist" });
      }
      const poort = sessie ? null : leesPoort(req);
      if (!sessie && !poort) {
        return res.status(401).json({
          error: "Vul eerst uw gegevens in voordat u het rapport aanvraagt.",
          code: "poort_vereist",
        });
      }
      // Bij een adviseur blijft het adres uit de body komen: hij vraagt aan voor een
      // bewoner en vult diens e-mailadres in. Bij een bezoeker is het zijn eigen adres,
      // en dat staat in de cookie.
      const email = poort ? poort.email : String(req.body?.email || "").trim();
      const address = normalizeAddressInput(req.body?.address || req.body || {});
      const confirmedData = normalizeConfirmedDataInput(req.body?.confirmed_data || {});
      const errors = {};
      if (!validateEmail(email)) errors.email = "Geldig e-mailadres is verplicht.";
      if (!address.postalcode) errors.postalcode = "Postcode is verplicht.";
      if (!address.housenumber) errors.housenumber = "Huisnummer is verplicht.";
      Object.assign(errors, validateConfirmedDataBasic(confirmedData));
      if (Object.keys(errors).length) return res.status(400).json({ error: "Ongeldige invoer.", field_errors: errors });

      const plafond = dagplafond();
      if (plafond > 0 && getDagGebruik(dataDir) >= plafond) {
        return res.status(429).json({
          error: `Er zijn vandaag al ${plafond} rapporten aangevraagd. Probeer het morgen opnieuw.`,
          code: "dagplafond_bereikt",
          dagplafond: plafond,
        });
      }
      const geweigerd = gastTegoedBlokkeert(sessie?.account || null, "volledig");
      if (geweigerd) return res.status(429).json(geweigerd);

      const payload = await createInternalOrder({
        req, email, address, confirmedData, epaModel: null,
        sourceMeta: {
          tenant_id: config.id,
          request_id: String(req.body?.request_id || "").trim(),
          invoer: poort ? "publiek_na_poort" : String(req.body?.source || "").trim(),
          toestemming: req.body?.akkoord === true,
        },
      });
      postcodeVastleggen(address.postalcode, "volledig_aangevraagd");
      telGebeurtenis({ gebeurtenis: "volledig_rapport", tenant: config.id });
      return res.json(payload);
    } catch (e) {
      return res.status(500).json({ error: e?.message || String(e) });
    }
  });

  // GET /api/internal/quota — returns the current month's usage. Two
  // ways to authenticate: either the same cookie used by the staff
  // intake page (so the staff can refresh-and-see), or a token query
  // param matching ADMIN_API_KEY (so a CLI / monitor can poll it).
  app.get("/api/internal/quota", (req, res) => {
    const adminKey = String(process.env.ADMIN_API_KEY || "").trim();
    const tokenOk = adminKey && String(req.query?.token || "").trim() === adminKey;
    const sessie = readInternalSession(req);
    if (!tokenOk && !sessie) return res.status(401).json({ error: "Unauthorized" });

    // Een gastlogin ziet zijn eigen stand en niet die van de tenant. Hoeveel
    // rapporten de eigenaar deze maand heeft gedraaid en wat dat kostte, is
    // niets voor iemand aan wie je de tool laat zien.
    const account = sessie?.account || null;
    if (!tokenOk && account?.soort === "gast") {
      const nu = new Date();
      const gebruikt = getDagGebruikVoorAccount(dataDir, account.email, nu);
      const maandGebruik = getMaandGebruikVoorAccount(dataDir, account.email, nu);
      const stand = tegoedStand(account, { dagGebruik: gebruikt, maandGebruik, date: nu });
      const heeftDag = Number.isFinite(account.dagmax);
      const heeftMaand = Number.isFinite(account.maandmax);
      return res.json({
        account: account.email,
        dag: nu.toISOString().slice(0, 10),
        dag_gebruik: gebruikt,
        dagmax: heeftDag ? account.dagmax : null,
        dag_resterend: heeftDag ? Math.max(0, account.dagmax - gebruikt) : null,
        // De maand erbij (3 december 2026). `tegoed` is de limiet die nu
        // remt, met de zin voor op het scherm: een tenant die die zin toont
        // hoeft niet zelf uit te rekenen welke van de twee krapper is.
        maand: nu.toISOString().slice(0, 7),
        maand_gebruik: maandGebruik,
        maandmax: heeftMaand ? account.maandmax : null,
        maand_resterend: heeftMaand ? Math.max(0, account.maandmax - maandGebruik) : null,
        tegoed: stand,
        // WAAR HET TEGOED VOOR GELDT, in de respons en niet in het sjabloon.
        // Dezelfde zin hoort op de tool en op de interne intakepagina te
        // staan, in beide tenants. Vier kopieen die uit elkaar lopen is
        // precies hoe je iemand laat denken dat het om twee tegoeden gaat.
        telt: account.telt,
        telt_uitleg: teltUitleg(account),
      });
    }

    const state = readQuotaState(dataDir);
    const max = getQuotaMax();
    const plafond = dagplafond();
    return res.json({
      used: state.current_count,
      max,
      remaining: Math.max(0, max - state.current_count),
      month: state.current_month,
      history: state.history,
      // Het dagplafond is het enige dat werkelijk iets tegenhoudt; zonder
      // deze regels is dat nergens af te lezen.
      dag: new Date().toISOString().slice(0, 10),
      dag_gebruik: getDagGebruik(dataDir),
      dagplafond: plafond,
      dag_resterend: plafond > 0 ? Math.max(0, plafond - getDagGebruik(dataDir)) : null,
      // Een SCHATTING, met de duurste route als uitgangspunt. Zie
      // kostenPerRapport(): zonder bedrag is een teller niet te wegen.
      kosten_schatting: {
        per_rapport_eur: kostenPerRapport(),
        vandaag_eur: Math.round(getDagGebruik(dataDir) * kostenPerRapport() * 100) / 100,
        deze_maand_eur: Math.round(state.current_count * kostenPerRapport() * 100) / 100,
        ...(plafond > 0 ? { bij_vol_dagplafond_eur: Math.round(plafond * kostenPerRapport() * 100) / 100 } : {}),
        toelichting: "schatting op basis van de duurste route (adres); een rapport uit een opname kost minder",
      },
    });
  });

  // De map met middelen van de runtime zelf, voor bestanden die elke tenant
  // hetzelfde hoort te hebben. Zie assets/contact_modal.js: dat stond in vier
  // kopieen die uit elkaar liepen.
  const gedeeldeAssetsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "assets");

  app.get("/assets/:filename(*)", (req, res) => {
    // De eigen kopie van de tenant wint. Zo verandert er niets voor een tenant
    // die zijn bestand nog heeft, en kan de overstap er een voor een.
    const abs =
      safeAssetPath(assetsDir, req.params.filename) ||
      safeAssetPath(gedeeldeAssetsDir, req.params.filename);
    if (!abs) return res.status(404).send("Asset not found");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile(abs);
  });

  // -------------------------------------------------------------------------
  // API surface
  // -------------------------------------------------------------------------
  // Het `runtime`-blok zegt WELKE runtime hier draait. Dat was van buiten niet
  // vast te stellen, en precies dat maakte het lead-BCC-incident (2 sep 2026)
  // zo lang onzichtbaar: de deploy leek te slagen terwijl de oude runtime
  // bleef draaien. `tag` komt uit de werkelijk geïnstalleerde pin, niet uit
  // het `version`-veld -- zie lib/runtime_versie.js voor waarom dat verschil
  // uitmaakt.
  // `centraal` zegt alleen of de koppeling met de centrale database aan staat
  // (url én sleutel gezet), niet welke. Zonder dit is van buitenaf niet te zien
  // of een tenant zijn bestellingen doorgeeft: het verschil tussen "meldt
  // niets want er was niets" en "meldt niets want hij staat uit" is anders pas
  // zichtbaar als er een bestelling misgaat.
  app.get("/health", async (req, res) => {
    // Niet laten wachten op een trage report-api: /health hoort snel te antwoorden, en
    // "nog niet gemeten" is een eerlijker antwoord dan een time-out.
    const partnerStand = await Promise.race([
      rapportPartnerStand(),
      new Promise((r) => setTimeout(() => r({ partner: null, kan_bewaren: null, reden: "nog_niet_gemeten" }), 2500)),
    ]);
    return res.json({
      ok: true,
      tenant: config.id,
      ts: nowIso(),
      runtime: runtimeVersie(),
      centraal: centraalAan(),
      toegang: toegangAan(),
      // EEN tool, of twee ingangen? Deze vlag bepaalt waar een ingelogde adviseur uitkomt
      // (`naLogin()`). Stond hij uit, dan ging wie via /intern inlogde naar het oude
      // intakeformulier -- dat achterloopt op de tool op / -- terwijl wie zelf naar /
      // ging de goede tool kreeg. Dat verschil was aan NIETS te zien: niet aan de pagina,
      // niet aan /health, en alleen te merken via een inlog die je niet dagelijks doet.
      // Bij de WoonWijzerWinkel stond hij een week uit (28 oktober 2026).
      een_tool: eenToolAan(),
      // Staat de gegevenspoort aan? Van buiten af te lezen, om dezelfde reden als
      // `een_tool`: een vlag die alleen in een andere repo staat en alleen te merken is
      // door de flow te doorlopen, blijft bij een verkeerde stand te lang onzichtbaar.
      gegevens_poort: poortPlaats(),
      // Het plafond op het aantal volledige rapporten per dag, of null als er geen is.
      // Zonder plafond kan een doorgeslagen aanroep een rekening maken zonder dat er
      // iets aan te zien is; dat hoort van buiten af te lezen te zijn.
      dagplafond: Number(config.features?.dagplafond) || null,
      // Kan deze tenant een pdf maken? Zonder PDFBOLT_API_KEY valt de
      // downloadknop onder het snelle rapport terug op de printdialoog en
      // krijgt de leadmail het rapport als html in plaats van als pdf --
      // allebei stil, allebei pas zichtbaar als iemand erover valt. Net als
      // bij `centraal` hoort dat van buiten af te lezen te zijn, want de
      // sleutel staat in het Render-dashboard en niet in deze repo.
      pdf: Boolean(process.env.PDFBOLT_API_KEY),
      // Onder welke partner de report-api onze sleutel kent. `kan_bewaren: false` betekent
      // dat het VOLLEDIGE rapport niet geleverd kan worden -- het snelle wel, want dat
      // bewaart niets. Zie rapportPartnerStand() voor waarom dit hier staat.
      rapport_partner: partnerStand.partner,
      rapport_kan_bewaren: partnerStand.kan_bewaren,
      ...(partnerStand.reden ? { rapport_partner_reden: partnerStand.reden } : {}),
      afzender_bron: afzenderBron(req),
    });
  });

  // Public brand info — useful for frontends that want to render the
  // current tenant's name/colors without hardcoding them.
  // De tekst waarmee een bezoeker instemt voordat zijn gegevens als lead naar de
  // partner gaan. Overgenomen van de WoonWijzerWinkel-adviseur, met de partnernaam
  // per tenant (keuze Dennis, 14 oktober 2026) -- zo staat er niet bij elke ingang
  // een eigen formulering.
  //
  // `privacyUrl` wijst standaard naar de pagina die deze runtime zelf bedient.
  // Hij stond leeg zolang elke tenant zijn eigen verklaring moest meeleveren --
  // en dat deed er geen een, dus had het vinkje nergens een link. Nu is er een
  // gedeelde pagina, en een tenant die hem op zijn eigen website wil hebben
  // zet `contact.privacyUrl` en overschrijft dit.
  function leadToestemming() {
    // HET MERK OP DE PAGINA, NIET DE OPVOLGPARTNER (Dennis, 23 oktober 2026).
    //
    // Hier stond `report.adviesPartner`. Op de pagina van OpenVerduurzamen las
    // de bezoeker dan dat hij akkoord gaat met WoonWijzerWinkel -- een naam
    // die hij nergens anders in het venster tegenkomt, als afsluiter van een
    // bestelling bij OpenVerduurzamen. Nu staat er de naam waaronder de
    // bezoeker de tool gebruikt, en "Wij" in de tweede zin.
    //
    // LET OP BIJ DE OVERSTAP NAAR ECHT GEBRUIK. Een toestemming hoort te
    // noemen wie de gegevens krijgt. Zolang de lead naar een andere partij
    // gaat dan het merk op de pagina, klopt deze zin alleen in de testfase;
    // voor de livegang hoort die partij hier bij naam te staan.
    const naam = String(config.brand?.name || config.report?.adviesPartner || "wij").trim();
    return {
      tekst:
        `Ik ga ermee akkoord dat ${naam} mijn gegevens en mijn verduurzamingsadvies ` +
        `ontvangt en contact met mij opneemt over het advies. Wij gaan zorgvuldig ` +
        `met je gegevens om, zie de privacyverklaring.`,
      privacyUrl: String(config.contact?.privacyUrl || "").trim()
        || (templates.privacy ? "/privacyverklaring.html" : ""),
    };
  }

  /** Postcodes vastleggen (lib/postcode_log.js)? Standaard aan; uit met features.postcodeLog: false. */
  function postcodeLogAan() {
    return config.features?.postcodeLog !== false;
  }

  /**
   * Een ingevulde postcode op twee plekken: de schijf van de tenant (lib/postcode_log.js) en de
   * centrale database (meldPostcode), waar ook de leads en conversies staan. Die tweede is waar
   * het postcoderapport uit komt; de eerste blijft werken als de centrale dienst plat ligt.
   * Wacht op niets en gooit niets: de bezoeker merkt hier nooit iets van.
   */
  function postcodeVastleggen(postcode, gebeurtenis) {
    if (!postcodeLogAan()) return;
    const pc = normaliseerPostcode(postcode);
    if (!pc) return;
    legPostcodeVast({ postcode: pc, gebeurtenis, tenant: config.id });
    meldPostcode(pc, gebeurtenis)
      .then((uit) => {
        if (!uit.gemeld && uit.reden !== "centraal_uit") console.warn(`[postcode] centraal mislukt (${uit.reden})`);
      })
      .catch(() => {});
  }

  // De maandtelling voor de factuur: per maand en tenant het aantal snelle rapporten en
  // warme leads (lib/maandtelling.js). ?maand=2026-12 voor één maand, ?format=csv voor Excel.
  // Net als de postcodes alleen met ADMIN_API_KEY; zonder sleutel is de route dicht.
  app.get("/api/admin/maandtelling", (req, res) => {
    const key = String(process.env.ADMIN_API_KEY || "").trim();
    const gegeven = String(req.header("x-api-key") || req.query?.token || "").trim();
    if (!key || gegeven !== key) return res.status(401).json({ error: "Unauthorized" });
    const maand = /^\d{4}-\d{2}$/.test(String(req.query?.maand || "")) ? String(req.query.maand) : undefined;
    const rijen = maandOverzicht(leesTelling(), { maand });
    if (req.query?.format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="maandtelling_${config.id}${maand ? "_" + maand : ""}.csv"`);
      return res.send(maandOverzichtCsv(rijen));
    }
    return res.json({ tenant: config.id, maanden: rijen });
  });

  // Het overzicht van de postcodes: per postcode (of ?niveau=pc4) hoe vaak opgezocht,
  // gedownload en aangevraagd, met de conversie. ?format=csv voor Excel, ?vanaf=2026-11-01.
  //
  // ALLEEN MET ADMIN_API_KEY. requireAdminKey() laat alles door als die sleutel niet gezet
  // is; dat is hier te ruim, dus zonder sleutel is deze route dicht.
  app.get("/api/admin/postcodes", (req, res) => {
    const key = String(process.env.ADMIN_API_KEY || "").trim();
    const gegeven = String(req.header("x-api-key") || req.query?.token || "").trim();
    if (!key || gegeven !== key) return res.status(401).json({ error: "Unauthorized" });
    const niveau = req.query?.niveau === "pc4" ? "pc4" : "postcode";
    const rijen = postcodeOverzicht(leesPostcodes({ vanaf: req.query?.vanaf }), { niveau });
    if (req.query?.format === "csv") {
      res.set("Content-Type", "text/csv; charset=utf-8");
      res.set("Content-Disposition", `attachment; filename="postcodes_${config.id}.csv"`);
      return res.send(alsCsv(rijen));
    }
    return res.json({ tenant: config.id, niveau, aantal: rijen.length, postcodes: rijen });
  });

  app.get("/api/tenant", (req, res) => {
    // Een klant met een persoonlijke link krijgt de config van de klantlink (configVoorKlant):
    // vragen bij alle knoppen, rapport mailen en de verklaring met zijn adviseur erin.
    const config = configVoorKlant(req);
    const klant = klantModus(req);
    // De config zoals hij voor deze inlog geldt (OPVOLGPARTNERS): andere opvolgpartij of de standaard.
    // De variant op dit adres (lib/varianten.js), of de tenantconfig zelf op het gewone adres.
    const vcfg = configVoorVerzoek(config, req);
    const pcfg = configVoorPartner(vcfg, opvolgpartnerVoor(adviseurEmailVoor(req), opvolgpartners));
    // Betaalt de bezoeker op dit adres voor het advies? Een ingelogde adviseur nooit.
    const betaling = vcfg !== config && !readInternalSession(req) ? betaalVoorAdvies(vcfg) : null;
    const rapportBetaling = vcfg !== config && !readInternalSession(req) ? betaalVoorRapport(vcfg) : null;
    return res.json({
    id: config.id,
    // Alleen op het adres van een variant; op het gewone adres staan deze velden er niet.
    ...(vcfg !== config ? { variant: vcfg.variant, betaalVoorAdvies: betaling || false, betaalVoorRapport: rapportBetaling || false } : {}),
    // Staan de betalingen in Mollie-testmodus, dan zegt het betaalvenster dat erbij: niemand mag
    // denken dat hij echt betaalt (Dennis, 31-12-2026: testmodus blijft voorlopig aan).
    ...(vcfg !== config && rapportBetaling && String(process.env.MOLLIE_TESTMODE || "").trim() === "1" ? { betaalTestmodus: true } : {}),
    // Moet de pagina de gegevenspoort tonen? Twee dingen bij elkaar: staat hij aan voor
    // deze tenant, en is de bezoeker geen ingelogde adviseur. Die tweede voorwaarde hoort
    // hier en niet in de pagina: het antwoord hangt aan een HttpOnly-cookie, die de pagina
    // zelf niet kan lezen.
    // De plaats van de poort, of false. Een ingelogde adviseur ziet hem nooit.
    gegevensPoort: gegevensPoortAan() && !readInternalSession(req) && !klant ? poortPlaats() : false,
    brand: config.brand,
    contact: config.contact,
    // Het contactvenster leest de toestemmingstekst hier op, zodat hij niet in vier
    // kopieen van contact_modal.js staat.
    lead: leadToestemming(),
    // De naam waarmee het contactvenster de adviesaanvraag aankondigt. Stond
    // hardgecodeerd in de kopie van De Energie Raadgever.
    adviesPartner: String(pcfg.report?.adviesPartner || config.brand?.name || "").trim(),
    // De vragen bij de download en de aanvraag (lib/rapport_wensen.js), of false. Het
    // venster zet ze neer in plaats van het losse toestemmingsvinkje.
    rapportVragen: rapportVragenAan(config) ? rapportVragen(config) : false,
    // Wie het advies opvolgt bij "Kies dit scenario" en "Offertes aanvragen", als dat niet het
    // merk is (tenantconfig `opvolging`, 23 december 2026). Of null.
    opvolging: opvolging(pcfg),
    // Toestemming voor contact: een zin boven de verstuurknop, of een verplicht vinkje voor
    // een tussenpersoon (tenantconfig `contactToestemming`, 23 december 2026).
    contactToestemming: contactToestemming(pcfg),
    // De vraag naar een specifieke maatregel (assets/maatregelkeuze.js). Aan met
    // report.maatregelKeuze; de rekenregel zelf zit in de report-api
    // (lib/voorkeursmaatregel.js), die dezelfde vlag via het rapportprofiel krijgt.
    maatregelKeuze: config.report?.maatregelKeuze === true,
    // Street View-foto bij het gevonden adres (/api/straatbeeld), aan met features.straatbeeld.
    straatbeeld: config.features?.straatbeeld === true,
    // Het snelle rapport per e-mail in plaats van als download, ook op de website (Dennis,
    // 22 december 2026: "zo kunnen we meer leads genereren"). Op de zuil geldt het altijd.
    rapportMailen: config.features?.rapportMailen === true,
    // Het rapport mailen door een energielabelaar (lib/labelaar_rapport.js, Dennis 29-12-2026):
    // false, of de naam van de partij waarmee de labelaar het namens de klant mag delen.
    labelaarRapport: labelaarRapportPubliek(config),
    // Mag het formulier de vraag naar financiering via de hypotheek (EBB/EBV) stellen? Dezelfde
    // beslissing als report.bestedingsruimte in buildBrandPayload(), per ingelogde gebruiker
    // (kaart qAw3jcp4): de pagina kan de HttpOnly-sessiecookie niet zelf lezen.
    bestedingsruimte:
      config.report?.bestedingsruimte === true ||
      bestedingsruimteAan(adviseurEmailVoor(req), {
        iedereen: bestedingsruimteIedereen,
        gebruikers: bestedingsruimteGebruikers,
        uit: bestedingsruimteUit,
      }),
    product: { name: config.product?.name || "", priceEur: Number(config.payment?.priceEur || 30) },
    // DE KLANTLINK (lib/klantlinks.js, 24-12-2026). "adviseur": de deelknop staat in beeld.
    // "klant": de balk, het vaste adres en de teksten bij de aanvragen. Anders false.
    klantlink: !klantlinkAan(config)
      ? false
      : klant
        ? {
            modus: "klant",
            adviseur: { naam: klant.adviseur.naam || "", kantoor: klant.adviseur.kantoor || "", weergave: adviseurWeergave(klant.adviseur) },
            klantNaam: klant.link.klant_naam || "",
            adres: klant.link.adres || null,
            ...klantTeksten({ adviseur: klant.adviseur, partner: opvolgNaamVoor(req) }),
          }
        : readInternalSession(req)
          ? { modus: "adviseur", adviseur: { naam: readInternalSession(req).account?.naam || "", kantoor: readInternalSession(req).account?.kantoor || "" } }
          : false,
    });
  });

  app.post("/api/full/lookup-address", async (req, res) => {
    try {
      const address = normalizeAddressInput(req.body || {});
      if (!address.postalcode || !address.housenumber) return res.status(400).json({ error: "postalcode en housenumber zijn verplicht." });
      if (!klantAdresMag(req, res, address)) return;
      // Elke ingevulde postcode, voor de conversie per postcode (lib/postcode_log.js).
      // Voor de aanroep: ook een adres dat daarna niet gevonden wordt, is ingevuld.
      postcodeVastleggen(address.postalcode, "opgezocht");
      const lookup = await fetchLookupFromReportApi(address);
      return res.json(lookup);
    } catch (e) { return lookupFout(res, e); }
  });

  // -------------------------------------------------------------------------
  // Mid: free short report flow
  //
  // The user-facing pages live at /mid_start.html (and / when present).
  // The frontend (mid_app.js) POSTs to these three endpoints. Each one
  // proxies through to the report-api so the tenant brand and shared
  // x-api-key stay consistent and the user's browser never talks to
  // report-api directly.
  // -------------------------------------------------------------------------

  // EPA ingest proxy. The browser uploads a base64 .epa; we forward it to
  // report-api's /api/epa/ingest and return the parsed model + labelsprongen.
  // Used by EPA-driven tenants (Softbee) whose intake is a file upload rather
  // than a postcode lookup.
  const EPA_INGEST_TIMEOUT_MS = Number(process.env.EPA_INGEST_TIMEOUT_MS || 120000);

  /**
   * De doorgifte voor een bestandsupload naar de report-api.
   *
   * Twee ingangen komen hierop uit: het .epa-bestand van de adviseur en het
   * officiele energielabelrapport (PDF) van de koper. De report-api leest
   * beide tot hetzelfde model, dus alles hier -- tenant meesturen, time-out,
   * foutafhandeling -- hoort identiek te zijn. Vandaar een gedeelde functie en
   * geen tweede kopie: twee kopieen lopen uiteen, en dan gedraagt dezelfde
   * woning zich anders afhankelijk van welk bestand iemand heeft.
   *
   * @param {string} pad        het pad op de report-api
   * @param {string} foutcode   prefix voor de foutcodes naar de browser
   * @param {string} traagheid  wat er in de time-outmelding aan de klant staat
   */
  /**
   * Een bestand laten uitlezen door de report-api. Gedeeld door de proxy
   * hieronder (de browser uploadt) en de overdracht (een partner stuurt het
   * bestand server-naar-server): dezelfde tenant, dezelfde time-out.
   *
   * @returns {Promise<{status: number, text: string}>}
   */
  async function leesBestandBijReportApi(pad, body) {
    const renderUrl = getReportRenderUrl();
    if (!renderUrl) {
      const err = new Error("FULL_APP_RENDER_URL ontbreekt.");
      err.geenRenderUrl = true;
      throw err;
    }
    const upstream = renderUrl.replace(/\/api\/full\/render$/i, pad);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), EPA_INGEST_TIMEOUT_MS);
    try {
      const r = await undiciFetch(upstream, {
        // De tenant hoort erbij, net als op /api/mid/stream. Zonder dit
        // weet de report-api niet met welk rapportprofiel ze rekent, en
        // krijgt de pagina de lichtere labelsprongen terug in plaats van
        // dezelfde doorrekening als het rapport dat erop volgt. Het veld
        // `doel` uit de browser gaat mee in de spread.
        method: "POST",
        headers: buildReportApiHeaders(),
        body: JSON.stringify({ ...(body || {}), tenant: buildBrandPayload() }),
        dispatcher: longFetchAgent,
        signal: abort.signal,
      });
      return { status: r.status, text: await r.text() };
    } finally {
      clearTimeout(timer);
    }
  }

  const maakIngestProxy = (pad, foutcode, traagheid) => async (req, res) => {
    try {
      let r;
      try {
        r = await leesBestandBijReportApi(pad, req.body);
      } catch (e) {
        if (e?.geenRenderUrl) return res.status(500).json({ error: e.message });
        throw e;
      }
      const text = r.text;
      res.status(r.status);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.send(text);
    } catch (e) {
      const timedOut = e?.name === "AbortError";
      return res.status(502).json({
        error: timedOut
          ? `${traagheid} duurde te lang. Probeer het opnieuw of neem contact op als het probleem blijft.`
          : e?.message || String(e),
        code: timedOut ? `${foutcode}_timeout` : `${foutcode}_error`,
      });
    }
  };

  app.post("/api/epa/ingest", maakIngestProxy("/api/epa/ingest", "epa_proxy", "De EPA-verwerking"));

  // Het officiele energielabelrapport (PDF). Dit is de route voor kopers: de
  // meesten hebben geen .epa -- dat is het werkbestand van de adviseur -- maar
  // wel de label-PDF. De report-api leest hem tot hetzelfde model, en geeft in
  // het veld `label_pdf` terug of de isolatiewaarden uit het label zelf komen
  // of geschat zijn. Het formulier hoort die melding te tonen.
  app.post(
    "/api/label-pdf/ingest",
    maakIngestProxy("/api/label-pdf/ingest", "label_pdf_proxy", "Het verwerken van het energielabel")
  );

  // Address lookup. Identical contract to /api/full/lookup-address — the
  // old Mid frontend just calls a different path. Kept as a separate
  // route so no frontend changes are needed.
  app.post("/api/mid/lookup", async (req, res) => {
    try {
      const address = normalizeAddressInput(req.body || {});
      if (!address.postalcode || !address.housenumber) {
        return res.status(400).json({ error: "postalcode en housenumber zijn verplicht." });
      }
      // HIER ONTSTAAN DE KOSTEN. Deze aanroep doet vijf betaalde
      // adresaanroepen, circa een euro, en hij gebeurt al bij het snelle
      // advies. Daarom gaat het tegoed van een gast hier af -- mits zijn
      // instelling het snelle advies meetelt. Na de veldcontrole, zodat een
      // half ingevuld formulier geen plek opmaakt, en voor de aanroep, zodat
      // een geweigerde gast ons ook werkelijk niets kost.
      // Bij een klantlink: alleen het adres van de link, en het tegoed van de adviseur.
      if (!klantAdresMag(req, res, address)) return;
      const gast = readInternalSession(req)?.account || klantModus(req)?.adviseur || null;
      const geweigerd = gastTegoedBlokkeert(gast, "snel");
      if (geweigerd) return res.status(429).json(geweigerd);
      // VOOR de aanroep tellen, en dat is een afweging. Loopt het opzoeken
      // daarna stuk, dan is de plek toch weg. Andersom tellen -- pas na een
      // geslaagd antwoord -- zou een gat zijn: de report-api doet de betaalde
      // adresaanroepen eerst en kan daarna alsnog omvallen, en dan hebben we
      // wel betaald en niets geteld. Een gast die een plek kwijtraakt doordat
      // onze dienst hapert is het kleinere probleem; de ruimte zet je met
      // dagmax.
      if (gast?.soort === "gast" && teltSnel(gast)) verhoogAccountteller(dataDir, gast.email);

      // Elke ingevulde postcode, voor de conversie per postcode (lib/postcode_log.js).
      // Voor de aanroep: ook een adres dat daarna niet gevonden wordt, is ingevuld.
      postcodeVastleggen(address.postalcode, "opgezocht");
      const lookup = await fetchLookupFromReportApi(address);
      return res.json(lookup);
    } catch (e) { return lookupFout(res, e); }
  });

  // ── Verbruiksschatting voor het formulier ───────────────────────────────
  //
  // Bij "een schatting" vult het formulier gas en stroom voor zodra het aantal bewoners er
  // staat (WoonWijzerWinkel, 21 december 2026; assets/energierekening.js met voorinvullen).
  // De report-api rekent het uit met dezelfde CBS-cel als de doorrekening; geen betaalde
  // aanroep, wel een eigen rem per afzender.
  const SCHATTING_PER_UUR = Number(process.env.TENANT_SCHATTING_PER_UUR || 120);
  const schattingGrens = maakSnelheidsgrens({ perVenster: SCHATTING_PER_UUR, vensterMs: 60 * 60 * 1000 });
  app.post("/api/verbruik/schatting", express.json({ limit: "64kb" }), async (req, res) => {
    if (!readInternalSession(req) && !schattingGrens.tel(getClientIp(req) || "onbekend").toegestaan) {
      return res.status(429).json({ error: "Te veel aanvragen.", code: "te_veel_aanvragen" });
    }
    const basis = getReportRenderUrl().replace(/\/api\/full\/render$/i, "");
    if (!basis) return res.status(404).json({ error: "Niet beschikbaar." });
    const cd = (req.body && typeof req.body.confirmed_data === "object" && req.body.confirmed_data) || {};
    const velden = ["soort_woning", "build_year", "floor_area_m2", "aantal_bewoners", "heating_supply", "solar_panels_count", "existing_measures"];
    const invoer = Object.fromEntries(velden.filter((v) => cd[v] !== undefined).map((v) => [v, cd[v]]));
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 10000);
    try {
      const r = await fetch(`${basis}/api/verbruik/schatting`, {
        method: "POST",
        headers: buildReportApiHeaders(),
        body: JSON.stringify({ confirmed_data: invoer }),
        signal: ac.signal,
      });
      const json = await r.json().catch(() => ({}));
      return res.status(r.ok ? 200 : r.status === 422 ? 422 : 502).json(json);
    } catch (e) {
      return res.status(502).json({ error: "Geen schatting beschikbaar." });
    } finally {
      clearTimeout(t);
    }
  });

  // ── Straatbeeld: "is dit uw woning?" ────────────────────────────────────
  //
  // Een Street View-foto van het adres, na postcode en huisnummer (verzoek WoonWijzerWinkel,
  // 18 december 2026). De report-api haalt hem op (de Google-sleutel staat daar, niet in de
  // browser) en wij geven alleen de bytes door. Geen Altum: het adrespunt komt van de PDOK
  // Locatieserver. Aan per tenant met features.straatbeeld; een eigen rem per afzender,
  // los van de dure routes, want een foto kost Google-tegoed en geen Altum.
  const STRAATBEELD_PER_UUR = Number(process.env.TENANT_STRAATBEELD_PER_UUR || 60);
  const straatbeeldGrens = maakSnelheidsgrens({ perVenster: STRAATBEELD_PER_UUR, vensterMs: 60 * 60 * 1000 });
  app.get("/api/straatbeeld", async (req, res) => {
    if (config.features?.straatbeeld !== true) return res.status(404).json({ error: "Niet beschikbaar." });
    const postcode = String(req.query.postcode || "").toUpperCase().replace(/\s+/g, "");
    const huisnummer = String(req.query.huisnummer || "").trim();
    const toevoeging = String(req.query.toevoeging || "").trim().slice(0, 10);
    if (!/^\d{4}[A-Z]{2}$/.test(postcode) || !/^\d{1,5}$/.test(huisnummer)) {
      return res.status(400).json({ error: "postcode en huisnummer zijn verplicht." });
    }
    if (!readInternalSession(req) && !straatbeeldGrens.tel(getClientIp(req) || "onbekend").toegestaan) {
      return res.status(429).json({ error: "Te veel aanvragen.", code: "te_veel_aanvragen" });
    }
    const basis = getReportRenderUrl().replace(/\/api\/full\/render$/i, "");
    if (!basis) return res.status(404).json({ error: "Niet beschikbaar." });
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 15000);
    try {
      const q = new URLSearchParams({ postcode, huisnummer, toevoeging });
      const headers = buildReportApiHeaders();
      delete headers["Content-Type"];
      const r = await fetch(`${basis}/api/straatbeeld?${q}`, { headers, signal: ac.signal });
      const type = r.headers.get("content-type") || "";
      if (!r.ok || !/^image\//.test(type)) return res.status(404).json({ error: "Geen straatbeeld." });
      res.set("Content-Type", type);
      res.set("Cache-Control", "private, max-age=3600");
      return res.send(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      return res.status(404).json({ error: "Geen straatbeeld." });
    } finally {
      clearTimeout(t);
    }
  });

  // Mid streaming (SSE). The report-api takes ~30-90s to write the short
  // report and emits incremental events along the way. We forward the
  // raw byte stream so the browser's EventSource sees the same events.
  // Auth and tenant branding are added on the way out; everything coming
  // back is just piped.
  app.post("/api/mid/stream", async (req, res) => {
    // DE BETAALDE VARIANT (lib/varianten.js): op dat adres komt het advies alleen na een
    // betaling, via /api/mid/betaling en /api/mid/advies/:id. Deze route weigert er dan,
    // zodat het advies niet op te halen is door de betaalknop over te slaan. Een ingelogde
    // adviseur (gastlogin) gaat vrijuit. Op het gewone adres verandert hier niets.
    if (!readInternalSession(req) && betaalVoorAdvies(configVoorVerzoek(config, req))) {
      return res.status(402).json({ error: "Op deze pagina is het advies beschikbaar na betaling.", code: "betaling_vereist" });
    }
    // DE KLANTLINK: alleen de woning van de link, en een begrensd aantal doorrekeningen. De
    // woninggegevens aanpassen en opnieuw laten rekenen mag (Dennis 24-12); een ander adres niet.
    const klant = klantModus(req);
    if (klant) {
      const adres = normalizeAddressInput(req.body?.address || {});
      if (!klantAdresMag(req, res, adres)) return;
      const { maxDoorrekeningen } = klantlinkInstellingen(config);
      if ((klant.link.doorrekeningen || 0) >= maxDoorrekeningen) {
        return res.status(429).json({ error: "U hebt het advies voor uw woning vaak opnieuw laten berekenen. Neem contact op met uw adviseur als u nog iets wilt aanpassen.", code: "klantlink_limiet" });
      }
      klantlinks.werkBij(klant.link.id, (l) => { l.doorrekeningen = (l.doorrekeningen || 0) + 1; });
    }
    const renderUrl = getReportRenderUrl();
    if (!renderUrl) return res.status(500).json({ error: "FULL_APP_RENDER_URL ontbreekt." });
    const upstream = renderUrl.replace(/\/api\/full\/render$/i, "/api/mid/stream");
    const upstreamBody = JSON.stringify({ ...(req.body || {}), tenant: metVariantMerk(buildBrandPayload(adviseurEmailVoor(req)), configVoorVerzoek(config, req)) });

    // SSE response headers. Note: we do NOT set Connection: keep-alive
    // here — it's an HTTP/1.1 directive that's invalid in HTTP/2 (which
    // is what Render+Cloudflare actually use), and adding it can cause
    // the proxy layer to behave unpredictably. Cache-Control: no-cache
    // already prevents intermediary buffering.
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");

    // We DON'T flushHeaders() here. It seemed like a good idea but on
    // Render's HTTP/2 proxy stack, flushing headers before any body byte
    // has been generated triggers a premature client-close event under
    // some conditions. Express will flush automatically when we write
    // the first chunk, which is fine for SSE.

    const ac = new AbortController();
    let upstreamStarted = false;

    // Wire client-disconnect abort, but ONLY after we've successfully
    // received headers from upstream and started piping. The earlier
    // version registered this handler before the upstream fetch even
    // started, which on some Node versions caused the abort to fire as
    // soon as any header-flush happened on the response — within 4ms,
    // before any real data could arrive.
    const onClientClose = () => { if (upstreamStarted) { try { ac.abort(); } catch {} } };
    res.on("close", onClientClose);

    try {
      const upstreamRes = await undiciFetch(upstream, {
        method: "POST",
        headers: { ...buildReportApiHeaders(), Accept: "text/event-stream" },
        body: upstreamBody,
        signal: ac.signal,
        dispatcher: longFetchAgent,
      });

      if (!upstreamRes.ok || !upstreamRes.body) {
        const text = await upstreamRes.text().catch(() => "");
        res.write(`event: error\ndata: ${JSON.stringify({ status: upstreamRes.status, message: text || "stream upstream error" })}\n\n`);
        return res.end();
      }

      // Now that upstream is connected, allow client-disconnect to
      // propagate as an abort (so we don't keep the OpenAI generation
      // running uselessly when the user navigates away).
      upstreamStarted = true;

      // Telt mee voor de maandfactuur (lib/maandtelling.js), maar alleen een berekening die
      // echt af is: de report-api sluit die af met "event: done".
      const done = maakDoneWaarnemer();
      for await (const chunk of upstreamRes.body) {
        if (res.writableEnded) break;
        done.voer(chunk);
        res.write(chunk);
      }
      res.end();
      if (done.klaar) telGebeurtenis({ gebeurtenis: "snel_rapport", tenant: config.id, kanaal: String(req.body?.kanaal || "").toLowerCase() === "kiosk" ? "kiosk" : "website" });
    } catch (e) {
      // Don't surface "operation aborted" as a user-facing error if it
      // was caused by the client itself disconnecting cleanly.
      const msg = e?.message || String(e);
      const isClientAbort = ac.signal.aborted && upstreamStarted;
      if (!isClientAbort) {
        try { res.write(`event: error\ndata: ${JSON.stringify({ message: msg })}\n\n`); } catch {}
      }
      try { res.end(); } catch {}
    } finally {
      res.off("close", onClientClose);
    }
  });

  // ---------------------------------------------------------------------------
  // DE BETAALDE VARIANT: BETALEN VOOR HET SNELLE ADVIES (Dennis, 23 december 2026)
  //
  // Op het adres van een variant met `betaalVoorAdvies` (lib/varianten.js) betaalt de
  // bezoeker voordat hij het scenario-advies ziet. Eerste gebruik: de WoonWijzerWinkel-tool
  // op mijnenergieprestatie.nl, voor € 25. Het volledige rapport en de offertes blijven
  // daarna gratis, via de gewone routes.
  //
  // De weg:
  //   1. POST /api/mid/betaling: de invoer van het formulier + naam, e-mail, telefoon en de
  //      contactkeuze. Maakt een order (lib/advies_orders.js, eigen bestand) en een
  //      Mollie-betaling, en geeft de checkout-link.
  //   2. Mollie meldt de betaling op POST /api/mid/webhook/mollie (eigen webhook: die van
  //      het volledige rapport blijft ongemoeid).
  //   3. Is er betaald, dan maakt de server het snelle rapport met de OPGESLAGEN invoer en
  //      bewaart hij de html. De klant krijgt het als pdf per mail.
  //   4. De browser vraagt het op met GET /api/mid/advies/:id?t=<token>. Dat werkt ook later
  //      nog, zonder nieuwe berekening.
  //
  // Mislukt het rapport twee keer, dan betaalt de runtime automatisch terug en mailt hij de
  // klant (zelfde mail als bij een mislukt volledig rapport).
  //
  // Op het gewone adres bestaat dit niet: /api/mid/betaling geeft daar een 404.
  // ---------------------------------------------------------------------------
  function variantBaseUrl(req) {
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
    // Het adres waarop de bezoeker binnenkwam, ook als APP_BASE_URL het gewone adres noemt.
    const host = String(req.headers["x-forwarded-host"] || req.get("host") || "").split(",")[0].trim();
    return `${proto}://${host}`;
  }

  const adviesLopend = new Set();

  function verwerkAdviesBetaling(id, payment) {
    const na = wijzigAdviesOrder(id, (o) => ({
      ...o,
      status: statusUitMollie(String(payment?.status || ""), o.status),
      mollie: { ...(o.mollie || {}), id: payment?.id || o.mollie?.id, status: payment?.status || o.mollie?.status },
      betaald_at: payment?.paidAt || o.betaald_at || null,
    }));
    if (na?.status === "betaald") startAdviesRapport(id);
    return na;
  }

  async function maakAdviesHtml(order) {
    const renderUrl = getReportRenderUrl();
    if (!renderUrl) throw new Error("FULL_APP_RENDER_URL ontbreekt.");
    const upstream = renderUrl.replace(/\/api\/full\/render$/i, "/api/mid/stream");
    const r = await undiciFetch(upstream, {
      method: "POST",
      headers: { ...buildReportApiHeaders(), Accept: "text/event-stream" },
      // Precies wat de browser op het gewone adres naar /api/mid/stream stuurt, met het
      // merkprofiel van de tenant: het advies is hetzelfde als op de website.
      // Het merk van de variant (kleuren in het rapport), de rest van de tenant ongewijzigd.
      body: JSON.stringify({ ...(order.invoer || {}), tenant: { ...buildBrandPayload(null), brand: (order.variant ? configVoorVariant(config, order.variant)?.brand : null) || config.brand || {} } }),
      dispatcher: longFetchAgent,
    });
    const tekst = await r.text();
    if (!r.ok) throw new Error(`report-api ${r.status}: ${tekst.slice(0, 300)}`);
    const uit = leesAdviesStroom(tekst);
    if (!uit.klaar) throw new Error(uit.fout || "Het rapport kwam niet volledig binnen.");
    return uit.html;
  }

  // PDFBolt staat op een abonnement met EEN verzoek tegelijk (429 bij een tweede, gezien bij de
  // live test op 23-12-2026: de klantmail en de leadmail vroegen tegelijk een pdf). Daarom
  // probeert het betaalde advies het een paar keer, en hergebruikt de leadmail dezelfde pdf.
  const adviesPdf = new Map();
  async function pdfMetHerhaling(html, pogingen = 4) {
    for (let i = 1; ; i++) {
      try { return await htmlToPdfBuffer(html); } catch (e) {
        if (i >= pogingen) throw e;
        await new Promise((r) => setTimeout(r, 3000 * i));
      }
    }
  }

  async function mailAdviesNaarKlant(order) {
    const adres = formatAddress(order.invoer?.address);
    const los = losRapportHtml({ adres, rapportHtml: order.rapport_html, tenantNaam: config?.brand?.name });
    const belofte = pdfMetHerhaling(los);
    adviesPdf.set(order.id, belofte);
    setTimeout(() => adviesPdf.delete(order.id), 30 * 60 * 1000).unref?.();
    const pdf = await belofte;
    const naam = (adres || "advies").replace(/[^a-z0-9]+/gi, "_").slice(0, 60) || "advies";
    await sendSnelRapportEmail({ to: order.klant.email, pdfBuffer: pdf, filename: `verduurzamingsadvies_${naam}.pdf`, config, addressLine: adres, kanaal: "website" });
  }

  async function betaalAdviesTerug(order, reden) {
    let terugbetaling = { gepoogd: false, gelukt: false };
    if (order.mollie?.id) {
      terugbetaling.gepoogd = true;
      try {
        const r = await refundMolliePayment({ paymentId: order.mollie.id, amountEur: Number(order.bedrag_eur), description: `Advies niet geleverd (${order.id})` });
        terugbetaling = { gepoogd: true, gelukt: true, id: r.id, status: r.status };
      } catch (e) {
        terugbetaling.error = String(e?.message || e).slice(0, 200);
      }
    }
    wijzigAdviesOrder(order.id, (o) => ({ ...o, status: "terugbetaald", terugbetaling: { ...terugbetaling, at: nowIso() }, fout: reden }));
    try {
      await sendMislukteOrderEmail({
        order: { id: order.id, email: order.klant?.email, address: order.invoer?.address || {}, amount_eur: order.bedrag_eur, payment: { status: "paid" } },
        config: { ...config, product: { ...(config.product || {}), name: order.omschrijving || "Persoonlijk verduurzamingsadvies" } },
        terugbetaling,
      });
    } catch (e) {
      console.warn("[advies] mail 'niet geleverd' mislukt:", e?.message || e);
    }
    console.warn(`[advies] ${order.id} niet geleverd, terugbetaling ${terugbetaling.gelukt ? "gelukt" : "NIET gelukt"}: ${reden}`);
  }

  function startAdviesRapport(id) {
    if (adviesLopend.has(id)) return;
    adviesLopend.add(id);
    (async () => {
      try {
        for (let poging = 1; poging <= 2; poging++) {
          const order = wijzigAdviesOrder(id, (o) => (o.status === "betaald" || o.status === "bezig" ? { ...o, status: "bezig", pogingen: (o.pogingen || 0) + 1 } : o));
          if (!order || order.status !== "bezig") return;
          try {
            const html = await maakAdviesHtml(order);
            const klaar = wijzigAdviesOrder(id, (o) => ({ ...o, status: "klaar", rapport_html: html, klaar_at: nowIso() }));
            telGebeurtenis({ gebeurtenis: "snel_rapport", tenant: config.id, bron: "betaald_advies", kanaal: klaar.variant || "betaald" });
            try {
              await mailAdviesNaarKlant(klaar);
              wijzigAdviesOrder(id, (o) => ({ ...o, gemaild_at: nowIso() }));
            } catch (e) {
              console.warn("[advies] mail naar klant mislukt:", e?.message || e);
            }
            return;
          } catch (e) {
            const fout = String(e?.message || e).slice(0, 300);
            wijzigAdviesOrder(id, (o) => ({ ...o, laatste_fout: fout }));
            if (poging >= 2) return betaalAdviesTerug(adviesOrder(id), fout);
            await new Promise((r) => setTimeout(r, 5000));
          }
        }
      } finally {
        adviesLopend.delete(id);
      }
    })().catch((e) => console.warn("[advies] onverwacht:", e?.message || e));
  }

  app.post("/api/mid/betaling", async (req, res) => {
    try {
      const vcfg = configVoorVerzoek(config, req);
      const betaling = vcfg !== config ? betaalVoorAdvies(vcfg) : null;
      if (!betaling) return res.status(404).json({ error: "Niet beschikbaar op deze pagina." });
      const b = req.body || {};
      const klant = {
        voornaam: String(b.klant?.voornaam || "").trim().slice(0, 80),
        achternaam: String(b.klant?.achternaam || "").trim().slice(0, 80),
        email: String(b.klant?.email || "").trim().slice(0, 200),
        telefoon: String(b.klant?.telefoon || "").trim().slice(0, 40),
      };
      const fouten = {};
      if (!validateEmail(klant.email)) fouten.email = "Geldig e-mailadres is verplicht.";
      // Alleen het e-mailadres is verplicht (Dennis 23-12); een ingevuld telefoonnummer moet wel kloppen.
      if (klant.telefoon && klant.telefoon.replace(/\D/g, "").length < 6) fouten.telefoon = "Het telefoonnummer is niet geldig.";
      if (b.akkoord_voorwaarden !== true) fouten.akkoord_voorwaarden = "Akkoord met de algemene voorwaarden is verplicht.";
      const invoer = b.invoer && typeof b.invoer === "object" ? { ...b.invoer } : null;
      delete invoer?.tenant;
      const address = normalizeAddressInput(invoer?.address || {});
      if (!address.postalcode || !address.housenumber) fouten.adres = "Postcode en huisnummer ontbreken.";
      if (Object.keys(fouten).length) return res.status(400).json({ error: Object.values(fouten).join(" "), field_errors: fouten });
      if (JSON.stringify(invoer).length > 15_000_000) return res.status(413).json({ error: "De invoer is te groot." });

      const id = nieuwAdviesId();
      const token = nieuwAdviesToken();
      const base = variantBaseUrl(req);
      const payment = await createMolliePayment({
        amountEur: betaling.priceEur,
        description: `${betaling.omschrijving} ${id}`.slice(0, 255),
        redirectUrl: `${base}/?advies=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`,
        webhookUrl: `${base}/api/mid/webhook/mollie`,
        metadata: { advies_id: id, tenant_id: config.id, variant: vcfg.variant },
      });
      maakAdviesOrder({
        id, token,
        tenant_id: config.id,
        variant: vcfg.variant,
        status: "payment_created",
        created_at: nowIso(),
        bedrag_eur: betaling.priceEur,
        omschrijving: betaling.omschrijving,
        klant,
        contact_gewenst: b.contact_gewenst === true,
        akkoord: { voorwaarden: true, at: nowIso() },
        adres: formatAddress(address),
        invoer: { ...invoer, address: { ...(invoer.address || {}), ...address } },
        mollie: { id: payment.id, status: payment.status },
      });
      return res.json({ id, token, checkout_url: payment.checkout_url });
    } catch (e) {
      console.warn("[advies] betaling aanmaken mislukt:", e?.message || e);
      return res.status(500).json({ error: "De betaling kon niet worden gestart. Probeer het opnieuw." });
    }
  });

  app.post("/api/mid/webhook/mollie", async (req, res) => {
    try {
      const paymentId = String(req.body?.id || req.query?.id || "").trim();
      if (paymentId) {
        const payment = await getMolliePayment(paymentId);
        const id = String(payment?.metadata?.advies_id || "").trim();
        const order = id ? adviesOrder(id) : null;
        if (order && order.mollie?.id === payment.id) verwerkAdviesBetaling(id, payment);
      }
    } catch (e) {
      console.warn("[advies] webhook:", e?.message || e);
    }
    return res.status(200).send("ok");
  });

  app.get("/api/mid/advies/:id", async (req, res) => {
    let order = adviesOrder(String(req.params.id || ""));
    if (!order || !tokenKlopt(order, req.query?.t)) return res.status(404).json({ error: "Advies niet gevonden." });
    // Terug uit Mollie voordat de webhook er was: dan vragen we de status zelf op.
    if (order.status === "payment_created" && order.mollie?.id) {
      try { order = verwerkAdviesBetaling(order.id, await getMolliePayment(order.mollie.id)) || order; } catch {}
    }
    // Na een herstart van de dienst kan een betaald rapport halverwege zijn blijven staan.
    if (order.status === "betaald" || (order.status === "bezig" && !adviesLopend.has(order.id))) startAdviesRapport(order.id);
    res.setHeader("Cache-Control", "no-store");
    return res.json(publiekeAdviesView(order));
  });

  // Het snelle rapport als pdf, voor de downloadknop eronder.
  //
  // WAAROM DIT GEEN HERBEREKENING IS
  // De knop riep `window.print()` aan. Dat is de printdialoog van de browser;
  // op de machine van Ronald Krijgsman zocht die een printer (21 oktober
  // 2026), en wat je eruit krijgt hangt af van zijn browser en zijn
  // printerinstellingen in plaats van van ons.
  //
  // De voor de hand liggende reparatie -- het rapport serverzijdig opnieuw
  // opbouwen -- is hier juist de verkeerde. Het snelle rapport bevat
  // adviestekst van een taalmodel, dus opnieuw renderen betekent opnieuw
  // betalen én een andere tekst dan er op het scherm staat. Keuze Dennis,
  // 21 oktober 2026: de download verwerkt uitsluitend de uitkomsten die er
  // al zijn. De browser stuurt dus de html die hij toont, wij zetten er een
  // liggende A4 omheen en maken er een pdf van. Geen Altum-aanroep, geen
  // model, en bij dezelfde knop twee keer hetzelfde bestand.
  //
  // DEZELFDE WEG ALS DE LEADMAIL
  // Die stuurt het snelle rapport al als pdf-bijlage mee, met dezelfde
  // wrapper en dezelfde omzetter. Dat is precedent voor het terugsturen van
  // de eigen html: er komt niets binnen wat de bezoeker niet zelf al had, en
  // het bestand gaat alleen terug naar diezelfde bezoeker.
  //
  // VALT HIJ OM, DAN VALT DE KNOP TERUG
  // Zonder PDFBOLT_API_KEY of bij een storing bij PDFBolt komt hier een
  // foutmelding uit en schakelt de knop terug naar `window.print()`. Dat is
  // precies het gedrag van voorheen, dus een ontbrekende sleutel maakt de
  // knop niet stuk -- hij wordt alleen niet beter.
  app.post("/api/mid/pdf", async (req, res) => {
    const rapportHtml = typeof req.body?.html === "string" ? req.body.html : "";
    if (!rapportHtml.trim()) {
      return res.status(400).json({ error: "html ontbreekt.", code: "pdf_geen_html" });
    }
    // Dezelfde bovengrens als de leadmail hanteert. Daarboven is het geen
    // rapport meer maar een fout, en een pdf-aanroep van tientallen megabytes
    // houdt een werker minutenlang bezet.
    if (rapportHtml.length > 1_500_000) {
      return res.status(413).json({ error: "Het rapport is te groot om als pdf te maken.", code: "pdf_te_groot" });
    }

    const adres = formatAddress(req.body?.address) || "";
    const bestand = `snel_verduurzamingsinzicht_${(adres || "rapport").replace(/[^a-z0-9]+/gi, "_").slice(0, 60) || "rapport"}.pdf`;

    try {
      const los = losRapportHtml({ adres, rapportHtml, tenantNaam: config?.brand?.name });
      const pdf = await htmlToPdfBuffer(los);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${bestand}"`);
      res.setHeader("Content-Length", String(pdf.length));
      res.setHeader("Cache-Control", "no-store");
      return res.send(pdf);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[mid-pdf] pdf maken mislukt:", e?.message || e);
      return res.status(502).json({ error: "De pdf kon niet gemaakt worden.", code: "pdf_mislukt" });
    }
  });

  // Onepager render proxy. The report-api does an enriched lookup + a
  // small (~5-10s) Anthropic call to produce a single-page summary.
  // We forward the body, attach the tenant brand payload, and pass the
  // upstream JSON response back unchanged. No streaming — a normal
  // POST/JSON round-trip with a generous timeout to cover the LLM call.
  app.post("/api/onepager/render", async (req, res) => {
    const renderUrl = getReportRenderUrl();
    if (!renderUrl) return res.status(500).json({ error: "FULL_APP_RENDER_URL ontbreekt." });
    const upstream = renderUrl.replace(/\/api\/full\/render$/i, "/api/onepager/render");

    const reqBody = {
      ...(req.body || {}),
      tenant: buildBrandPayload(readInternalSession(req)?.email || null),
    };

    const ac = new AbortController();
    const timeoutMs = Number(process.env.ONEPAGER_PROXY_TIMEOUT_MS || 60000);
    const timer = setTimeout(() => ac.abort(), timeoutMs);

    try {
      const upstreamRes = await undiciFetch(upstream, {
        method: "POST",
        headers: buildReportApiHeaders(),
        body: JSON.stringify(reqBody),
        signal: ac.signal,
        dispatcher: longFetchAgent,
      });

      const text = await upstreamRes.text();
      // Pass status code through so the tenant page can react to 404
      // (address not found), 400 (validation), etc. directly.
      res.status(upstreamRes.status);
      res.setHeader("Content-Type", upstreamRes.headers.get("content-type") || "application/json; charset=utf-8");
      return res.send(text);
    } catch (e) {
      const aborted = ac.signal.aborted;
      const message = aborted
        ? `Onepager render timeout na ${Math.round(timeoutMs / 1000)}s`
        : e?.message || String(e);
      return res.status(aborted ? 504 : 502).json({ error: message, code: aborted ? "onepager_timeout" : "onepager_proxy_error" });
    } finally {
      clearTimeout(timer);
    }
  });

  // Mid → Full handoff. Internal alias: same logic as /api/full/handoff,
  // but exposed under the path the legacy Mid frontend hardcoded. Skips
  // requireHandoffKey because this route is called by the user's browser
  // (same-origin), not by a server.
  app.post("/api/mid/full-report-handoff", handleMidHandoff);

  // Advertentietekst uitlezen. De adviseur plakt de tekst van een
  // woningadvertentie; de report-api haalt er maatregelen, installaties en het
  // aantal zonnepanelen uit. De runtime geeft alleen door, met de tenant erbij:
  // de report-api beslist of deze tenant dit mag (rapportprofiel).
  app.post("/api/mid/listing-extract", async (req, res) => {
    const renderUrl = getReportRenderUrl();
    if (!renderUrl) return res.status(500).json({ error: "FULL_APP_RENDER_URL ontbreekt." });
    const upstream = renderUrl.replace(/\/api\/full\/render$/i, "/api/mid/listing-extract");
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), Number(process.env.FULL_APP_LISTING_TIMEOUT_MS || 90000));
    try {
      const r = await undiciFetch(upstream, {
        method: "POST",
        headers: buildReportApiHeaders(),
        body: JSON.stringify({ tekst: String(req.body?.tekst ?? ""), tenant: buildBrandPayload() }),
        signal: ac.signal,
        dispatcher: longFetchAgent,
      });
      const json = await r.json().catch(() => null);
      return res.status(r.status).json(json || { error: "Onverwacht antwoord bij het lezen van de advertentie." });
    } catch {
      return res.status(502).json({ error: "De advertentietekst kon niet worden verwerkt. Probeer het opnieuw." });
    } finally {
      clearTimeout(t);
    }
  });

  // Mid handoff config — old Mid frontend hits this on init to learn
  // where to send the user. In the merged tenant world, the answer is
  // always "this very server", so we return self-referential URLs.
  app.get("/api/mid/full-handoff-config", (req, res) => {
    const baseUrl = getBaseUrl(req);
    return res.json({
      public_url: baseUrl,
      handoff_candidates: [`${baseUrl}/api/mid/full-report-handoff`],
      has_api_key: false, // browser-side calls don't need a key
    });
  });

  // Mid → tenant handoff. The Mid frontend POSTs confirmed_data here;
  // we mint a prefill token and return a start_url.
  async function handleMidHandoff(req, res) {
    try {
      const epaModel = req.body?.epa_model && typeof req.body.epa_model === "object" ? req.body.epa_model : null;
      // For EPA (0-meting) handoffs the measured assessment is authoritative, so
      // the address comes from the EPA and confirmed_data is optional.
      const address = normalizeAddressInput(
        req.body?.address || (epaModel ? epaModel.address : null) || req.body || {}
      );
      const confirmedData = normalizeConfirmedDataInput(req.body?.confirmed_data || {});
      const errors = {};
      if (!epaModel) {
        if (!address.postalcode) errors.postalcode = "Postcode is verplicht.";
        if (!address.housenumber) errors.housenumber = "Huisnummer is verplicht.";
        Object.assign(errors, validateConfirmedDataBasic(confirmedData));
      }
      if (Object.keys(errors).length) return res.status(400).json({ error: "Ongeldige handoff payload.", field_errors: errors });

      const baseUrl = getBaseUrl(req);
      const session = createPrefillSession({
        source: String(req.body?.source || (epaModel ? "epa" : "mid")).trim() || "mid",
        tenant_id: config.id,
        request_id: String(req.body?.request_id || "").trim(),
        cta_source: String(req.body?.cta_source || "").trim(),
        address,
        validated_address: req.body?.validated_address && typeof req.body.validated_address === "object" ? req.body.validated_address : null,
        confirmed_data: confirmedData,
        source_facts: req.body?.source_facts && typeof req.body.source_facts === "object" ? req.body.source_facts : null,
        epa_model: epaModel,
        opname_correcties: leesOpnameCorrecties(req.body?.opname_correcties),
      });
      return res.json({ handoff_token: session.token, start_url: `${baseUrl}/full_start.html?handoff=${encodeURIComponent(session.token)}` });
    } catch (e) { return res.status(500).json({ error: e?.message || String(e) }); }
  }

  app.post("/api/full/handoff", requireHandoffKey, handleMidHandoff);
  app.post("/api/full/handoff-from-mid", requireHandoffKey, handleMidHandoff);

  // -------------------------------------------------------------------------
  // Overdracht door een partner (lib/overdracht.js, docs/OVERDRACHT.md)
  //
  // Server-naar-server, met de partnersleutel:
  //   POST /api/epa/overdracht          .epa erin, link eruit
  //   GET  /api/epa/overdracht/:id      stand van een overdracht
  //   GET  /api/epa/overdrachten        geleverde rapporten per maand (factuur)
  // Vanuit de browser van de adviseur, met het token uit de link:
  //   GET  /api/overdracht/:token       wat de pagina toont
  //   POST /api/overdracht/:token/bestellen
  // -------------------------------------------------------------------------
  const DOELEN = ["laagste_investering", "kortste_terugverdientijd", "hoogste_rendement"];

  function vereisOverdrachtSleutel(req, res, next) {
    if (!overdrachtAan()) {
      return res.status(503).json({ error: "De overdracht staat in deze omgeving niet aan.", code: "overdracht_uit" });
    }
    if (!sleutelKlopt(sleutelUitVerzoek(req))) {
      return res.status(401).json({ error: "Ongeldige of ontbrekende sleutel.", code: "sleutel_ongeldig" });
    }
    next();
  }

  function overdrachtSessie(token) {
    const sessie = getPrefillSession(String(token || ""));
    return sessie && sessie.source === "overdracht" && sessie.overdracht ? sessie : null;
  }

  function bestellingVanOverdracht(overdrachtId) {
    if (!overdrachtId) return null;
    return listOrders(10000).find((o) => o.source_meta?.overdracht_id === overdrachtId) || null;
  }

  /** De stand zoals de partner hem ziet: open, besteld, geleverd of mislukt. */
  function overdrachtStand(order) {
    if (!order) return "open";
    if (order.status === "mailed") return "geleverd";
    if (order.status === "error") return "mislukt";
    return "besteld";
  }

  app.post("/api/epa/overdracht", vereisOverdrachtSleutel, async (req, res) => {
    const { velden, fouten } = valideerOverdracht(req.body, { hosts: terugHosts(config) });
    if (Object.keys(fouten).length) {
      return res.status(400).json({ error: "De overdracht is niet compleet of niet geldig.", code: "ongeldige_invoer", field_errors: fouten });
    }

    // Meteen uitlezen, niet pas als de adviseur de link opent: een kapot of
    // ongeregistreerd bestand hoort de partner nu te horen, met de foutcode,
    // en niet de adviseur straks als een link die niet werkt.
    let r;
    try {
      // `validatieformulier: true`: de adviseur krijgt straks hetzelfde
      // scherm als iemand die het bestand zelf uploadt -- met de luchtfoto
      // en de velden die een opname niet kent. Zonder deze vlag levert de
      // .epa-route alleen het model, en dan moet de pagina van de partner
      // een eigen formulier bouwen. Dat was precies het verschil dat de twee
      // frontends uit elkaar liet lopen.
      r = await leesBestandBijReportApi("/api/epa/ingest", {
        epa_base64: velden.epa_base64,
        validatieformulier: true,
        // Geen `opname_correcties` met het EP2 meer: `ep2_kwh_m2` is vervallen
        // (25-11-2026) en de report-api zou het als "niet corrigeerbaar" negeren.
      });
    } catch (e) {
      if (e?.geenRenderUrl) return res.status(500).json({ error: "De rapportdienst is niet ingesteld.", code: "niet_ingesteld" });
      const timedOut = e?.name === "AbortError";
      return res.status(timedOut ? 504 : 502).json({
        error: timedOut ? "Het uitlezen duurde te lang. Probeer het opnieuw." : "De rapportdienst is niet bereikbaar. Probeer het opnieuw.",
        code: timedOut ? "epa_timeout" : "rapportdienst_onbereikbaar",
      });
    }
    let j = null;
    try { j = JSON.parse(r.text); } catch { j = null; }
    if (r.status < 200 || r.status >= 300 || !j?.model) {
      // Een afgewezen bestand (400/413/415/422) is iets wat de partner kan
      // oplossen; de rest ligt bij ons.
      const bestand = [400, 413, 415, 422].includes(r.status);
      return res.status(bestand ? 422 : 502).json({
        error: (bestand && j?.error) || (bestand ? "Het .epa-bestand kon niet worden uitgelezen." : "De rapportdienst gaf een fout. Probeer het opnieuw."),
        code: (bestand && j?.code) || (bestand ? "epa_onleesbaar" : "rapportdienst_fout"),
        // Rekent de normkern een opname zonder registratie niet door, dan geeft
        // de report-api de reden als vaste code (kern_rekent_niet,
        // onbevestigde_code, geen_opname, ...). Die gaat mee, zodat de partner
        // er zelf op kan sturen; `error` blijft de tekst voor de adviseur.
        ...(bestand && typeof j?.reden === "string" ? { reden: j.reden } : {}),
      });
    }

    const overdrachtId = `od_${crypto.randomBytes(9).toString("hex")}`;
    const sessie = createPrefillSession({
      source: "overdracht",
      tenant_id: config.id,
      address: normalizeAddressInput(j.model.address || {}),
      epa_model: j.model,
      overdracht: {
        id: overdrachtId,
        adviseur_id: velden.adviseur_id,
        adviseur_email: velden.adviseur_email,
        dossier_id: velden.dossier_id,
        terug_url: velden.terug_url,
        // Wat de partner uit zijn eigen dossier meegaf. De pagina vult het
        // voor; de adviseur kan het wijzigen, en wat hij op het scherm ziet
        // is wat er in het rapport komt (de bestelling stuurt de stand van
        // het scherm mee, niet deze waarden).
        voorkeuren: velden.voorkeuren,
      },
      ingest: {
        preview: j.preview || null,
        labelsprongen: j.labelsprongen || null,
        doorrekening: j.doorrekening || null,
        // Het controleformulier, zodat de pagina bij het openen van de link
        // precies hetzelfde kan tonen als na een eigen upload.
        validation_form: j.validation_form || null,
        // Welke velden de adviseur mag bijstellen, met hun grenzen. Komt uit
        // de report-api, die ook de controle doet -- zo kan er geen veld in
        // het scherm staan dat de server daarna weigert.
        corrigeerbare_velden: j.corrigeerbare_velden || null,
        luchtfoto: j.luchtfoto || null,
        request_id: j.request_id || null,
        source_facts: j.source_facts || null,
        address: j.address || null,
      },
    });
    console.log(`[tenant-runtime] overdracht: ${overdrachtId} aangemaakt (adviseur ${velden.adviseur_id})`);

    const p = j.preview || {};
    return res.status(201).json({
      overdracht_id: overdrachtId,
      url: `${getBaseUrl(req)}/mid_start.html?overdracht=${encodeURIComponent(sessie.token)}`,
      verloopt_op: sessie.expires_at,
      samenvatting: {
        adres: p.address?.addr_line || null,
        label: p.official?.label || null,
        registratienummer: p.registratienummer || null,
        geregistreerd: Boolean(p.is_registered),
        // Een opname zonder geregistreerd label (16 november 2026): de
        // report-api leidt het label dan af uit de berekende warmtebehoefte.
        // `label` is dan GEEN registratie en kan na de registratie een label
        // afwijken. Alleen aanwezig als het zo is, zodat een partner die dit
        // veld niet kent hetzelfde antwoord krijgt als voorheen.
        ...(p.official?.ep2_afgeleid === true ? { label_afgeleid: true } : {}),
      },
    });
  });

  app.get("/api/epa/overdracht/:id", vereisOverdrachtSleutel, (req, res) => {
    const id = String(req.params.id || "");
    const sessie = findPrefillSession((s) => s.source === "overdracht" && s.overdracht?.id === id);
    const order = bestellingVanOverdracht(id);
    // Een verlopen link zonder bestelling is weg; een bestelling blijft.
    if (!sessie && !order) return res.status(404).json({ error: "Overdracht niet gevonden of verlopen.", code: "overdracht_onbekend" });
    const od = sessie?.overdracht || {};
    return res.json({
      overdracht_id: id,
      status: overdrachtStand(order),
      adviseur_id: od.adviseur_id || order?.source_meta?.adviseur_id || null,
      dossier_id: od.dossier_id || order?.source_meta?.dossier_id || null,
      aangemaakt_op: sessie?.created_at || null,
      verloopt_op: sessie?.expires_at || null,
      bestelling: order ? {
        bestelling_id: order.id,
        besteld_op: order.created_at || null,
        geleverd_op: order.mailed_at || null,
      } : null,
    });
  });

  app.get("/api/epa/overdrachten", vereisOverdrachtSleutel, (req, res) => {
    const maand = String(req.query?.maand || new Date().toISOString().slice(0, 7));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(maand)) {
      return res.status(400).json({ error: "maand heeft de vorm JJJJ-MM, bijvoorbeeld 2026-10.", code: "ongeldige_invoer" });
    }
    // Wat telt is de levering: alleen een gemaild rapport wordt gefactureerd,
    // in de maand waarin het gemaild is.
    const rijen = listOrders(100000)
      .filter((o) => o.source_meta?.source === "overdracht" && o.status === "mailed" && String(o.mailed_at || "").startsWith(maand))
      .sort((a, b) => String(a.mailed_at).localeCompare(String(b.mailed_at)))
      .map((o) => ({
        bestelling_id: o.id,
        overdracht_id: o.source_meta.overdracht_id || "",
        adviseur_id: o.source_meta.adviseur_id || "",
        dossier_id: o.source_meta.dossier_id || "",
        postcode: o.address?.postalcode || "",
        huisnummer: [o.address?.housenumber, o.address?.houseletter, o.address?.houseaddition].filter(Boolean).join(""),
        besteld_op: o.created_at || "",
        geleverd_op: o.mailed_at || "",
        bedrag_eur: Number(o.amount_eur || 0).toFixed(2),
      }));
    if (String(req.query?.formaat || "").toLowerCase() === "csv") {
      const kolommen = ["bestelling_id", "overdracht_id", "adviseur_id", "dossier_id", "postcode", "huisnummer", "besteld_op", "geleverd_op", "bedrag_eur"];
      const cel = (v) => (/[",;\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
      const csv = [kolommen.join(";"), ...rijen.map((r) => kolommen.map((k) => cel(r[k])).join(";"))].join("\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="overdrachten-${config.id}-${maand}.csv"`);
      return res.send(csv);
    }
    return res.json({ maand, aantal: rijen.length, rapporten: rijen });
  });

  app.get("/api/overdracht/:token", (req, res) => {
    const sessie = overdrachtSessie(req.params.token);
    if (!sessie) return res.status(404).json({ error: "Deze link is verlopen of ongeldig.", code: "overdracht_onbekend" });
    const order = bestellingVanOverdracht(sessie.overdracht.id);
    return res.json({
      epa_model: sessie.epa_model,
      preview: sessie.ingest?.preview || null,
      labelsprongen: sessie.ingest?.labelsprongen || null,
      doorrekening: sessie.ingest?.doorrekening || null,
      // Alles wat de pagina nodig heeft om hetzelfde controlescherm te tonen
      // als na een eigen upload. Het blijft een WEERGAVE: de woninggegevens
      // zijn op dit scherm niet te wijzigen, want het .epa is leidend
      // (afspraak met Softbee, 15 oktober 2026). De voorkeuren hieronder
      // zijn dat wel.
      validation_form: sessie.ingest?.validation_form || null,
      corrigeerbare_velden: sessie.ingest?.corrigeerbare_velden || null,
      luchtfoto: sessie.ingest?.luchtfoto || null,
      request_id: sessie.ingest?.request_id || null,
      source_facts: sessie.ingest?.source_facts || null,
      address: sessie.ingest?.address || null,
      terug_url: sessie.overdracht.terug_url || null,
      voorkeuren: sessie.overdracht.voorkeuren || {},
      mail_naar: maskeerEmail(sessie.overdracht.adviseur_email),
      verloopt_op: sessie.expires_at,
      bestelling: order ? { bestelling_id: order.id, status: overdrachtStand(order) } : null,
    });
  });

  app.post("/api/overdracht/:token/bestellen", (req, res) => {
    try {
      const sessie = overdrachtSessie(req.params.token);
      if (!sessie) return res.status(404).json({ error: "Deze link is verlopen of ongeldig.", code: "overdracht_onbekend" });
      const akkoord = req.body?.accept_terms === true || String(req.body?.accept_terms || "").toLowerCase() === "true";
      if (!akkoord) {
        return res.status(400).json({
          error: "Akkoord met de algemene voorwaarden is verplicht.",
          field_errors: { accept_terms: "Akkoord met de algemene voorwaarden is verplicht." },
        });
      }
      const doel = String(req.body?.doel || "").trim();
      if (doel && !DOELEN.includes(doel)) return res.status(400).json({ error: "Onbekende voorkeur.", field_errors: { doel: "Onbekende voorkeur." } });

      // Hetzelfde vangnet als op de interne route. Een bestelling op rekening
      // is voor de adviseur gratis en voor ons niet; zonder plafond loopt een
      // lus in de software van de partner door tot de rekening komt. Pas na
      // de veldcontrole, en voor de bestelling: een afgekeurd formulier hoort
      // geen plek van vandaag op te maken.
      const plafond = dagplafond();
      if (plafond > 0 && getDagGebruik(dataDir) >= plafond) {
        return res.status(429).json({
          error: `Er zijn vandaag al ${plafond} rapporten aangevraagd. Probeer het morgen opnieuw.`,
          code: "dagplafond_bereikt",
          dagplafond: plafond,
        });
      }

      // Eén bestelling per link. Alles hieronder is synchroon (de stores
      // lezen en schrijven synchroon), dus twee snelle klikken in dit ene
      // proces kunnen elkaar niet inhalen.
      const bestaand = bestellingVanOverdracht(sessie.overdracht.id);
      if (bestaand) return res.json({ order_id: bestaand.id, al_besteld: true, mail_naar: maskeerEmail(sessie.overdracht.adviseur_email) });

      // De drie overige voorkeuren. Net als `doel` zeggen ze niets over de
      // woning -- het .epa blijft leidend -- maar over wat de klant wil en
      // kan. Ze gaan ongekeurd door naar de report-api, die ze valideert.
      const voorkeuren = {};
      // Het aantal bewoners en het eigen jaarverbruik horen hier ook bij: het
      // snelle rapport op dit scherm rekent er wel mee. Zelfde vorm, zelfde
      // reden om ze expliciet te noemen -- dit lijstje is een witte lijst.
      for (const veld of [
        "max_budget_eur",
        "gemeentelijke_subsidie_eur",
        "aantal_bewoners",
        "eigen_gas_m3",
        "eigen_stroom_kwh",
        "eigen_teruglevering_kwh",
      ]) {
        const ruw = req.body?.[veld];
        if (ruw === null || ruw === undefined || ruw === "") continue;
        const getal = Number(ruw);
        if (Number.isFinite(getal)) voorkeuren[veld] = Math.round(getal);
      }
      // Het doellabel bij het doel "laagste investering". Hoofdletters en
      // spaties rechttrekken, zoals de report-api dat ook doet; de lijst
      // staat in lib/overdracht.js. Ongeldig valt hier weg in plaats van door
      // te glippen -- de report-api zou hem alsnog laten vallen.
      const doellabel = String(req.body?.doellabel || "").trim().toUpperCase().replace(/\s+/g, "");
      if (OVERDRACHT_DOELLABELS.includes(doellabel)) voorkeuren.doellabel = doellabel;

      const verbouwing = String(req.body?.verbouwing || "").trim();
      if (verbouwing === "ja" || verbouwing === "nee") voorkeuren.verbouwing = verbouwing;
      // Schatten of zelf opgeven: de keuze voor de drie verbruiksvelden
      // (10 november 2026). Hij staat APART van het lijstje hierboven omdat
      // dat alleen getallen doorlaat -- een tekstkeuze valt daar stil weg, en
      // dan rekent het rapport met de opgave terwijl de bewoner een schatting
      // koos. Zelfde lijst als ALLOWED.verbruik_bron in de report-api.
      const verbruikBron = String(req.body?.verbruik_bron || "").trim();
      if (verbruikBron === "schatting" || verbruikBron === "eigen") voorkeuren.verbruik_bron = verbruikBron;
      // Zou de bewoner panelen bij laten plaatsen? Zelfde vorm, en om dezelfde
      // reden expliciet genoemd: dit lijstje is een witte lijst, dus een veld
      // dat er niet in staat komt stil niet aan.
      const bijplaatsen = String(req.body?.zonnepanelen_bijplaatsen || "").trim();
      if (bijplaatsen === "ja" || bijplaatsen === "nee") voorkeuren.zonnepanelen_bijplaatsen = bijplaatsen;

      const uit = createOverdrachtOrder({ req, sessie, doel, voorkeuren });
      updatePrefillSession(sessie.token, { bestelling_id: uit.order_id });
      return res.status(201).json({ ...uit, al_besteld: false, mail_naar: maskeerEmail(sessie.overdracht.adviseur_email) });
    } catch (e) {
      console.error(`[tenant-runtime] overdracht: bestellen mislukt: ${e?.message || e}`);
      return res.status(500).json({ error: "Bestellen is niet gelukt. Probeer het opnieuw." });
    }
  });

  app.get("/api/full/handoff/:token", (req, res) => {
    const session = getPrefillSession(String(req.params.token || ""));
    if (!session) return res.status(404).json({ error: "Handoff niet gevonden of verlopen." });
    return res.json({
      token: session.token,
      tenant_id: session.tenant_id || null,
      source: session.source,
      request_id: session.request_id || "",
      cta_source: session.cta_source || "",
      address: session.address,
      validated_address: session.validated_address || null,
      confirmed_data: session.confirmed_data,
      source_facts: session.source_facts || null,
      created_at: session.created_at,
    });
  });
  app.get("/api/full/prefill/:token", (req, res) => {
    // Legacy alias.
    const session = getPrefillSession(String(req.params.token || ""));
    if (!session) return res.status(404).json({ error: "Handoff niet gevonden of verlopen." });
    return res.json({
      token: session.token,
      tenant_id: session.tenant_id || null,
      source: session.source,
      request_id: session.request_id || "",
      cta_source: session.cta_source || "",
      address: session.address,
      validated_address: session.validated_address || null,
      confirmed_data: session.confirmed_data,
      source_facts: session.source_facts || null,
      created_at: session.created_at,
    });
  });

  app.post("/api/full/create-payment-from-handoff", async (req, res) => {
    try {
      const token = String(req.body?.handoff_token || req.body?.prefill_token || "").trim();
      const email = String(req.body?.email || "").trim();
      if (!token) return res.status(400).json({ error: "handoff_token is verplicht." });
      if (!validateEmail(email)) return res.status(400).json({ error: "Geldig e-mailadres is verplicht.", field_errors: { email: "Geldig e-mailadres is verplicht." } });
      const session = getPrefillSession(token);
      if (!session) return res.status(404).json({ error: "Handoff niet gevonden of verlopen." });
      const acceptTerms = req.body?.accept_terms === true || String(req.body?.accept_terms || "").toLowerCase() === "true";
      if (!acceptTerms) return res.status(400).json({ error: "Akkoord met de algemene voorwaarden is verplicht.", field_errors: { accept_terms: "Akkoord met de algemene voorwaarden is verplicht." } });
      // EPA handoffs carry the authoritative measured model; confirmed_data is
      // optional and therefore not re-validated.
      if (!session.epa_model) {
        const errors = validateConfirmedDataBasic(session.confirmed_data || {});
        if (Object.keys(errors).length) return res.status(400).json({ error: "Handoff bevat ongeldige woninggegevens.", field_errors: errors });
      }

      const payload = await createPaymentOrder({
        req, email,
        address: session.address,
        confirmedData: normalizeConfirmedDataInput(session.confirmed_data || {}),
        epaModel: session.epa_model || null,
        // Uit de handoff als ze daar al in zaten, anders uit dit verzoek: de
        // adviseur kan ze ook nog op het bestelscherm hebben aangepast.
        opnameCorrecties:
          leesOpnameCorrecties(req.body?.opname_correcties) || leesOpnameCorrecties(session.opname_correcties),
        sourceMeta: { source: session.source || "mid", tenant_id: config.id, request_id: session.request_id || "", cta_source: session.cta_source || "", handoff_token: session.token, validated_address: session.validated_address || null, source_facts: session.source_facts || null },
      });
      return res.json(payload);
    } catch (e) { return res.status(500).json({ error: e?.message || String(e) }); }
  });

  app.post("/api/full/create-payment", async (req, res) => {
    try {
      const address = normalizeAddressInput(req.body?.address || req.body || {});
      const email = String(req.body?.email || "").trim();
      const confirmedData = normalizeConfirmedDataInput(req.body?.confirmed_data || {});
      const acceptTerms = req.body?.accept_terms === true || String(req.body?.accept_terms || "").toLowerCase() === "true";
      const errors = {};
      if (!validateEmail(email)) errors.email = "Geldig e-mailadres is verplicht.";
      if (!address.postalcode) errors.postalcode = "Postcode is verplicht.";
      if (!address.housenumber) errors.housenumber = "Huisnummer is verplicht.";
      if (!acceptTerms) errors.accept_terms = "Akkoord met de algemene voorwaarden is verplicht.";
      Object.assign(errors, validateConfirmedDataBasic(confirmedData));
      if (Object.keys(errors).length) return res.status(400).json({ error: "Ongeldige invoer.", field_errors: errors });

      const payload = await createPaymentOrder({
        req, email, address, confirmedData,
        opnameCorrecties: leesOpnameCorrecties(req.body?.opname_correcties),
        sourceMeta: { source: "manual_full_start", tenant_id: config.id, request_id: String(req.body?.request_id || "").trim() },
      });
      return res.json(payload);
    } catch (e) { return res.status(500).json({ error: e?.message || String(e) }); }
  });

  // De Mollie-status op een bestelling zetten en bij betaald het rapport starten. Gedeeld
  // door de webhook en de statusvraag van de betaalde variant (/api/full/betaling/:id).
  async function verwerkFullBetaling(paymentId) {
    const payment = await getMolliePayment(paymentId);
    const orderId = String(payment?.metadata?.order_id || "").trim();
    if (!orderId) return null;
    const order = getOrderById(orderId);
    if (!order) return null;
    const bijgewerkt = mergeOrder(order.id, (current) => ({
      ...current,
      payment: { ...(current.payment || {}), id: payment.id, status: payment.status, paid_at: payment.paidAt || current.payment?.paid_at || null },
      status:
        payment.status === "paid" ? "paid"
        : payment.status === "authorized" ? "paid"
        : payment.status === "failed" ? "failed"
        : payment.status === "canceled" ? "canceled"
        : current.status,
      paid_at: payment.paidAt || current.paid_at || null,
    }));
    if (["paid", "authorized"].includes(payment.status)) triggerBackgroundProcessing(order.id);
    return bijgewerkt || getOrderById(order.id);
  }

  app.post("/api/full/webhook/mollie", async (req, res) => {
    try {
      const paymentId = String(req.body?.id || req.query?.id || "").trim();
      if (!paymentId) return res.status(200).send("ok");
      await verwerkFullBetaling(paymentId);
      return res.status(200).send("ok");
    } catch { return res.status(200).send("ok"); }
  });

  // HET VOLLEDIGE RAPPORT BETALEN IN DE BETAALDE VARIANT (Dennis, 24 december 2026). De
  // scenario's zijn daar gratis; wie het volledige rapport wil, betaalt via Mollie. Na de
  // betaling loopt het als elke betaalde bestelling: de webhook hierboven start het rapport
  // en de bezoeker krijgt het per e-mail. Alleen op het adres van een variant met
  // `betaalVoorRapport` (lib/varianten.js); elders 404.
  app.post("/api/full/betaling", async (req, res) => {
    try {
      const vcfg = configVoorVerzoek(config, req);
      const betaling = vcfg !== config ? betaalVoorRapport(vcfg) : null;
      if (!betaling) return res.status(404).json({ error: "Niet beschikbaar op deze pagina." });
      // IN TESTMODUS IS EEN BETALING GRATIS, HET RAPPORT NIET (Dennis, 31-12-2026). Met een test-iDEAL
      // krijgt een bezoeker dan een volledig rapport zonder te betalen, en dat kost ons data en het
      // taalmodel. Het dagplafond van de tenant begrenst dat: elke testbetaling telt als een rapport.
      const testmodus = String(process.env.MOLLIE_TESTMODE || "").trim() === "1";
      if (testmodus) {
        const plafond = dagplafond();
        if (plafond > 0 && getDagGebruik(dataDir) >= plafond) {
          return res.status(429).json({ error: `Er zijn vandaag al ${plafond} rapporten aangevraagd. Probeer het morgen opnieuw.`, code: "dagplafond_bereikt", dagplafond: plafond });
        }
      }
      const b = req.body || {};
      const email = String(b.email || "").trim().slice(0, 200);
      const telefoon = String(b.telefoon || "").trim().slice(0, 40);
      const address = normalizeAddressInput(b.address || {});
      const epaModel = b.epa_model && typeof b.epa_model === "object" ? b.epa_model : null;
      const confirmedData = normalizeConfirmedDataInput(b.confirmed_data || {});
      const fouten = {};
      if (!validateEmail(email)) fouten.email = "Geldig e-mailadres is verplicht.";
      if (telefoon && telefoon.replace(/\D/g, "").length < 6) fouten.telefoon = "Het telefoonnummer is niet geldig.";
      if (b.akkoord_voorwaarden !== true) fouten.akkoord_voorwaarden = "Akkoord met de algemene voorwaarden is verplicht.";
      if (!address.postalcode || !address.housenumber) fouten.adres = "Postcode en huisnummer ontbreken.";
      if (!epaModel) Object.assign(fouten, validateConfirmedDataBasic(confirmedData));
      if (Object.keys(fouten).length) return res.status(400).json({ error: Object.values(fouten).join(" "), field_errors: fouten });

      const token = nieuwAdviesToken();
      const base = variantBaseUrl(req);
      const payload = await createPaymentOrder({
        req, email, address, confirmedData, epaModel,
        opnameCorrecties: leesOpnameCorrecties(b.opname_correcties),
        afwijkend: {
          amountEur: betaling.priceEur,
          description: betaling.omschrijving,
          redirectUrl: (id) => `${base}/?rapport=${encodeURIComponent(id)}&t=${token}`,
        },
        sourceMeta: {
          source: "betaald_rapport",
          tenant_id: config.id,
          variant: vcfg.variant,
          request_id: String(b.request_id || "").trim(),
          toestemming: b.contact_gewenst === true,
          betaal_token: token,
          klant: { naam: String(b.naam || "").trim().slice(0, 120), telefoon },
        },
      });
      postcodeVastleggen(address.postalcode, "volledig_aangevraagd");
      // Telt mee voor het dagplafond hierboven (alleen in testmodus; echt betaald remt het geld).
      if (testmodus) verhoogDagteller(dataDir);
      return res.json({ id: payload.order_id, token, checkout_url: payload.checkout_url, ...(testmodus ? { testmodus: true } : {}) });
    } catch (e) {
      console.warn("[rapportbetaling] aanmaken mislukt:", e?.message || e);
      return res.status(500).json({ error: "De betaling kon niet worden gestart. Probeer het opnieuw." });
    }
  });

  // De stand van een betaald volledig rapport voor de pagina. Alleen met het token uit het
  // terugkeeradres; geeft geen e-mailadres of downloadlink terug. Mist de webhook nog, dan
  // vraagt dit Mollie zelf (alleen zolang de bestelling op betalen wacht).
  app.get("/api/full/betaling/:id", async (req, res) => {
    res.set("Cache-Control", "no-store");
    let order = getOrderById(String(req.params.id || ""));
    const t = String(req.query?.t || "");
    const verwacht = String(order?.source_meta?.betaal_token || "");
    const klopt = order && verwacht && t.length === verwacht.length
      && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(verwacht));
    if (!klopt) return res.status(404).json({ error: "Bestelling niet gevonden." });
    if (order.status === "payment_created" && order.payment?.id) {
      try { order = (await verwerkFullBetaling(order.payment.id)) || order; } catch (_) {}
    }
    const st = String(order.status || "");
    const stand = st === "payment_created" ? "wacht_op_betaling"
      : ["failed", "canceled", "expired"].includes(st) ? "niet_betaald"
      : "betaald";
    return res.json({ id: order.id, stand, status: st, lead_verstuurd: Boolean(order.lead_at), mailed: Boolean(order.mailed_at) });
  });

  app.post("/api/full/process-order/:id", requireAdminKey, async (req, res) => {
    try { return res.json(buildOrderPublicView(await processOrderById(String(req.params.id || "")))); }
    catch (e) { return res.status(500).json({ error: e?.message || String(e) }); }
  });

  app.get("/api/full/order/:id", (req, res) => {
    const order = getOrderById(String(req.params.id || ""));
    if (!order) return res.status(404).json({ error: "Order niet gevonden." });
    return res.json(buildOrderPublicView(order));
  });

  // Public download — the long form. Kept for backwards compatibility with
  // any link that's already in the wild. New links use the /r/:id short
  // alias below.
  app.get("/api/full/order/:id/download", (req, res) => {
    return serveOrderDownload(req, res, String(req.query?.token || "").trim());
  });

  // Short public download URL — what we put in emails now. Same auth
  // (token via ?t=...) and same file streaming as the long form.
  app.get("/r/:id", (req, res) => {
    return serveOrderDownload(req, res, String(req.query?.t || "").trim());
  });

  function serveOrderDownload(req, res, token) {
    const order = getOrderById(String(req.params.id || ""));
    if (!order) return res.status(404).send("Order niet gevonden.");
    if (!token || token !== order.download_token) return res.status(401).send("Unauthorized");
    // After retention cleanup the file is gone but the order row stays
    // (with pdf_deleted_at set) so we can give a meaningful response
    // instead of a bare 404.
    if (order.pdf_deleted_at) {
      const days = Number(process.env.PDF_RETENTION_DAYS || 365);
      // order.id is a hex string from crypto.randomBytes — safe to
      // interpolate without HTML-escaping.
      return res.status(410).type("text/html").send(
        `<!doctype html><html lang="nl"><meta charset="utf-8"><title>Rapport verlopen</title>` +
        `<body style="font-family:system-ui,sans-serif;max-width:560px;margin:60px auto;padding:0 18px;color:#0f172a;line-height:1.5;">` +
        `<h1 style="font-size:22px;margin:0 0 10px;">Dit rapport is niet meer beschikbaar</h1>` +
        `<p>Rapporten worden ${days} dagen bewaard en zijn daarna automatisch van onze servers verwijderd. Wel staat de PDF nog in de oorspronkelijke e-mail die u heeft ontvangen.</p>` +
        `<p style="color:#64748b;font-size:13px;">Order: ${order.id}</p>` +
        `</body></html>`
      );
    }
    if (!order.download_path || !fs.existsSync(order.download_path)) return res.status(404).send("PDF niet gevonden.");
    return res.download(order.download_path, order.pdf_filename || `${order.id}.pdf`);
  }

  app.get("/api/admin/orders", requireAdminKey, (_req, res) => {
    return res.json({ orders: listOrders(200).map(buildOrderPublicView).slice(0, 100) });
  });

  // -------------------------------------------------------------------------
  // EPA-preview feedback ("klopt / klopt niet" + free text). This is the
  // correctness loop for the EPA parser: a file can parse successfully while
  // still surfacing wrong data, and only the viewer (resident or
  // EP-adviseur) can tell. Entries are stored (epa_feedback.json) and
  // readable below so acceptance can actually be measured over time.
  // -------------------------------------------------------------------------
  const FEEDBACK_MAX_PER_HOUR = Number(process.env.FEEDBACK_MAX_PER_HOUR || 10);
  const feedbackRateLimit = new Map(); // ip -> array of epoch_ms timestamps

  function feedbackCheckRate(ip) {
    if (!ip) return true;
    const now = Date.now();
    const cutoff = now - 60 * 60 * 1000;
    const list = (feedbackRateLimit.get(ip) || []).filter((t) => t > cutoff);
    if (list.length >= FEEDBACK_MAX_PER_HOUR) {
      feedbackRateLimit.set(ip, list);
      return false;
    }
    list.push(now);
    feedbackRateLimit.set(ip, list);
    if (feedbackRateLimit.size > 500) {
      for (const [k, ts] of feedbackRateLimit) {
        if (!ts.some((t) => t > cutoff)) feedbackRateLimit.delete(k);
      }
    }
    return true;
  }

  app.post("/api/epa/feedback", (req, res) => {
    try {
      const body = req.body || {};

      // Honeypot, same idea as the lead form.
      if (typeof body.website === "string" && body.website.trim() !== "") {
        return res.json({ ok: true });
      }

      if (!feedbackCheckRate(getClientIp(req))) {
        return res.status(429).json({ ok: false, error: "Te veel verzoeken. Probeer het later opnieuw." });
      }

      const rating = body.rating;
      if (rating !== "correct" && rating !== "incorrect") {
        return res.status(400).json({ ok: false, error: 'rating moet "correct" of "incorrect" zijn.' });
      }
      const message = String(body.message || "").trim().slice(0, 2000);
      if (rating === "incorrect" && !message) {
        return res.status(400).json({
          ok: false,
          error: "Vertel kort wat er niet klopt, dan kunnen wij het verbeteren.",
        });
      }

      const entry = appendFeedback({
        tenant_id: config.id,
        rating,
        message,
        context: body.context && typeof body.context === "object" ? body.context : {},
      });
      console.log(
        `[feedback] tenant=${config.id} rating=${rating} registratienummer=${entry.context?.registratienummer || "-"} has_message=${Boolean(message)}`
      );
      return res.json({ ok: true, id: entry.id });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e?.message || String(e) });
    }
  });

  app.get("/api/admin/feedback", requireAdminKey, (req, res) => {
    const limit = Number(req.query.limit || 200);
    return res.json({ stats: feedbackStats(), feedback: listFeedback(limit) });
  });

  app.post("/api/admin/recover-orders", requireAdminKey, async (_req, res) => {
    await recoverPendingOrders();
    return res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Lead form
  //
  // Visitors can leave their contact details via a modal on the mid_start
  // (in-iframe), full_start, and full_done pages. We email the lead to
  // LEAD_EMAIL (env), with replyTo set to the visitor so the team can hit
  // reply directly. Light per-IP rate limiting prevents trivial spam; the
  // form also carries a honeypot field that bots typically fill.
  // -------------------------------------------------------------------------
  const LEAD_MAX_PER_HOUR = Number(process.env.LEAD_MAX_PER_HOUR || 5);
  const leadRateLimit = new Map(); // ip -> array of epoch_ms timestamps

  function leadCheckRate(ip) {
    if (!ip) return true; // can't rate-limit without an ip; allow.
    const now = Date.now();
    const cutoff = now - 60 * 60 * 1000;
    const list = (leadRateLimit.get(ip) || []).filter((t) => t > cutoff);
    if (list.length >= LEAD_MAX_PER_HOUR) {
      leadRateLimit.set(ip, list);
      return false;
    }
    list.push(now);
    leadRateLimit.set(ip, list);
    // Occasional GC so the map doesn't grow unbounded on a long-running process.
    if (leadRateLimit.size > 500) {
      for (const [k, ts] of leadRateLimit) {
        if (!ts.some((t) => t > cutoff)) leadRateLimit.delete(k);
      }
    }
    return true;
  }

  /**
   * Het adres waar dit verzoek vandaan komt.
   *
   * Las tot 18 oktober 2026 zelf de eerste waarde uit X-Forwarded-For. Die
   * zet de client, dus wie een regel aan die header toevoegde kreeg bij elk
   * verzoek een "nieuw" adres en liep om elke telling heen. `req.ip` met
   * `trust proxy` op een getal (zie boven) geeft wat Render heeft gezien.
   */
  function getClientIp(req) {
    // Cloudflare staat voor elke Render-dienst en zet CF-Connecting-IP zelf;
    // hij OVERSCHRIJFT wat de client erin stopt. Dat maakt het hier het
    // enige adres dat zowel klopt als niet te kiezen is. req.ip blijft de
    // terugval voor als er geen Cloudflare voor staat: lokaal, in de tests,
    // of na een verhuizing weg van Render.
    const cf = String(req.headers["cf-connecting-ip"] || "").trim();
    if (cf) return cf;
    return req.ip || req.connection?.remoteAddress || "";
  }

  /**
   * Waar het afzenderadres vandaan kwam -- de NAAM van de bron, nooit het
   * adres zelf.
   *
   * Staat in /health omdat de twee vorige pogingen allebei STIL misgingen:
   * een rem kan er zijn, draaien, en toch niets tegenhouden omdat de sleutel
   * per verzoek verandert. Hieraan zie je welke weg hij neemt, zonder dat er
   * een IP-adres in een publiek antwoord belandt.
   */
  function afzenderBron(req) {
    return req.headers["cf-connecting-ip"] ? "cf-connecting-ip" : "req.ip";
  }

  app.post("/api/lead", async (req, res) => {
    try {
      // Een klant met een persoonlijke link: de config van de klantlink (configVoorKlant), met
      // de vragen bij alle knoppen en de verklaring dat het rapport naar zijn adviseur gaat.
      const config = configVoorKlant(req);
      const body = req.body || {};

      // Honeypot. Bots fill every field; real users never see this one.
      if (typeof body.website === "string" && body.website.trim() !== "") {
        // Lie about success so bots don't retry. No email is sent.
        return res.json({ ok: true });
      }

      // DE LEAD BIJ EEN BETAALD ADVIES (betaalde variant, lib/varianten.js). De browser stuurt
      // hem zodra het betaalde rapport in beeld staat, met het ordernummer en het token. Een
      // order meldt maar een keer: een tweede keer laden van het rapport mailt niemand opnieuw.
      // Zonder `adviesOrder` in het verzoek doet dit blok niets.
      let betaaldAdvies = null;
      if (body.adviesOrder && typeof body.adviesOrder === "object") {
        const o = adviesOrder(String(body.adviesOrder.id || ""));
        if (!o || !tokenKlopt(o, body.adviesOrder.t) || o.status !== "klaar") {
          return res.status(404).json({ ok: false, error: "Betaald advies niet gevonden." });
        }
        if (o.lead_at) return res.json({ ok: true, al_gemeld: true });
        betaaldAdvies = o;
      }
      // DE LEAD BIJ EEN BETAALD VOLLEDIG RAPPORT (betaalde variant, /api/full/betaling). De
      // browser stuurt hem zodra de betaling binnen is, met het ordernummer en het token uit
      // het terugkeeradres. Een bestelling meldt maar een keer.
      let betaaldRapport = null;
      if (body.rapportOrder && typeof body.rapportOrder === "object") {
        const o = getOrderById(String(body.rapportOrder.id || ""));
        const verwacht = String(o?.source_meta?.betaal_token || "");
        const t = String(body.rapportOrder.t || "");
        const klopt = o && o.source_meta?.source === "betaald_rapport" && verwacht && t.length === verwacht.length
          && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(verwacht));
        if (!klopt || ["payment_created", "failed", "canceled", "expired"].includes(o.status)) {
          return res.status(404).json({ ok: false, error: "Betaald rapport niet gevonden." });
        }
        if (o.lead_at) return res.json({ ok: true, al_gemeld: true });
        betaaldRapport = o;
      }
      const betaald = betaaldAdvies || betaaldRapport;

      const firstName = String(body.firstName || "").trim().slice(0, 80);
      const lastName  = String(body.lastName  || "").trim().slice(0, 80);
      const email     = String(body.email     || "").trim().slice(0, 200);
      const phone     = String(body.phone     || "").trim().slice(0, 40);
      const message   = String(body.message   || "").slice(0, 2000);
      const sourcePage = String(body.sourcePage || "").trim().slice(0, 60);
      // Website of digitale zuil (assets/kiosk.js); alleen "kiosk" telt.
      const kanaal = String(body.kanaal || "").trim().toLowerCase() === "kiosk" ? "kiosk" : "website";
      // De antwoorden op de vragen bij download en aanvraag (features.rapportVragen). Met
      // die vragen aan is er geen los vinkje meer: ja op het expertgesprek of op offertes
      // IS de vraag om contact. Zie lib/rapport_wensen.js.
      // Met de vragen beperkt tot een paar knoppen tellen alleen de antwoorden van die knoppen.
      const vragenBronnen = rapportVragenBronnen(config);
      const wensen = rapportVragenAan(config) && (!vragenBronnen || vragenBronnen.includes(sourcePage))
        ? leesRapportWensen(body.wensen)
        : null;
      // Het gesprek als onderdeel van de dienst (lib/rapport_wensen.js): de antwoorden blijven
      // ja/nee, maar leadmail, toestemmingstekst en centrale database noemen de grondslag.
      if (wensen && gesprekInDienstAan(config)) wensen.gesprekInDienst = true;
      // TOESTEMMING DOOR TE VERSTUREN (Dennis, 23 december 2026). Met de vragen in beeld staat
      // boven de verstuurknop dat de bezoeker met het versturen toestemming geeft voor contact;
      // bij een tussenpersoon (contactToestemming.stand "vinkje") is dat een verplicht vinkje.
      // Met de toestemmingsstand van de variant op dit adres (lib/varianten.js); op het gewone
      // adres is configVoorVerzoek() de tenantconfig zelf.
      const ct = contactToestemming(configVoorPartner(configVoorVerzoek(config, req), opvolgpartnerVoor(adviseurEmailVoor(req), opvolgpartners)));
      const ctStand = toestemmingStand(ct, sourcePage, Boolean(wensen));
      const ctGegeven = ctStand === "verklaring" || (Boolean(ctStand) && body.akkoord === true);
      const ctTekst = ctStand === "verklaring" ? ct.verklaring : ct.tekst;
      const akkoord = ctGegeven || (wensen ? toestemmingUitWensen(wensen) : body.akkoord === true);
      // EEN ANDERE OPVOLGPARTIJ VOOR DEZE INLOG (OPVOLGPARTNERS, lib/opvolgpartners.js): met
      // toestemming gaat de lead naar haar adressen en noemt de mail haar naam. Zonder
      // toestemming blijft hij bij de tenant zelf (LEAD_EMAIL), net als bij de standaardpartner.
      const leadPartner = opvolgpartnerVoor(adviseurEmailVoor(req), opvolgpartners);
      const leadConfig = configVoorPartner(config, leadPartner);

      const errors = [];
      // MET DE RAPPORTVRAGEN: EEN OPTIONELE NAAM, EN HET TELEFOONNUMMER ALLEEN BIJ JA OP HET
      // EXPERTGESPREK (feedback WoonWijzerWinkel, 24 november 2026). Wie alleen het rapport
      // wil, hoort geen telefoonnummer te hoeven geven; wie om een gesprek vraagt wel. Het
      // venster vraagt dan één naamveld, dat in firstName binnenkomt.
      // Bij een betaald advies is alleen het e-mailadres verplicht (Dennis 23-12).
      const naamVerplicht = !wensen && !betaald;
      const telefoonVerplicht = !betaald && (!wensen || wensen.expertGesprek === true);
      if (naamVerplicht && !firstName) errors.push("Voornaam is verplicht.");
      if (naamVerplicht && !lastName)  errors.push("Achternaam is verplicht.");
      if (!email || !/^\S+@\S+\.\S+$/.test(email)) errors.push("Geldig e-mailadres is verplicht.");
      if (telefoonVerplicht && (!phone || phone.replace(/\D/g, "").length < 6)) errors.push("Geldig telefoonnummer is verplicht.");
      if (!telefoonVerplicht && phone && phone.replace(/\D/g, "").length < 6) errors.push("Het telefoonnummer is niet geldig.");
      if (errors.length) {
        return res.status(400).json({ ok: false, error: errors.join(" ") });
      }

      const ip = getClientIp(req);
      if (!leadCheckRate(ip)) {
        return res.status(429).json({ ok: false, error: "Te veel aanvragen. Probeer het later opnieuw." });
      }

      // -----------------------------------------------------------
      // Build the optional report-context section + attachments
      // depending on where the lead came from. mid_report attaches
      // the rendered HTML; full_done attaches the saved PDF and
      // includes a 365-day download link.
      // -----------------------------------------------------------
      const ctxIn = (body.context && typeof body.context === "object") ? body.context : {};
      let reportContext = null;
      // Het adres voor het machineleesbare blok in de leadmail. Het contactformulier
      // vraagt er niet om, maar bij een advies- of rapportaanvraag is het er wel; en
      // zonder adres kan de partner de aanvraag niet in zijn CRM thuisbrengen.
      let leadAdres = "";
      const attachments = [];
      // Ontvanger en teksten voor een adviesaanvraag (zie lib/advies_aanvraag.js).
      let mailOverrides = null;

      // Localisation maps for confirmed_data values (same source-of-truth as
      // full_start.html's OPTIONS so the email is readable for WWW staff).
      const LABEL_MAP = {
        soort_woning: { tussenwoning:"Tussenwoning", hoekwoning:"Hoekwoning", twee_onder_een_kap:"2-onder-1-kap", vrijstaand:"Vrijstaand", appartement:"Appartement" },
        energy_label: { "a++++":"A++++","a+++":"A+++","a++":"A++","a+":"A+","a":"A","b":"B","c":"C","d":"D","e":"E","f":"F","g":"G","unknown":"Onbekend" },
        ventilation_type: { natuurlijk:"Natuurlijk", mechanisch:"Mechanisch", unknown:"Onbekend" },
        heating_supply: { cv_ketel:"CV-ketel", warmtepomp:"Warmtepomp", pelletkachel:"Pelletkachel", warmtenet:"Warmtenet", unknown:"Onbekend" },
        voorkeursmaatregel: { warmtepomp:"Warmtepomp", zonnepanelen:"Zonnepanelen", dakisolatie:"Dakisolatie", gevelisolatie:"Gevel- of spouwmuurisolatie", vloerisolatie:"Vloerisolatie", hr_glas:"HR++- of triple glas", geen:"Geen specifieke maatregel" },
        heat_distribution: { radiatoren_convectoren:"Radiatoren/convectoren", elektrische_radiatoren_convectoren:"Elektrische radiatoren/convectoren", vloerverwarming_water:"Vloerverwarming (water)", vloerverwarming_elektrisch:"Vloerverwarming (elektrisch)", infraroodpanelen:"Infrarood panelen", unknown:"Onbekend" },
        existing_measures: { vloerisolatie:"Vloerisolatie", muurisolatie:"Muurisolatie", dakisolatie:"Dakisolatie", glasisolatie:"Glasisolatie", zonnepanelen:"Zonnepanelen", thuisbatterij:"Thuisbatterij", warmtepomp:"Warmtepomp", zonneboiler:"Zonneboiler", elektrische_tapwaterverwarming:"Elektrische tapwaterverwarming" },
        glas_type: { enkel:"Enkel glas", dubbel:"Dubbel glas (vóór ~2000)", hr_plus_plus:"HR++ of nieuwer", drievoudig:"Drievoudig glas" },
      };
      const FIELD_LABELS = {
        soort_woning: "Soort woning", build_year: "Bouwjaar", floor_area_m2: "Woonoppervlakte (m²)", energy_label: "Huidig energielabel",
        ventilation_type: "Ventilatie", heating_supply: "Warmtevoorziening", heat_distribution: "Warmtesysteem", existing_measures: "Reeds aanwezig",
        glas_type: "Soort glas",
        // De maatregel waar de klant voor komt (assets/maatregelkeuze.js): voor de
        // partner het eerste waar hij op belt.
        voorkeursmaatregel: "Interesse in maatregel(en)",
      };
      function humanizeConfirmed(cd) {
        if (!cd || typeof cd !== "object") return [];
        const out = [];
        for (const key of Object.keys(FIELD_LABELS)) {
          const v = cd[key];
          if (v === undefined || v === null || v === "") continue;
          // Meer maatregelen tegelijk (24 november 2026) komen als kommalijst.
          if (key === "voorkeursmaatregel" && typeof v === "string" && v.includes(",")) {
            const labels = v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => LABEL_MAP[key]?.[x] || x);
            if (labels.length) out.push([FIELD_LABELS[key], labels.join(", ")]);
            continue;
          }
          if (Array.isArray(v)) {
            const labels = v.map((x) => LABEL_MAP[key]?.[x] || x).filter(Boolean);
            if (labels.length) out.push([FIELD_LABELS[key], labels.join(", ")]);
          } else {
            const label = LABEL_MAP[key]?.[String(v).toLowerCase()] || String(v);
            out.push([FIELD_LABELS[key], label]);
          }
        }
        return out;
      }
      // ----- mid_report path -----
      // Client sends: { productType:"mid_report", address, confirmedData,
      //                 reportHtml (capped at ~1MB) }
      // ----- advies_aanvraag path -----
      // Vrijblijvend advies van de partner vanuit het snelle rapport. Zelfde
      // context als mid_report; het rapport gaat als pdf mee (of als html
      // als de pdf niet lukt) naar config.adviceRequest.recipient.
      if (ctxIn.productType === "advies_aanvraag") {
        const addr = formatAddress(ctxIn.address);
        if (addr) leadAdres = addr;
        // `soort` zegt WAT er gevraagd is. De tool van OpenVerduurzamen stuurt
        // "volledig_rapport" mee; zonder die waarde blijft het de
        // adviesaanvraag die het altijd was.
        // GEEN TOESTEMMING, GEEN PARTNERMAIL.
        //
        // Tot 18 oktober 2026 hing alleen de melding bij de centrale database
        // aan het vinkje; de mail naar `adviceRequest.recipient` ging altijd.
        // Dat kon omdat het vinkje verplicht was -- er was dus altijd
        // toestemming. Nu het optioneel is (zie assets/contact_modal.js) zou
        // dat betekenen dat naam, e-mailadres, telefoonnummer, adres en het
        // rapport alsnog naar de opvolgpartner gaan van iemand die daar nee
        // tegen zei. Precies wat de privacyverklaring uitsluit.
        //
        // Zonder toestemming valt de mail terug op LEAD_EMAIL: de tenant zelf
        // hoort gewoon dat er een rapport is aangevraagd. Dat is de
        // verwerkingsverantwoordelijke, geen derde.
        //
        // Het rapport voor de bezoeker hangt hier niet aan; dat loopt via
        // /api/internal/full/render.
        // Zonder toestemming geeft dit null en blijft `mailOverrides` leeg:
        // de mail valt dan terug op LEAD_EMAIL, de tenant zelf. Dat is de
        // verwerkingsverantwoordelijke en geen derde, en die moet zijn eigen
        // aanvraag gewoon kunnen zien.
        //
        // De INHOUD -- adres, gecontroleerde gegevens, het snelle rapport als
        // bijlage -- staat daarom buiten de if: een kale mail zonder adres is
        // voor de tenant onbruikbaar.
        mailOverrides = adviesAanvraagMail({
          config: leadConfig, firstName, lastName, adres: addr,
          soort: String(ctxIn.soort || "").trim() || "advies",
          akkoord,
        });
        {
          const rows = [];
          if (addr) rows.push(["Adres", addr]);
          rows.push(...humanizeConfirmed(ctxIn.confirmedData));
          reportContext = { title: "Gegevens uit het snelle rapport", rows };

          const rawHtml = typeof ctxIn.reportHtml === "string" ? ctxIn.reportHtml : "";
          if (rawHtml && rawHtml.length < 1_500_000) {
            const fnameSafe = (addr || "rapport").replace(/[^a-z0-9]+/gi, "_").slice(0, 60) || "rapport";
            const los = losRapportHtml({ adres: addr, rapportHtml: rawHtml, tenantNaam: config?.brand?.name });
            try {
              const pdf = await htmlToPdfBuffer(los);
              attachments.push({ filename: `snel_rapport_${fnameSafe}.pdf`, content: pdf });
            } catch (e) {
              // eslint-disable-next-line no-console
              console.warn("[lead] pdf van snel rapport mislukt, html als bijlage:", e?.message || e);
              attachments.push({ filename: `snel_rapport_${fnameSafe}.html`, content: Buffer.from(los, "utf8") });
            }
          }
        }
      }

      if (ctxIn.productType === "mid_report") {
        const rows = [];
        const addr = formatAddress(ctxIn.address);
        if (addr) leadAdres = addr;
        if (addr) rows.push(["Adres", addr]);
        rows.push(...humanizeConfirmed(ctxIn.confirmedData));

        // Cap and attach the report so WWW sees what the user saw.
        // WWW asked for the attachment as PDF, so we render the
        // standalone HTML through PDFBolt (same engine as the paid
        // full report). If PDF generation fails we fall back to the
        // HTML attachment — a lead mail with an .html attachment
        // still beats no attachment at all.
        const rawHtml = typeof ctxIn.reportHtml === "string" ? ctxIn.reportHtml : "";
        if (rawHtml && rawHtml.length < 1_500_000) {
          const fnameSafe = (addr || "rapport").replace(/[^a-z0-9]+/gi, "_").slice(0, 60) || "rapport";
          // Print-CSS: het rapport-HTML uit de engine is self-contained
          // (inline styles + eigen <style>) en toont op de site de desktop-
          // tabel. De PDF-wrapper herstylt dus NIET, maar schaalt het
          // 920px-webontwerp alleen uniform (zoom 0.78) naar A4-content-
          // breedte — look, fonts en verhoudingen blijven 1-op-1 staan.
          // Belangrijk: de print-viewport volgt de papierbreedte (~726px),
          // waaronder de eigen <768px media query van het rapport naar de
          // hoge mobiele stapel schakelt. De .rapport .mid-report ...-
          // regels hieronder forceren de desktop-variant met hogere
          // specificiteit (0.3.0), ongeacht viewport van de renderer.
          // Full-bleed: op de site is het rapport een kaart-op-grijze-
          // pagina; in de PDF IS de pagina het rapport — de eigen
          // achtergrondkleur (uit het rapport-HTML gelezen, tenant-
          // onafhankelijk) loopt door tot de paginarand, het kaart-
          // omhulsel (radius/rand/schaduw) vervalt en de padding wordt
          // de paginamarge. Binnenkaarten behouden alles.
          // Kalibratie: volledig rapport op één A4 (echt 6223AX-24
          // rapport via lokale Chromium-print, sep 2026).
          const standalone = leadPdfHtml({ adres: addr, rawHtml });
          // "ALLE SCENARIO'S" BIJ RAPPORT MAILEN: DRIE NAAST ELKAAR (Dennis, 30 december 2026).
          // Koos de bezoeker in het venster Rapport mailen alle scenario's, dan krijgt hij de pdf
          // zoals Softbee hem mailt: een kopie van de scenariopagina, de kaarten in drie kolommen
          // op een liggende A4 (labelaarPdfHtml, zonder het vervolgblok van de labelaar). Het
          // omhulsel hierboven valt op papierbreedte terug op de gestapelde kaarten. Kiest hij één
          // scenario, dan blijft het de pdf die het was. De leadmail krijgt hetzelfde bestand.
          const alleScenariosNaastElkaar = sourcePage === "snel_rapport_download" && wensen?.scenario === ALLE_SCENARIOS;
          // EÉN GEKOZEN SCENARIO: ALLEEN DIE KAART (30-12, keuze terug te draaien). Vindt
          // alleenScenario de kaart niet, dan blijft het de pdf met alle scenario's.
          const gekozenNr = sourcePage === "snel_rapport_download" && !alleScenariosNaastElkaar && Number.isInteger(wensen?.scenarioNummer) ? wensen.scenarioNummer : null;
          const eenKaart = gekozenNr === null ? null : alleenScenario(rawHtml, gekozenNr);
          const pdfHtml = alleScenariosNaastElkaar
            ? labelaarPdfHtml({ adres: addr, rapportHtml: rawHtml })
            : eenKaart
            ? labelaarPdfHtml({ adres: addr, rapportHtml: eenKaart, kolommen: 1 })
            : standalone;
          try {
            // Bij een betaald advies de pdf die de klant al kreeg (mailAdviesNaarKlant).
            const klaar = betaaldAdvies && adviesPdf.has(betaaldAdvies.id)
              ? await adviesPdf.get(betaaldAdvies.id).catch(() => null)
              : null;
            const pdfBuffer = klaar || (betaaldAdvies ? await pdfMetHerhaling(pdfHtml) : await htmlToPdfBuffer(pdfHtml));
            attachments.push({ filename: `mid_rapport_${fnameSafe}.pdf`, content: pdfBuffer });
          } catch (e) {
            // eslint-disable-next-line no-console
            console.warn("[lead] kon mid-rapport PDF niet genereren, val terug op HTML-bijlage:", e?.message || e);
            attachments.push({ filename: `mid_rapport_${fnameSafe}.html`, content: Buffer.from(pdfHtml, "utf8") });
          }
        }

        reportContext = { title: "Mid-rapport gegevens", rows };
      }

      // ----- full_start path -----
      // Client sends whatever the visitor has typed so far. No order
      // exists yet (they haven't paid), so no PDF / link.
      if (ctxIn.productType === "full_start") {
        const rows = [];
        const addr = formatAddress(ctxIn.address);
        if (addr) leadAdres = addr;
        if (addr) rows.push(["Adres", addr]);
        if (ctxIn.customerEmail) rows.push(["Opgegeven e-mail", String(ctxIn.customerEmail).slice(0, 200)]);
        rows.push(...humanizeConfirmed(ctxIn.confirmedData));
        if (rows.length) reportContext = { title: "Bezoeker was bezig met bestelling", rows };
      }

      // ----- full_done path -----
      // Client sends just the order_id. We look up the saved order to
      // build address, summary, the 365-day download URL, and attach
      // the PDF (same one the customer received).
      if (ctxIn.productType === "full_done" && ctxIn.orderId) {
        try {
          const order = getOrderById(String(ctxIn.orderId));
          if (order) {
            const rows = [];
            rows.push(["Ordernummer", order.id]);
            const addr = formatAddress(order.address);
            if (addr) leadAdres = addr;
            if (addr) rows.push(["Adres", addr]);
            rows.push(...humanizeConfirmed(order.confirmed_data));
            rows.push(["Status", String(order.status || "")]);
            if (order.email) rows.push(["E-mail van bestelling", order.email]);

            const baseUrl = String(process.env.APP_BASE_URL || "").trim().replace(/\/$/, "");
            const downloadUrl = baseUrl && order.download_token
              ? `${baseUrl}/r/${order.id}?t=${order.download_token}`
              : "";

            // Attach the PDF if it's still on disk (within the 365-day
            // retention window). If it has been cleaned up, the email
            // gracefully degrades to "link only".
            if (order.download_path && !order.pdf_deleted_at && fs.existsSync(order.download_path)) {
              try {
                const pdfBuffer = fs.readFileSync(order.download_path);
                const filename = order.pdf_filename || `rapport_${order.id}.pdf`;
                attachments.push({ filename, content: pdfBuffer });
              } catch (e) {
                // eslint-disable-next-line no-console
                console.warn("[lead] kon PDF niet lezen voor order", order.id, e?.message || e);
              }
            }

            reportContext = { title: "Bestelling: Volledig Rapport", rows, downloadUrl };
          }
        } catch (e) {
          // eslint-disable-next-line no-console
          console.warn("[lead] kon order niet ophalen:", e?.message || e);
        }
      }

      // DE POORTAANVRAAG WORDT NIET GEMAILD.
      //
      // De poort is registratie, geen contactverzoek: de bezoeker heeft nog niets
      // gevraagd, hij wil de tool gebruiken. Zou deze route hem mailen, dan krijgt de
      // partner een bericht over iemand die nog geen adres heeft ingevuld -- en bij elke
      // bezoeker opnieuw. Hij gaat wel naar de centrale database, want daar is de poort
      // voor: weten wie er langskwam, zodat die later te matchen is.
      //
      // Toestemming staat hier los van. Geeft de bezoeker die later bij een
      // rapportaanvraag, dan is dat een eigen verzoek aan deze route en gaat er dan wel
      // een mail uit, met het rapport erbij.
      const isPoort = ctxIn.productType === "rapport_toegang";

      // GEEN TOESTEMMING, GEEN MAIL NAAR DE PARTNER.
      //
      // Bij de download van het snelle rapport en bij de aanvraag van het volledige stelt
      // het venster een expliciete vraag: mag de partner uw gegevens krijgen en contact
      // opnemen? Het vinkje is vrij -- wie nee zegt krijgt zijn rapport net zo goed.
      //
      // Tot 29 oktober 2026 ging de mail naar LEAD_EMAIL ongeacht dat vinkje. Alleen de
      // melding aan de centrale database hing eraan. Bij deze tenant ÍS LEAD_EMAIL de
      // partner, dus wie nee aanvinkte zag zijn gegevens alsnog die kant op gaan -- terwijl
      // het venster er met zoveel woorden bij zei dat dat niet zou gebeuren.
      //
      // Het gewone contactformulier valt hier buiten: dat IS een verzoek om contact, en
      // daar is de mail het hele punt.
      const TOESTEMMINGSBRONNEN = new Set([
        "snel_rapport_download",
        "mid_report_full_cta",
        "volledig_rapport",
        "advies_partner",
        // "Kies dit scenario" en "Offertes aanvragen" (feedback Dennis, 20 december 2026).
        "scenario_keuze",
        "offerte_aanvraag",
      ]);
      const vraagtToestemming = TOESTEMMINGSBRONNEN.has(sourcePage) || ctxIn.productType === "advies_aanvraag";
      // MET DE RAPPORTVRAGEN AAN GAAT ER ALTIJD EEN MAIL (besluit Dennis, 20 november 2026).
      //
      // De tenant wil van elke download en aanvraag een signaal met postcode en
      // e-mailadres, om het in zijn CRM te verwerken; zo kunnen wij matchen. Het venster
      // zegt in die stand dan ook dat de gegevens naar het merk gaan, en dat er alleen
      // contact komt bij ja op gesprek of offertes. Zegt de bezoeker twee keer nee, dan
      // staat dat bovenaan de mail (zie `heading` hieronder).
      const altijdSignaal = Boolean(wensen) && vraagtToestemming;
      const magMailen = !isPoort && (!vraagtToestemming || akkoord || altijdSignaal);
      const geenContactGewenst = altijdSignaal && !akkoord;
      if (!magMailen && !isPoort) {
        console.log(`[lead] niet gemaild: toestemming geweigerd (bron=${sourcePage || "-"})`);
      }
      // Eén vorm voor onderwerp en kop, als de tenant dat aanzet (lib/lead_titel.js).
      const uniformeTitel = uniformeLeadTitel({
        config,
        wensen,
        geenContactGewenst,
        adviesSoort: mailOverrides ? String(ctxIn.soort || "").trim() || "advies" : "",
        naam: [firstName, lastName].filter(Boolean).join(" "),
        email,
      });
      if (betaaldRapport && reportContext) {
        reportContext.rows.push(["Betaald volledig rapport", `€ ${Number(betaaldRapport.amount_eur || 0).toFixed(2).replace(".", ",")} via Mollie (${betaaldRapport.payment?.id || "-"})`]);
        reportContext.rows.push(["Contact gewenst", betaaldRapport.source_meta?.toestemming ? "Ja" : "Nee"]);
      }
      if (betaaldAdvies && reportContext) {
        reportContext.rows.push(["Betaald advies", `€ ${Number(betaaldAdvies.bedrag_eur || 0).toFixed(2).replace(".", ",")} via Mollie (${betaaldAdvies.mollie?.id || "-"})`]);
        reportContext.rows.push(["Contact gewenst", betaaldAdvies.contact_gewenst ? "Ja" : "Nee"]);
      }
      // DE KLANTLINK (lib/klantlinks.js, Dennis 24-12-2026). Komt de aanvraag van een klant
      // via zijn persoonlijke link, of van een ingelogde adviseur namens zijn klant, dan is het
      // een proces met drie ontvangers: de klant (bevestiging, adviseur en opvolgpartij in BCC),
      // de opvolgpartij (deze leadmail, voor het CRM) en de adviseur (kopie met het blok voor
      // het financieringsadvies). Een dossiernummer verbindt de drie.
      const KLANTLINK_BRONNEN = new Set(["offerte_aanvraag", "scenario_keuze", "snel_rapport_download", "volledig_rapport", "mid_report_full_cta"]);
      const klantSessie = klantModus(req);
      const namensSessie = !klantSessie && klantlinkAan(config) ? readInternalSession(req) : null;
      const klAdviseur = !isPoort && KLANTLINK_BRONNEN.has(sourcePage)
        ? (klantSessie?.adviseur || namensSessie?.account || null)
        : null;
      const dossier = klAdviseur ? dossierNummer() : "";
      if (klAdviseur && reportContext && Array.isArray(reportContext.rows)) {
        reportContext.rows.push(["Hypotheekadviseur", [adviseurWeergave(klAdviseur), klAdviseur.email].filter(Boolean).join(", ")]);
        reportContext.rows.push(["Dossiernummer", dossier]);
        reportContext.rows.push(["Via", klantSessie ? "Persoonlijke link van de adviseur (klant vulde zelf in)" : "Adviseur namens de klant"]);
      }

      if (magMailen) await sendLeadEmail({
        firstName,
        lastName,
        email,
        phone,
        adres: leadAdres,
        message,
        sourcePage,
        kanaal,
        // Met de afwijkingen van de variant op dit adres (lib/varianten.js), zodat een variant een
        // eigen herkomst en afzendernaam in de leadmail kan geven. Zo zie je aan de lead op welke site
        // de bezoeker zat, nodig om de proef op openverduurzamen.nl apart te meten (Dennis, 31-12-2026).
        // Op het gewone adres is dit de tenantconfig zelf, dus daar verandert niets.
        config: configVoorVerzoek(config, req),
        // De knop op de site waarmee de bezoeker binnenkwam (?bron=, lib/herkomst.js); opgeschoond in de mail.
        bron: body.bron,
        reportContext,
        attachments,
        wensen,
        ...(mailOverrides
          ? { to: mailOverrides.to, subject: mailOverrides.subject, heading: mailOverrides.heading, intro: mailOverrides.intro }
          : leadPartner && akkoord
            ? { to: leadPartner.leadEmail.join(",") }
            : {}),
        ...(geenContactGewenst
          ? {
              subject: `Rapport ${sourcePage === "snel_rapport_download" ? "gedownload" : "aangevraagd"}, geen contact gewenst — ${[firstName, lastName].filter(Boolean).join(" ") || email}`,
              heading: "Rapport zonder contactverzoek",
              intro: "De bezoeker vroeg niet om contact (geen gesprek en geen offertes). Alleen voor uw administratie en CRM; neem geen contact op.",
            }
          : {}),
        ...(uniformeTitel || {}),
      });

      // OP DE ZUIL GAAT HET SNELLE RAPPORT NAAR DE BEZOEKER ZELF (feedback WoonWijzerWinkel,
      // 24 november 2026). Een download zou op de schijf van de zuil belanden. Het adres is
      // het e-mailadres uit DIT formulier -- niet uit de poortcookie, want de zuil is een
      // gedeeld scherm en de cookie kan van de vorige bezoeker zijn. De pdf is dezelfde als
      // de bijlage van de leadmail hierboven, dus er wordt niets opnieuw gemaakt.
      let rapportGemaild = false;
      // Ook op de website als de tenant features.rapportMailen aan heeft (Dennis, 22-12-2026).
      // Met de klantlink stuurt het blok hieronder de bevestiging met het rapport, in BCC naar
      // adviseur en opvolgpartij; dan niet ook nog deze mail.
      if (!klAdviseur && (kanaal === "kiosk" || config?.features?.rapportMailen === true) && sourcePage === "snel_rapport_download") {
        const pdf = attachments.find((a) => /\.pdf$/i.test(a.filename || ""));
        // Bij een betaald advies heeft de klant het rapport al per mail (startAdviesRapport).
        if (pdf && !betaaldAdvies) {
          try {
            await sendSnelRapportEmail({ to: email, pdfBuffer: pdf.content, filename: pdf.filename.replace(/^snel_rapport_/, "snel_verduurzamingsinzicht_"), config, addressLine: leadAdres, kanaal });
            rapportGemaild = true;
          } catch (e) {
            // eslint-disable-next-line no-console
            console.warn("[lead] snel rapport mailen (zuil) mislukt:", e?.message || e);
          }
        }
      }

      if (klAdviseur) {
        const partnerNaam = opvolgNaamVoor(req);
        const bijlagen = attachments
          .filter((a) => /\.pdf$/i.test(a.filename || ""))
          .map((a) => ({
            filename: String(a.filename || "rapport.pdf").replace(/^snel_rapport_/, "snel_verduurzamingsinzicht_"),
            content: Buffer.isBuffer(a.content) ? a.content.toString("base64") : a.content,
          }));
        const klantNaam = [firstName, lastName].filter(Boolean).join(" ") || klantSessie?.link?.klant_naam || "";
        try {
          await verstuurMail(bouwKlantBevestiging({
            config, adviseur: klAdviseur, partner: partnerNaam, klantNaam, klantEmail: email, adres: leadAdres,
            bron: sourcePage, wensen, dossier, bijlagen,
            bcc: [klAdviseur.email, ...opvolgAdressenVoor(req)],
          }), "Klantbevestiging");
          if (sourcePage === "snel_rapport_download" && bijlagen.length) rapportGemaild = true;
        } catch (e) {
          // eslint-disable-next-line no-console
          console.warn("[klantlink] bevestiging aan de klant mislukt:", e?.message || e);
        }
        try {
          await verstuurMail(bouwAdviseurKopie({
            config, adviseur: klAdviseur, partner: partnerNaam, klantNaam, klantEmail: email, klantTelefoon: phone,
            adres: leadAdres, bron: sourcePage, wensen, dossier, bijlagen,
            scenarios: leesScenarioSamenvatting(ctxIn.scenarioSamenvatting),
            namensKlant: !klantSessie,
          }), "Kopie aan de adviseur");
        } catch (e) {
          // eslint-disable-next-line no-console
          console.warn("[klantlink] kopie aan de adviseur mislukt:", e?.message || e);
        }
        if (klantSessie) {
          klantlinks.werkBij(klantSessie.link.id, (l) => {
            l.aanvragen = [...(l.aanvragen || []), { op: new Date().toISOString(), bron: sourcePage, dossier }].slice(-20);
          });
        }
      }

      // En naar de centrale database, maar alleen met toestemming.
      //
      // Het formulier stuurt `akkoord: true` zodra het vinkje erin zit. Zolang dat
      // er niet is blijft de lead gewoon een mail, precies zoals voorheen -- deze
      // code mag nooit de reden zijn dat er geen lead meer binnenkomt. De melding
      // gooit niet en blokkeert het antwoord aan de bezoeker niet.
      const toestemming = leadToestemming();
      meldLead(
        {
          email, firstName, lastName, phone, message, sourcePage,
          soort: isPoort ? "rapport_toegang" : mailOverrides ? "advies_aanvraag" : "contact",
          // Het adres alleen als het er is. Het contactformulier vraagt er niet om; bij een
          // advies- of rapportaanvraag is het bekend, en dan hoort het erbij -- de partner kan
          // een aanvraag zonder adres niet thuisbrengen. Een veld dat ALTIJD leeg is zou
          // misleidender zijn dan geen veld; een veld dat soms gevuld is, is gewoon waar.
          ...(leadAdres ? { adres: leadAdres } : {}),
          mailStatus: isPoort ? "niet_verstuurd" : "verstuurd",
          toestemming: akkoord,
          // Met de vragen aan is de toestemming gegeven op de tekst van die vragen, niet op
          // de vinkjestekst -- die stond dan niet in beeld.
          toestemmingTekst: ctGegeven
            ? [ctTekst, wensen ? toestemmingsTekstUitWensen(wensen, config) : ""].filter(Boolean).join(" ")
            : wensen ? toestemmingsTekstUitWensen(wensen, config) : toestemming.tekst,
          ...(wensen ? { wensen } : {}),
        },
        config,
      )
        .then((uit) => {
          if (uit.gemeld) {
            console.log(`[lead] centraal opgeslagen id=${uit.id ?? "?"}`);
            // "geen_toestemming" stond hier tot 28 oktober 2026 als stille
            // uitzondering. Die reden bestaat niet meer: zo'n lead gaat nu
            // gewoon mee, met toestemming false, en wordt daar bewaard zonder
            // gemaild te worden. Een lead die niet aankomt is vanaf nu dus
            // altijd een storing, en hoort dus altijd in de log.
          } else if (uit.reden !== "centraal_uit") {
            console.warn(`[lead] centraal mislukt (${uit.reden})`);
          }
        })
        .catch(() => {});

      // Een warme lead voor de maandfactuur (lib/maandtelling.js): de mail is weg en de
      // bezoeker wil contact. "Geen contact gewenst" en de poortaanvraag tellen niet.
      if (magMailen && !isPoort && !geenContactGewenst) {
        telGebeurtenis({ gebeurtenis: "warme_lead", tenant: config.id, bron: sourcePage, kanaal });
      }

      // Het bewijs voor de serverkant dat deze browser contactgegevens heeft gegeven. Zie
      // zetPoortCookie(): hierop rust de publieke aanvraag van het volledige rapport.
      //
      // BIJ ELKE LEAD, niet alleen bij de poortaanvraag. Staat de poort op
      // "bij_download", dan komt de bezoeker hier met een gewoon leadformulier -- gegevens
      // en toestemming in één keer -- en hoort hij daarna net zo goed zijn rapport te
      // krijgen. De cookie zegt niets meer dan: deze browser gaf dit e-mailadres.
      zetPoortCookie(res, { email, naam: [firstName, lastName].filter(Boolean).join(" ") });
      if (betaaldAdvies) wijzigAdviesOrder(betaaldAdvies.id, (o) => ({ ...o, lead_at: new Date().toISOString(), lead_gemaild: magMailen }));
      if (betaaldRapport) mergeOrder(betaaldRapport.id, (o) => ({ ...o, lead_at: new Date().toISOString(), lead_gemaild: magMailen }));
      // De download telt mee in de conversie per postcode. De aanvraag van het volledige
      // rapport legt /api/full/aanvraag zelf vast, zodat die niet dubbel telt.
      if (sourcePage === "snel_rapport_download") {
        postcodeVastleggen(ctxIn.address?.postalcode, "rapport_gedownload");
        telGebeurtenis({ gebeurtenis: "snel_download", tenant: config.id, kanaal });
      }
      return res.json({ ok: true, ...((kanaal === "kiosk" || config?.features?.rapportMailen === true) && sourcePage === "snel_rapport_download" ? { rapport_gemaild: rapportGemaild } : {}) });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[lead] verzenden mislukt:", e?.message || e);
      return res.status(500).json({ ok: false, error: "Versturen mislukt. Probeer het later opnieuw." });
    }
  });

  // ── Het rapport mailen door een energielabelaar (lib/labelaar_rapport.js, Dennis 29-12-2026) ──
  //
  // Een eigen route en niet een stand van /api/lead: daar is de bezoeker de klant zelf, met
  // toestemmingsvragen, wensen en een leadmail naar LEAD_EMAIL. Hier is de bezoeker de labelaar
  // en zijn er twee vaste ontvangers (klant en labelaar) plus, alleen met het vinkje, de
  // opvolgpartij. Dezelfde rem per afzender als bij /api/lead: de route mailt naar een adres
  // dat de bezoeker zelf intypt.
  app.post("/api/labelaar/rapport", async (req, res) => {
    const instelling = labelaarRapportInstelling(config);
    if (!instelling) return res.status(404).json({ ok: false, error: "Niet beschikbaar." });
    try {
      const body = req.body || {};
      if (typeof body.website === "string" && body.website.trim() !== "") return res.json({ ok: true });
      const { fouten, waarden } = leesLabelaarAanvraag(body);
      if (fouten.length) return res.status(400).json({ ok: false, error: fouten.join(" ") });
      const ctxIn = body.context && typeof body.context === "object" ? body.context : {};
      const rawHtml = typeof ctxIn.reportHtml === "string" ? ctxIn.reportHtml : "";
      if (!rawHtml || rawHtml.length >= 1_500_000) {
        return res.status(400).json({ ok: false, error: "Er staat geen rapport klaar om te versturen." });
      }
      if (!leadCheckRate(getClientIp(req))) {
        return res.status(429).json({ ok: false, error: "Te veel aanvragen. Probeer het later opnieuw." });
      }
      const adres = formatAddress(ctxIn.address) || "";
      // Onderaan het rapport voor de klant de vervolgstap met de WoonWijzerWinkel (29-12-2026).
      const los = labelaarPdfHtml({ adres, rapportHtml: rawHtml, vervolg: instelling.vervolg, gedeeld: waarden.delen && instelling.delenMet.email.length > 0 });
      let pdf;
      try {
        pdf = await htmlToPdfBuffer(los);
      } catch (e) {
        // Geen html als terugval zoals bij de leadmail: de klant moet een bestand krijgen dat hij
        // kan openen en bewaren. Liever een foutmelding, dan probeert de labelaar het opnieuw.
        console.warn("[labelaar] pdf mislukt:", e?.message || e);
        return res.status(502).json({ ok: false, error: "Het rapport kon niet als pdf worden gemaakt. Probeer het opnieuw." });
      }
      const filename = `verduurzamingsadvies_${(adres || "woning").replace(/[^a-z0-9]+/gi, "_").slice(0, 60)}.pdf`;
      await verstuurLabelaarMail(bouwLabelaarKlantMail({ config, ...waarden, adres, pdfBuffer: pdf, filename, vervolg: instelling.vervolg, afzender: instelling.afzender }));
      let gedeeld = false;
      if (waarden.delen && instelling.delenMet.email.length) {
        try {
          await verstuurLabelaarMail(bouwLabelaarDeelMail({ config, instelling, ...waarden, adres, pdfBuffer: pdf, filename }));
          gedeeld = true;
        } catch (e) {
          // De klant heeft zijn rapport; het delen mislukte. In de log, niet als fout aan de labelaar.
          console.warn("[labelaar] delen met de opvolgpartij mislukt:", e?.message || e);
        }
      } else if (waarden.delen) {
        console.warn("[labelaar] vinkje gezet, maar er is geen adres voor de opvolgpartij ingesteld");
      }
      postcodeVastleggen(ctxIn.address?.postalcode, "rapport_gedownload");
      telGebeurtenis({ gebeurtenis: "snel_download", tenant: config.id, kanaal: "website" });
      if (gedeeld) telGebeurtenis({ gebeurtenis: "warme_lead", tenant: config.id, bron: "labelaar_rapport", kanaal: "website" });
      console.log(`[labelaar] rapport verstuurd (gedeeld=${gedeeld})`);
      return res.json({ ok: true, gedeeld });
    } catch (e) {
      console.error("[labelaar] versturen mislukt:", e?.message || e);
      return res.status(500).json({ ok: false, error: "Versturen mislukt. Probeer het later opnieuw." });
    }
  });

  // Tiny escape helper used by the inline standalone HTML wrapper above.
  // Kept inside createTenantApp so it shares the closure.
  function escapeHtmlSimple(s) {
    return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // Boot-time: run a recovery sweep + schedule periodic sweeps for any
  // orders that got stuck mid-flight (Render restart, network blip, etc.).
  // unref() op beide, om dezelfde reden als bij scheduleCleanup(): de sweeps
  // blijven in productie lopen zolang de server luistert, maar houden een
  // proces zonder server niet kunstmatig in leven.
  setTimeout(() => recoverPendingOrders().catch(() => {}), 1000).unref();
  const intervalMs = Number(process.env.RETRY_INTERVAL_MS || 60000);
  setInterval(() => { recoverPendingOrders().catch(() => {}); }, intervalMs).unref();

  // PDF retention cleanup runs daily (and once on boot). Set
  // PDF_RETENTION_DAYS=0 to disable. Default 365.
  scheduleCleanup();

  console.log(`[tenant-runtime] Tenant '${config.id}' (${config.brand?.name || ""}) ready.`);
  // Luid, niet stil: een tenant die per ongeluk in testmodus staat levert
  // rapporten uit zonder dat er betaald is.
  if (mollieTestmodus()) {
    console.log(`[tenant-runtime] LET OP: betalingen staan in TESTMODUS (MOLLIE_TESTMODE=1) voor '${config.id}'. Er komt geen geld binnen.`);
  }
  return app;
}

// Re-export so tenant repos can compose if they ever need to (rare).
// normalizeConfirmedDataInput is een witte lijst: wat er niet in staat, valt
// weg op weg naar het volledige rapport. Geexporteerd zodat een test die lijst
// kan vastleggen -- zie test/confirmed_data_doorgifte.test.js en de
// vergelijkbare les in test/brand_payload.test.js.
export { fillTemplate, templateVars, normalizeConfirmedDataInput };
