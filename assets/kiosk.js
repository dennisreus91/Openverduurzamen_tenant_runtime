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
 * 9. Geen toetsenbord aan de zuil (Dennis, 19 december 2026). Bij elk getal een
 *    keuzelijst (zo zijn ingevulde waarden ook te controleren), met "Zelf een getal
 *    typen" als uitweg. Postcode, huisnummer, toevoeging, e-mail en andere vrije velden
 *    krijgen een toetsenbord op het scherm, direct onder het veld (geen vast paneel:
 *    op de zuil groeit de iframe mee en scrolt de pagina eromheen, dan staat een vast
 *    paneel buiten beeld). inputmode="none" houdt een toetsenbord van het systeem weg.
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
    // 9. Keuzelijst bij een getal en het toetsenbord op het scherm.
    "html.ov-kiosk select.ov-kiosk-keuze{width:100%}" +
    "html.ov-kiosk .ov-kiosk-typen{display:block;text-align:left;margin-top:6px;padding:6px 0;border:0;background:none;" +
    "color:inherit;text-decoration:underline;font-size:16px;min-height:0;cursor:pointer}" +
    ".ov-kiosk-tb{grid-column:1/-1;width:100%;box-sizing:border-box;margin:10px 0 14px;padding:10px;border-radius:14px;" +
    "background:var(--ov-kiosk-tb-vlak,#eef0f2);display:flex;flex-direction:column;gap:8px;touch-action:manipulation;" +
    "-webkit-user-select:none;user-select:none}" +
    ".ov-kiosk-tb__rij{display:flex;gap:8px;justify-content:center}" +
    "html.ov-kiosk .ov-kiosk-tb__toets{flex:1 1 0;min-width:0;max-width:96px;min-height:64px;padding:0 4px;border:1px solid #cfd4da;" +
    "border-radius:10px;background:#fff;color:#1f2124;font-size:24px;font-weight:600;font-family:inherit;cursor:pointer}" +
    "html.ov-kiosk .ov-kiosk-tb__toets:active{background:#dfe3e8}" +
    "html.ov-kiosk .ov-kiosk-tb__toets--breed{max-width:none;flex:2 1 0;font-size:20px}" +
    "html.ov-kiosk .ov-kiosk-tb__toets--spatie{max-width:none;flex:5 1 0}" +
    "html.ov-kiosk .ov-kiosk-tb__toets--klaar{max-width:none;flex:2 1 0;font-size:20px;border-color:transparent;" +
    "background:var(--ov-kiosk-accent,#1f2a24);color:#fff}" +
    ".ov-kiosk-tb--cijfers{max-width:420px}" +
    ".ov-kiosk-tb--cijfers .ov-kiosk-tb__toets{max-width:none}";

  function zetStijl() {
    document.documentElement.classList.add("ov-kiosk");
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
        if (LINKS_NAAR_OUDER && ingebed) {
          naarOuder({ type: "ov-kiosk-open", url: url, maatregel: maatregel, titel: titel });
        } else {
          openVenster(url, titel);
        }
        return;
      }
      // 4. Elke andere link die de app zou verlaten.
      var doel = veiligeUrl(a.getAttribute("href"));
      var extern = doel && new URL(doel).origin !== window.location.origin;
      if (a.target === "_blank" || extern) e.preventDefault();
    },
    true
  );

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

  // ---- 9. Keuzelijsten bij getallen en een toetsenbord op het scherm --------
  // De zuil heeft geen toetsenbord. Een getal kiest de bezoeker uit een lijst (dat
  // leest en controleert ook makkelijker); vrije tekst typt hij op het toetsenbord
  // hieronder. Alles werkt met dezelfde input- en change-gebeurtenissen als typen,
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
    if (!input.disabled) {
      var typen = document.createElement("button");
      typen.type = "button";
      typen.className = "ov-kiosk-typen";
      typen.textContent = "Of typ zelf een getal";
      typen.addEventListener("click", function () {
        sel.style.display = "none";
        typen.style.display = "none";
        input.style.display = "";
        input.focus();
      });
      sel.parentNode.insertBefore(typen, input.nextSibling);
    }
  }

  function getalveld(input) {
    var t = (input.getAttribute("type") || "text").toLowerCase();
    var mode = (input.getAttribute("data-kiosk-inputmode") || input.getAttribute("inputmode") || "").toLowerCase();
    return t === "number" || mode === "numeric" || mode === "decimal" || input.id === "housenumber";
  }

  function typbaar(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName !== "INPUT") return false;
    var t = (el.getAttribute("type") || "text").toLowerCase();
    return ["text", "email", "tel", "number", "search", "url"].indexOf(t) >= 0;
  }

  // Elk invoerveld dat de app (opnieuw) tekent: getallen met een lijst, en geen
  // systeemtoetsenbord. Eén keer per veld (data-kiosk-klaar).
  function bewerkVelden() {
    var velden = document.querySelectorAll("input,textarea");
    for (var i = 0; i < velden.length; i += 1) {
      var el = velden[i];
      if (el.hasAttribute("data-kiosk-klaar")) continue;
      if (el.closest && el.closest(".ov-kiosk-tb")) continue;
      var t = (el.getAttribute("type") || "text").toLowerCase();
      if (el.tagName === "INPUT" && ["text", "email", "tel", "number", "search", "url"].indexOf(t) < 0) continue;
      el.setAttribute("data-kiosk-klaar", "1");
      if (el.hasAttribute("inputmode")) el.setAttribute("data-kiosk-inputmode", el.getAttribute("inputmode"));
      el.setAttribute("inputmode", "none");
      el.setAttribute("autocomplete", "off");
      if (t === "number" && !(el.closest && el.closest(".contactModal"))) maakKeuzelijst(el);
    }
  }

  var tb = null;
  var tbVeld = null;
  var hoofdletters = false;

  function sluitToetsenbord() {
    if (tb && tb.parentNode) tb.parentNode.removeChild(tb);
    if (tbVeld) meld(tbVeld, "change");
    tb = null;
    tbVeld = null;
  }

  function typ(tekst) {
    var el = tbVeld;
    if (!el) return;
    if (el.getAttribute("type") === "number") {
      el.value = String(el.value || "") + tekst;
    } else if (typeof el.setRangeText === "function" && el.selectionStart != null) {
      el.setRangeText(tekst, el.selectionStart, el.selectionEnd, "end");
    } else {
      el.value = String(el.value || "") + tekst;
    }
    if (el.id === "postalcode") el.value = el.value.toUpperCase().replace(/\s+/g, "");
    var max = Number(el.getAttribute("maxlength"));
    if (max > 0 && el.value.length > max) el.value = el.value.slice(0, max);
    meld(el, "input");
  }

  function wis() {
    var el = tbVeld;
    if (!el) return;
    var v = String(el.value || "");
    if (el.getAttribute("type") !== "number" && typeof el.setRangeText === "function" && el.selectionStart != null) {
      var a = el.selectionStart, b = el.selectionEnd;
      if (a !== b) el.setRangeText("", a, b, "end");
      else if (a > 0) el.setRangeText("", a - 1, a, "end");
    } else {
      el.value = v.slice(0, -1);
    }
    meld(el, "input");
  }

  function volgendVeld(el) {
    var vorm = (el.closest && el.closest(".intakeForm,.contactModal__dialog,form,.wizardGrid")) || document;
    var lijst = Array.prototype.filter.call(vorm.querySelectorAll("input,textarea"), function (x) {
      return typbaar(x) && x.style.display !== "none" && x.offsetParent !== null;
    });
    var i = lijst.indexOf(el);
    return i >= 0 && i < lijst.length - 1 ? lijst[i + 1] : null;
  }

  function toets(label, actie, extra) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "ov-kiosk-tb__toets" + (extra ? " " + extra : "");
    b.textContent = label;
    b.addEventListener("click", function (e) {
      e.preventDefault();
      actie();
    });
    return b;
  }

  function rij(toetsen) {
    var r = document.createElement("div");
    r.className = "ov-kiosk-tb__rij";
    for (var i = 0; i < toetsen.length; i += 1) r.appendChild(toetsen[i]);
    return r;
  }

  function lettertoetsen(tekens) {
    return tekens.split("").map(function (c) {
      var teken = hoofdletters ? c.toUpperCase() : c;
      return toets(teken, function () { typ(teken); });
    });
  }

  function slotToets(el) {
    var volgende = volgendVeld(el);
    return toets(volgende ? "Volgende" : "Klaar", function () {
      if (volgende) {
        volgende.focus();
        return;
      }
      var veld = tbVeld;
      sluitToetsenbord();
      if (veld) {
        veld.blur();
        // Het adres: "Klaar" op het laatste veld is hetzelfde als Enter.
        if (veld.id === "houseaddition" || veld.id === "housenumber" || veld.id === "postalcode") {
          try {
            veld.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          } catch (_) {}
        }
      }
    }, "ov-kiosk-tb__toets--klaar");
  }

  function tekenToetsen(el) {
    tb.innerHTML = "";
    var t = (el.getAttribute("type") || "text").toLowerCase();
    if (getalveld(el)) {
      tb.className = "ov-kiosk-tb ov-kiosk-tb--cijfers";
      tb.appendChild(rij(lettertoetsen("123")));
      tb.appendChild(rij(lettertoetsen("456")));
      tb.appendChild(rij(lettertoetsen("789")));
      tb.appendChild(rij([toets("\u232B", wis, "ov-kiosk-tb__toets--breed"), toets("0", function () { typ("0"); }), slotToets(el)]));
      return;
    }
    tb.className = "ov-kiosk-tb";
    var postcode = el.id === "postalcode" || el.id === "houseaddition";
    var mail = t === "email";
    if (postcode) hoofdletters = true;
    tb.appendChild(rij(lettertoetsen("1234567890")));
    tb.appendChild(rij(lettertoetsen("qwertyuiop")));
    tb.appendChild(rij(lettertoetsen("asdfghjkl")));
    var onder = lettertoetsen("zxcvbnm");
    if (!postcode) {
      onder.unshift(toets(hoofdletters ? "\u21E7 ABC" : "\u21E7 abc", function () {
        hoofdletters = !hoofdletters;
        tekenToetsen(el);
      }, "ov-kiosk-tb__toets--breed"));
    }
    onder.push(toets("\u232B", wis, "ov-kiosk-tb__toets--breed"));
    tb.appendChild(rij(onder));
    var laatste = [];
    if (mail) {
      laatste.push(toets("@", function () { typ("@"); }));
      laatste.push(toets(".", function () { typ("."); }));
      laatste.push(toets("-", function () { typ("-"); }));
      laatste.push(toets("_", function () { typ("_"); }));
      laatste.push(toets(".nl", function () { typ(".nl"); }, "ov-kiosk-tb__toets--breed"));
      laatste.push(toets(".com", function () { typ(".com"); }, "ov-kiosk-tb__toets--breed"));
    } else if (!postcode) {
      laatste.push(toets("-", function () { typ("-"); }));
      laatste.push(toets("spatie", function () { typ(" "); }, "ov-kiosk-tb__toets--spatie"));
      laatste.push(toets(".", function () { typ("."); }));
      laatste.push(toets(",", function () { typ(","); }));
    }
    laatste.push(slotToets(el));
    tb.appendChild(rij(laatste));
  }

  // Onder het veld, en bij een veld in een rooster (adres: postcode, huisnummer en
  // toevoeging naast elkaar) onder het hele rooster, zodat er niets verspringt.
  function plekVoor(el) {
    var houder = (el.closest && el.closest(".intakeField,.wizardField,.contactModal__field,label")) || el;
    var ouder = houder.parentNode;
    if (ouder && ouder.nodeType === 1) {
      var weergave = window.getComputedStyle ? getComputedStyle(ouder).display : "";
      if (/grid|flex/.test(weergave) && ouder.children.length > 1 && ouder !== document.body) return ouder;
    }
    return houder;
  }

  function inBeeld(el) {
    if (!tb) return;
    if (!ingebed) {
      try {
        tb.scrollIntoView({ block: "nearest" });
      } catch (_) {}
      return;
    }
    // Ingebed NIET zelf scrollen: zolang de iframe nog niet langer is gemaakt, zou de
    // browser de inhoud binnen de iframe verschuiven (de kop valt dan weg).
    // Groeit de iframe mee, dan scrolt de pagina eromheen: vraag haar het veld en het
    // toetsenbord samen in beeld te zetten.
    var r1 = el.getBoundingClientRect();
    var r2 = tb.getBoundingClientRect();
    naarOuder({ type: "ov-in-beeld", top: Math.round(r1.top + window.pageYOffset), bottom: Math.round(r2.bottom + window.pageYOffset) });
  }

  function openToetsenbord(el) {
    if (tbVeld === el && tb && tb.isConnected !== false) return;
    if (tb && tb.parentNode) tb.parentNode.removeChild(tb);
    tbVeld = el;
    hoofdletters = false;
    tb = document.createElement("div");
    tb.setAttribute("role", "group");
    tb.setAttribute("aria-label", "Toetsenbord");
    // Een tik op een toets haalt de focus niet uit het veld.
    tb.addEventListener("pointerdown", function (e) { e.preventDefault(); });
    tb.addEventListener("mousedown", function (e) { e.preventDefault(); });
    tekenToetsen(el);
    var plek = plekVoor(el);
    if (plek.parentNode) plek.parentNode.insertBefore(tb, plek.nextSibling);
    setTimeout(function () { inBeeld(el); }, 250);
  }

  document.addEventListener("focusin", function (e) {
    var el = e.target;
    if (typbaar(el)) openToetsenbord(el);
  }, true);
  // Tikt de bezoeker ergens anders (niet op het toetsenbord of een veld), dan gaat het
  // toetsenbord dicht.
  document.addEventListener("pointerdown", function (e) {
    if (!tb) return;
    var doel = e.target;
    if (doel && doel.closest && doel.closest(".ov-kiosk-tb")) return;
    if (typbaar(doel)) return;
    sluitToetsenbord();
  }, true);

  var gepland = false;
  function plan() {
    if (gepland) return;
    gepland = true;
    setTimeout(function () {
      gepland = false;
      bewerkVelden();
      // Heeft de app het veld onder het toetsenbord weggetekend, dan het toetsenbord ook.
      if (tbVeld && !document.documentElement.contains(tbVeld)) sluitToetsenbord();
    }, 30);
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(plan).observe(document.documentElement, { childList: true, subtree: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bewerkVelden);
  else bewerkVelden();

  window.OVKiosk.sluitToetsenbord = sluitToetsenbord;

  window.OVKiosk.sluitVenster = sluitVenster;
  window.OVKiosk.opnieuwBeginnen = opnieuwBeginnen;
})();
