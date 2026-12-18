// lib/lead_titel.js
//
// ÉÉN VORM VOOR DE TITELS VAN DE LEADMAILS (vraag Wouter van WoonWijzerWinkel, 18-12-2026)
//
// De leadmails hadden per soort aanvraag een eigen onderwerp en kop: "Nieuwe
// contactaanvraag — naam", "Rapport aangevraagd, geen contact gewenst — naam",
// "Volledig rapport aangevraagd — adres". In het CRM en in de inbox van de partner zijn
// die lastig te sorteren. Met `leadMail.uniformeTitels: true` in de tenantconfig krijgen
// ze allemaal dezelfde vorm:
//
//   onderwerp: "<titel> — <soort> — <naam>"
//   kop:       "<titel>: <soort>"
//
// <titel> is `leadMail.titel` uit de tenantconfig, of anders "Lead <merk>".
//
// Opt-in per tenant: een tenant zonder die regel houdt zijn titels zoals ze waren.
// De inhoud van de mail (gegevens, wensen, het tekstblok voor de CRM-import) verandert
// niet; alleen onderwerp en kop.

/** De soort aanvraag, in een paar woorden die de partner direct begrijpt. */
export function leadSoort({ wensen, geenContactGewenst, adviesSoort }) {
  if (geenContactGewenst) return "Geen contact gewenst";
  const gesprek = wensen?.expertGesprek === true;
  const offertes = wensen?.offertes === true;
  if (gesprek && offertes) return "Gesprek en offertes";
  if (gesprek) return "Gesprek gewenst";
  if (offertes) return "Offertes gewenst";
  if (adviesSoort === "volledig_rapport") return "Volledig rapport";
  if (adviesSoort) return "Adviesaanvraag";
  return "Contactaanvraag";
}

/**
 * Onderwerp en kop in de vaste vorm, of null als de tenant dat niet aanzet.
 * `naam` valt terug op het e-mailadres, zodat het onderwerp nooit leeg eindigt.
 */
export function uniformeLeadTitel({ config, wensen, geenContactGewenst, adviesSoort, naam, email }) {
  if (config?.leadMail?.uniformeTitels !== true) return null;
  const merk = String(config?.brand?.name || config?.id || "").trim();
  const soort = leadSoort({ wensen, geenContactGewenst, adviesSoort });
  const wie = String(naam || "").trim() || String(email || "").trim() || "naam onbekend";
  // Het begin van de titel kan de tenant zelf kiezen (leadMail.titel). WoonWijzerWinkel
  // wil "Rapport aangevraagd" houden (Wouter, 18-12-2026); zonder keuze "Lead <merk>".
  const eigen = String(config?.leadMail?.titel || "").trim();
  const lead = eigen || (merk ? `Lead ${merk}` : "Lead");
  return { subject: `${lead} — ${soort} — ${wie}`, heading: `${lead}: ${soort}` };
}
