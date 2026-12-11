// lib/maandtelling.js
//
// Per tenant tellen wat we factureren: gemaakte snelle rapporten en warme leads
// (wens Dennis, kaart wBoQFeZS, 9 december 2026: € 2 per snel rapport en € 50 per
// warme lead aan de WoonWijzerWinkel). Het maandoverzicht hieruit is straks de basis
// voor de maandfactuur via Moneybird.
//
// WAT ER WORDT VASTGELEGD
// Per gebeurtenis één regel: tijdstip, soort, tenant, en waar het vandaan kwam (bron en
// kanaal). Geen naam, geen e-mailadres, geen adres en geen postcode: om te factureren
// is een aantal genoeg, en wie wil weten wie het was, zoekt het in de leadmail op.
//
//   snel_rapport      het snelle rapport is helemaal doorgerekend (de stream gaf "done")
//   snel_download     het snelle rapport is gedownload (met contactgegevens)
//   volledig_rapport  het volledige rapport is aangevraagd (intern of publiek)
//   warme_lead        de leadmail is verstuurd en de bezoeker wil contact
//
// Download en volledig rapport kwamen erbij op 11-12 (vraag Dennis): die werden al per
// postcode gelogd, maar niet als maandtotaal en niet als postcodeLog uit staat.
//
// WAT NIET TELT ALS WARME LEAD
// Een rapport met "geen contact gewenst" (twee keer nee op de vragen): dat is alleen een
// signaal voor het CRM. En de poortaanvraag (rapport_toegang): daar gaat geen mail uit.
//
// WAAROM NIET IN postcode_log
// Dat log staat uit met features.postcodeLog en meldt elke gebeurtenis ook aan de
// centrale database, die alleen de drie postcodegebeurtenissen kent. Een factuurtelling
// mag niet afhangen van een schakelaar die over iets anders gaat.
//
// Vastleggen mag de bezoeker nooit raken: elke fout hier wordt gelogd en ingeslikt.

import fs from "fs";
import path from "path";

export const TELGEBEURTENISSEN = ["snel_rapport", "snel_download", "volledig_rapport", "warme_lead"];

function bestand() {
  const dir = process.env.ORDERS_DATA_DIR || "/var/data";
  return { dir, pad: path.join(dir, "maandtelling.jsonl") };
}

const kort = (v) => String(v ?? "").replace(/[^\w.-]/g, "").slice(0, 40);

/** Een gebeurtenis tellen. Geeft true als het gelukt is; gooit nooit. */
export function telGebeurtenis({ gebeurtenis, tenant, bron, kanaal } = {}) {
  try {
    if (!TELGEBEURTENISSEN.includes(gebeurtenis)) return false;
    const { dir, pad } = bestand();
    fs.mkdirSync(dir, { recursive: true });
    const regel = { ts: new Date().toISOString(), gebeurtenis, tenant: kort(tenant) };
    if (bron) regel.bron = kort(bron);
    if (kanaal) regel.kanaal = kort(kanaal);
    fs.appendFileSync(pad, JSON.stringify(regel) + "\n", "utf-8");
    return true;
  } catch (e) {
    console.warn("[maandtelling] vastleggen mislukt:", e?.message || e);
    return false;
  }
}

/** Alle regels. Kapotte regels (half geschreven bij een herstart) worden overgeslagen. */
export function leesTelling() {
  const { pad } = bestand();
  if (!fs.existsSync(pad)) return [];
  const uit = [];
  for (const regel of fs.readFileSync(pad, "utf-8").split("\n")) {
    if (!regel.trim()) continue;
    try { uit.push(JSON.parse(regel)); } catch (_) { /* overslaan */ }
  }
  return uit;
}

// De maand in Nederlandse tijd, niet in UTC: een rapport op 1 januari om 00:30 is in UTC
// nog 31 december, maar hoort op de factuur van januari. De factuur volgt de klok van de
// klant.
const MAANDFORMAAT = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit" });
export function maandVan(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return MAANDFORMAAT.format(d).slice(0, 7);
}

/**
 * Per maand en tenant: het aantal per gebeurtenis, nieuwste maand eerst.
 * Met `maand` ("2026-12") alleen die maand.
 */
export function maandOverzicht(regels, { maand } = {}) {
  const per = new Map();
  for (const r of regels) {
    if (!TELGEBEURTENISSEN.includes(r?.gebeurtenis)) continue;
    const m = maandVan(r.ts);
    if (!m || (maand && m !== maand)) continue;
    const sleutel = `${m}|${r.tenant || ""}`;
    if (!per.has(sleutel)) {
      per.set(sleutel, { maand: m, tenant: r.tenant || "", ...Object.fromEntries(TELGEBEURTENISSEN.map((g) => [g, 0])) });
    }
    per.get(sleutel)[r.gebeurtenis] += 1;
  }
  return [...per.values()].sort((a, b) => b.maand.localeCompare(a.maand) || a.tenant.localeCompare(b.tenant));
}

/** Het overzicht als CSV (puntkomma, zodat Excel in het Nederlands het meteen opent). */
export function maandOverzichtCsv(rijen) {
  const kop = ["maand", "tenant", ...TELGEBEURTENISSEN];
  const regels = [kop.join(";")];
  for (const r of rijen) regels.push(kop.map((k) => r[k] ?? "").join(";"));
  return regels.join("\n") + "\n";
}

/**
 * Ziet de stream van het snelle rapport het einde voorbijkomen? De report-api sluit een
 * gelukte berekening af met "event: done". De brokken kunnen midden in die regel breken,
 * dus de waarnemer houdt de staart van het vorige brok vast.
 */
export function maakDoneWaarnemer() {
  let staart = "";
  let gezien = false;
  return {
    voer(brok) {
      if (gezien) return;
      const tekst = staart + (typeof brok === "string" ? brok : Buffer.from(brok).toString("utf-8"));
      if (/(^|\n)event: done\r?\n/.test(tekst)) gezien = true;
      staart = tekst.slice(-32);
    },
    get klaar() { return gezien; },
  };
}
