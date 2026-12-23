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
