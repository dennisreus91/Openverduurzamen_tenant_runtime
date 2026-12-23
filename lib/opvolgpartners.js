// lib/opvolgpartners.js
//
// Per inlog een andere opvolgpartij dan de standaard (de WoonWijzerWinkel).
//
// WAAROM (Dennis, 23 december 2026)
// Bij De Energie Raadgever (DER) pakt standaard de WoonWijzerWinkel het advies op. Voor
// bepaalde partners, dat wil zeggen bepaalde inlogs, moet dat een andere partij zijn, zoals
// De EnergieRaadgever: met een andere NAAM in het venster en het rapport, en met andere
// ONTVANGERS van de leadmails.
//
// HOE (in Render, niet in de tenantconfig)
//   OPVOLGPARTNERS='[{"naam":"De EnergieRaadgever","leadEmail":"a@er.nl, b@er.nl","inlogs":["adviseur@kantoor.nl","gebruiker1"]}]'
// Een JSON-lijst. Per partij: `naam`, `leadEmail` (een of meer adressen, komma of puntkomma)
// en `inlogs` (inlognamen of e-mailadressen, zoals in WWW_INTERNAL_EMAIL en GASTLOGINS;
// hoofdletters en spaties tellen niet). Waarom in Render: inlognamen en adressen zijn
// persoonsgegevens en horen niet in een repo, en zo is een partij toevoegen een regel
// aanpassen en herstarten, zonder release. Dezelfde reden als bij BESTEDINGSRUIMTE_GEBRUIKERS.
//
// Kapotte JSON of een partij zonder naam, leadadres of inlog: die partij telt niet mee en de
// log zegt het. Dan geldt voor die inlogs gewoon de standaard; nooit een lead naar niemand.

const norm = (s) => String(s ?? "").trim().toLowerCase();

function adressen(waarde) {
  const lijst = Array.isArray(waarde) ? waarde : String(waarde ?? "").split(/[;,\n]/);
  return lijst.map((a) => String(a).trim()).filter((a) => /^\S+@\S+\.\S+$/.test(a));
}

/** De partijen uit OPVOLGPARTNERS, opgeschoond. Leeg als er niets (bruikbaars) staat. */
export function leesOpvolgpartners(env = process.env) {
  const ruw = String(env.OPVOLGPARTNERS || "").trim();
  if (!ruw) return [];
  let lijst;
  try {
    lijst = JSON.parse(ruw);
  } catch {
    console.warn("[opvolgpartners] OPVOLGPARTNERS is geen geldige JSON; standaard opvolging voor iedereen.");
    return [];
  }
  if (!Array.isArray(lijst)) lijst = [lijst];
  const uit = [];
  for (const p of lijst) {
    const naam = String(p?.naam ?? "").trim();
    const leadEmail = adressen(p?.leadEmail);
    const inlogs = (Array.isArray(p?.inlogs) ? p.inlogs : String(p?.inlogs ?? "").split(/[;,\n]/)).map(norm).filter(Boolean);
    if (!naam || !leadEmail.length || !inlogs.length) {
      console.warn(`[opvolgpartners] partij '${naam || "?"}' overgeslagen: naam, leadEmail en inlogs zijn alle drie nodig.`);
      continue;
    }
    uit.push({ naam, leadEmail, inlogs });
  }
  return uit;
}

/** De partij voor deze inlog, of null (dan geldt de standaard uit de tenantconfig). */
export function opvolgpartnerVoor(inlognaam, partners) {
  const wie = norm(inlognaam);
  if (!wie || !Array.isArray(partners)) return null;
  return partners.find((p) => p.inlogs.includes(wie)) || null;
}

/**
 * De tenantconfig zoals hij voor deze inlog geldt: de naam van de partij als adviesPartner en
 * opvolger, en haar adressen als ontvanger van de adviesaanvraag. Zonder partij: de config zelf.
 */
export function configVoorPartner(config, partner) {
  if (!partner) return config;
  return {
    ...config,
    report: { ...(config.report || {}), adviesPartner: partner.naam },
    opvolging: { ...(config.opvolging || {}), partner: partner.naam },
    adviceRequest: { ...(config.adviceRequest || {}), recipient: partner.leadEmail.join(","), partnerName: partner.naam },
  };
}

export default { leesOpvolgpartners, opvolgpartnerVoor, configVoorPartner };
