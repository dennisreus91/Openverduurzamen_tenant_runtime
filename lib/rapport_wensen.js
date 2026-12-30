// lib/rapport_wensen.js
//
// De vragen die de bezoeker beantwoordt bij de download van het snelle rapport of de
// aanvraag van het volledige rapport, en wat de runtime met de antwoorden doet.
//
// WAAROM DIT BESTAAT (feedback WoonWijzerWinkel, 20 november 2026)
// De WoonWijzerWinkel wil bij die twee momenten niet alleen contactgegevens, maar ook
// weten wat de bewoner wil:
//   1. het rapport vrijblijvend doornemen met een expert, voor gericht advies;
//   2. direct offertes voor de geadviseerde maatregelen;
//   3. welk scenario de voorkeur heeft ("geen voorkeur" mag);
//   4. aanvullende vragen in een opmerkingenveld (het bestaande veld `message`).
//
// Opt-in per tenant met `features.rapportVragen: true`. Een tenant zonder die regel merkt
// van deze code niets: het venster houdt dan het losse toestemmingsvinkje.
//
// DE TOESTEMMING KOMT UIT DE ANTWOORDEN
// Met deze vragen aan valt het losse vinkje weg. Vraag 1 en 2 zijn zelf de expliciete
// vraag of er contact mag komen: wie op een van beide "ja" zegt, vraagt erom. Wie twee
// keer "nee" zegt, krijgt zijn rapport net zo goed.
//
// De tenant krijgt in deze stand WEL altijd een mail, ook bij twee keer nee (besluit
// Dennis, 20 november 2026): hij wil postcode en e-mailadres in zijn CRM, zodat wij
// kunnen matchen. Die mail draagt dan "geen contact gewenst" in onderwerp en kop, en het
// venster zegt vooraf dat de gegevens naar het merk gaan. De toestemmingsvlag naar de
// centrale database blijft false. De tekst waarmee de toestemming gegeven
// is, is de tekst van de vraag of vragen waarop hij ja zei -- zonder die tekst is een
// vastgelegde toestemming niets waard (zie lib/centraal.js).

export const GEEN_VOORKEUR = "Geen voorkeur";
// Bij "Rapport mailen" in plaats van "Geen voorkeur" (Dennis, 29 december 2026).
export const ALLE_SCENARIOS = "Alle scenario's";

/** Staan de vragen aan voor deze tenant? */
export function rapportVragenAan(config) {
  const v = config?.features?.rapportVragen;
  return v === true || (Array.isArray(v) && v.length > 0) || Boolean(perBron(v));
}

// Als object: per knop welke vragen ({ scenario_keuze: ["offertes", "scenario"] }). Softbee gebruikt
// dat om bij "Kies dit scenario" de vraag naar het volledige rapport weg te laten: dat rapport kost
// daar geld en loopt via de betaalstap. Of null.
function perBron(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const uit = {};
  for (const [bron, vragen] of Object.entries(v)) {
    if (Array.isArray(vragen) && vragen.length) uit[String(bron).trim()] = vragen.map((x) => String(x).trim()).filter(Boolean);
  }
  return Object.keys(uit).length ? uit : null;
}

/**
 * Bij welke knoppen de vragen staan: null = bij alle (features.rapportVragen: true), anders de
 * lijst (23 december 2026). DER en Softbee: ["scenario_keuze", "offerte_aanvraag"], zodat hun
 * bestelling of aanvraag van het volledige rapport ongewijzigd blijft.
 */
export function rapportVragenBronnen(config) {
  const v = config?.features?.rapportVragen;
  if (Array.isArray(v)) return v.map((b) => String(b).trim()).filter(Boolean);
  const pb = perBron(v);
  return pb ? Object.keys(pb) : null;
}

/** Per knop de vragen, als de tenant ze zelf kiest (features.rapportVragen als object). Of null. */
export function rapportVragenPerBron(config) {
  return perBron(config?.features?.rapportVragen);
}

/**
 * Wie het advies opvolgt bij "Kies dit scenario" en "Offertes aanvragen", als dat niet het merk
 * op de pagina is (tenantconfig `opvolging: { partner, uitleg }`, 23 december 2026). Of null.
 */
export function opvolging(config) {
  const partner = String(config?.opvolging?.partner || "").trim();
  if (!partner) return null;
  // "{partner}" in de uitleg wordt de naam, zodat een andere opvolgpartij per inlog
  // (OPVOLGPARTNERS) dezelfde zin houdt.
  const uitleg = String(config?.opvolging?.uitleg || "").trim().split("{partner}").join(partner);
  // offerteUitleg: false = het offerte- en scenarioformulier noemen de opvolgpartij niet nog
  // eens (geen partnerzin, geen uitleg); het akkoordvinkje zegt het al (Dennis, 24-12-2026, DER).
  const zonderOfferteUitleg = config?.opvolging?.offerteUitleg === false;
  return { partner, ...(uitleg ? { uitleg } : {}), ...(zonderOfferteUitleg ? { offerteUitleg: false } : {}) };
}

// TOESTEMMING VOOR CONTACT BIJ DE FORMULIEREN MET VRAGEN (Dennis, 23 december 2026).
//
// Met de rapportvragen aan staat er geen los vinkje meer. Wie offertes aanvraagt, het rapport
// laat mailen of het volledige rapport aanvraagt, geeft met het versturen toestemming voor
// contact; het formulier zegt dat met zoveel woorden boven de verstuurknop ("verklaring").
//
// Een tenant waar een tussenpersoon het formulier namens de klant invult (DER) zet
// `contactToestemming: { stand: "vinkje" }`: dan staat er een verplicht vinkje waarmee de
// tussenpersoon verklaart dat de klant akkoord is. Dat vinkje geldt dan bij elk formulier
// behalve de gegevenspoort. "{partner}" in de tekst wordt de opvolgpartij. De teksten noemen ook
// "een van haar partners": bij offertes belt soms direct een isolatiepartner (Dennis, 23-12-2026).
export const VERKLARING_STANDAARD =
  "Met het versturen van dit formulier geeft u {partner} of een van haar partners toestemming om contact met u op te nemen over uw advies.";
export const VINKJE_STANDAARD =
  "Ik verklaar dat de klant ermee akkoord is dat {partner} of een van haar partners contact met de klant opneemt over het advies.";

export const OPTIONEEL_STANDAARD =
  "Ja, {partner} of een van haar partners mag contact met mij opnemen over mijn advies.";

// Drie standen:
// - "verklaring" (standaard, WoonWijzerWinkel): de zin boven de knop; versturen is toestemming.
// - "vinkje" (DER): een verplicht vinkje voor de tussenpersoon, bij elk formulier behalve de poort.
// - "optioneel" (Softbee, Dennis 23-12-2026): een vrij vinkje bij de formulieren met vragen;
//   alleen bij "Offertes aanvragen" geldt het versturen als akkoord, want zonder contact kan de
//   partner geen offerte delen.
export function contactToestemming(config) {
  const eigen = config?.contactToestemming || {};
  const stand = ["vinkje", "optioneel"].includes(eigen.stand) ? eigen.stand : "verklaring";
  const partner = opvolging(config)?.partner
    || String(eigen.naam || config?.brand?.name || "wij").trim();
  const vul = (t) => t.split("{partner}").join(partner);
  const eigenTekst = String(eigen.tekst || "").trim();
  return {
    stand,
    partner,
    tekst: vul(eigenTekst || (stand === "vinkje" ? VINKJE_STANDAARD : stand === "optioneel" ? OPTIONEEL_STANDAARD : VERKLARING_STANDAARD)),
    verklaring: vul(String(eigen.verklaring || "").trim() || VERKLARING_STANDAARD),
  };
}

/**
 * Welke vorm de toestemming heeft bij deze knop: "verklaring", "vinkje", "optioneel", of null
 * voor het oude gedrag (het vrije vinkje met de leadtekst). Zelfde regel in contact_modal.js.
 */
export function toestemmingStand(ct, bron, metVragen) {
  if (bron === "rapport_toegang") return null;
  if (ct?.stand === "vinkje") return "vinkje";
  if (!metVragen) return null;
  if (ct?.stand === "optioneel") return bron === "offerte_aanvraag" ? "verklaring" : "optioneel";
  return "verklaring";
}

// HET GESPREK ALS ONDERDEEL VAN DE DIENST (akkoord Dennis 11-12-2026, kaart xkwFXcSt,
// uitwerking https://claude.ai/artifact/YAkTDGbkzUCuYXcfL1M2mh)
//
// Met GESPREK_IN_DIENST=1 in Render is vraag 1 geen ja/nee meer. Het venster zegt dat er
// bij het rapport een gratis gesprek met een expert hoort, met een leeg vakje "Ik wil geen
// gesprek". De grondslag is dan de uitvoering van de dienst, geen toestemming. Daarom is
// er geen vooraf aangevinkt vakje: dat zou als toestemming niet gelden (Planet49).
// Offertes blijven een eigen ja/nee: bellen voor verkoop is telemarketing en vraagt wel
// toestemming.
//
// Waarom in Render en niet in de tenantconfig: Dennis wil het uit kunnen zetten zonder
// release. Het werkt alleen samen met features.rapportVragen.

/** Staat het gesprek als onderdeel van de dienst aan voor deze tenant? */
export function gesprekInDienstAan(config, env = process.env) {
  return rapportVragenAan(config)
    && ["1", "true", "ja", "aan"].includes(String(env.GESPREK_IN_DIENST || "").trim().toLowerCase());
}

/** De teksten van de vragen, met de naam van de tenant erin. Een bron voor venster en server. */
export function rapportVragen(config, env = process.env) {
  const naam = String(config?.brand?.name || "ons").trim();
  const inDienst = gesprekInDienstAan(config, env);
  const bronnen = rapportVragenBronnen(config);
  const vragenPerBron = rapportVragenPerBron(config);
  return {
    ...(bronnen ? { bronnen } : {}),
    ...(vragenPerBron ? { perBron: vragenPerBron } : {}),
    ...(inDienst
      ? {
          gesprekInDienst: true,
          gesprekKop: `Inclusief een gratis gesprek met een expert van ${naam}`,
          gesprekTekst:
            `Bij uw rapport krijgt u een gratis gesprek met een expert van ${naam}. ` +
            "Die neemt het advies met u door, zodat het echt aansluit bij uw woning en uw wensen. " +
            "Verduurzamen vraagt om een goede onderbouwing; daarom hoort dit gesprek bij onze dienst. " +
            "U zit nergens aan vast.",
          geenGesprek: "Ik wil geen gesprek, alleen het rapport.",
        }
      : {}),
    expertGesprek: `Wilt u het rapport vrijblijvend doornemen met een expert van ${naam}, voor gericht advies waarmee u ook echt kunt verduurzamen?`,
    offertes: "Wilt u direct offertes ontvangen voor de geadviseerde maatregelen?",
    // Bij "Kies dit scenario" (feedback Dennis, 20 december 2026).
    rapport: "Wilt u het volledige rapport per e-mail ontvangen?",
    // Bij "Offertes aanvragen": één volledig scenario (Dennis, 21 december 2026).
    // 23-12-2026: meerdere scenario's aan te vinken.
    offerteKeuze: "Voor welke scenario's wilt u een offerte ontvangen?",
    scenario: "Welk scenario heeft uw voorkeur?",
    geenVoorkeur: GEEN_VOORKEUR,
    alleScenarios: ALLE_SCENARIOS,
    opmerkingen: "Aanvullende vragen of opmerkingen",
  };
}

function jaNee(waarde) {
  if (waarde === true || waarde === "ja") return true;
  if (waarde === false || waarde === "nee") return false;
  return null;
}

/**
 * De antwoorden uit een request-body, opgeschoond. Geeft null als er niets bruikbaars in
 * staat. Een onbekende waarde wordt null en niet "nee": niet beantwoord is iets anders dan
 * nee gezegd.
 */
export function leesRapportWensen(ruw) {
  if (!ruw || typeof ruw !== "object") return null;
  const expertGesprek = jaNee(ruw.expertGesprek);
  const offertes = jaNee(ruw.offertes);
  // Bij een offerteaanvraag kunnen het meerdere scenario's zijn, gescheiden door "; ".
  const scenario = String(ruw.scenario ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
  const rapport = jaNee(ruw.rapport);
  const maatregelen = Array.isArray(ruw.maatregelen)
    ? [...new Set(ruw.maatregelen.map((m) => String(m ?? "").replace(/\s+/g, " ").trim().slice(0, 120)).filter(Boolean))].slice(0, 30)
    : [];
  const offerteAanvraag = ruw.offerteAanvraag === true;
  // Het volgnummer van de gekozen scenariokaart (0, 1, 2 ...), voor de pdf bij Rapport mailen.
  const nr = Number(ruw.scenarioNummer);
  const scenarioNummer = ruw.scenarioNummer != null && ruw.scenarioNummer !== "" && Number.isInteger(nr) && nr >= 0 && nr < 10 ? nr : null;
  if (expertGesprek === null && offertes === null && rapport === null && !scenario && !maatregelen.length && !offerteAanvraag) return null;
  return {
    expertGesprek,
    offertes: offerteAanvraag && offertes === null ? true : offertes,
    scenario,
    ...(rapport !== null ? { rapport } : {}),
    ...(maatregelen.length ? { maatregelen } : {}),
    ...(offerteAanvraag ? { offerteAanvraag: true } : {}),
    ...(scenario && scenarioNummer !== null ? { scenarioNummer } : {}),
  };
}

/** Wat er ontbreekt, als leesbare namen. Leeg = compleet. */
export function ontbrekendeWensen(wensen) {
  const mist = [];
  if (wensen?.expertGesprek == null) mist.push("gesprek met een expert");
  if (wensen?.offertes == null) mist.push("offertes");
  if (!wensen?.scenario) mist.push("voorkeursscenario");
  return mist;
}

/** Ja op vraag 1 of 2 is de vraag om contact. */
export function toestemmingUitWensen(wensen) {
  return wensen?.expertGesprek === true || wensen?.offertes === true;
}

/**
 * De tekst waarop de bezoeker ja zei; leeg als hij nergens ja op zei. Bij het gesprek als
 * onderdeel van de dienst is dat de getoonde tekst, met de vermelding dat hij het gesprek
 * niet afsloeg: de grondslag is dan de dienst, en die tekst is het bewijs van wat hij zag.
 */
export function toestemmingsTekstUitWensen(wensen, config) {
  const v = rapportVragen(config);
  const ja = [];
  if (wensen?.expertGesprek === true && wensen?.gesprekInDienst) {
    ja.push(`${v.gesprekTekst || ""} Gesprek niet afgemeld (onderdeel van de dienst).`.trim());
  } else if (wensen?.expertGesprek === true) ja.push(v.expertGesprek + " Ja.");
  if (wensen?.offertes === true) ja.push(v.offertes + " Ja.");
  return ja.join(" ");
}

const leesbaar = (b) => (b === true ? "Ja" : b === false ? "Nee" : "Niet beantwoord");

/** Rijen voor de leadmail, in de volgorde van het venster. */
export function wensenRijen(wensen) {
  if (!wensen) return [];
  const rijen = [];
  // Het gesprek is niet bij elke bron een vraag (feedback Dennis, 20 december 2026): niet
  // gevraagd is dan geen rij, in plaats van "Niet beantwoord".
  if (wensen.gesprekInDienst) {
    rijen.push(["Gratis expertgesprek (onderdeel van de dienst)", wensen.expertGesprek === false ? "Afgemeld" : "Ja"]);
  } else if (wensen.expertGesprek != null) {
    rijen.push(["Rapport doornemen met een expert", leesbaar(wensen.expertGesprek)]);
  }
  if (wensen.rapport != null) rijen.push(["Volledig rapport per e-mail", leesbaar(wensen.rapport)]);
  rijen.push(["Direct offertes", leesbaar(wensen.offertes)]);
  const meer = wensen.offerteAanvraag && /; /.test(wensen.scenario || "");
  rijen.push([wensen.offerteAanvraag ? (meer ? "Offerte voor scenario's" : "Offerte voor scenario") : "Voorkeursscenario", wensen.scenario || "Niet beantwoord"]);
  if (wensen.maatregelen?.length) rijen.push([meer ? "Maatregelen in die scenario's" : "Maatregelen in dat scenario", wensen.maatregelen.join(", ")]);
  return rijen;
}

/** Compact, voor het veld `extra` van de centrale database (max 8 KB in totaal). */
export function wensenVoorCentraal(wensen) {
  if (!wensen) return null;
  return {
    expert_gesprek: wensen.expertGesprek,
    ...(wensen.gesprekInDienst ? { grondslag_gesprek: "dienst" } : {}),
    offertes: wensen.offertes,
    scenario: wensen.scenario || null,
    ...(wensen.rapport != null ? { volledig_rapport: wensen.rapport } : {}),
    ...(wensen.maatregelen?.length ? { offerte_maatregelen: wensen.maatregelen } : {}),
    ...(wensen.offerteAanvraag ? { offerte_aanvraag: true } : {}),
  };
}
