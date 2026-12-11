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

/** Staat het aan voor iedere bezoeker van deze tenant? */
export function bestedingsruimteVoorIedereen(env = process.env) {
  return ["1", "true", "ja", "aan"].includes(String(env.BESTEDINGSRUIMTE_ALLE || "").trim().toLowerCase());
}

/** De gebruikers op de lijst, als Set van genormaliseerde inlognamen. */
export function leesBestedingsruimteGebruikers(env = process.env) {
  return new Set(
    String(env.BESTEDINGSRUIMTE_GEBRUIKERS || "")
      .split(/[;,\n]/)
      .map((g) => g.trim().toLowerCase())
      .filter(Boolean)
  );
}

/** Staat deze ingelogde gebruiker op de lijst? Zonder inlognaam: nee. */
export function bestedingsruimteVoor(inlognaam, gebruikers) {
  const wie = String(inlognaam || "").trim().toLowerCase();
  return Boolean(wie) && gebruikers instanceof Set && gebruikers.has(wie);
}

export default { leesBestedingsruimteGebruikers, bestedingsruimteVoor, bestedingsruimteVoorIedereen };
