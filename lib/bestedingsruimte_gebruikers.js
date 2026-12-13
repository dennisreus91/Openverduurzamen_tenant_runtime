// lib/bestedingsruimte_gebruikers.js
//
// Welke ingelogde gebruikers de ruimte in de hypotheek zien.
//
// WAAROM (6-12-2026, kaart fS4BHC30, akkoord Dennis)
// De report-api kan per scenario tonen of de investering past binnen de
// bestedingsruimte voor verduurzaming in de hypotheek (profielveld
// `report.bestedingsruimte`). Dat is alleen relevant voor een
// hypotheekadviseur. Bij De Energie Raadgever zijn de ingelogde gebruikers de
// partners, en Dennis bepaalt per gebruiker wie het ziet. Een apart
// partnerniveau is daarom niet nodig.
//
// HOE
//   BESTEDINGSRUIMTE_GEBRUIKERS="adviseur@kantoor.nl; gebruiker1"
// Inlognamen of e-mailadressen, zoals in WWW_INTERNAL_EMAIL en GASTLOGINS,
// gescheiden door een puntkomma, komma of nieuwe regel. Hoofdletters en
// spaties tellen niet. Leeg of niet gezet: niemand.
//
// Waarom in Render en niet in de tenantconfig: de inlognamen zijn
// persoonsgegevens van adviseurs en horen niet in een repo. En net als bij de
// gastlogins is aan- of uitzetten dan een regel aanpassen en herstarten,
// zonder release.

// VOOR IEDEREEN (11-12-2026, Dennis, kaart ALhjFGB3)
//   BESTEDINGSRUIMTE_ALLE=1
// Zet het aan voor elke bezoeker van de tenant, ook zonder inlog. Bedoeld voor
// de WoonWijzerWinkel, waar niemand inlogt. Standaard uit; alleen "1", "true",
// "ja" of "aan" zetten hem aan, zodat een tikfout hem nooit per ongeluk aanzet.

// UITZONDERINGEN (13-12-2026, Dennis): bij De Energie Raadgever staat het
// standaard aan voor iedere gebruiker (BESTEDINGSRUIMTE_ALLE=1), tenzij Dennis
// het voor iemand bewust uitzet:
//   BESTEDINGSRUIMTE_UIT="adviseur@kantoor.nl; openverduurzamen236"
// Zelfde notatie als de lijst hierboven. De uitzondering wint altijd, ook van
// BESTEDINGSRUIMTE_ALLE en van de aan-lijst: uitzetten moet zeker werken.

/** Staat het aan voor iedere bezoeker van deze tenant? */
export function bestedingsruimteVoorIedereen(env = process.env) {
  return ["1", "true", "ja", "aan"].includes(String(env.BESTEDINGSRUIMTE_ALLE || "").trim().toLowerCase());
}

function leesLijst(waarde) {
  return new Set(
    String(waarde || "")
      .split(/[;,\n]/)
      .map((g) => g.trim().toLowerCase())
      .filter(Boolean)
  );
}

/** De gebruikers op de lijst, als Set van genormaliseerde inlognamen. */
export function leesBestedingsruimteGebruikers(env = process.env) {
  return leesLijst(env.BESTEDINGSRUIMTE_GEBRUIKERS);
}

/** De gebruikers voor wie het bewust uit staat (BESTEDINGSRUIMTE_UIT). */
export function leesBestedingsruimteUit(env = process.env) {
  return leesLijst(env.BESTEDINGSRUIMTE_UIT);
}

/**
 * Ziet deze bezoeker de ruimte in de hypotheek? Uit-lijst wint; daarna
 * iedereen-schakelaar of de aan-lijst.
 */
export function bestedingsruimteAan(inlognaam, { iedereen = false, gebruikers = new Set(), uit = new Set() } = {}) {
  const wie = String(inlognaam || "").trim().toLowerCase();
  if (wie && uit instanceof Set && uit.has(wie)) return false;
  return Boolean(iedereen) || bestedingsruimteVoor(wie, gebruikers);
}

/** Staat deze ingelogde gebruiker op de lijst? Zonder inlognaam: nee. */
export function bestedingsruimteVoor(inlognaam, gebruikers) {
  const wie = String(inlognaam || "").trim().toLowerCase();
  return Boolean(wie) && gebruikers instanceof Set && gebruikers.has(wie);
}

export default { leesBestedingsruimteGebruikers, leesBestedingsruimteUit, bestedingsruimteVoor, bestedingsruimteVoorIedereen, bestedingsruimteAan };
