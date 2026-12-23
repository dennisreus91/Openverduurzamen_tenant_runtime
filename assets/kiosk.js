/* kiosk.js -- GEDEELD, hoort bij de runtime
 *
 * Dezelfde advies-app op de website en op een digitale zuil in de winkel.
 * Feature van de WoonWijzerWinkel (Dennis, 22 november 2026): de zuil
 * (crm.woonwijzerwinkel.nl/kiosk) toont het advies als een van de
 * categorieen; na het advies tikt de bezoeker op een maatregel en ziet hij de
 * maatregelpagina van de zuil, zonder op een adviseur te hoeven wachten.
 *
 * AANZETTEN
 * Geen tenantinstelling: de zuil opent de app met ?kanaal=kiosk in de URL.
 * Zonder die parameter doet dit script niets en is alles zoals op de website.
 * Het kanaal gaat met de aanvraag mee naar de report-api (`kanaal`), die de
 * maatregellinks van de zuil kiest (lib/maatregel_links.js daar,
 * report.maatregelLinks.kanalen in tenant.config.js).
 *
 * WAT HET OP DE ZUIL DOET
 * 1. Kanaal onthouden: ?kanaal=kiosk op de eerste pagina, daarna in
 *    sessionStorage, zodat een vervolgpagina van de app het ook weet.
 * 2. Schone start: bij binnenkomst via de zuil en na een tijd zonder aanraking
 *    wist het alles wat deze app in sessionStorage zette (adres, contact-
 *    gegevens) en begint opnieuw. De zuil is een openbaar scherm; de volgende
 *    bezoeker hoort niets van de vorige te zien.
 * 3. Maatregellinks: een tik op een maatregel in het rapport opent de pagina
 *    van de zuil in een venster over de app, met een grote knop "Terug naar uw
 *    advies". Het advies blijft staan. De pagina's van de zuil werken in een
 *    frame (ze zijn ervoor gemaakt), hun eigen knoppen (contact, offerte)
 *    blijven daarbinnen werken.
 *    Wil de zuil de pagina liever zelf tonen, dan opent hij de app met
 *    ?kanaal=kiosk&kioskLinks=ouder; dan stuurt dit script alleen een bericht
 *    naar de zuil: { type: "ov-kiosk-open", url, maatregel }.
 * 4. Andere externe links (bronvermeldingen, nieuw tabblad) doen op de zuil
 *    niets: daar is geen browser om verder te surfen.
 * 5. Aanraakvriendelijk: grotere knoppen, velden en keuzerondjes, en geen
 *    PDF-download (die zou op de schijf van de zuil belanden). In plaats daarvan
 *    (feedback WoonWijzerWinkel, 24 november 2026): de knop "Stuur dit rapport
 *    naar mijn e-mail". Die opent hetzelfde formulier als de download op de
 *    website, en de runtime mailt het snelle rapport als pdf naar het
 *    e-mailadres uit dat formulier (/api/lead, kanaal "kiosk").
 * 6. Aanraking melden aan de zuil ({ event: "kiosk-pause-timer" }, het bericht
 *    dat de zuil al kent van de woningscan), zodat hij niet midden in het
 *    advies naar het beginscherm springt.
 * 7. Alleen de route via het adres (Dennis, 23 november 2026). Het energielabel
 *    uploaden vraagt een pdf van mijnoverheid.nl, met DigiD; dat kan niet op de
 *    zuil. Het uploadvak, het "of" ertussen en de optienummers verdwijnen, en
 *    de intro noemt de upload niet meer. Op de website blijft alles staan.
 *
 * 8. De knop "Opnieuw beginnen" (Wouter, 18 december 2026) is weer weg (Dennis,
 *    19 december 2026): de bezoeker gaat terug door op een stap in de stappenbalk te
 *    tikken. window.OVKiosk.opnieuwBeginnen() bestaat nog voor de app en de zuil.
 *
 * 9. Keuzelijsten bij getallen (Dennis, 19 december 2026). Bij elk getal kiest de
 *    bezoeker uit een lijst; zo zijn ingevulde waarden ook te controleren. Vrije velden
 *    (postcode, huisnummer, toevoeging, e-mail) openen het toetsenbord van de zuil zelf.
 *    Een eigen toetsenbord op het scherm en de knop om zelf een getal te typen zijn op 19 december
 *    (avond) weer weggehaald op verzoek van Dennis.
 *
 * 10. Stilte: na 5 minuten zonder aanraking begint de app schoon opnieuw (was 4).
 *
 * Voor de app: window.OVKiosk.kanaal() geeft "kiosk" of "website".
 */
(function () {
  "use strict";

  var SLEUTEL = "ov_kanaal";
  var params;
  try {
    params = new URLSearchParams(window.location.search);
  } catch (_) {
    params = { get: function () { return null; } };
  }

  function bewaard() {
    try {
      return window.sessionStorage.getItem(SLEUTEL);
    } catch (_) {
      return null;
    }
  }

  var uitUrl = String(params.get("kanaal") || "").trim().toLowerCase();
  var KIOSK = uitUrl === "kiosk" || (uitUrl === "" && bewaard() === "kiosk");
  var LINKS_NAAR_OUDER = String(params.get("kioskLinks") || "").toLowerCase() === "ouder";
  var IDLE_SEC = Math.max(30, Math.min(3600, parseInt(params.get("kioskIdle"), 10) || 300));
  var BEGIN_URL = window.location.pathname + window.location.search;

  function wisSessie() {
    try {
      window.sessionStorage.clear();
    } catch (_) {}
  }

  if (KIOSK && uitUrl === "kiosk") {
    // Binnenkomst via de zuil: wat er nog stond is van de vorige bezoeker.
    wisSessie();
  }
  if (KIOSK) {
    try {
      window.sessionStorage.setItem(SLEUTEL, "kiosk");
      window.sessionStorage.setItem("ov_kiosk_begin", BEGIN_URL);
    } catch (_) {}
  }

  window.OVKiosk = {
    kanaal: function () {
      return KIOSK ? "kiosk" : "website";
    },
    actief: KIOSK,
  };

  if (!KIOSK || typeof document === "undefined") return;

  var ingebed = window.parent && window.parent !== window;
  function naarOuder(bericht) {
    if (!ingebed) return;
    try {
      window.parent.postMessage(bericht, "*");
    } catch (_) {}
  }

  // ---- 5. Aanraakvriendelijk ------------------------------------------------
  var CSS =
    "html.ov-kiosk{font-size:18px;-webkit-tap-highlight-color:transparent}" +
    "html.ov-kiosk body{overscroll-behavior:none;-webkit-user-select:none;user-select:none}" +
    "html.ov-kiosk input,html.ov-kiosk textarea{-webkit-user-select:text;user-select:text}" +
    "html.ov-kiosk button,html.ov-kiosk .btn,html.ov-kiosk select," +
    "html.ov-kiosk input:not([type=radio]):not([type=checkbox]):not([type=hidden]){min-height:56px;font-size:18px}" +
    "html.ov-kiosk input[type=radio],html.ov-kiosk input[type=checkbox]{width:26px!important;height:26px!important;margin-top:0!important}" +
    // Alleen een label om een keuzerondje of vinkje: een veldlabel boven een
    // invoerveld zou anders los van zijn veld komen te staan.
    "html.ov-kiosk label:has(> input[type=radio]),html.ov-kiosk label:has(> input[type=checkbox]){min-height:44px}" +
    "html.ov-kiosk .mid-maatregel-link{display:inline-block;padding:8px 0;font-weight:600}" +
    // 7. Geen label-upload (DigiD): alleen het adres. Met !important, want de
    // app zet het uploadvak zelf aan (hidden = false) als de tenant het heeft.
    "html.ov-kiosk [data-pdf-upload],html.ov-kiosk .intakeUpload,html.ov-kiosk .intakeOfScheiding," +
    "html.ov-kiosk .intakeOptie__merk{display:none!important}" +
    ".ov-kiosk-venster{position:fixed;inset:0;z-index:2147483000;background:#fff;display:flex;flex-direction:column}" +
    ".ov-kiosk-venster__balk{flex:none;display:flex;align-items:center;gap:12px;padding:12px 16px;background:var(--ov-kiosk-accent,#1f2a24);color:#fff}" +
    ".ov-kiosk-venster__terug{min-height:64px;padding:0 28px;font-size:20px;font-weight:700;border:0;border-radius:12px;" +
    "background:#fff;color:var(--ov-kiosk-accent,#1f2a24);cursor:pointer}" +
    ".ov-kiosk-venster__titel{font-size:18px;opacity:.85}" +
    ".ov-kiosk-venster iframe{flex:1;width:100%;border:0}" +
    // Tip boven de maatregelen en de vraag vóór het openen van een maatregel (Dennis, 22-12-2026).
    ".ov-kiosk-maatregeltip{display:flex;align-items:center;gap:10px;margin:0 0 14px;padding:12px 16px;border-radius:12px;" +
    "background:#fdecec;color:#8e080e;font-size:18px;font-weight:600;line-height:1.35}" +
    ".ov-kiosk-maatregeltip::before{content:'\\261D';font-size:24px}" +
    // Het vak staat bij de aangetikte maatregel en niet in het midden: de iframe groeit op de
    // zuil mee met de inhoud, dus "midden" kan ver buiten het scherm liggen.
    ".ov-kiosk-eerst{position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.45)}" +
    ".ov-kiosk-eerst__vak{position:absolute;left:50%;transform:translateX(-50%);background:#fff;border-radius:16px;" +
    "max-width:640px;width:calc(100% - 48px);box-sizing:border-box;padding:28px;box-shadow:0 20px 60px rgba(0,0,0,.3)}" +
    ".ov-kiosk-eerst__vak h2{margin:0 0 10px;font-size:24px}" +
    ".ov-kiosk-eerst__vak p{margin:0 0 20px;font-size:18px;line-height:1.45}" +
    ".ov-kiosk-eerst__knoppen{display:grid;grid-template-columns:1fr 1fr;gap:12px}" +
    ".ov-kiosk-eerst__knoppen button{min-height:60px;border-radius:12px;font-size:18px;font-weight:700;cursor:pointer;border:2px solid #db0d15}" +
    ".ov-kiosk-eerst__vol{background:#db0d15;color:#fff}" +
    ".ov-kiosk-eerst__licht{background:#fff;color:#b10a11}" +
    // 9. Keuzelijst bij een getal en het toetsenbord op het scherm.
    "html.ov-kiosk select.ov-kiosk-keuze{width:100%}" +
    // Groeit de iframe mee (website en zuil), dan scrolt alleen de pagina eromheen. Kan
    // de inhoud binnen de iframe toch een paar pixels schuiven (een veld dat focus krijgt),
    // dan verspringt het scherm bij de volgende hertekening; overflow:hidden voorkomt dat.
    "html.ov-kiosk.ov-kiosk--ingebed,html.ov-kiosk.ov-kiosk--ingebed body{overflow:hidden}";

  function zetStijl() {
    document.documentElement.classList.add("ov-kiosk");
    // embed.js zet ?groei=1 als het vak meegroeit met de inhoud (sinds 19-12-2026).
    if (ingebed && params.get("groei") === "1") document.documentElement.classList.add("ov-kiosk--ingebed");
    if (document.getElementById("ov-kiosk-stijl")) return;
    var st = document.createElement("style");
    st.id = "ov-kiosk-stijl";
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }
  zetStijl();

  // ---- 7. Intro zonder de upload --------------------------------------------
  function introZonderUpload() {
    var els = document.querySelectorAll(".intakeKop__uitleg");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      for (var n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 && /of upload het energielabel/i.test(n.nodeValue)) {
          n.nodeValue = n.nodeValue.replace(/,?\s*of upload het energielabel/i, "");
        }
      }
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", introZonderUpload);
  } else {
    introZonderUpload();
  }

  // ---- 3. Het venster met de maatregelpagina -------------------------------
  var venster = null;

  function sluitVenster() {
    if (!venster) return;
    venster.parentNode && venster.parentNode.removeChild(venster);
    venster = null;
    document.documentElement.style.overflow = "";
    aanraking();
  }

  function openVenster(url, titel) {
    sluitVenster();
    venster = document.createElement("div");
    venster.className = "ov-kiosk-venster";
    venster.setAttribute("role", "dialog");
    venster.setAttribute("aria-modal", "true");
    var balk = document.createElement("div");
    balk.className = "ov-kiosk-venster__balk";
    var terug = document.createElement("button");
    terug.type = "button";
    terug.className = "ov-kiosk-venster__terug";
    terug.textContent = "← Terug naar uw advies";
    terug.addEventListener("click", sluitVenster);
    var kop = document.createElement("span");
    kop.className = "ov-kiosk-venster__titel";
    kop.textContent = titel || "";
    balk.appendChild(terug);
    balk.appendChild(kop);
    var frame = document.createElement("iframe");
    frame.src = url;
    frame.title = titel || "Meer over deze maatregel";
    venster.appendChild(balk);
    venster.appendChild(frame);
    document.body.appendChild(venster);
    document.documentElement.style.overflow = "hidden";
    terug.focus();
    aanraking();
    // Groeit de iframe mee met het advies (de zuil sinds 19 december 2026, zonder eigen
    // scrollbalk), dan is "het scherm" van deze pagina de hele iframe, duizenden pixels
    // hoog. Het venster komt dan op het deel dat de bezoeker nu ziet.
    if (ingebed) {
      var dit = venster;
      vraagZicht(function (z) {
        if (!z || venster !== dit) return;
        if (z.top <= 1 && z.hoogte >= window.innerHeight - 1) return;
        dit.style.position = "absolute";
        dit.style.inset = "auto 0 auto 0";
        dit.style.top = Math.round(window.pageYOffset + z.top) + "px";
        dit.style.height = Math.round(z.hoogte) + "px";
      });
    }
  }

  // Welk deel van deze iframe staat in beeld? Dezelfde vraag als het contactvenster
  // stelt (contact_modal.js); de inbouwcode (embed.js) antwoordt met ov-zicht.
  var zichtWacht = null;
  window.addEventListener("message", function (e) {
    if (e.source !== window.parent || !e.data || typeof e.data !== "object") return;
    if (e.data.type === "ov-zicht" && zichtWacht) {
      var terug = zichtWacht;
      zichtWacht = null;
      var top = Number(e.data.top), hoogte = Number(e.data.hoogte);
      terug(isFinite(top) && isFinite(hoogte) && hoogte > 0 ? { top: top, hoogte: hoogte } : null);
    }
  });
  function vraagZicht(terug) {
    zichtWacht = terug;
    naarOuder({ type: "ov-zicht-vraag" });
    setTimeout(function () {
      if (zichtWacht === terug) {
        zichtWacht = null;
        terug(null);
      }
    }, 400);
  }

  function veiligeUrl(href) {
    try {
      var u = new URL(href, window.location.href);
      return u.protocol === "https:" ? u.toString() : null;
    } catch (_) {
      return null;
    }
  }

  document.addEventListener(
    "click",
    function (e) {
      var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
      if (!a) return;
      if (a.classList.contains("mid-maatregel-link")) {
        e.preventDefault();
        var url = veiligeUrl(a.getAttribute("href"));
        if (!url) return;
        var titel = (a.textContent || "").replace(/[↗›]/g, "").trim();
        var maatregel = a.getAttribute("data-maatregel") || "";
        vraagEerst(function () {
          if (LINKS_NAAR_OUDER && ingebed) {
            naarOuder({ type: "ov-kiosk-open", url: url, maatregel: maatregel, titel: titel });
          } else {
            openVenster(url, titel);
          }
        }, a);
        return;
      }
      // 4. Elke andere link die de app zou verlaten.
      var doel = veiligeUrl(a.getAttribute("href"));
      var extern = doel && new URL(doel).origin !== window.location.origin;
      if (a.target === "_blank" || extern) e.preventDefault();
    },
    true
  );

  // ---- 5a. Eerst het advies veiligstellen (Dennis, 22 december 2026) ---------
  // Voor de bezoeker een maatregel opent: zeg dat het advies niet bewaard blijft, en bied
  // eerst "Rapport mailen" en "Offertes aanvragen" aan. Heeft hij dat in dit bezoek al
  // gedaan, dan gaat de maatregel meteen open.
  var adviesVeilig = false;
  document.addEventListener("contact-lead-verstuurd", function (e) {
    var bron = (e && e.detail && e.detail.bron) || "";
    if (bron === "snel_rapport_download" || bron === "offerte_aanvraag" || bron === "scenario_keuze" ||
        bron === "volledig_rapport" || bron === "mid_report_full_cta") adviesVeilig = true;
  });
  function vraagEerst(doorgaan, bij) {
    if (adviesVeilig || typeof window.openContactModal !== "function") return doorgaan();
    var oud = document.querySelector(".ov-kiosk-eerst");
    if (oud) oud.remove();
    var laag = document.createElement("div");
    laag.className = "ov-kiosk-eerst";
    laag.setAttribute("role", "dialog");
    laag.setAttribute("aria-modal", "true");
    var vak = document.createElement("div");
    vak.className = "ov-kiosk-eerst__vak";
    var kop = document.createElement("h2");
    kop.textContent = "Eerst uw advies bewaren?";
    var tekst = document.createElement("p");
    tekst.textContent = "Uw advies wordt niet op de zuil bewaard: als u verder kijkt, kan het verdwijnen. " +
      "Mail eerst het rapport naar uzelf of vraag offertes aan; daarna kunt u de maatregelen rustig bekijken.";
    var rij = document.createElement("div");
    rij.className = "ov-kiosk-eerst__knoppen";
    function knop(label, klasse, actie) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = klasse;
      b.textContent = label;
      b.addEventListener("click", function () { laag.remove(); actie(); });
      rij.appendChild(b);
    }
    knop("Rapport mailen", "ov-kiosk-eerst__vol", function () { window.openContactModal("snel_rapport_download"); });
    knop("Offertes aanvragen", "ov-kiosk-eerst__vol", function () { window.openContactModal("offerte_aanvraag"); });
    knop("Toch naar de maatregel", "ov-kiosk-eerst__licht", doorgaan);
    knop("Terug naar het advies", "ov-kiosk-eerst__licht", function () {});
    vak.appendChild(kop);
    vak.appendChild(tekst);
    vak.appendChild(rij);
    laag.appendChild(vak);
    var boven = bij && bij.getBoundingClientRect ? bij.getBoundingClientRect().top - 160 : 80;
    vak.style.top = Math.max(16, Math.round(boven)) + "px";
    laag.addEventListener("click", function (ev) { if (ev.target === laag) laag.remove(); });
    document.body.appendChild(laag);
  }

  // De tip boven de maatregelen: "tik erop voor meer informatie" (Dennis, 22-12-2026).
  var TIP = "Tik op een maatregel voor meer informatie, producten en prijzen.";
  function zetMaatregeltip() {
    var link = document.querySelector(".mid-report .mid-maatregel-link");
    if (!link) return;
    var rapport = link.closest(".mid-report");
    if (!rapport || rapport.querySelector(".ov-kiosk-maatregeltip")) return;
    var blok = link;
    while (blok.parentElement && blok.parentElement !== rapport) blok = blok.parentElement;
    if (blok.parentElement !== rapport) return;
    var tip = document.createElement("div");
    tip.className = "ov-kiosk-maatregeltip";
    tip.textContent = TIP;
    rapport.insertBefore(tip, blok);
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(zetMaatregeltip).observe(document.documentElement, { childList: true, subtree: true });
  }

  // ---- 5b. Het snelle rapport per e-mail in plaats van als download --------
  // "PDF downloaden klinkt gek in de winkel, liever pdf mailen" (Wouter, 18 december 2026).
  var MAIL_KNOP = "Rapport mailen (pdf)";
  function hernoemDownloadknop() {
    var knoppen = document.querySelectorAll("[data-action=rapport-downloaden]");
    for (var i = 0; i < knoppen.length; i++) {
      if (knoppen[i].textContent !== MAIL_KNOP) knoppen[i].textContent = MAIL_KNOP;
    }
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(hernoemDownloadknop).observe(document.documentElement, { childList: true, subtree: true });
  }
  // Voor de app (mid_app.js) de klik pakt: altijd het formulier, ook als de gegevens in
  // dit bezoek al gegeven zijn. Elke keer dat de bezoeker tikt, wil hij een mail.
  document.addEventListener(
    "click",
    function (e) {
      var knop = e.target && e.target.closest ? e.target.closest("[data-action=rapport-downloaden]") : null;
      if (!knop) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (typeof window.openContactModal === "function") window.openContactModal("snel_rapport_download");
    },
    true
  );

  // ---- 2 en 6. Aanraking: de zuil wakker houden, en een schone start na stilte
  var laatsteMelding = 0;
  var stilTimer = null;

  function opnieuwBeginnen() {
    sluitVenster();
    wisSessie();
    var begin = BEGIN_URL;
    window.location.replace(begin.indexOf("kanaal=kiosk") >= 0 ? begin : "/?kanaal=kiosk");
  }

  function aanraking() {
    var nu = Date.now();
    if (nu - laatsteMelding > 10000) {
      laatsteMelding = nu;
      naarOuder({ event: "kiosk-pause-timer" });
    }
    if (stilTimer) clearTimeout(stilTimer);
    // In het venster ziet de app geen scrollen of tikken (andere site), dus daar
    // ruimer: wie een pagina leest, raakt het scherm niet altijd aan.
    stilTimer = setTimeout(opnieuwBeginnen, IDLE_SEC * 1000 * (venster ? 2 : 1));
  }

  ["pointerdown", "keydown", "input", "scroll", "touchstart"].forEach(function (ev) {
    document.addEventListener(ev, aanraking, { passive: true, capture: true });
  });
  aanraking();

  // Uit het venster komt ook aanraking (de zuilpagina meldt zich met
  // kiosk-navigate); die telt mee, anders wist de app zich terwijl iemand leest.
  window.addEventListener("message", function (e) {
    var d = e && e.data;
    if (venster && d && typeof d === "object" && d.type === "kiosk-navigate") aanraking();
  });

  // ---- 9. Keuzelijsten bij getallen ------------------------------------------
  // Een getal kiest de bezoeker uit een lijst (dat leest en controleert ook makkelijker);
  // vrije tekst gaat met het toetsenbord van de zuil. Alles werkt met dezelfde input- en
  // change-gebeurtenissen als typen,
  // dus de app hoeft niet te weten dat het van een lijst of van het scherm komt.
  var DIT_JAAR = new Date().getFullYear();
  function reeks(van, tot, stap) {
    var uit = [];
    if (stap > 0) for (var v = van; v <= tot; v += stap) uit.push(v);
    else for (var w = van; w >= tot; w += stap) uit.push(w);
    return uit;
  }
  function plus(a, b) { return a.concat(b); }
  // Per veld de waarden in de lijst. Een waarde die al in het veld staat (uit onze
  // bronnen of eerder gekozen) en niet in de lijst zit, komt er vanzelf bij.
  var KEUZELIJSTEN = {
    build_year: function () { return reeks(DIT_JAAR, 1850, -1); },
    floor_area_m2: function () { return plus(reeks(20, 250, 1), reeks(255, 500, 5)); },
    solar_panels_count: function () { return reeks(0, 60, 1); },
    aantal_bewoners: function () { return reeks(1, 8, 1); },
    eigen_gas_m3: function () { return plus(reeks(0, 3000, 50), reeks(3100, 6000, 100)); },
    eigen_stroom_kwh: function () { return plus(reeks(0, 8000, 100), reeks(8250, 15000, 250)); },
    eigen_teruglevering_kwh: function () { return plus(reeks(0, 8000, 100), reeks(8250, 15000, 250)); },
    max_budget_eur: function () { return reeks(1000, 50000, 500); },
    gemeentelijke_subsidie_eur: function () { return reeks(0, 10000, 100); },
    isolatiejaar: function () { return reeks(DIT_JAAR, 1950, -1); },
    dikte: function () { return reeks(0, 300, 10); },
  };
  var EENHEID = { floor_area_m2: " m²", eigen_gas_m3: " m³", eigen_stroom_kwh: " kWh", eigen_teruglevering_kwh: " kWh" };

  function sleutelVan(input) {
    if (input.hasAttribute("data-isolatiejaar")) return "isolatiejaar";
    if (input.hasAttribute("data-dikte")) return "dikte";
    return input.getAttribute("data-field") || "";
  }

  function meld(input, soort) {
    try {
      input.dispatchEvent(new Event(soort, { bubbles: true }));
    } catch (_) {}
  }

  function zetWaarde(input, waarde) {
    input.value = waarde;
    meld(input, "input");
    meld(input, "change");
  }

  function getal(v) {
    return Number(v).toLocaleString("nl-NL");
  }

  function maakKeuzelijst(input) {
    var sleutel = sleutelVan(input);
    var lijst = KEUZELIJSTEN[sleutel];
    if (!lijst) return;
    input.setAttribute("data-kiosk-keuze", "1");
    var waarden = lijst();
    var nu = String(input.value || "").trim();
    if (nu !== "" && isFinite(Number(nu)) && waarden.indexOf(Number(nu)) < 0) {
      waarden = waarden.concat([Number(nu)]).sort(function (a, b) {
        return waarden[0] > waarden[waarden.length - 1] ? b - a : a - b;
      });
    }
    var sel = document.createElement("select");
    sel.className = "ov-kiosk-keuze";
    var label = input.id ? document.querySelector('label[for="' + input.id + '"]') : null;
    var veldLabel = label || (input.parentNode && input.parentNode.querySelector && input.parentNode.querySelector("label"));
    if (veldLabel && veldLabel.textContent) sel.setAttribute("aria-label", veldLabel.textContent.replace(/\s+/g, " ").trim());
    var leeg = document.createElement("option");
    leeg.value = "";
    leeg.textContent = input.getAttribute("placeholder") ? "Kies (" + input.getAttribute("placeholder").toLowerCase() + ")" : "Kies";
    sel.appendChild(leeg);
    var eenheid = EENHEID[sleutel] || "";
    var jaartal = sleutel === "build_year" || sleutel === "isolatiejaar";
    for (var i = 0; i < waarden.length; i += 1) {
      var o = document.createElement("option");
      o.value = String(waarden[i]);
      o.textContent = (jaartal ? String(waarden[i]) : getal(waarden[i])) + eenheid;
      if (nu !== "" && Number(nu) === waarden[i]) o.selected = true;
      sel.appendChild(o);
    }
    if (input.disabled) sel.disabled = true;
    sel.addEventListener("change", function () {
      zetWaarde(input, sel.value);
    });
    input.parentNode.insertBefore(sel, input);
    input.style.display = "none";
  }

  // Elk invoerveld dat de app (opnieuw) tekent: getallen met een lijst, en geen
  // systeemtoetsenbord. Eén keer per veld (data-kiosk-klaar).
  function bewerkVelden() {
    var velden = document.querySelectorAll("input,textarea");
    for (var i = 0; i < velden.length; i += 1) {
      var el = velden[i];
      if (el.hasAttribute("data-kiosk-klaar")) continue;
      var t = (el.getAttribute("type") || "text").toLowerCase();
      if (el.tagName === "INPUT" && ["text", "email", "tel", "number", "search", "url"].indexOf(t) < 0) continue;
      el.setAttribute("data-kiosk-klaar", "1");
      el.setAttribute("autocomplete", "off");
      if (t === "number" && !(el.closest && el.closest(".contactModal"))) maakKeuzelijst(el);
    }
  }

  var gepland = false;
  function plan() {
    if (gepland) return;
    gepland = true;
    setTimeout(function () {
      gepland = false;
      bewerkVelden();
    }, 30);
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(plan).observe(document.documentElement, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bewerkVelden);
  else bewerkVelden();


  window.OVKiosk.sluitVenster = sluitVenster;
  window.OVKiosk.opnieuwBeginnen = opnieuwBeginnen;
})();
