// lib/pdf_opmaak.js
//
// Gedeelde opmaak voor de pdf's van het snelle rapport (Dennis, 30 december 2026).
//
// 1. NIETS HALVERWEGE AFGEKAPT. "Op alle rapporten van 1 of meerdere scenario's moeten de
//    scenario's overzichtelijk op de pagina passen, niet halverwege afgekapt. Ook andere
//    secties liever op de volgende pagina vervolgd dan afgesneden." Elk omhulsel (de leadmail-
//    pdf in index.js, losRapportHtml, labelaarPdfHtml) neemt daarom dezelfde regels op: een
//    scenariokaart, een sectie van het rapport, een rij of alinea breekt niet over twee
//    pagina's. Is één blok hoger dan een hele pagina, dan breekt de renderer het toch; dat
//    kan niet anders, en het gebeurt dan aan het begin van een nieuwe pagina.
//
// 2. ÉÉN SCENARIO. Kiest de bezoeker bij Rapport mailen één scenario, dan bevat de pdf alleen
//    die kaart (keuze 30-12, terug te draaien). alleenScenario() haalt de andere kaarten uit de
//    html van het rapport zoals de report-api hem maakt (lib/mid_renderer.js: elke kaart is een
//    <article class="mid-kaart">, zonder geneste articles).

/** De regels tegen afkappen. `binnen` is de selector van het omhulsel om het rapport. */
export function nietAfkappenCss(binnen = "") {
  const b = binnen ? `${binnen} ` : "";
  const blokken = [
    `${b}.mid-report > *:not(.mid-kaarten)`,
    `${b}.mid-kaart`,
    `${b}.mid-mobile-card`,
    `${b}.mid-grid`,
    `${b}.mid-label-chip`,
    `${b}.mid-kerngegevens`,
    `${b}.mid-kerngegevens-item`,
    `${b}.mid-toelichting`,
    `${b}.ovVervolgWww`,
    `${b}.mid-report table`,
    `${b}.mid-report tr`,
    `${b}.mid-report li`,
    `${b}.mid-report p`,
  ].join(",");
  const koppen = [1, 2, 3, 4].map((n) => `${b}.mid-report h${n}`).join(",");
  return `${blokken}{break-inside:avoid;page-break-inside:avoid}
${koppen}{break-after:avoid;page-break-after:avoid}
${b}.mid-report p{orphans:3;widows:3}`;
}

const KAART = /<article class="mid-kaart"[\s\S]*?<\/article>/g;

/** Het aantal scenariokaarten in het rapport (0 bij de tabelweergave). */
export function aantalKaarten(rapportHtml) {
  return (String(rapportHtml || "").match(KAART) || []).length;
}

/**
 * De kaarten naast elkaar, ook op papierbreedte: het rapport zet ze onder de 900 pixels onder
 * elkaar (mid_renderer.js), en dan staat in een liggende pdf één kaart per pagina. Hooguit drie
 * kolommen; bij twee scenario's twee.
 */
export function kaartenNaastElkaarCss(binnen, rapportHtml) {
  const n = Math.min(3, Math.max(1, aantalKaarten(rapportHtml) || 3));
  return `${binnen} .mid-report .mid-kaarten{grid-template-columns:repeat(${n},minmax(0,1fr))!important}`;
}

/**
 * Het rapport met alleen de kaart op plek `nr` (0, 1, 2 ...). Geeft null als die kaart er niet
 * is: dan maakt de aanroeper de pdf met alle kaarten, liever dat dan een lege pagina.
 */
export function alleenScenario(rapportHtml, nr) {
  const html = String(rapportHtml || "");
  const kaarten = html.match(KAART) || [];
  if (!Number.isInteger(nr) || nr < 0 || nr >= kaarten.length) return null;
  let i = 0;
  return html
    .replace(KAART, (kaart) => (i++ === nr ? kaart : ""))
    // De kop telt de richtingen ("3 kansrijke verduurzamingsrichtingen voor deze woning."); met
    // één kaart klopt dat getal niet meer.
    .replace(/\d+ kansrijke verduurzamingsrichting(?:en)? voor deze woning\./, "Het scenario dat u koos voor deze woning.")
    .replace(/\d+ scenario(?:'s)? met /, "Het scenario dat u koos, met ");
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * Het omhulsel van de pdf bij de leadmail en Rapport mailen (staand A4, het rapport 920 px breed
 * en verkleind). Stond tot 30-12 midden in index.js; hier zodat de proef-pdf's en de tests
 * hetzelfde omhulsel gebruiken.
 */
export function leadPdfHtml({ adres, rawHtml }) {
  const pageBgMatch = rawHtml.match(/class="mid-report"[^>]*style="[^"]*background:\s*(#[0-9a-fA-F]{3,8})/);
  const pageBg = pageBgMatch ? pageBgMatch[1] : "#fafbfc";
  const standalone = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Mid-rapport — ${esc(adres || "")}</title>
<style>
@page { size: A4; margin: 0; }
html, body { margin: 0; padding: 0; background: ${pageBg}; }
.rapport .mid-report .mid-grid { display: grid !important; }
.rapport .mid-report .mid-mobile-stack { display: none !important; }
.rapport .mid-report .mid-header { flex-direction: row !important; }
.rapport .mid-report .mid-label-chip { min-width: 200px !important; display: block !important; }
/* Rapport vult exact de A4-breedte (794/920 = 0.863): volledige bleed,
   geen achtergrondstrook naast het rapport (gaf een zichtbare naad
   met schaduwcascade van de kaarten). Hoogte blijft ruim op één A4. */
.rapport { width: 920px; zoom: 0.863; }
.rapport .mid-report > * { max-width: 100% !important; }
.rapport .mid-report {
  border-radius: 0 !important;
  border: 0 !important;
  padding: 26px 30px !important;
  box-shadow: none !important;
  box-sizing: border-box;
}
/* Schaduw van de grote sectie-kaarten uit in print: de gradient loopt
   de paginarand in en mengt daar met de achtergrondkleur (de
   "overlappende grijze vlakken"). Rand + radius blijven staan. */
.rapport .mid-report .mid-grid,
.rapport .mid-report .mid-kerngegevens,
.rapport .mid-report .mid-footer,
.rapport .mid-report .mid-label-chip { box-shadow: none !important; }
/* CTA/bestelblok ("Bestel volledig rapport €30") hoort op de site,
   niet in de lead-PDF naar de Woonwijzerwinkel. Bron- en disclaimer-
   regels eronder blijven staan. */
.rapport .mid-report .mid-footer { display: none !important; }
.rapport .mid-header, .rapport .mid-grid, .rapport .mid-kerngegevens { break-inside: avoid; }
.rapport h1, .rapport h2, .rapport h3 { break-after: avoid; }
${nietAfkappenCss(".rapport")}
</style>
</head><body><div class="rapport">${rawHtml}</div></body></html>`;
  return standalone;
}

export default { nietAfkappenCss, alleenScenario, leadPdfHtml, aantalKaarten, kaartenNaastElkaarCss };
