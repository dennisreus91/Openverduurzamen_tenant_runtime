// lib/internal_quota.js
//
// Persistent monthly quota counter for the WWW internal flow. Stored as
// a JSON file on the runtime's data dir (typically /var/data on Render),
// so the count survives restarts and redeploys.
//
// Format on disk (file: ${dataDir}/internal_quota.json):
//   {
//     "version": 1,
//     "months": {
//       "2026-04": 23,
//       "2026-03": 100,
//       "2026-02": 87
//     }
//   }
//
// Past months are kept (not pruned) so we can show usage history if
// needed. The current month's key is created lazily on first write.
//
// Concurrency: the write path is read-modify-rename, atomic at the
// filesystem level. A burst of simultaneous internal-render requests
// would race and possibly under-count, but for the WWW use case (a few
// reports per day, single user) that's acceptable. If stronger
// guarantees become needed, swap in a SQLite-backed counter.

import fs from "fs";
import path from "path";

const FILE_NAME = "internal_quota.json";

function getFilePath(dataDir) {
  return path.join(dataDir, FILE_NAME);
}

function currentMonthKey(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function dagSleutel(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function readQuotaFile(dataDir) {
  const filePath = getFilePath(dataDir);
  const leeg = { version: 1, months: {}, dagen: {}, per_account: {} };
  try {
    if (!fs.existsSync(filePath)) return leeg;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return leeg;
    return {
      version: Number(parsed.version) || 1,
      months: parsed.months && typeof parsed.months === "object" ? parsed.months : {},
      // Sinds oktober 2026 ook per dag, voor het dagplafond. Een bestand van
      // voor die datum heeft deze sleutel niet; dan begint de telling vandaag.
      dagen: parsed.dagen && typeof parsed.dagen === "object" ? parsed.dagen : {},
      // En sinds 18 oktober 2026 per dag per account, voor de eigen limiet
      // van een gastlogin. Zelfde verhaal: ontbreekt hij, dan telt vandaag
      // vanaf nul.
      per_account: parsed.per_account && typeof parsed.per_account === "object" ? parsed.per_account : {},
    };
  } catch {
    return leeg;
  }
}

function writeQuotaFile(dataDir, data) {
  const filePath = getFilePath(dataDir);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2));
  fs.renameSync(tmpPath, filePath);
}

/**
 * Read the count for the current calendar month (UTC).
 * Returns 0 if no entry yet.
 */
export function getCurrentMonthUsage(dataDir, date = new Date()) {
  const data = readQuotaFile(dataDir);
  const key = currentMonthKey(date);
  return Number(data.months[key] || 0);
}

/**
 * Increment the current month's counter by 1 and persist. Returns the
 * new count after the increment.
 */
export function incrementInternalQuota(dataDir, date = new Date()) {
  const data = readQuotaFile(dataDir);
  const key = currentMonthKey(date);
  const next = Number(data.months[key] || 0) + 1;
  data.months[key] = next;
  writeQuotaFile(dataDir, data);
  return next;
}

/**
 * Read the entire quota state (for the admin / quota-check endpoint).
 * Returns { current_month: "YYYY-MM", current_count, history: {...} }.
 */
export function readQuotaState(dataDir, date = new Date()) {
  const data = readQuotaFile(dataDir);
  const key = currentMonthKey(date);
  return {
    current_month: key,
    current_count: Number(data.months[key] || 0),
    history: data.months,
  };
}

/**
 * Resolve the configured monthly cap. Default 100. The runtime uses
 * this for the GET /api/internal/quota response â€” there's no hard-block
 * enforcement at the route level (per product decision: "doorlaten gaan
 * zonder waarschuwing").
 */
export function getQuotaMax() {
  const raw = process.env.WWW_INTERNAL_QUOTA_PER_MONTH;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return 100;
}

// --- Het dagplafond ---------------------------------------------------------
//
// De maandteller hierboven TELT alleen; hij houdt niets tegen. Dat was bij de
// interne flow van WoonWijzerWinkel genoeg: een handvol rapporten per dag,
// door een vaste groep adviseurs.
//
// Voor een tool die op meer plekken gebruikt gaat worden is dat te mager. Elk
// volledig rapport kost geld (vijf betaalde adresaanroepen plus het taalmodel),
// en er is nergens zicht op het verbruik tot de rekening komt. Een dagplafond
// is daarom geen rem op normaal gebruik maar een vangnet voor de dag dat er
// iets doorslaat -- een script, een vastgelopen knop, een lek.
//
// Per dag en niet per maand, met opzet: een maandplafond laat een ontsporing
// drie weken lang doorlopen voordat iemand het merkt.

/** Het aantal interne rapporten van vandaag (UTC). */
export function getDagGebruik(dataDir, date = new Date()) {
  return Number(readQuotaFile(dataDir).dagen[dagSleutel(date)] || 0);
}

/**
 * Telt er een bij en geeft de nieuwe stand van vandaag terug.
 *
 * Geef je een `account` mee, dan gaat die ook een omhoog in een tweede
 * telling naast de eerste. Waarom twee tellingen en niet een som over de
 * accounts: het dagplafond geldt voor de tenant als geheel, ook voor wat er
 * binnenkomt zonder account (de publieke route van een tenant zonder
 * toegangspoort). Die zou wegvallen als je het totaal uit de accounts afleidt.
 */
export function verhoogDagteller(dataDir, date = new Date(), account = null) {
  const data = readQuotaFile(dataDir);
  const key = dagSleutel(date);
  const next = Number(data.dagen[key] || 0) + 1;
  data.dagen[key] = next;
  const wie = accountSleutel(account);
  if (wie) {
    const perDag = data.per_account[key] && typeof data.per_account[key] === "object" ? data.per_account[key] : {};
    perDag[wie] = Number(perDag[wie] || 0) + 1;
    data.per_account[key] = perDag;
  }
  writeQuotaFile(dataDir, data);
  return next;
}

function accountSleutel(account) {
  return String(account || "").trim().toLowerCase();
}

/**
 * Telt er een bij op de teller van DIT account, zonder de dagteller van de
 * tenant aan te raken.
 *
 * WAAROM APART VAN verhoogDagteller(). Sinds 4 november 2026 kan het tegoed
 * van een gast ook opgaan aan het snelle advies -- daar wordt immers al
 * betaald: het opzoeken van een woning doet vijf betaalde adresaanroepen.
 * Maar het dagplafond van de tenant telt rapporten, en een opzoeking is geen
 * rapport. Zou het opzoeken dat plafond ook opeten, dan sluit een gast die
 * wat rondkijkt de publieke route af voor iedereen.
 */
export function verhoogAccountteller(dataDir, account, date = new Date()) {
  const wie = accountSleutel(account);
  if (!wie) return 0;
  const data = readQuotaFile(dataDir);
  const key = dagSleutel(date);
  const perDag = data.per_account[key] && typeof data.per_account[key] === "object" ? data.per_account[key] : {};
  perDag[wie] = Number(perDag[wie] || 0) + 1;
  data.per_account[key] = perDag;
  writeQuotaFile(dataDir, data);
  return perDag[wie];
}

/**
 * Hoeveel er vandaag van het tegoed van DIT account af is.
 *
 * Wat meetelt hangt af van zijn instelling in GASTLOGINS: het volledige
 * rapport, het opzoeken van een woning, of allebei. Zie lib/gastlogins.js.
 */
export function getDagGebruikVoorAccount(dataDir, account, date = new Date()) {
  const wie = accountSleutel(account);
  if (!wie) return 0;
  const perDag = readQuotaFile(dataDir).per_account[dagSleutel(date)];
  return Number((perDag && perDag[wie]) || 0);
}

/**
 * Hoeveel er DEZE MAAND (UTC) van het tegoed van DIT account af is.
 *
 * Voor gastlogins met een "/maand"-limiet (lib/gastlogins.js). De telling
 * groeit uit dezelfde per_account-structuur als de dagteller: die bewaart per
 * dag hoeveel elk account deed, dus de maand is de som over de dagenleutels
 * met de maand als prefix. Daarmee telt een account dat later van een dag-
 * naar een maandlimiet omgezet wordt gewoon door — er raakt geen periode
 * kwijt.
 */
export function getMaandGebruikVoorAccount(dataDir, account, date = new Date()) {
  const wie = accountSleutel(account);
  if (!wie) return 0;
  const prefix = `${currentMonthKey(date)}-`;
  let totaal = 0;
  for (const [dag, perDag] of Object.entries(readQuotaFile(dataDir).per_account)) {
    if (!dag.startsWith(prefix) || !perDag || typeof perDag !== "object") continue;
    totaal += Number(perDag[wie] || 0);
  }
  return totaal;
}
