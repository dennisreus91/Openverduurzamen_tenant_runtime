// lib/varianten.js
//
// VARIANTEN BINNEN EEN TENANT (Dennis, 23 december 2026)
//
// Dezelfde app, op dezelfde Render-dienst, maar op een ander adres met een paar
// afwijkingen. Eerste gebruik: de betaalde variant van de WoonWijzerWinkel-tool voor
// mijnenergieprestatie.nl, waar de bezoeker betaalt voordat hij het scenario-advies ziet.
// Liever een variant dan een tweede tenant: alles wat de WoonWijzerWinkel aan de tool
// verandert, geldt dan meteen voor beide.
//
// HET ADRES BEPAALT DE VARIANT, NIET EEN PARAMETER
// Een `?variant=` in de url kan een bezoeker weghalen. Het adres (de host waarop het
// verzoek binnenkomt) kan hij niet veranderen zonder op een ander adres uit te komen.
//
// GEEN IMPACT OP HET GEWONE ADRES (eis Dennis, 23 december 2026)
// Komt een verzoek binnen op een host die bij geen variant hoort, dan geeft
// configVoorVerzoek() exact hetzelfde object terug als de tenantconfig. Daar is een test
// voor (test/varianten.test.js).
//
// Vorm in tenant.config.js:
//   varianten: {
//     betaald: {
//       hosts: ["advies.mijnenergieprestatie.nl"],
//       betaalVoorAdvies: { priceEur: 25, omschrijving: "Persoonlijk verduurzamingsadvies" },
//       contactToestemming: { stand: "optioneel" },
//     },
//   }
// Extra hosts kunnen in Render, zonder release: VARIANT_HOSTS="betaald=host1,host2;ander=host3".
// Handig om de variant eerst op het onrender.com-adres van de dienst te testen.

const GERESERVEERD = new Set(["hosts"]);

function normaliseerHost(h) {
  return String(h || "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
}

/** Hosts per variant uit de env (VARIANT_HOSTS), als { naam: [hosts] }. */
export function hostsUitEnv(env = process.env) {
  const uit = {};
  for (const deel of String(env.VARIANT_HOSTS || "").split(";")) {
    const [naam, lijst] = deel.split("=");
    const n = String(naam || "").trim();
    if (!n || !lijst) continue;
    uit[n] = lijst.split(",").map(normaliseerHost).filter(Boolean);
  }
  return uit;
}

/** De naam van de variant voor deze host, of null. */
export function variantVoorHost(config, host, env = process.env) {
  const varianten = config?.varianten;
  if (!varianten || typeof varianten !== "object") return null;
  const h = normaliseerHost(host);
  if (!h) return null;
  const extra = hostsUitEnv(env);
  for (const [naam, v] of Object.entries(varianten)) {
    if (!v || typeof v !== "object") continue;
    const hosts = [...(Array.isArray(v.hosts) ? v.hosts : []), ...(extra[naam] || [])].map(normaliseerHost);
    if (hosts.includes(h)) return naam;
  }
  return null;
}

function isObject(x) {
  return x && typeof x === "object" && !Array.isArray(x);
}

function mergeDiep(basis, over) {
  const uit = { ...basis };
  for (const [k, v] of Object.entries(over)) {
    uit[k] = isObject(v) && isObject(basis?.[k]) ? mergeDiep(basis[k], v) : v;
  }
  return uit;
}

/**
 * De config voor een variant: de tenantconfig met de afwijkingen van de variant erover.
 * Zonder variant: de tenantconfig zelf (hetzelfde object).
 */
export function configVoorVariant(config, naam) {
  const v = naam ? config?.varianten?.[naam] : null;
  if (!isObject(v)) return config;
  const afwijkingen = {};
  for (const [k, w] of Object.entries(v)) if (!GERESERVEERD.has(k)) afwijkingen[k] = w;
  return { ...mergeDiep(config, afwijkingen), variant: naam };
}

/** De host van een verzoek (Express zet req.hostname achter trust proxy). */
export function hostVanVerzoek(req) {
  return normaliseerHost(req?.hostname || req?.headers?.["x-forwarded-host"] || req?.headers?.host || "");
}

/** De config die voor dit verzoek geldt. */
export function configVoorVerzoek(config, req, env = process.env) {
  return configVoorVariant(config, variantVoorHost(config, hostVanVerzoek(req), env));
}

/**
 * Betaalt de bezoeker op deze config voor het snelle advies? Geeft de instellingen terug
 * ({ priceEur, omschrijving }) of null.
 */
export function betaalVoorAdvies(cfg) {
  const b = cfg?.betaalVoorAdvies;
  if (!isObject(b)) return null;
  const prijs = Number(b.priceEur);
  if (!Number.isFinite(prijs) || prijs <= 0) return null;
  return {
    priceEur: prijs,
    omschrijving: String(b.omschrijving || "Persoonlijk verduurzamingsadvies").trim(),
  };
}

/**
 * Betaalt de bezoeker op deze config voor het VOLLEDIGE rapport (Dennis, 24-12-2026: de
 * scenario's zijn gratis, het volledige rapport kost geld)? Geeft { priceEur, omschrijving }
 * of null.
 */
export function betaalVoorRapport(cfg) {
  const b = cfg?.betaalVoorRapport;
  if (!isObject(b)) return null;
  const prijs = Number(b.priceEur);
  if (!Number.isFinite(prijs) || prijs <= 0) return null;
  return {
    priceEur: prijs,
    omschrijving: String(b.omschrijving || "Volledig verduurzamingsrapport").trim(),
  };
}
