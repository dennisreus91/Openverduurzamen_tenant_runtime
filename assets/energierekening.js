/* energierekening.js -- GEDEELD, hoort bij de runtime
 *
 * Het blok waarin de bewoner zijn aantal huisgenoten en zijn eigen
 * jaarverbruik invult, met de links naar het verbruiksoverzicht van de
 * leveranciers erbij.
 *
 * WAAROM DIT BESTAAT, EN WAAROM GEDEELD
 * Het aantal bewoners is het enige gegeven dat de verbruiksschatting nodig
 * heeft en dat geen enkele bron over een woning weet. Gas hangt aan de woning,
 * stroom aan het huishouden: over 1 tot 5+ personen loopt stroom +115% en gas
 * +7 tot +55%, terwijl gas bij een gelijk huishouden een factor 2,8 verschilt
 * tussen een appartement en een vrijstaande woning. Daarom staat het hier als
 * veld en het woningtype niet -- dat weten we al.
 *
 * Het eigen jaarverbruik is de enige route naar een getal dat van DEZE bewoner
 * is. Binnen een vergelijkbare groep woningen loopt het gasverbruik een factor
 * twee tot drie uiteen, dus een gemiddelde is een goede schatting en geen
 * uitspraak over een huishouden.
 *
 * Gedeeld, om dezelfde reden als contact_modal.js: anders staat dit in vier
 * kopieen die uit elkaar lopen. De runtime serveert dit bestand op
 * /assets/energierekening.js zodra een tenant geen eigen kopie heeft.
 *
 * DE LINKS, EN WAT ZE EERLIJK BELOVEN
 * Een niet-ingelogde diepe link landt in de praktijk op het inlogscherm of op
 * het dashboard, niet op de verbruikspagina zelf. Daarom staat er een regel
 * bij over WAT de bewoner zoekt: jaarverbruik gas in m3, stroom in kWh,
 * teruglevering in kWh. Zonder die regel is de link een belofte die hij niet
 * nakomt.
 *
 * Zulke links verrotten. Daarom is er per leverancier een terugval op de
 * homepage, en mag een kapotte link nooit een harde fout geven.
 *
 * NOOIT INLOGGEGEVENS IN ONZE TOOL. De link gaat naar de site van de
 * leverancier, in een nieuw tabblad. Dat lijkt vanzelfsprekend, maar het staat
 * hier zodat niemand het later "handiger" maakt.
 *
 * EERST DE KEUZE, DAN DE VELDEN (10 november 2026)
 * De drie verbruiksvelden stonden altijd in beeld en leken verplicht, terwijl
 * de meeste mensen die cijfers niet bij de hand hebben. Nu kiest de bewoner
 * eerst: een schatting, of zijn eigen verbruik. Bij een schatting vragen wij
 * alleen het aantal bewoners; bij een eigen opgave de drie getallen van de
 * jaarafrekening.
 *
 * En een waarschuwing die er niet stond: gaat het om een woning die de
 * bezoeker wil KOPEN, dan hoort zijn eigen jaarverbruik bij zijn huidige
 * woning en niet bij deze. Dan is de schatting beter. Zonder die zin vult een
 * koper zijn eigen rekening in en rekent het rapport met het verkeerde huis.
 *
 * DE OMSCHAKELING ZIT IN DIT BESTAND, met een gedelegeerde listener op
 * document. Niet in de vier tenant-apps: die tekenen dit blok als string en
 * zouden elk hun eigen omschakeling krijgen -- vier kopieen die uiteenlopen,
 * precies waarom dit bestand bestaat. Het veld `verbruik_bron` staat in
 * VELDEN, dus de bestaande invoerafhandeling van elke app slaat hem op zonder
 * dat daar iets hoeft te veranderen.
 */
(function () {
  "use strict";

  // Alfabetisch, met het vaste adres dat naar de inlogpagina van de
  // leverancier leidt. Niet de inlogpagina zelf: die adressen dragen
  // sessiewaarden (state, nonce, code_challenge, sessionDataKey) die verlopen
  // en bij een andere bezoeker een foutmelding geven. Elk adres hieronder is op
  // 28-12-2026 in een browser gevolgd tot het inlogscherm (Dennis, met de lijst
  // van inlogpagina's). NLE en Zonneplan zijn er op zijn verzoek af.
  // Geen uitputtende lijst: de regel eronder zegt wat je zoekt als je
  // leverancier er niet bij staat.
  var LEVERANCIERS = [
    { naam: "Budget Energie", url: "https://accounts.budgetthuis.nl/inloglink-aanvragen" },
    { naam: "Eneco", url: "https://www.eneco.nl/mijn-eneco/" },
    { naam: "Engie", url: "https://www.engie.nl/mijnengie" },
    { naam: "Essent", url: "https://www.essent.nl/mijnessent" },
    { naam: "Greenchoice", url: "https://mijn.greenchoice.nl/" },
    { naam: "Oxxio", url: "https://www.oxxio.nl/mijn-oxxio/" },
    { naam: "Vandebron", url: "https://mijn.vandebron.nl/" },
    { naam: "Vattenfall", url: "https://www.vattenfall.nl/mijn-vattenfall/" },
  ];

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function nummerveld(veld, label, plaatshouder, waarde, uit, fout, verplicht) {
    return (
      '<div class="wizardField' + (fout ? " hasError" : "") + '">' +
      "<label>" + esc(label) + (verplicht ? ' <span class="req" aria-hidden="true">*</span>' : "") + "</label>" +
      '<input data-field="' + veld + '" type="number" min="0" step="1" inputmode="numeric"' +
      ' value="' + esc(waarde == null ? "" : waarde) + '"' + (uit ? " disabled" : "") +
      ' placeholder="' + esc(plaatshouder) + '" />' +
      (fout ? '<div class="wizardError">' + esc(fout) + "</div>" : "") +
      "</div>"
    );
  }

  function keuzeveld(waarde, uit) {
    var opties = [
      { waarde: "schatting", label: "Een schatting", hulp: "Op basis van gemeten verbruik van vergelijkbare woningen (CBS)." },
      { waarde: "eigen", label: "Mijn eigen verbruik", hulp: "De drie getallen van uw jaarafrekening." },
    ];
    // Zonder keuze staat "schatting" aan: dat is wat er gebeurt als je niets
    // invult, en een voorselectie die iets anders belooft dan de uitkomst is
    // erger dan geen voorselectie.
    var gekozen = waarde === "eigen" ? "eigen" : "schatting";

    // TWEE STIJLREGELS VAN DE TENANTS BREKEN DIT BLOK, en daarom staan er
    // inline stijlen op de radio en op elke span. Live gezien bij de
    // WoonWijzerWinkel op 10 november 2026:
    //
    //   input, select, textarea { width:100%; height:44px; padding:0 13px;
    //                             border:1px solid ...; border-radius: ... }
    //     -> de radioknop werd een vak van 811 bij 44 pixels, met het rondje
    //        midden op de regel en de tekst ver naar rechts geduwd.
    //
    //   label .req, .wizardField legend span, .wizardField label span
    //                           { color: var(--brand); font-weight:600 }
    //     -> bedoeld voor het sterretje bij een verplicht veld, maar het
    //        kleurde de hele optietekst merkrood en vet.
    //
    // Inline wint van een stylesheetregel zonder !important, dus dit is de
    // kortste weg die in alle vier de tenants werkt. Haal ze niet weg zonder
    // in een echte browser te kijken: in een DOM-shim ziet het er goed uit.
    var RADIO =
      "width:16px;height:16px;flex:none;min-width:0;padding:0;margin:3px 0 0 0;" +
      "border:0;border-radius:0;box-shadow:none";
    return (
      '<div class="wizardField" data-verbruik-keuze style="grid-column:1/-1">' +
      "<label>Rekenen wij met een schatting of met uw eigen verbruik?</label>" +
      opties
        .map(function (o) {
          return (
            '<label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0;font-weight:400;cursor:pointer">' +
            '<input type="radio" name="verbruik_bron" data-field="verbruik_bron" value="' + o.waarde + '"' +
            (o.waarde === gekozen ? " checked" : "") + (uit ? " disabled" : "") +
            ' style="' + RADIO + '" />' +
            '<span style="color:inherit;font-weight:400">' +
            '<strong style="color:inherit;font-weight:600">' + esc(o.label) + "</strong><br/>" +
            '<span class="wizardHelp" style="color:inherit;opacity:.72;font-weight:400">' + esc(o.hulp) + "</span></span>" +
            "</label>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  /** De groepen omschakelen op de gekozen bron. */
  function pasKeuzeToe(sectie) {
    if (!sectie) return;
    var radio = sectie.querySelector('input[name="verbruik_bron"]:checked');
    var eigen = Boolean(radio) && radio.value === "eigen";
    var groepen = sectie.querySelectorAll("[data-verbruik-groep]");
    for (var i = 0; i < groepen.length; i += 1) {
      var hoort = groepen[i].getAttribute("data-verbruik-groep") === (eigen ? "eigen" : "schatting");
      groepen[i].style.display = hoort ? "" : "none";
    }
    toonGedeeld(sectie);
  }

  // ---------------------------------------------------------------------------
  // GAS EN STROOM VOORINVULLEN BIJ EEN SCHATTING (WoonWijzerWinkel, 21 december 2026)
  //
  // Alleen als de tenant blokHtml({ voorinvullen: true }) vraagt. Bij "een schatting" is het
  // aantal bewoners dan verplicht. Zodra het is ingevuld, vragen wij de schatting op
  // (/api/verbruik/schatting, dezelfde CBS-cel als de doorrekening) en vullen wij gas en
  // stroom daarmee in. De bewoner kan ze aanpassen; de getallen in het formulier zijn
  // daarna leidend (verbruik_nagekeken, zie lib/cbs_verbruik.js van de report-api).
  // ---------------------------------------------------------------------------
  var gegevensBron = null;
  var GEEN_SCHATTING = "Er kon geen schatting worden gemaakt. Vul het verbruik zelf in, of laat het leeg.";

  function bewonersVan(sectie) {
    var veld = sectie && sectie.querySelector('[data-field="aantal_bewoners"]');
    var n = veld ? parseInt(veld.value, 10) : NaN;
    return n >= 1 ? n : null;
  }

  function toonGedeeld(sectie) {
    if (!sectie) return;
    var gedeeld = sectie.querySelector("[data-verbruik-gedeeld]");
    if (!gedeeld) return;
    var radio = sectie.querySelector('input[name="verbruik_bron"]:checked');
    var eigen = Boolean(radio) && radio.value === "eigen";
    gedeeld.style.display = eigen || bewonersVan(sectie) ? "" : "none";
    var uitleg = gedeeld.querySelector("[data-schatting-status]");
    if (uitleg) uitleg.style.display = eigen ? "none" : "";
  }

  function zet(veld, waarde) {
    if (!veld) return;
    veld.value = waarde == null ? "" : String(waarde);
    veld.dispatchEvent(new Event("input", { bubbles: true }));
    // Op de zuil staat er een keuzelijst voor het veld (assets/kiosk.js): die moet de
    // nieuwe waarde ook tonen, ook als die niet in de lijst stond.
    var lijst = veld.previousElementSibling;
    if (lijst && lijst.tagName === "SELECT" && lijst.classList.contains("ov-kiosk-keuze")) {
      var w = veld.value;
      var bestaat = Array.prototype.some.call(lijst.options, function (o) { return o.value === w; });
      if (w !== "" && !bestaat) {
        var o = document.createElement("option");
        o.value = w;
        o.textContent = Number(w).toLocaleString("nl-NL") + (veld.getAttribute("data-field") === "eigen_gas_m3" ? " m³" : " kWh");
        var na = Array.prototype.find.call(lijst.options, function (x) { return x.value !== "" && Number(x.value) > Number(w); });
        lijst.insertBefore(o, na || null);
      }
      lijst.value = w;
    }
  }

  var wachtrij = null;
  function vraagSchatting(sectie) {
    if (!sectie || !sectie.querySelector("[data-verbruik-gedeeld]")) return;
    var bewoners = bewonersVan(sectie);
    toonGedeeld(sectie);
    if (!bewoners) return;
    var gegevens = {};
    try { gegevens = (typeof gegevensBron === "function" ? gegevensBron() : gegevensBron) || {}; } catch (_) { gegevens = {}; }
    var body = Object.assign({}, gegevens, { aantal_bewoners: bewoners });
    var status = sectie.querySelector("[data-schatting-status]");
    if (status) status.textContent = "Schatting ophalen…";
    fetch("/api/verbruik/schatting", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ confirmed_data: body }),
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (uit) {
        // De app kan het blok intussen opnieuw getekend hebben (bijvoorbeeld als een
        // foutmelding verdwijnt): dan horen de waarden in het nieuwe blok.
        if (!sectie.isConnected) {
          sectie = document.querySelector("[data-energierekening]") || sectie;
          status = sectie.querySelector("[data-schatting-status]");
          toonGedeeld(sectie);
        }
        if (!uit) { if (status) status.textContent = GEEN_SCHATTING; return; }
        zet(sectie.querySelector('[data-verbruik-gedeeld] [data-field="eigen_gas_m3"]'), uit.gas_m3);
        zet(sectie.querySelector('[data-verbruik-gedeeld] [data-field="eigen_stroom_kwh"]'), uit.stroom_kwh);
        zet(sectie.querySelector('[data-field="verbruik_nagekeken"]'), "ja");
        if (status) {
          status.textContent = "Geschat voor " + bewoners + (bewoners === 1 ? " bewoner" : " bewoners") +
            " in een vergelijkbare woning. Klopt het verbruik niet, pas het dan aan.";
        }
      })
      .catch(function () { if (status) status.textContent = GEEN_SCHATTING; });
  }

  // Een gedelegeerde listener, en hij overleeft het hertekenen van het blok.
  // `change` en niet `input`: een radio stuurt beide, en change is de
  // gebeurtenis die ook bij toetsenbordgebruik precies een keer komt.
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("change", function (e) {
      var t = e && e.target;
      if (!t || t.name !== "verbruik_bron") return;
      var sectie = t.closest ? t.closest("[data-energierekening]") : null;
      pasKeuzeToe(sectie);
      // Terug naar de schatting: opnieuw schatten. Naar het eigen verbruik: dan zijn het de
      // getallen van de jaarafrekening, niet meer een nagekeken schatting.
      if (sectie && sectie.querySelector("[data-verbruik-gedeeld]")) {
        if (t.value === "eigen") zet(sectie.querySelector('[data-field="verbruik_nagekeken"]'), "");
        else vraagSchatting(sectie);
      }
    });
    // Het aantal bewoners: even wachten tot de bewoner klaar is met typen of kiezen.
    var opBewoners = function (e) {
      var t = e && e.target;
      if (!t || !t.getAttribute || t.getAttribute("data-field") !== "aantal_bewoners") return;
      var sectie = t.closest ? t.closest("[data-energierekening]") : null;
      if (!sectie || !sectie.querySelector("[data-verbruik-gedeeld]")) return;
      clearTimeout(wachtrij);
      wachtrij = setTimeout(function () {
        vraagSchatting(sectie.isConnected ? sectie : document.querySelector("[data-energierekening]"));
      }, 400);
    };
    document.addEventListener("input", opBewoners);
    document.addEventListener("change", opBewoners);
  }

  /**
   * Het hele blok.
   *
   * @param {object} opties
   * @param {object} opties.waarden     wizardState.confirmed_data
   * @param {boolean} opties.alleenLezen
   * @returns {string} HTML
   */
  function blokHtml(opties) {
    var o = opties || {};
    var d = o.waarden || {};
    var uit = Boolean(o.alleenLezen);
    var eigenGekozen = d.verbruik_bron === "eigen";
    var voorinvullen = o.voorinvullen === true;
    var fouten = o.fouten || {};
    var metBewoners = Number(d.aantal_bewoners) >= 1;
    if (voorinvullen) gegevensBron = o.gegevens || o.waarden || null;
    // De zuil in de winkel (assets/kiosk.js zet window.OVKiosk), of expliciet meegegeven.
    var zuil = o.zuil === true || (o.zuil !== false && Boolean(window.OVKiosk && window.OVKiosk.actief));

    var lijst = LEVERANCIERS.map(function (l) {
      return (
        '<li><a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">' +
        esc(l.naam) + "</a></li>"
      );
    }).join("");

    return (
      '<section class="wizardSection" data-energierekening>' +
      '<div class="wizardSectionHeader">' +
      '<h3 class="wizardSectionTitle">Uw huishouden en uw energierekening</h3>' +
      (voorinvullen ? "" : '<span class="wizardSectionMeta">Optioneel</span>') +
      "</div>" +
      '<p class="wizardSectionHelp">' +
      // Tekst Dennis 23-12-2026: de kopersregel staat hier, niet meer onder de keuze.
      "Wij rekenen met een schatting op basis van vergelijkbare woningen, of met uw eigen " +
      // 28-12-2026 (Dennis): de zin over de factor twee tot drie is weg, in alle tenants en chats.
      "jaarverbruik. Gaat het om een woning die u wilt kopen? Kies dan de schatting." +
      "</p>" +
      '<div class="wizardGrid">' +
      keuzeveld(d.verbruik_bron, uit) +
      // Het aantal bewoners hoort bij de SCHATTING: het is het enige gegeven
      // dat geen bron over een woning weet, en bij een eigen opgave niet meer
      // nodig. Gas hangt aan de woning, stroom aan het huishouden.
      (voorinvullen
        ? '<div data-verbruik-groep="schatting"' + (eigenGekozen ? ' style="display:none"' : "") + ">" +
          nummerveld("aantal_bewoners", "Aantal bewoners", "Bijvoorbeeld 3", d.aantal_bewoners, uit, fouten.aantal_bewoners, true) +
          '<input type="hidden" data-field="verbruik_nagekeken" value="' + esc(d.verbruik_nagekeken || "") + '" />' +
          "</div>" +
          // Gas en stroom: bij de schatting vooringevuld en aan te passen, bij het eigen
          // verbruik de getallen van de jaarafrekening. Eén paar velden voor beide.
          '<div data-verbruik-gedeeld style="grid-column:1/-1' + (eigenGekozen || metBewoners ? "" : ";display:none") + '">' +
          '<p class="wizardHelp" data-schatting-status style="margin:0 0 8px' + (eigenGekozen ? ";display:none" : "") + '">' +
          (metBewoners && !eigenGekozen ? "Geschat voor " + esc(d.aantal_bewoners) + " bewoner(s) in een vergelijkbare woning. Klopt het verbruik niet, pas het dan aan." : "") +
          "</p>" +
          '<div class="wizardGrid">' +
          nummerveld("eigen_gas_m3", "Gasverbruik per jaar (m³)", "Bijvoorbeeld 1100", d.eigen_gas_m3, uit) +
          nummerveld("eigen_stroom_kwh", "Stroomverbruik per jaar (kWh)", "Bijvoorbeeld 2900", d.eigen_stroom_kwh, uit) +
          "</div>" +
          "</div>" +
          '<div data-verbruik-groep="eigen" style="grid-column:1/-1' + (eigenGekozen ? "" : ";display:none") + '">' +
          '<div class="wizardGrid">' +
          nummerveld("eigen_teruglevering_kwh", "Teruglevering per jaar (kWh)", "Bijvoorbeeld 2400", d.eigen_teruglevering_kwh, uit) +
          "</div>" +
          "</div>"
        : '<div data-verbruik-groep="schatting"' + (eigenGekozen ? ' style="display:none"' : "") + ">" +
          nummerveld("aantal_bewoners", "Aantal bewoners", "Bijvoorbeeld 3", d.aantal_bewoners, uit) +
          // Leeg zonder voorinvullen; staat er zodat elk veld uit VELDEN een invoerveld heeft.
          '<input type="hidden" data-field="verbruik_nagekeken" value="" />' +
          "</div>" +
          '<div data-verbruik-groep="eigen" style="grid-column:1/-1' + (eigenGekozen ? "" : ";display:none") + '">' +
          '<div class="wizardGrid">' +
          nummerveld("eigen_gas_m3", "Gasverbruik per jaar (m³)", "Bijvoorbeeld 1100", d.eigen_gas_m3, uit) +
          nummerveld("eigen_stroom_kwh", "Stroomverbruik per jaar (kWh)", "Bijvoorbeeld 2900", d.eigen_stroom_kwh, uit) +
          nummerveld("eigen_teruglevering_kwh", "Teruglevering per jaar (kWh)", "Bijvoorbeeld 2400", d.eigen_teruglevering_kwh, uit) +
          "</div>" +
          "</div>") +
      "</div>" +
      // De stijl staat hier en niet in mid_styles.css, om dezelfde reden als
      // de HTML: vier kopieen van een stijlblad lopen uiteen. Het is weinig,
      // en het leunt verder op de bestaande wizard-klassen.
      '<div data-verbruik-groep="eigen"' + (eigenGekozen ? "" : ' style="display:none"') + '>' +
      '<details class="energierekeningHulp" style="margin-top:10px">' +
      '<summary style="cursor:pointer;font-size:14px;color:inherit">Waar vind ik dit?</summary>' +
      '<p class="wizardHelp">' +
      "Op uw jaarafrekening of in de app van uw energieleverancier. U zoekt drie getallen: " +
      "<strong>gas in m³</strong>, <strong>stroom in kWh</strong> en, als u zonnepanelen hebt, " +
      "<strong>teruglevering in kWh</strong>. Hebt u geen gasaansluiting, vul dan 0 in bij gas." +
      "</p>" +
      // OP DE ZUIL GEEN LINKS NAAR DE LEVERANCIERS (Dennis, 19 december 2026): inloggen
      // bij een energieleverancier kan en hoort niet op een scherm in de winkel. Een
      // eigen zin over waar het verbruik staat is ook weg: de alinea hierboven zegt het al.
      (zuil
        ? ""
        : '<ul class="energierekeningLinks" style="columns:2;column-gap:24px;margin:8px 0;padding-left:18px;font-size:14px;line-height:1.9">' +
          lijst +
          "</ul>" +
          '<p class="wizardHelp">' +
          "Staat uw leverancier er niet bij? Zoek in uw eigen account op &lsquo;jaarverbruik&rsquo;, " +
          "&lsquo;jaarafrekening&rsquo; of &lsquo;verbruiksoverzicht&rsquo;. " +
          "U logt in op de site van uw leverancier, nooit bij ons." +
          "</p>") +
      "</details>" +
      "</div>" +
      "</section>"
    );
  }

  /** De velden die dit blok beheert. Voor de invoerafhandeling in mid_app.js. */
  // `verbruik_bron` staat hier bewust bij: elke tenant-app spreidt deze lijst
  // in haar invoerafhandeling, dus zo wordt de keuze opgeslagen zonder dat er
  // in vier apps iets hoeft te veranderen.
  // verbruik_nagekeken: alleen gevuld bij het voorinvullen (zie vraagSchatting).
  var VELDEN = ["verbruik_bron", "aantal_bewoners", "eigen_gas_m3", "eigen_stroom_kwh", "eigen_teruglevering_kwh", "verbruik_nagekeken"];

  /** Bij voorinvullen: de foutmelding als het aantal bewoners nodig is en ontbreekt, anders "". */
  function bewonersFout(waarden) {
    var d = waarden || {};
    if (d.verbruik_bron === "eigen") return "";
    return parseInt(d.aantal_bewoners, 10) >= 1 ? "" : "Vul het aantal bewoners in: daarop is de schatting van het verbruik gebaseerd.";
  }

  window.OVEnergierekening = { blokHtml: blokHtml, VELDEN: VELDEN, LEVERANCIERS: LEVERANCIERS, bewonersFout: bewonersFout };
})();
