// lib/gastlogins.js
//
// Extra inloggen naast het vaste account, met een eigen rapportlimiet.
//
// WAAROM DIT ER IS (18 oktober 2026)
// De tenant kende een account: WWW_INTERNAL_EMAIL + WWW_INTERNAL_PASSWORD.
// Bij OpenVerduurzamen staat de hele site daarachter (features.toegang), dus
// wie de tool wil laten zien moet dat ene wachtwoord delen. Dat heeft twee
// nadelen die allebei pas opvallen als het misgaat: je kunt de toegang van
// een gast niet intrekken zonder jezelf buiten te sluiten, en in het
// auditlog is niet te zien wie welk rapport heeft aangevraagd.
//
// Een gastlogin is daarom een gewoon account met twee verschillen:
//   - hij staat in een eigen omgevingsvariabele, dus intrekken is een regel
//     weghalen en herstarten;
//   - hij heeft een eigen dagelijkse rapportlimiet, los van het dagplafond
//     van de tenant. Elk volledig rapport kost ongeveer EUR 1,35 en achter
//     de login is dat gratis voor wie inlogt; het dagplafond van 100 is een
//     vangnet tegen ontsporing, geen rem die je aan een onbekende meegeeft.
//
// GEEN VERLOOPDATUM
// Bewust niet gebouwd: een datum die je bij het aanmaken invult is een datum
// die je bij het verlengen vergeet, en dan sta je met een klant aan de lijn
// die niet naar binnen kan. Intrekken is een handeling van tien seconden in
// het Render-dashboard.
//
// FORMAAT
//   GASTLOGINS="naam@klant.nl|WachtwoordHier|3|beide"
//   GASTLOGINS="gebruiker1|WachtwoordHier|20/maand"   (een gebruikersnaam mag ook)
//   GASTLOGINS="jan@kantoor.nl|Wachtwoord|20/maand|beide|Hypotheekkantoor X"
//   GASTLOGINS="jan@kantoor.nl|Wachtwoord|20/maand|beide|Hypotheekkantoor X|Jan Jansen"
//              (veld 5: kantoor, veld 6: naam adviseur (optioneel), voor de klantlink; 24 december 2026)
//
// Meerdere accounts: een per regel, of gescheiden door een puntkomma. De
// velden zijn gescheiden door een rechte streep, omdat een dubbele punt in
// een wachtwoord gewoon voorkomt en een streep vrijwel nooit. Het derde veld
// (de rapportlimiet) mag weg; dan geldt GASTLOGIN_DAGMAX en/of
// GASTLOGIN_MAANDMAX, en anders 3 per dag.
//
// PER DAG OF PER MAAND (3 december 2026, vraag Dennis)
// Het derde veld kent een eenheid:
//   3            -- 3 per dag (zoals het was; bestaande regels blijven werken)
//   3/dag        -- hetzelfde, uitgeschreven
//   20/maand     -- 20 per kalendermaand, geen daglimiet
//   3/dag,20/maand -- allebei; de krapste remt
// Een maand is een kalendermaand in UTC, net als de maandteller van de
// tenant. Waarom een maand erbij: een gast die een klant de tool laat zien
// werkt in pieken -- een middag tien woningen, dan een week niets. Een
// daglimiet is dan te krap op de ene dag en zegt niets over de rekening van
// de maand; een maandbudget is waar de afspraak met zo'n gast over gaat.
// Staat GASTLOGIN_MAANDMAX en niet GASTLOGIN_DAGMAX, dan vervalt bij een
// leeg derde veld de standaard van 3 per dag: wie een maandbudget als
// standaard zet, bedoelt dat als de rem.
//
// WAAR HET TEGOED VOOR GELDT (vierde veld, 4 november 2026)
// Tot nu toe telde alleen het volledige rapport mee en was het snelle advies
// onbeperkt. Dat klopte niet met de rekening: het opzoeken van een woning
// doet vijf betaalde adresaanroepen, circa een euro, en dat gebeurt al bij
// het snelle advies. Een gast kon dus de hele dag woningen opzoeken zonder
// dat er ergens een teller liep.
//
//   beide     -- elke woning telt, of de gast nu stopt bij het snelle advies
//                of doorgaat naar het volledige rapport (standaard)
//   snel      -- alleen het opzoeken telt
//   volledig  -- alleen het volledige rapport telt (zoals het was)
//
// Weggelaten? Dan geldt GASTLOGIN_TELT, en anders "beide".
//
// PER WONING, NIET PER AANVRAAG. Een woning die vandaag al een plek heeft
// gekost, kost er geen tweede als de gast daarna ook het volledige rapport
// aanvraagt. Dat is de eenheid waarin de kosten ontstaan -- de brondata van
// een adres -- en zonder die regel zou "beide" de ruimte van elke gast stil
// halveren.
//
// Het wachtwoord staat in platte tekst in de omgevingsvariabele, net als dat
// van het vaste account. Dat is geen versimpeling voor de gelegenheid maar
// dezelfde keuze als hiernaast: er is geen gebruikersbeheer en geen database
// met accounts, en een hash zonder registratieproces voegt hier niets toe --
// wie de omgevingsvariabelen kan lezen is al binnen.

/** Waar niets is opgegeven: hoeveel woningen een gast per dag mag. */
export const GASTLOGIN_DAGMAX_STANDAARD = 3;

/** Waar niets is opgegeven: welke rapporten het tegoed opmaken. */
export const GASTLOGIN_TELT_STANDAARD = "beide";

/** De drie geldige waarden van het vierde veld. */
export const TELT_WAARDEN = Object.freeze(["beide", "snel", "volledig"]);

function leesAantal(ruw) {
  if (ruw === undefined || ruw === null || String(ruw).trim() === "") return null;
  const n = Number(ruw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** De limieten voor een regel zonder derde veld: {dagmax, maandmax}, elk een getal of null. */
function standaardLimieten(env) {
  const dag = leesAantal(env.GASTLOGIN_DAGMAX);
  const maand = leesAantal(env.GASTLOGIN_MAANDMAX);
  if (dag === null && maand === null) return { dagmax: GASTLOGIN_DAGMAX_STANDAARD, maandmax: null };
  return { dagmax: dag, maandmax: maand };
}

/**
 * Lees het derde veld: "3", "3/dag", "20/maand" of "3/dag,20/maand".
 *
 * @returns {{dagmax: number|null, maandmax: number|null}|null} null = niet te lezen.
 */
export function leesLimiet(ruw) {
  const delen = String(ruw).split(/[,+]/).map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (!delen.length) return null;
  let dagmax = null;
  let maandmax = null;
  for (const deel of delen) {
    const m = deel.match(/^(\d+)\s*(?:\/\s*(dag|d|maand|m|mnd))?$/);
    if (!m) return null;
    const n = Number(m[1]);
    const perMaand = m[2] === "maand" || m[2] === "m" || m[2] === "mnd";
    if (perMaand) {
      if (maandmax !== null) return null;
      maandmax = n;
    } else {
      if (dagmax !== null) return null;
      dagmax = n;
    }
  }
  return { dagmax, maandmax };
}

function standaardTelt(env) {
  const t = String(env.GASTLOGIN_TELT || "").trim().toLowerCase();
  return TELT_WAARDEN.includes(t) ? t : GASTLOGIN_TELT_STANDAARD;
}

/** Telt het snelle advies (het opzoeken van een woning) mee voor dit account? */
export function teltSnel(account) {
  const t = account?.telt;
  return t === "beide" || t === "snel";
}

/** Telt het volledige rapport mee voor dit account? */
export function teltVolledig(account) {
  const t = account?.telt;
  return t === "beide" || t === "volledig";
}

/**
 * Een zin die uitlegt waar het tegoed voor geldt.
 *
 * Hier en niet in het sjabloon van een tenant: dezelfde zin hoort op de tool
 * en op de interne intakepagina te staan, in beide tenants. Vier kopieen die
 * uit elkaar lopen is precies hoe je iemand laat denken dat het om twee
 * verschillende tegoeden gaat.
 */
export function teltUitleg(account) {
  if (teltSnel(account) && teltVolledig(account)) {
    return "Elke woning die u opzoekt telt een keer mee, of u nu alleen het snelle advies bekijkt of ook het volledige rapport aanvraagt.";
  }
  if (teltSnel(account)) {
    return "Het tegoed geldt voor het opzoeken van een woning; het volledige rapport telt niet apart mee.";
  }
  return "Het tegoed geldt alleen voor het volledige rapport; het snelle advies kunt u onbeperkt draaien.";
}

/**
 * Lees de gastaccounts uit de omgeving.
 *
 * @returns {{accounts: Array<{email: string, wachtwoord: string, dagmax: number|null,
 *            maandmax: number|null, telt: string}>,
 *            klachten: string[]}}
 *   `klachten` beschrijft regels die zijn overgeslagen. De aanroeper logt ze
 *   bij het opstarten: een typefout in een omgevingsvariabele hoort niet stil
 *   te eindigen in een account dat het niet doet.
 */
export function leesGastlogins(env = process.env) {
  const ruw = String(env.GASTLOGINS || "").trim();
  const accounts = [];
  const klachten = [];
  if (!ruw) return { accounts, klachten };

  const standaard = standaardLimieten(env);
  const teltStandaard = standaardTelt(env);
  const regels = ruw.split(/[\n;]+/).map((r) => r.trim()).filter(Boolean);

  for (const regel of regels) {
    const velden = regel.split("|").map((v) => v.trim());
    // Veld 5: kantoor, veld 6: naam van de adviseur (Dennis, 24 december 2026). Het kantoor
    // is genoeg ("uw hypotheekadviseur van Kantoor X"); de naam hebben we niet altijd en is
    // optioneel ("uw hypotheekadviseur Jan Jansen (Kantoor X)"). Beide leeg: alleen
    // "uw hypotheekadviseur".
    const [email, wachtwoord, limietRuw, teltRuw, kantoorRuw, naamRuw] = velden;

    if (velden.length < 2 || !email || !wachtwoord) {
      klachten.push(`overgeslagen (verwacht 'inlognaam|wachtwoord[|limiet[|beide|snel|volledig[|kantoor[|naam]]]]'): ${korten(regel)}`);
      continue;
    }
    // EEN E-MAILADRES OF EEN GEBRUIKERSNAAM (4 december 2026, vraag Dennis).
    // Tot nu toe moest het eerste veld een e-mailadres zijn, en een regel als
    // "gebruiker1|..." werd stil overgeslagen: het account bestond niet en de
    // gast kon niet inloggen. Een gebruikersnaam is net zo goed een inlognaam;
    // er gaat nooit mail naar dit veld (de lead gaat naar de partner, het
    // rapport naar het adres dat in het formulier staat). Wel: geen spaties,
    // want die zie je niet terug bij het intypen, en hooguit 100 tekens.
    if (/\s/.test(email) || email.length > 100) {
      klachten.push(`overgeslagen (inlognaam met een spatie of te lang): ${korten(regel)}`);
      continue;
    }

    let { dagmax, maandmax } = standaard;
    if (limietRuw !== undefined && limietRuw !== "") {
      const gelezen = leesLimiet(limietRuw);
      if (!gelezen) {
        klachten.push(`limiet '${limietRuw}' niet te lezen voor ${email} (bv. 3, 3/dag, 20/maand of 3/dag,20/maand); ${limietTekst(standaard)} aangehouden`);
      } else {
        ({ dagmax, maandmax } = gelezen);
      }
    }

    let telt = teltStandaard;
    if (teltRuw !== undefined && teltRuw !== "") {
      const t = String(teltRuw).toLowerCase();
      if (TELT_WAARDEN.includes(t)) telt = t;
      else klachten.push(`'${teltRuw}' is geen geldige keuze voor ${email} (beide, snel of volledig); ${teltStandaard} aangehouden`);
    }

    const genormaliseerd = email.toLowerCase();
    if (accounts.some((a) => a.email === genormaliseerd)) {
      klachten.push(`${genormaliseerd} staat er twee keer in; de eerste telt`);
      continue;
    }
    const naam = String(naamRuw || "").trim().slice(0, 120);
    const kantoor = String(kantoorRuw || "").trim().slice(0, 120);
    accounts.push({ email: genormaliseerd, wachtwoord, dagmax, maandmax, telt, naam, kantoor });
  }

  return { accounts, klachten };
}

/** De limiet in woorden, voor het log: "3/dag", "20/maand", "3/dag, 20/maand". */
export function limietTekst({ dagmax = null, maandmax = null } = {}) {
  const delen = [];
  if (dagmax !== null && dagmax !== undefined) delen.push(`${dagmax}/dag`);
  if (maandmax !== null && maandmax !== undefined) delen.push(`${maandmax}/maand`);
  return delen.length ? delen.join(", ") : "geen limiet";
}

const MAANDEN = ["januari", "februari", "maart", "april", "mei", "juni", "juli",
  "augustus", "september", "oktober", "november", "december"];

/** "1 januari": de dag waarop een maandtegoed weer vol staat (UTC). */
export function volgendeMaandTekst(date = new Date()) {
  return `1 ${MAANDEN[(date.getUTCMonth() + 1) % 12]}`;
}

/**
 * De stand van het tegoed van een gast: welke limiet remt en hoeveel er over is.
 *
 * WELKE LIMIET REMT. Heeft een gast er twee, dan telt de krapste: die met het
 * minst over. Bij gelijke stand de daglimiet, want die is het eerst weer vol
 * en "morgen weer" is het eerlijkste antwoord.
 *
 * DE ZIN STAAT HIER, NIET IN DE TENANT. Dezelfde woorden horen op de tool en
 * op de interne intakepagina, in drie tenants. Met een maandlimiet erbij
 * groeit het aantal varianten, en vier kopieen die uit elkaar lopen is
 * precies hoe je iemand laat denken dat het om twee tegoeden gaat.
 *
 * @returns {null|{periode: "dag"|"maand", max: number, gebruik: number, resterend: number,
 *                 tekst: string, op_tekst: string}}  null = geen limiet.
 */
export function tegoedStand(account, { dagGebruik = 0, maandGebruik = 0, date = new Date() } = {}) {
  const kandidaten = [];
  if (Number.isFinite(account?.dagmax)) {
    kandidaten.push({ periode: "dag", max: account.dagmax, gebruik: dagGebruik });
  }
  if (Number.isFinite(account?.maandmax)) {
    kandidaten.push({ periode: "maand", max: account.maandmax, gebruik: maandGebruik });
  }
  if (!kandidaten.length) return null;
  for (const k of kandidaten) k.resterend = Math.max(0, k.max - k.gebruik);
  const remt = kandidaten.reduce((a, b) => (b.resterend < a.resterend ? b : a));

  const telt = account?.telt;
  const een = telt === "snel" ? "woning" : telt === "volledig" ? "volledig rapport" : "rapport";
  const meer = telt === "snel" ? "woningen" : telt === "volledig" ? "volledige rapporten" : "rapporten";
  const dag = remt.periode === "dag";
  const nu = dag ? "vandaag" : "deze maand";
  const weer = dag ? "morgen" : `op ${volgendeMaandTekst(date)}`;
  const { max, resterend } = remt;

  const tekst = max === 0
    ? `dit account kan geen ${meer} aanvragen`
    : resterend === 0
      ? `${dag ? "dagtegoed" : "maandtegoed"} op — ${weer} weer ${max}`
      : resterend === 1
        ? `nog 1 ${een} ${nu}, daarna tot ${dag ? "morgen" : volgendeMaandTekst(date)} op`
        : `nog ${resterend} van de ${max} ${meer} ${nu}`;
  const op_tekst = `Het tegoed is ${nu} op. Dit is geen storing: ${weer} staat de teller weer op ${max}.`;
  return { periode: remt.periode, max, gebruik: remt.gebruik, resterend, tekst, op_tekst };
}

/**
 * Een regel kan een wachtwoord bevatten; dat hoort niet in het log.
 *
 * Alleen het deel voor de eerste streep komt erin, en alleen als die streep
 * er is. Staat er geen streep, dan is niet te zeggen wat de regel bevat --
 * misschien juist het wachtwoord -- en noemen we er niets van.
 */
function korten(regel) {
  if (!regel.includes("|")) return "een regel zonder streep";
  const email = regel.split("|")[0].trim();
  return email ? `'${email}|…'` : "een regel die met een streep begint";
}

export default {
  leesGastlogins,
  leesLimiet,
  limietTekst,
  tegoedStand,
  volgendeMaandTekst,
  GASTLOGIN_DAGMAX_STANDAARD,
  GASTLOGIN_TELT_STANDAARD,
  TELT_WAARDEN,
  teltSnel,
  teltVolledig,
  teltUitleg,
};
