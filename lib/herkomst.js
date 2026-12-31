// lib/herkomst.js
//
// WAAR KOMT DE LEAD VANDAAN (Dennis, 23 december 2026)
//
// Leads voor de WoonWijzerWinkel komen uit verschillende applicaties: de zuil in de winkel, de
// website, de adviseur-chat en de Huislijn-chat. De leadmail zegt dat onder een eigen kopje
// "Herkomst". Deze runtime levert de eerste twee; de chats zetten dezelfde regel in hun eigen
// leads (Woonwijzer_chatbot en ai_bot_huislijn_gemini).
//
// De namen staan hier op een plek, zodat ze makkelijk aan te passen zijn. Een tenant kan ze
// overschrijven met `leadMail.herkomst`: een tekst voor alle leads, of een object per kanaal
// ({ website: "...", kiosk: "..." }).

export const HERKOMST = {
  kiosk: "Zuil",
  website: "Website",
  adviseur: "Adviseur",
  huislijn: "Huislijn",
};

export function herkomstVan({ kanaal, config } = {}) {
  const k = kanaal === "kiosk" ? "kiosk" : String(kanaal || "website");
  const eigen = config?.leadMail?.herkomst;
  if (typeof eigen === "string" && eigen.trim()) return eigen.trim();
  if (eigen && typeof eigen === "object" && String(eigen[k] || "").trim()) return String(eigen[k]).trim();
  return HERKOMST[k] || HERKOMST.website;
}

// DE KNOP WAARMEE DE BEZOEKER BINNENKWAM (Dennis, 31 december 2026)
// Op openverduurzamen.nl lopen knoppen van verschillende pagina's naar dezelfde tool, met
// ?bron=... in het adres (bijvoorbeeld bron=makelaars-hero). embed.js geeft dat door aan de tool,
// de tool stuurt het mee met de lead, en de leadmail zet het achter de herkomst. Zo zie je per
// knop waar een lead vandaan komt. Alleen letters, cijfers en een paar leestekens, hooguit 80
// tekens: het komt uit een url die iedereen kan typen, dus het mag niets anders worden dan tekst.
export function schoonBron(waarde) {
  const s = String(waarde ?? "")
    .replace(/[^A-Za-z0-9_\-.=&:]/g, "")
    .slice(0, 80)
    .replace(/&/g, ", ")
    .trim();
  return s;
}

/** De herkomst met de knop erachter, of alleen de herkomst als er geen bron is. */
export function herkomstMetBron(herkomst, bron) {
  const b = schoonBron(bron);
  return b ? `${herkomst} · ${b}` : herkomst;
}
