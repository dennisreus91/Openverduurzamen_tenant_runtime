// lib/klantlinks.js
//
// De klantlink: een ingelogde adviseur deelt de tool met zijn klant (Dennis, 23-24 december 2026).
//
// WAT HET IS
// Bij De Energie Raadgever (DER) staat de hele tool achter de adviseurslogin. Een
// hypotheekadviseur wil zijn klant zelf het verduurzamingsadvies voor diens woning laten
// bekijken, zonder dat die klant een inlog krijgt. De adviseur klikt op "Deel met klant",
// kiest WhatsApp of e-mail, en de klant krijgt een persoonlijke link. Wie die link opent
// heeft een exclusieve toegang voor EEN woning, op naam van die adviseur.
//
// DE GRENZEN ZITTEN IN DE SERVER, NIET IN DE PAGINA
// - Een link hoort bij een adviseur. Het e-mailadres komt uit zijn sessie, nooit uit het
//   verzoek; zo kan niemand een link op naam van een ander maken.
// - Een link hoort bij een woning. Vult de adviseur het adres in, dan meteen; anders bij het
//   eerste adres dat de klant opzoekt. Daarna weigert de server elk ander adres. De
//   woninggegevens van dat adres mag de klant wel aanpassen en opnieuw laten doorrekenen.
// - Een link heeft tellers: het aantal doorrekeningen en volledige rapporten is begrensd,
//   en de kosten tellen ook mee voor het tegoed van de adviseur (zie index.js).
// - Een link verloopt (standaard na 30 dagen) en is in te trekken. Een ingetrokken gastlogin
//   sluit al zijn links, omdat het account bij elk verzoek opnieuw wordt opgezocht.
//
// OPSLAG
// Een JSON-bestand op de schijf van de tenant, net als de voorinvullingen
// (lib/prefill_store.js). Het token zelf staat er niet in, alleen een sha256 ervan: wie het
// bestand leest, kan er geen werkende link mee maken.

import fs from "fs";
import path from "path";
import crypto from "crypto";

export const KLANTLINK_GELDIG_DAGEN = 30;
export const KLANTLINK_MAX_DOORREKENINGEN = 15;
export const KLANTLINK_MAX_VOLLEDIG = 1;

const BESTAND = "klantlinks.json";

/** Staat de klantlink aan voor deze tenant? `features.klantlink: true` of `{ aan: true, ... }`. */
export function klantlinkAan(config) {
  const k = config?.features?.klantlink;
  if (k === true) return true;
  return Boolean(k && typeof k === "object" && k.aan !== false);
}

/** De instellingen, met de standaarden ingevuld. */
export function klantlinkInstellingen(config) {
  const k = config?.features?.klantlink && typeof config.features.klantlink === "object" ? config.features.klantlink : {};
  const getal = (v, standaard) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : standaard);
  return {
    geldigDagen: getal(k.geldigDagen, KLANTLINK_GELDIG_DAGEN),
    maxDoorrekeningen: getal(k.maxDoorrekeningen, KLANTLINK_MAX_DOORREKENINGEN),
    maxVolledig: getal(k.maxVolledig, KLANTLINK_MAX_VOLLEDIG),
  };
}

const hash = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

/** Een postcode zonder spatie en in hoofdletters, voor de vergelijking. */
export function normPostcode(p) {
  return String(p || "").replace(/\s+/g, "").toUpperCase();
}

/** De sleutel van een adres: postcode, huisnummer en toevoeging, genormaliseerd. */
export function adresSleutel(adres) {
  if (!adres || typeof adres !== "object") return "";
  const pc = normPostcode(adres.postalcode);
  const nr = String(adres.housenumber ?? "").trim();
  const toev = String(adres.houseaddition ?? "").replace(/[\s-]+/g, "").toUpperCase();
  if (!pc || !nr) return "";
  return `${pc}|${nr}|${toev}`;
}

/**
 * Een Nederlands telefoonnummer zoals wa.me het wil: alleen cijfers, met landcode.
 * 06 12345678 → 31612345678; +31 6 ... → 316...; 0031 ... → 31...; een ander land met + blijft.
 * Geeft "" als het geen bruikbaar nummer is.
 */
export function telefoonVoorWhatsapp(nummer) {
  const ruw = String(nummer || "").trim();
  if (!ruw) return "";
  let cijfers = ruw.replace(/[^\d+]/g, "");
  if (cijfers.startsWith("+")) cijfers = cijfers.slice(1);
  else if (cijfers.startsWith("00")) cijfers = cijfers.slice(2);
  else if (cijfers.startsWith("0")) cijfers = "31" + cijfers.slice(1);
  cijfers = cijfers.replace(/\D/g, "");
  // 31 gevolgd door een 0 (+31 06...) komt voor: de 0 hoort er dan niet.
  if (cijfers.startsWith("310")) cijfers = "31" + cijfers.slice(3);
  return cijfers.length >= 10 && cijfers.length <= 15 ? cijfers : "";
}

/** De naam van de adviseur zoals de klant hem leest: "Jan Jansen (Hypotheekkantoor X)". */
export function adviseurWeergave(adviseur) {
  const naam = String(adviseur?.naam || "").trim();
  const kantoor = String(adviseur?.kantoor || "").trim();
  if (naam && kantoor) return `${naam} (${kantoor})`;
  return naam || kantoor || "";
}

/**
 * "uw hypotheekadviseur Jan Jansen (Kantoor X)"; alleen kantoor: "uw hypotheekadviseur van Kantoor X";
 * niets bekend: "uw hypotheekadviseur".
 */
export function uwAdviseur(adviseur) {
  const naam = String(adviseur?.naam || "").trim();
  const kantoor = String(adviseur?.kantoor || "").trim();
  if (!naam && kantoor) return `uw hypotheekadviseur van ${kantoor}`;
  const w = adviseurWeergave(adviseur);
  return w ? `uw hypotheekadviseur ${w}` : "uw hypotheekadviseur";
}

/** De teksten voor de klant: de balk, het akkoord bij elke aanvraag en de volgende stap. */
export function klantTeksten({ adviseur, partner = "de WoonWijzerWinkel", adres = "" } = {}) {
  const wie = uwAdviseur(adviseur);
  const Wie = wie.charAt(0).toUpperCase() + wie.slice(1);
  const woning = adres ? `uw woning aan ${adres}` : "uw woning";
  return {
    balk:
      `${Wie} heeft u exclusief toegang gegeven tot het verduurzamingsadvies voor ${woning}. ` +
      "Dit is een verzoek van uw adviseur, zodat het advies kan worden meegenomen in uw financiering en u er direct van kunt profiteren.",
    // Drie partijen, elk met zijn doel (Dennis 29-12-2026): de klant zelf, de adviseur voor het
    // financieringsadvies en de opvolgpartij voor offertes en een eventuele opvolging. Het
    // versturen is het akkoord; het verplichte vinkje is er alleen voor de adviseur.
    akkoord:
      `U ontvangt uw rapport zelf per e-mail. Het wordt ook gedeeld met ${wie} voor uw financieringsadvies ` +
      `en met ${partner} voor offertes en een eventuele opvolging. U zit nergens aan vast. Met versturen gaat u hiermee akkoord.`,
    gedeeld:
      `Uw rapport is gedeeld met ${wie} voor uw financieringsadvies en met ${partner} voor offertes en een eventuele opvolging. ` +
      "U zit nergens aan vast.",
    volgendeStap: `De volgende stap: ${wie} neemt contact met u op om de financieringsmogelijkheden met u door te nemen.`,
  };
}

/** Het bericht dat de klant krijgt, via WhatsApp of in de uitnodigingsmail. */
export function uitnodigingTekst({ klantNaam, adviseur, url }) {
  const aanhef = String(klantNaam || "").trim() ? `Beste ${String(klantNaam).trim()},` : "Beste klant,";
  const wie = adviseurWeergave(adviseur);
  return [
    aanhef,
    "",
    "Zoals besproken krijgt u via deze persoonlijke link exclusief toegang tot het verduurzamingsadvies voor uw woning. " +
      "U hoeft niet in te loggen. Zo kunnen we het advies meenemen in uw financiering, zodat u er direct van kunt profiteren.",
    "",
    url,
    "",
    "Met vriendelijke groet,",
    wie || "Uw hypotheekadviseur",
  ].join("\n");
}

/** De wa.me-link met het bericht klaar. Zonder bruikbaar nummer: alleen het bericht. */
export function whatsappUrl(telefoon, tekst) {
  const nr = telefoonVoorWhatsapp(telefoon);
  const t = encodeURIComponent(String(tekst || ""));
  return nr ? `https://wa.me/${nr}?text=${t}` : `https://wa.me/?text=${t}`;
}

function schoon(s, max = 200) {
  return String(s ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

/**
 * De opslag van de klantlinks voor een tenant.
 *
 * @param {string} dataDir  de schijf van de tenant (ORDERS_DATA_DIR)
 * @param {{now?: () => number}} opties  `now` voor de tests
 */
export function maakKlantlinkOpslag(dataDir, { now = () => Date.now() } = {}) {
  const bestand = path.join(dataDir, BESTAND);

  function lees() {
    try {
      const d = JSON.parse(fs.readFileSync(bestand, "utf-8") || "{}");
      return { links: Array.isArray(d.links) ? d.links : [] };
    } catch {
      return { links: [] };
    }
  }
  function schrijf(db) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${bestand}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), "utf-8");
    fs.renameSync(tmp, bestand);
  }
  function geldig(l) {
    return l && !l.ingetrokken_op && Number(new Date(l.verloopt_op)) > now();
  }

  return {
    /**
     * Een nieuwe link. Geeft {link, token}: het token komt alleen hier terug.
     */
    maak({ adviseurEmail, kanaal, klantNaam, klantTelefoon, klantEmail, adres, confirmedData, geldigDagen = KLANTLINK_GELDIG_DAGEN }) {
      const token = crypto.randomBytes(24).toString("base64url");
      const id = "kl_" + crypto.randomBytes(8).toString("hex");
      const nu = now();
      const sleutel = adresSleutel(adres);
      const link = {
        id,
        token_hash: hash(token),
        adviseur_email: schoon(adviseurEmail, 200).toLowerCase(),
        kanaal: kanaal === "whatsapp" ? "whatsapp" : kanaal === "email" ? "email" : "link",
        klant_naam: schoon(klantNaam, 120),
        klant_telefoon: schoon(klantTelefoon, 40),
        klant_email: schoon(klantEmail, 200),
        adres: sleutel ? {
          postalcode: normPostcode(adres.postalcode),
          housenumber: schoon(adres.housenumber, 10),
          houseaddition: schoon(adres.houseaddition, 10),
        } : null,
        adres_sleutel: sleutel || null,
        confirmed_data: sleutel && confirmedData && typeof confirmedData === "object" ? confirmedData : null,
        aangemaakt_op: new Date(nu).toISOString(),
        verloopt_op: new Date(nu + geldigDagen * 86400000).toISOString(),
        geopend_op: null,
        ingetrokken_op: null,
        doorrekeningen: 0,
        volledig: 0,
        aanvragen: [],
      };
      const db = lees();
      db.links.push(link);
      schrijf(db);
      return { link, token };
    },

    /** De geldige link bij dit token, of null (onbekend, verlopen of ingetrokken). */
    vindOpToken(token) {
      if (!token || typeof token !== "string" || token.length < 20) return null;
      const h = hash(token);
      const l = lees().links.find((x) => x.token_hash === h);
      return geldig(l) ? l : null;
    },

    /** De geldige link bij dit id, of null. */
    vind(id) {
      const l = lees().links.find((x) => x.id === id);
      return geldig(l) ? l : null;
    },

    /** Pas een link aan; geeft de nieuwe stand of null. */
    werkBij(id, wijzig) {
      const db = lees();
      const l = db.links.find((x) => x.id === id);
      if (!l) return null;
      wijzig(l);
      schrijf(db);
      return l;
    },

    /** De links van een adviseur, nieuwste eerst, zonder tokenhash. */
    vanAdviseur(email) {
      const wie = String(email || "").trim().toLowerCase();
      return lees().links
        .filter((l) => l.adviseur_email === wie)
        .sort((a, b) => String(b.aangemaakt_op).localeCompare(String(a.aangemaakt_op)))
        .map(({ token_hash, ...rest }) => ({ ...rest, geldig: geldig({ ...rest, token_hash }) }));
    },
  };
}

/**
 * Mag deze link dit adres gebruiken? Bindt het adres als de link er nog geen heeft.
 *
 * @returns {{ok: true, gebonden?: boolean}|{ok: false, error: string, code: string}}
 */
export function controleerAdres(opslag, link, adres) {
  const sleutel = adresSleutel(adres);
  if (!sleutel) return { ok: false, code: "adres_ontbreekt", error: "Postcode en huisnummer zijn verplicht." };
  if (link.adres_sleutel && link.adres_sleutel !== sleutel) {
    return {
      ok: false,
      code: "klantlink_ander_adres",
      error: "Deze persoonlijke link hoort bij een andere woning. U kunt de gegevens van die woning wel aanpassen, maar geen ander adres invullen.",
    };
  }
  if (!link.adres_sleutel) {
    opslag.werkBij(link.id, (l) => {
      l.adres_sleutel = sleutel;
      l.adres = {
        postalcode: normPostcode(adres.postalcode),
        housenumber: schoon(adres.housenumber, 10),
        houseaddition: schoon(adres.houseaddition, 10),
      };
    });
    link.adres_sleutel = sleutel;
    return { ok: true, gebonden: true };
  }
  return { ok: true };
}

/**
 * Het blok "Voor het financieringsadvies" uit de scenario's die de pagina meestuurt.
 *
 * De pagina leest de scenariokaarten van het snelle rapport (naam, labels, investering en de
 * regels zoals "Besparing per maand" en "Waardestijging") en stuurt ze als tekst mee. Hier
 * worden ze opgeschoond en begrensd; er wordt niets mee gerekend.
 *
 * @returns {Array<{naam: string, labels: string, investering: string, regels: Array<[string, string]>}>}
 */
export function leesScenarioSamenvatting(ruw) {
  if (!Array.isArray(ruw)) return [];
  return ruw.slice(0, 5).map((s) => ({
    naam: schoon(s?.naam, 120),
    labels: schoon(s?.labels, 40),
    investering: schoon(s?.investering, 60),
    gekozen: s?.gekozen === true,
    regels: (Array.isArray(s?.regels) ? s.regels : [])
      .slice(0, 12)
      .map((r) => [schoon(Array.isArray(r) ? r[0] : "", 60), schoon(Array.isArray(r) ? r[1] : "", 80)])
      .filter(([k, v]) => k && v),
  })).filter((s) => s.naam || s.investering);
}

export default {
  klantlinkAan,
  klantlinkInstellingen,
  maakKlantlinkOpslag,
  controleerAdres,
  adresSleutel,
  telefoonVoorWhatsapp,
  whatsappUrl,
  uitnodigingTekst,
  klantTeksten,
  adviseurWeergave,
  uwAdviseur,
  leesScenarioSamenvatting,
};
