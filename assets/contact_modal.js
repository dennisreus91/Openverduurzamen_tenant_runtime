/* contact_modal.js -- GEDEELD, hoort bij de runtime
 *
 * Het contactvenster op mid_start, full_start en full_done. Start zichzelf als er
 * een [data-contact-modal] op de pagina staat; opent bij [data-action="open-contact"].
 * Post naar /api/lead van de tenant-runtime.
 *
 * WAAROM DIT BESTAND HIER STAAT EN NIET BIJ ELKE TENANT
 * Tot 14 oktober 2026 had elke tenant zijn eigen kopie. Die waren uit elkaar gelopen,
 * en niet toevallig: Softbee had een focus-trap en focusherstel die de andere drie
 * misten, De Energie Raadgever had de adviesmodus, en het terugvaladres in de
 * foutmelding stond overal anders hardgecodeerd. Een verbetering op een plek bereikte
 * de rest nooit.
 *
 * Deze versie is Softbee's variant -- de verste -- met de adviesmodus erbij en met de
 * partnernaam en het terugvaladres uit /api/tenant in plaats van in de code. De
 * runtime serveert dit bestand op /assets/contact_modal.js zodra een tenant geen
 * eigen kopie meer heeft; heeft hij er wel een, dan wint die nog steeds.
 */
(function () {
  // WAT HET VOLLEDIGE RAPPORT TOEVOEGT (Dennis, 19 december 2026): wie op "Volledig rapport
  // aanvragen" klikt, ziet in het venster wat hij krijgt bovenop het snelle rapport. De
  // onderdelen zijn de hoofdstukken van het volledige rapport (full_report_normalizer.js in
  // de report-api): losse maatregelen, faseroute, warmtepomp en zonnepanelen, subsidies per
  // maatregel met de aanvraag, financiering en woningwaarde.
  // 20 december 2026 (Dennis): de zin zegt eerst waarvoor het rapport is -- alle details over het advies
  // en de maatregelen bij deze woning, om de vervolgstappen mee te zetten -- en dan wat erin staat.
  // 21 december 2026 (Dennis): zijn eigen tekst, en geen zin meer over doorgifte en contact eronder.
  var MEERWAARDE_VOLLEDIG =
    "In het volledige rapport vindt u alle detailinformatie over het advies en de maatregelen. Het huidige " +
    "rapport laat de scenario&rsquo;s in &eacute;&eacute;n oogopslag zien; het volledige rapport (circa 20 " +
    "pagina&rsquo;s, per e-mail) toont onder andere:" +
    '<ul class="ovMeerwaarde" style="margin:8px 0 10px;padding-left:20px;line-height:1.5">' +
    "<li>inzicht in de specifieke maatregelen</li>" +
    "<li>wat elke maatregel apart kost en oplevert</li>" +
    "<li>een stappenplan per fase</li>" +
    "<li>de subsidies per maatregel en hoe u ze aanvraagt</li>" +
    "</ul>";
  // VOLLEDIG RAPPORT: WIJ BELLEN OM HET DOOR TE SPREKEN (Dennis, 23 december 2026). De
  // gespreksvraag is weg; het telefoonnummer is verplicht en het venster zegt waarom.
  var BELZIN_VOLLEDIG = "Wij nemen telefonisch contact met u op om het rapport met u door te spreken.";

  const ENDPOINT = "/api/lead";

  // ?bron= uit het adres van de tool (embed.js zet hem er vanaf de pagina in). Bewaard in de
  // sessie, zodat hij er na een herlaadbeurt of een terugkeer van de betaling nog is.
  function ovBron() {
    try {
      const q = new URLSearchParams(location.search).get("bron");
      if (q) sessionStorage.setItem("ovBron", q);
      return q || sessionStorage.getItem("ovBron") || "";
    } catch (_) {
      return "";
    }
  }
  ovBron();
  const MAX_MESSAGE = 2000;

  // TWEE STANDEN NAAST HET GEWONE CONTACTVENSTER (28 oktober 2026, publieke tenant).
  //
  // 1. DE POORT (bron "rapport_toegang"). Vooraan: naam, e-mail en telefoonnummer,
  //    voordat de bezoeker een adres invult. Geen toestemmingsvinkje, want hier wordt
  //    geen toestemming gevraagd -- de gegevens zijn nodig om de dienst te leveren, en
  //    elk ingevuld adres kost ons geld. De aanvraag wordt centraal vastgelegd en NIET
  //    gemaild; dat regelt de runtime op `context.productType`.
  //
  // 2. ALLEEN TOESTEMMING. Bij elke rapportaanvraag daarna. De gegevens kennen we al,
  //    dus die velden gaan dicht en er blijft één vraag over: mag de partner ze krijgen
  //    en contact opnemen om het rapport door te nemen? Dat is de expliciete stap die
  //    Dennis wilde, en hij blijft een vrije keuze -- wie niet aanvinkt krijgt zijn
  //    rapport net zo goed. Een toestemming die je moet geven om de dienst te krijgen is
  //    geen toestemming, en de privacyverklaring die deze runtime bedient belooft het
  //    tegendeel: "opvolging -- ALLEEN als u daar toestemming voor geeft".
  //
  // De gegevens uit stand 1 blijven in sessionStorage staan, zodat stand 2 ze niet
  // opnieuw hoeft te vragen. Per tabblad en weg bij het sluiten: ze staan al bij ons in
  // de database, dit is alleen om de bezoeker niet twee keer hetzelfde te laten typen.
  const POORT_BRON = "rapport_toegang";
  const BEWAARSLEUTEL = "ov_poort_gegevens";
  const VELDEN = ["firstName", "lastName", "email", "phone"];

  function bewaardeGegevens() {
    try {
      const ruw = sessionStorage.getItem(BEWAARSLEUTEL);
      const uit = ruw ? JSON.parse(ruw) : null;
      return uit && typeof uit === "object" && uit.email ? uit : null;
    } catch (_) {
      return null;
    }
  }

  function bewaarGegevens(data) {
    try {
      const uit = {};
      for (const veld of VELDEN) uit[veld] = data[veld] || "";
      sessionStorage.setItem(BEWAARSLEUTEL, JSON.stringify(uit));
    } catch (_) {
      // Privévenster of geblokkeerde opslag: dan vraagt stand 2 de gegevens gewoon
      // opnieuw. Minder prettig, niet stuk.
    }
  }

  // DE BETAALDE VARIANT (Dennis, 23 december 2026): de klant heeft al betaald en kiest zelf of
  // er contact komt. Dan geen "wij bellen u" bij het volledige rapport en geen verplicht
  // telefoonnummer. Alleen op dat adres geeft /api/tenant betaalVoorAdvies.
  function betaaldeVariant() {
    return Boolean(tenantData && tenantData.betaalVoorAdvies);
  }

  function $(root, sel) { return root.querySelector(sel); }
  function $$(root, sel) { return Array.from(root.querySelectorAll(sel)); }

  // De tenantgegevens, een keer opgehaald en door alle onderdelen gedeeld: de
  // toestemmingstekst, de naam van de adviespartner en het terugvaladres in de
  // foutmelding. Mislukt het, dan blijft alles werken op de standaardwaarden.
  let tenantData = null;
  async function haalTenant() {
    if (tenantData) return tenantData;
    try {
      const res = await fetch("/api/tenant", { headers: { Accept: "application/json" } });
      tenantData = await res.json();
    } catch (_) {
      tenantData = {};
    }
    return tenantData;
  }

  function init() {
    const modal = document.querySelector("[data-contact-modal]");
    if (!modal) return;

    const form = $(modal, "[data-contact-form]");
    const closeButtons = $$(modal, "[data-action='close-contact']");
    const successBox = $(modal, "[data-contact-success]");
    const errorBox = $(modal, "[data-contact-error]");
    const submitBtn = $(modal, "[data-contact-submit]");
    const message = $(modal, "[name='message']");
    const counter = $(modal, "[data-contact-counter]");
    const firstField = $(modal, "[name='firstName']");
    // Voor de rapportvragen (zie "DE RAPPORTVRAGEN" verderop). Hier bovenaan, zodat
    // zetStand() ze ook kan lezen als init() eerder stopt.
    let vragenBlok = null;
    const berichtLabel = message ? message.closest("label")?.querySelector("span") : null;
    const berichtLabelTekst = berichtLabel && berichtLabel.firstChild && berichtLabel.firstChild.nodeType === 3
      ? berichtLabel.firstChild.nodeValue
      : null;

    let lastFocused = null;

    // HET VENSTER IN BEELD IN EEN MEEGROEIENDE IFRAME (website WoonWijzerWinkel, 26 november 2026)
    //
    // Op een website staat deze pagina in een iframe die meegroeit met de inhoud (de
    // pagina eromheen krijgt "mid_report_height"). Er is dan geen scrollbalk in de iframe:
    // de iframe is net zo hoog als het rapport, soms 5000 pixels. Een venster met
    // position:fixed staat dan bovenaan die iframe, terwijl de bezoeker onderaan bij de
    // downloadknop zit -- buiten beeld. Live gemeten op woonwijzerwinkel.nl: 4000 pixels
    // boven het scherm.
    //
    // Daarom vraagt het venster bij het openen aan de pagina eromheen welk deel van de
    // iframe in beeld is ({ type: "ov-zicht-vraag" }). De inbouwcode antwoordt met
    // { type: "ov-zicht", top, hoogte, eindeIframe }: het zichtbare deel in pixels van deze
    // pagina, al onder de vaste menubalk van de site. Antwoordt de pagina niet (oudere
    // inbouwcode), dan schatten we het met een IntersectionObserver; die ziet ook vanaf
    // een ander domein welk deel op het scherm staat, maar loopt in Chrome soms achter.
    // Past het venster niet omdat de iframe daar ophoudt (de downloadknop staat vlak boven
    // het einde van het rapport), dan maken we de iframe tijdelijk langer; sluiten zet de
    // hoogte terug. In de zuil (vaste hoogte, hele iframe in beeld) verandert er niets.
    let vensterMinHoogte = 0;
    let zichtWacht = null;
    if (typeof window.addEventListener === "function") window.addEventListener("message", function (e) {
      if (e.source !== window.parent || !e.data || typeof e.data !== "object") return;
      if (e.data.type === "ov-zicht" && zichtWacht) {
        const terug = zichtWacht;
        zichtWacht = null;
        const top = Number(e.data.top);
        const hoogte = Number(e.data.hoogte);
        terug(Number.isFinite(top) && Number.isFinite(hoogte) && hoogte > 0
          ? { top: top, hoogte: hoogte, eindeIframe: e.data.eindeIframe === true }
          : null);
      }
    });
    function vraagZicht(terug) {
      if (!window.parent || window.parent === window) return terug(null);
      let klaar = false;
      const eens = function (z) { if (klaar) return; klaar = true; terug(z); };
      zichtWacht = eens;
      try {
        const ouder = new URLSearchParams(location.search).get("parentOrigin") || "*";
        window.parent.postMessage({ type: "ov-zicht-vraag" }, ouder);
      } catch (e) {}
      setTimeout(function () {
        if (klaar) return;
        zichtWacht = null;
        if (typeof IntersectionObserver !== "function") return eens(null);
        try {
          const io = new IntersectionObserver(function (entries) {
            io.disconnect();
            const z = entries && entries[0] && entries[0].intersectionRect;
            eens(z && z.height > 0
              ? { top: z.top, hoogte: z.height, eindeIframe: z.top + z.height >= window.innerHeight - 1 }
              : null);
          });
          io.observe(document.documentElement);
        } catch (e) { eens(null); }
      }, 250);
    }
    function plaatsInBeeld(poging) {
      const dialog = $(modal, ".contactModal__dialog");
      if (!dialog) return;
      if (!poging) {
        dialog.style.marginTop = "";
        dialog.style.maxHeight = "";
      }
      vraagZicht(function (z) {
        if (!z || !modal.classList.contains("is-open")) return;
        // Valt het zichtbare deel samen met de hele iframe, dan is de iframe niet
        // hoger dan het scherm: de gewone opmaak klopt al.
        if (z.top <= 1 && z.hoogte >= window.innerHeight - 1) return;
        const marge = 12;
        const boven = z.top + marge;
        const ruimte = Math.max(240, z.hoogte - 2 * marge);
        dialog.style.maxHeight = "none";
        const nodig = dialog.scrollHeight;
        dialog.style.maxHeight = Math.round(ruimte) + "px";
        const hoogte = Math.min(nodig, ruimte);
        dialog.style.marginTop = Math.round(boven + Math.max(0, (ruimte - hoogte) / 2)) + "px";
        if (!poging && nodig > ruimte && z.eindeIframe) {
          vensterMinHoogte = Math.ceil(boven + nodig + marge);
          notifyHeightChange();
          // De hoogte gaat eerst naar de pagina; die verwerkt berichten op volgorde,
          // dus het tweede antwoord rekent al met de langere iframe.
          plaatsInBeeld(1);
        }
      });
    }

    function open(source) {
      // Teksten eerst: bij source "advies_partner" wordt dit het adviesvenster van
      // de partner, anders staan de oorspronkelijke teksten er weer. Zonder deze
      // regel is pasTekstenAan() gedefinieerd maar roept niemand hem aan -- en dat
      // ziet een syntaxcontrole niet.
      pasTekstenAan(source);
      // Refresh context just-in-time. Pages can install a provider that
      // returns the current lead context (form values, order id, etc.).
      try {
        if (typeof window.__leadContextProvider === "function") {
          const ctx = window.__leadContextProvider();
          if (ctx && typeof ctx === "object") window.__leadContext = ctx;
        }
      } catch (e) {}
      // Remember the opener so close() can hand focus back (a11y).
      lastFocused = document.activeElement;
      // Restore form visibility — a prior successful submit hides these.
      $$(modal, ".contactModal__sectionLabel, .contactModal__grid, .contactModal__field, .contactModal__actions, .contactModal__lead, [data-contact-akkoord-rij], [data-contact-verklaring], [data-rapport-vragen]").forEach(function (el) {
        el.style.display = "";
      });
      successBox?.setAttribute("hidden", "");
      errorBox?.setAttribute("hidden", "");
      modal.classList.add("is-open");
      modal.removeAttribute("hidden");
      document.body?.classList.add("modal-open");
      // Tag where the user came from (CTA context) so WWW can see it in the email.
      const srcInput = $(modal, "[name='sourcePage']");
      if (srcInput) srcInput.value = source || "";
      zetStand(source);
      plaatsInBeeld();
      // ALTIJD BOVENAAN BEGINNEN (Dennis, 23 december 2026): het venster wordt hergebruikt en
      // hield de scrollstand van het vorige formulier vast, waardoor een nieuw formulier onderaan
      // opende. Zo leest de bezoeker eerst de uitleg.
      naarBoven();
      // preventScroll: de focus mag de pagina eromheen niet naar de bovenkant van de
      // iframe laten springen; het venster staat al waar de bezoeker kijkt.
      setTimeout(function () { (eersteZichtbareVeld() || submitBtn)?.focus({ preventScroll: true }); naarBoven(); }, 30);
      notifyHeightChange();
    }
    /** Het venster (en de overlay eromheen) terug naar de bovenkant. */
    function naarBoven() {
      modal.scrollTop = 0;
      const d = $(modal, ".contactModal__dialog");
      if (d) d.scrollTop = 0;
    }
    /** Het eerste veld dat de bezoeker werkelijk kan invullen; in stand 2 zijn ze dicht. */
    function eersteZichtbareVeld() {
      return $$(modal, "[name='firstName'], [name='email'], [name='message']")
        .find(function (el) { return el.offsetParent !== null; }) || null;
    }

    /** De rij waarin een veld staat, zodat het label meeverdwijnt met het invoervak. */
    function rijVan(veld) {
      return veld?.closest(".contactModal__field, label") || veld || null;
    }

    /**
     * Zet het venster in de juiste stand. Zie de kop van dit bestand.
     *
     * Alles wat hier dichtgaat, gaat in open() weer open: die zet eerst alle rijen terug
     * op zichtbaar. Zonder die volgorde blijft een veld dat in stand 2 dicht ging ook
     * dicht als het venster daarna in stand 1 of als gewoon contactvenster opengaat --
     * en dan vraagt de poort geen naam meer.
     */
    function zetStand(source) {
      const poort = source === POORT_BRON;
      const bekend = !poort ? bewaardeGegevens() : null;
      const akkoordRij = $(modal, "[data-contact-akkoord-rij]");

      // Stand 1: geen toestemmingsvraag, en geen opmerkingenveld -- de bezoeker heeft nog
      // niets om op te merken; hij wil de tool gebruiken.
      //
      // Met de rapportvragen aan (zie zetVragen) vervangen die vragen het vinkje: ja op
      // het expertgesprek of op offertes IS de vraag om contact.
      const vragen = zetVragen(source);
      // TOESTEMMING VOOR CONTACT (Dennis, 23 december 2026): een zin boven de knop, een
      // verplicht vinkje (tussenpersoon) of een vrij vinkje. Zie toestemmingStand().
      const stand = toestemmingStand(source);
      if (akkoordRij) akkoordRij.style.display = poort || stand === "verklaring" || (!stand && vragen) ? "none" : "";
      zetAkkoordTekst(stand);
      const verklaring = $(modal, "[data-contact-verklaring]");
      if (verklaring) {
        const ct = tenantData && tenantData.contactToestemming;
        verklaring.textContent = (ct && ct.verklaring) || "";
        verklaring.style.display = stand === "verklaring" && verklaring.textContent ? "" : "none";
      }
      const bericht = $(modal, "[name='message']");
      if (bericht) {
        const rij = rijVan(bericht);
        if (rij) rij.style.display = poort ? "none" : "";
      }

      // Stand 2: de gegevens staan al bij ons, dus niet opnieuw vragen. De velden gaan
      // dicht maar blijven in het formulier staan, met de bewaarde waarden erin: de
      // runtime heeft ze nodig om de lead aan dezelfde klant te hangen.
      for (const naam of VELDEN) {
        const veld = form?.elements?.[naam];
        if (!veld) continue;
        if (bekend) veld.value = bekend[naam] || "";
        const rij = rijVan(veld);
        if (rij) rij.style.display = bekend ? "none" : "";
      }
      const grid = $(modal, ".contactModal__grid");
      if (grid) grid.style.display = bekend ? "none" : "";
      const sectie = $(modal, ".contactModal__sectionLabel");
      if (sectie) sectie.style.display = bekend ? "none" : "";
      zetContactVelden();
    }

    // EEN NAAMVELD, OPTIONEEL, EN HET TELEFOONNUMMER ALLEEN BIJ EEN GESPREK (feedback
    // WoonWijzerWinkel, 24 november 2026). Alleen als de rapportvragen in beeld staan en
    // de gegevens nog gevraagd worden; anders staan de velden zoals de tenantpagina ze tekent.
    // De runtime (/api/lead) past dezelfde regel toe.
    const origineleLabels = {};
    function labelSpan(naam) {
      const veld = form?.elements?.[naam];
      const rij = veld ? veld.closest("label") : null;
      return rij ? rij.querySelector("span") : null;
    }
    function zetLabel(naam, html) {
      const span = labelSpan(naam);
      if (!span) return;
      if (!(naam in origineleLabels)) origineleLabels[naam] = span.innerHTML;
      span.innerHTML = html == null ? origineleLabels[naam] : html;
    }
    function zetContactVelden() {
      const vragen = Boolean(vragenBlok && vragenBlok.style.display !== "none");
      const bekend = Boolean($(modal, ".contactModal__grid") && $(modal, ".contactModal__grid").style.display === "none");
      // Ook als de gegevens al bekend zijn (velden dicht): met de vragen in beeld zijn naam
      // en telefoon niet verplicht. Anders blokkeerde een leeg, verborgen naamveld het
      // versturen stil, bijvoorbeeld bij "Offertes aanvragen" na "Kies dit scenario" (20-12-2026).
      const kort = vragen;
      const voor = form?.elements?.firstName;
      const achter = form?.elements?.lastName;
      const tel = form?.elements?.phone;
      if (voor) {
        voor.required = !kort;
        voor.setAttribute("autocomplete", kort ? "name" : "given-name");
        zetLabel("firstName", kort ? 'Naam <span class="contactModal__hint">(optioneel)</span>' : null);
      }
      if (achter) {
        achter.required = !kort;
        const rij = rijVan(achter);
        if (rij && !bekend) rij.style.display = kort ? "none" : "";
      }
      if (tel) {
        // Bij het gesprek als onderdeel van de dienst: ja zolang "geen gesprek" leeg is.
        const geenGesprekVak = vragenBlok && vragenBlok.querySelector("input[name='wensGeenGesprek']");
        const expertJa = !vraagZichtbaar("expert")
          ? false
          : geenGesprekVak
          ? !geenGesprekVak.checked
          : Boolean(vragenBlok && vragenBlok.querySelector("input[name='wensExpert'][value='ja']:checked"));
        // Offertes: het nummer is optioneel, maar wel in beeld (een installateur belt vaak even).
        const offertesJa = vraagZichtbaar("offerteKeuze")
          || (vraagZichtbaar("offertes") && Boolean(vragenBlok.querySelector("input[name='wensOffertes'][value='ja']:checked")));
        // Volledig rapport met de vragen (23-12-2026): telefoon verplicht, wij bellen.
        // Niet in de betaalde variant (runtime lib/varianten.js): daar is contact een vrije keuze.
        const volledigBellen = kort && !betaaldeVariant() && (huidigeBron === "volledig_rapport" || huidigeBron === "mid_report_full_cta");
        const nodig = !kort || expertJa || volledigBellen;
        tel.required = nodig;
        const rij = rijVan(tel);
        // HET TELEFOONNUMMER STAAT ALTIJD IN BEELD, OPTIONEEL (Dennis, 21 december 2026), met
        // erbij waarvoor wij bellen: offertes of advies. Zijn de gegevens al bekend, dan alleen
        // als er nog geen nummer is.
        void offertesJa;
        if (rij) rij.style.display = !bekend || !tel.value ? "" : "none";
        if (volledigBellen) zetLabel("phone", 'Telefoonnummer <span class="contactModal__req" aria-hidden="true">*</span> <span class="contactModal__hint">(wij bellen u om het rapport door te spreken)</span>');
        else if (kort && expertJa) zetLabel("phone", 'Telefoonnummer <span class="contactModal__req" aria-hidden="true">*</span> <span class="contactModal__hint">(voor het gesprek met de expert)</span>');
        else if (kort) zetLabel("phone", 'Telefoonnummer <span class="contactModal__hint">(optioneel, voor offertes of advies)</span>');
        else zetLabel("phone", null);
      }
      notifyHeightChange();
    }

    function close() {
      modal.classList.remove("is-open");
      modal.setAttribute("hidden", "");
      document.body?.classList.remove("modal-open");
      // Reset state but keep field values in case user wants to reopen.
      successBox?.setAttribute("hidden", "");
      errorBox?.setAttribute("hidden", "");
      if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus({ preventScroll: true });
      vensterMinHoogte = 0;
      notifyHeightChange();
    }

    // Focus trap: keep Tab cycling inside the dialog while it is open.
    const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Tab" || !modal.classList.contains("is-open")) return;
      const items = $$(modal, FOCUSABLE).filter(function (el) { return el.offsetParent !== null; });
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !modal.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    });

    function notifyHeightChange() {
      // The mid_start page lives in an iframe that auto-resizes via
      // postMessage. Force a re-measure so the parent doesn't clip the modal.
      try {
        if (window.parent && window.parent !== window) {
          const h = Math.max(
            document.body?.scrollHeight || 0,
            (document.querySelector(".appShell, .pageWrap") || document.body)?.getBoundingClientRect().bottom || 0,
            modal.classList.contains("is-open") ? vensterMinHoogte : 0
          );
          // We send the same message shape mid_app.js uses, so the parent
          // listener picks it up either way.
          const parentOrigin = new URLSearchParams(location.search).get("parentOrigin") || "*";
          window.parent.postMessage({ type: "mid_report_height", height: Math.ceil(h) }, parentOrigin);
        }
      } catch (e) {}
    }

    // Wire open clicks (delegated, since CTA buttons can be injected later).
    document.addEventListener("click", function (e) {
      const opener = e.target?.closest?.("[data-action='open-contact']");
      if (!opener) return;
      e.preventDefault();
      open(opener.dataset.contactSource || "");
    });

    // Het venster ook zonder knop kunnen openen. De pagina van
    // OpenVerduurzamen doet dat: daar is de knop "Volledig rapport
    // aanvragen" van de report-api, die geen data-action voor dit venster
    // draagt, en loopt de aanvraag eerst door eigen controles heen.
    //
    // Een functie op window en geen nagebootste klik: een klik ergens
    // afvuren om een venster te openen is niet te lezen, en een lege
    // bronnaam zou stil de verkeerde teksten geven.
    window.openContactModal = function (source) { open(source || ""); };
    // En weer dicht. De pagina heeft dit nodig als ze na een geslaagde verzending zelf
    // verdergaat -- bij de gegevenspoort gaat de doorrekening meteen door, en dan blijft
    // het bedankvenster over het rapport heen staan tot de bezoeker het wegklikt.
    window.sluitContactModal = function () { close(); };

    closeButtons.forEach(function (b) { b.addEventListener("click", close); });

    // Close on backdrop click (only when the overlay itself is the target,
    // so clicks inside the form don't close).
    $(modal, "[data-contact-backdrop]")?.addEventListener("click", close);

    // ESC closes.
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && modal.classList.contains("is-open")) close();
    });

    // Character counter for message field.
    if (message && counter) {
      message.setAttribute("maxlength", String(MAX_MESSAGE));
      const update = function () {
        const len = (message.value || "").length;
        counter.textContent = len + "/" + MAX_MESSAGE;
      };
      message.addEventListener("input", update);
      update();
    }

    if (!form) return;
    // Aanvraag vrijblijvend advies bij de partner van deze tenant. Hetzelfde venster,
    // andere teksten; de aanvraag gaat met het snelle rapport naar het vaste adres van
    // die partner. Een tenant zonder adviespartner komt hier nooit langs: zijn paginas
    // openen het venster niet met source "advies_partner", dus adviesModus blijft false
    // en de oorspronkelijke teksten blijven staan.
    const titleEl = $(modal, "#contactModalTitle");
    const leadEl = $(modal, ".contactModal__lead");
    const origineel = {
      title: titleEl ? titleEl.textContent : "",
      lead: leadEl ? leadEl.innerHTML : "",
      success: successBox ? successBox.textContent : "",
      submit: submitBtn ? submitBtn.textContent : "",
    };
    let adviesModus = false;
    let poortModus = false;
    let downloadModus = false;
    let rapportModus = false;
    let huidigeBron = "";
    // Het volledige rapport aanvragen vanuit het snelle rapport, in hetzelfde
    // venster. Een stap voor de bezoeker, twee dingen tegelijk: hij vraagt het
    // rapport aan en geeft meteen toestemming om het met de partner door te
    // spreken. Dat laatste is het vinkje dat hieronder al stond.
    function pasTekstenAan(source) {
      huidigeBron = source || "";
      adviesModus = source === "advies_partner";
      // "mid_report_full_cta" is dezelfde aanvraag, maar vanaf de knop onder het snelle
      // rapport op een publieke tenant. Zonder deze tweede bron kreeg die knop de
      // teksten van het gewone contactvenster.
      rapportModus = source === "volledig_rapport" || source === "mid_report_full_cta";
      const scenarioModus = source === "scenario_keuze";
      const offerteModus = source === "offerte_aanvraag";
      // De toestemmingsvraag bij de download van het snelle rapport. Daar werd eerder
      // "Laat hieronder uw gegevens achter, dan nemen wij contact met u op" getoond: de
      // bezoeker gaf die gegevens al bij de poort, er loopt een download, en of er
      // contact komt is juist wat hier gevraagd wordt.
      downloadModus = source === "snel_rapport_download";
      // DE POORT HEEFT EIGEN TEKSTEN NODIG.
      //
      // Zonder deze stand kreeg de bezoeker hier het gewone contactvenster te zien: "Neem
      // contact op -- Wilt u uw rapport bespreken met een adviseur? Laat uw gegevens
      // achter, dan nemen wij contact met u op." Op dit moment klopt daar geen woord van.
      // Hij heeft nog geen rapport gezien, hij vraagt niet om contact, en wij beloven hier
      // juist NIET dat iemand hem belt -- dat is de aparte vraag bij het rapport. Live
      // gezien op de publieke tenant, 29 oktober 2026.
      poortModus = source === POORT_BRON;
      const partner = (tenantData && tenantData.adviesPartner) || "onze partner";
      // Met de rapportvragen aan klopt "zet dan het vinkje" niet meer: dan zijn het de
      // vragen in het venster zelf. Zie lib/rapport_wensen.js.
      const metVragen = vragenAan() && vragenBron(source) && (downloadModus || rapportModus || scenarioModus || offerteModus);
      // Het merk op de pagina, niet de opvolgpartner: met de vragen aan gaan de gegevens
      // altijd naar de tenant zelf (besluit Dennis, 20 november 2026).
      const merk = (tenantData && tenantData.brand && tenantData.brand.name) || "ons";
      // Is het gesprek onderdeel van de dienst (GESPREK_IN_DIENST), dan klopt "alleen contact
      // als u kiest voor een gesprek" niet meer: het gesprek staat dan standaard aan en de
      // bezoeker meldt zich af. De zin zegt dan wat er wel gebeurt.
      const gesprekInDienst = Boolean(metVragen && tenantData.rapportVragen && tenantData.rapportVragen.gesprekInDienst);
      const contactZin = gesprekInDienst
        ? "Uw gegevens gaan naar " + merk + "; een expert neemt contact met u op voor uw gratis gesprek, tenzij u dat hieronder afmeldt."
        : null;
      // OP DE ZUIL GAAT HET SNELLE RAPPORT PER E-MAIL (feedback WoonWijzerWinkel, 24 november
      // 2026): een download zou op de schijf van de zuil belanden. Zelfde formulier, andere
      // woorden. De runtime mailt de pdf naar het e-mailadres uit dit formulier.
      const zuil = downloadModus && window.OVKiosk && typeof window.OVKiosk.kanaal === "function" && window.OVKiosk.kanaal() === "kiosk";
      // Ook op de website als de tenant het rapport mailt (features.rapportMailen, Dennis 22-12-2026).
      if (zuil || (downloadModus && tenantData && tenantData.rapportMailen === true)) {
        if (titleEl) titleEl.textContent = "Rapport naar uw e-mail";
        // Zonder de zin over doorgifte en contact (Dennis, 21 december 2026).
        if (leadEl) leadEl.innerHTML = "Vul uw e-mailadres in, dan sturen wij het snelle rapport direct als pdf naar u toe.";
        if (successBox) successBox.textContent = "Dank u wel. Het rapport is onderweg naar uw e-mailadres.";
        if (submitBtn) submitBtn.textContent = "Rapport versturen";
        return;
      }
      // "KIES DIT SCENARIO" EN "OFFERTES AANVRAGEN" (Dennis, 20 december 2026).
      //
      // DE OPVOLGPARTIJ (Dennis, 23 december 2026): bij DER en Softbee pakt niet het merk op de
      // pagina het advies op, maar een partner (standaard de WoonWijzerWinkel). Die naam en een
      // uitleg dat het optioneel is komen uit /api/tenant (`opvolging` in de tenantconfig).
      // Zonder die regel blijft het merk, zoals bij de WoonWijzerWinkel zelf.
      if (scenarioModus || offerteModus) {
        const opv = (tenantData && tenantData.opvolging) || null;
        const wie = (opv && opv.partner) || merk;
        const uitleg = opv && opv.uitleg ? " " + escapeHtml(opv.uitleg) : "";
        if (titleEl) titleEl.textContent = scenarioModus ? "Uw gekozen scenario" : "Offertes aanvragen";
        if (leadEl) leadEl.innerHTML = (scenarioModus
          ? "Het scenario dat u koos staat hieronder ingevuld. " + (vraagtRapport(source)
            ? "Geef aan of u het volledige rapport met alle details wilt ontvangen en of u offertes wilt."
            : "Geef aan of u offertes wilt.")
          : "Kies een of meer scenario's waarvoor u een offerte wilt; de offerte wordt op basis van het hele scenario opgemaakt." +
            // Zegt het akkoordvinkje al wie contact opneemt (opvolging.offerteUitleg: false, DER,
            // Dennis 24-12-2026), dan niet nog eens hier. Dan ook geen "Dit is vrijblijvend"-zin,
            // ook niet bij "Kies dit scenario".
            (opv && opv.offerteUitleg === false ? "" : " Uw aanvraag gaat naar " + escapeHtml(wie) + "; zij of een van hun partners neemt contact met u op over de offertes.")) +
          (opv && opv.offerteUitleg === false ? "" : uitleg);
        if (successBox) successBox.textContent = scenarioModus
          ? "Dank u wel. Uw keuze is ontvangen."
          : "Dank u wel. Uw offerteaanvraag is ontvangen; " + wie + " of een van hun partners neemt contact met u op.";
        if (submitBtn) submitBtn.textContent = scenarioModus ? "Versturen" : "Offertes aanvragen";
        return;
      }
      if (titleEl) {
        titleEl.textContent = poortModus
          ? "Nog even uw gegevens"
          : downloadModus
            ? (metVragen ? "Uw rapport downloaden" : "Uw rapport staat klaar")
          : adviesModus
            ? "Vrijblijvend advies van " + partner
            : rapportModus
              ? "Volledig rapport aanvragen"
              : origineel.title;
      }
      if (leadEl) {
        leadEl.innerHTML = metVragen && downloadModus
          ? "Vul uw gegevens in en laat ons weten wat u wilt, dan begint de download direct."
          : metVragen
          ? MEERWAARDE_VOLLEDIG + (rapportModus && !betaaldeVariant() ? BELZIN_VOLLEDIG : "") + (contactZin || "")
          : downloadModus
          ? "De download begint zo. Wilt u dat " + partner + " dit rapport met u doorneemt? Zet dan het vinkje hieronder. Zonder vinkje krijgt u het rapport net zo goed en gaan uw gegevens niet naar hen toe."
          : poortModus
          // Zegt wat er gebeurt en wat er NIET gebeurt. Dat tweede is hier het punt: wie
          // hier zijn nummer achterlaat moet weten dat er niet meteen iemand gaat bellen.
          ? "Vul uw gegevens in, dan rekenen we de woning door. U krijgt het inzicht direct op het scherm. Of " + partner + " contact met u opneemt om het door te nemen, vraagt u zelf bij het rapport — hier gebeurt dat nog niet."
          : adviesModus
          ? "Gratis extra dienst: de specialisten van " + partner + " zetten dit rapport om in concrete maatregelen en nemen de uitvoering volledig uit handen. Laat uw gegevens achter; zij ontvangen het snelle rapport en nemen contact met u op. De financiering regelt u met uw hypotheekadviseur."
          : rapportModus
            // GEEN PARTNERNAAM IN DEZE ZIN (Dennis, 23 oktober 2026).
            // Dit is het bestelvenster van het rapport, niet de adviesaanvraag:
            // de bezoeker koopt hier iets van de tenant, en de naam van de
            // opvolgpartner leidt daarvan af. Hij staat wel in de
            // toestemmingstekst bij het vinkje zelf, en daar hoort hij ook:
            // instemming met doorgifte vraagt dat je weet aan wie.
            ? MEERWAARDE_VOLLEDIG + "Met het vinkje hieronder mag een specialist van onze verduurzamingspartner het rapport met u doornemen."
            : origineel.lead;
      }
      if (successBox) {
        successBox.textContent = poortModus
          ? "Dank u wel. We halen nu de woninggegevens op."
          : downloadModus
            ? "Dank u wel. Uw rapport wordt nu gedownload."
          : adviesModus
          ? "Bedankt! Uw aanvraag en het rapport zijn verstuurd naar " + partner + ". Zij nemen zo spoedig mogelijk contact met u op."
          : rapportModus
            ? "Bedankt! Het volledige rapport wordt gemaakt en komt binnen enkele minuten per e-mail binnen." + (metVragen && !betaaldeVariant() ? " Wij nemen telefonisch contact met u op om het rapport door te spreken." : "")
            : origineel.success;
      }
      if (submitBtn) {
        submitBtn.textContent = poortModus
          // Niet "Versturen": er wordt hier niets naar iemand gestuurd.
          ? "Doorgaan"
          : downloadModus
            ? "Downloaden"
          : adviesModus
          ? "Advies aanvragen"
          : rapportModus
            ? "Rapport aanvragen"
            : origineel.submit;
      }
    }

    // DE RAPPORTVRAGEN (feedback WoonWijzerWinkel, 20 november 2026).
    //
    // Bij de download van het snelle rapport en de aanvraag van het volledige: wil de
    // bezoeker het rapport doornemen met een expert, wil hij direct offertes, en welk
    // scenario heeft zijn voorkeur ("geen voorkeur" mag). Het opmerkingenveld blijft en
    // heet dan "Aanvullende vragen of opmerkingen".
    //
    // Alleen als de tenant `features.rapportVragen` aanzet; de teksten komen dan uit
    // /api/tenant (lib/rapport_wensen.js), zodat venster en leadmail dezelfde vraag noemen.

    function escapeHtml(t) {
      return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
      });
    }
    // Staat de vraag naar het volledige rapport bij deze knop? Niet als de tenant hem weglaat (perBron).
    function vraagtRapport(source) {
      const eigen = tenantData && tenantData.rapportVragen && tenantData.rapportVragen.perBron && tenantData.rapportVragen.perBron[source];
      return Array.isArray(eigen) ? eigen.indexOf("rapport") >= 0 : (VRAGEN_PER_BRON[source] || []).indexOf("rapport") >= 0;
    }
    // Zelfde regel als toestemmingStand() in lib/rapport_wensen.js.
    function toestemmingStand(source) {
      if (source === POORT_BRON) return null;
      const ct = tenantData && tenantData.contactToestemming;
      if (!ct) return null;
      if (ct.stand === "vinkje") return "vinkje";
      if (!(vragenAan() && vragenBron(source))) return null;
      if (ct.stand === "optioneel") return source === "offerte_aanvraag" ? "verklaring" : "optioneel";
      return "verklaring";
    }
    // De tekst naast het vinkje: bij een eigen stand die van contactToestemming, anders de
    // oorspronkelijke ("Optioneel: ik ga ermee akkoord ...").
    function zetAkkoordTekst(stand) {
      if (!akkoordSpan) return;
      const ct = tenantData && tenantData.contactToestemming;
      const tekst = (stand === "vinkje" || stand === "optioneel") && ct && ct.tekst ? ct.tekst : akkoordOrigineel;
      if (akkoordSpan.firstChild && akkoordSpan.firstChild.nodeType === 3) {
        akkoordSpan.firstChild.nodeValue = tekst + (akkoordSpan.childNodes.length > 1 ? " " : "");
      }
    }
    function vragenAan() {
      return Boolean(tenantData && tenantData.rapportVragen && typeof tenantData.rapportVragen === "object");
    }
    // Een tenant kan de vragen tot een paar knoppen beperken (features.rapportVragen als lijst,
    // 23 december 2026): DER en Softbee krijgen ze alleen bij "Kies dit scenario" en "Offertes
    // aanvragen"; hun bestelling of aanvraag van het volledige rapport blijft zoals hij was.
    function vragenBron(source) {
      const bronnen = tenantData && tenantData.rapportVragen && tenantData.rapportVragen.bronnen;
      if (Array.isArray(bronnen) && bronnen.indexOf(source) < 0) return false;
      return Boolean(VRAGEN_PER_BRON[source]);
    }
    // WELKE VRAGEN BIJ WELKE KNOP (Dennis, 20 december 2026).
    // - Rapport mailen/downloaden: geen vrijblijvend gesprek meer, wel offertes en het voorkeursscenario.
    // - Volledig rapport aanvragen: offertes en scenario (gesprek weg sinds 23-12-2026).
    // - "Kies dit scenario": het gekozen scenario staat ingevuld; de vragen zijn of de bezoeker het
    //   volledige rapport wil ontvangen en of hij offertes wil.
    // - "Offertes aanvragen": de bezoeker kiest een of meer scenario's en kan per maatregel aan- of
    //   uitvinken waarvoor hij een offerte wil.
    const VRAGEN_PER_BRON = {
      snel_rapport_download: ["offertes", "scenario"],
      // GEEN GESPREKSVRAAG MEER BIJ HET VOLLEDIGE RAPPORT (Dennis, 23 december 2026), net als
      // bij de andere formulieren.
      volledig_rapport: ["offertes", "scenario"],
      mid_report_full_cta: ["offertes", "scenario"],
      scenario_keuze: ["rapport", "offertes", "scenario"],
      offerte_aanvraag: ["offerteKeuze"],
    };
    function vraagZichtbaar(naam) {
      const el = vragenBlok && vragenBlok.querySelector("[data-vraag='" + naam + "']");
      return Boolean(el && vragenBlok.style.display !== "none" && el.style.display !== "none");
    }

    /**
     * De maatregelen van een scenariokaart, voluit (scenarioTekst neemt er hooguit drie, ingekort).
     * Van "Maatregelen" tot de subsidieregel; per regel het deel voor " — " (de toelichting).
     */
    function maatregelenVanKaart(kaart) {
      const regels = String(kaart.innerText || kaart.textContent || "")
        .replace(/\s*\(opent in een nieuw tabblad\)/gi, "")
        .split("\n").map(function (r) { return r.replace(/\s+/g, " ").trim(); }).filter(Boolean);
      const i = regels.findIndex(function (r) { return /^maatregelen$/i.test(r); });
      const uit = [];
      if (i < 0) return uit;
      for (let j = i + 1; j < regels.length && uit.length < 12; j++) {
        if (/\bISDE\b|subsidie|regeling/i.test(regels[j]) || /^[A-Z ]{6,}$/.test(regels[j])) break;
        if (/^(kies dit scenario|\u2713 gekozen scenario)$/i.test(regels[j])) break;
        const kort = regels[j].split(" — ")[0].trim();
        if (kort && !uit.includes(kort)) uit.push(kort.slice(0, 120));
      }
      return uit;
    }

    /** Per scenario de naam en de maatregelen, voor de offerteaanvraag. */
    function scenarioDetails() {
      let kaarten = $$(document, ".mid-report .mid-kaart");
      if (!kaarten.length) kaarten = $$(document, ".mid-report .mid-mobile-card");
      const namen = scenarioKeuzes();
      return kaarten.map(function (k, i) {
        return { naam: namen[i] || scenarioTekst(k), maatregelen: maatregelenVanKaart(k) };
      }).filter(function (d) { return d.naam; });
    }

    /** De keuzelijst van de offerteaanvraag: per scenario een vinkje, daaronder de maatregelen. */
    // EEN VOLLEDIG SCENARIO, GEEN LOSSE MAATREGELEN (Dennis, 21 december 2026): de offerte
    // wordt opgemaakt op basis van het hele scenario, dat past bij het advies. Per scenario een
    // keuzerondje met alleen de scenariotitel (23-12). Het gekozen scenario uit het rapport
    // (window.__gekozenScenario) staat al aan.
    function vulOfferteKeuze() {
      const doos = vragenBlok && vragenBlok.querySelector("[data-offerte-keuze-lijst]");
      if (!doos) return;
      doos.innerHTML = "";
      const gekozen = Number(window.__gekozenScenario);
      scenarioDetails().forEach(function (d, i) {
        const groep = document.createElement("label");
        groep.setAttribute("data-offerte-scenario", String(i));
        groep.style.cssText = "display:flex;align-items:flex-start;gap:.6rem;padding:.6rem .75rem;border:1px solid rgba(0,0,0,.12);border-radius:8px;cursor:pointer;";
        const r = document.createElement("input");
        // MEERDERE SCENARIO'S (Dennis, 23 december 2026): vinkjes in plaats van keuzerondjes.
        r.type = "checkbox";
        r.name = "offerteScenario";
        r.value = String(i);
        r.style.cssText = "width:18px;height:18px;margin:.15rem 0 0;flex:0 0 auto;";
        if (Number.isInteger(gekozen) && gekozen === i) r.checked = true;
        groep.appendChild(r);
        const tekst = document.createElement("span");
        tekst.style.cssText = "display:flex;flex-direction:column;gap:.25rem;font-size:.9rem;line-height:1.4;";
        const kop = document.createElement("strong");
        kop.textContent = d.naam;
        tekst.appendChild(kop);
        // ALLEEN DE TITEL (Dennis, 23 december 2026): geen maatregelenlijst onder het scenario,
        // op de website en de zuil. De maatregelen gaan wel mee in de aanvraag (uit.maatregelen).
        groep.appendChild(tekst);
        doos.appendChild(groep);
      });
      notifyHeightChange();
    }

    /**
     * Een herkenbare naam voor een scenariokaart. De drie kaarten hebben vaak dezelfde
     * labelsprong en dezelfde kop ("C → A", "Voor de laagste investering naar A"), dus
     * die alleen zeggen de bezoeker niets. Daarom: "Scenario 1 – C → A: spouwmuur
     * isoleren + glas vervangen (€ 4.000 netto)", uit de zichtbare tekst van de kaart.
     * Live gezien (21-11): zonder subsidie heet het blok "INVESTERING", en onder de
     * maatregelen staat altijd een ISDE-regel die geen maatregel is.
     */
    function scenarioTekst(kaart) {
      // De maatregellinks in het rapport dragen een verborgen hint voor schermlezers
      // ("(opent in een nieuw tabblad)", lib/mid_renderer.js van de report-api). Die is
      // visueel verborgen maar niet display:none, dus innerText neemt hem mee, en hij
      // stond in de scenariokeuze van het downloadvenster (live WWW, 24-11-2026).
      const regels = String(kaart.innerText || kaart.textContent || "")
        .replace(/\s*\(opent in een nieuw tabblad\)/gi, "")
        .split("\n").map(function (s) { return s.replace(/\s+/g, " ").trim(); }).filter(Boolean);
      if (!regels.length) return "";
      const naam = regels[0];
      const sprong = regels.find(function (s) { return /^[A-G][+]*\s*→\s*[A-G][+]*$/.test(s); }) || "";
      // "NETTO INVESTERING" als er subsidie af gaat, anders alleen "INVESTERING".
      const iInv = regels.findIndex(function (s) { return /^(netto |verwachte )?investering$/i.test(s); });
      const netto = iInv >= 0 && /netto/i.test(regels[iInv]);
      const investering = iInv >= 0 && /€/.test(regels[iInv + 1] || "") ? regels[iInv + 1] : "";
      const iMaat = regels.findIndex(function (s) { return /^maatregelen$/i.test(s); });
      const maatregelen = [];
      if (iMaat >= 0) {
        for (let i = iMaat + 1; i < regels.length && maatregelen.length < 3; i++) {
          // Onder de maatregelen staat een regel over de subsidie ("ISDE: indicatief ...",
          // "Geen ISDE voor dit pakket ..."): daar houdt de lijst op.
          if (/\bISDE\b|subsidie|regeling/i.test(regels[i]) || /^[A-Z ]{6,}$/.test(regels[i])) break;
          // "Ca. 20 zonnepanelen op ..." -> "ca. 20 zonnepanelen": het aantal houdt twee
          // scenario's met alleen zonnepanelen uit elkaar.
          const kort = regels[i].split(" — ")[0].split(/ (van|op|door|naar) /)[0].trim();
          if (kort) maatregelen.push(kort.charAt(0).toLowerCase() + kort.slice(1));
        }
      }
      let tekst = naam;
      if (sprong && sprong !== naam) tekst += " – " + sprong;
      if (maatregelen.length) tekst += ": " + maatregelen.join(" + ");
      if (investering) tekst += " (" + investering + (netto ? " netto)" : ")");
      return tekst.slice(0, 200);
    }

    /**
     * De scenario's zoals ze in het rapport op dit scherm staan. Een pagina mag ze zelf
     * aanleveren via window.__scenarioKeuzes(); anders lezen we ze uit het rapport: de
     * kaartweergave (.mid-kaart) of, bij de tabel, de mobiele kaarten die altijd in de
     * HTML staan (.mid-mobile-card). Per kaart: het label ("Naar label A") en de naam.
     */
    function scenarioKeuzes() {
      try {
        if (typeof window.__scenarioKeuzes === "function") {
          const eigen = window.__scenarioKeuzes();
          if (Array.isArray(eigen) && eigen.length) return eigen.map(String).filter(Boolean);
        }
      } catch (_) {}
      const uit = [];
      let kaarten = $$(document, ".mid-report .mid-kaart");
      if (!kaarten.length) kaarten = $$(document, ".mid-report .mid-mobile-card");
      kaarten.forEach(function (kaart) {
        const tekst = scenarioTekst(kaart);
        if (tekst && !uit.includes(tekst)) uit.push(tekst);
      });
      return uit;
    }

    function maakVragenBlok() {
      if (vragenBlok || !form) return vragenBlok;
      const v = tenantData.rapportVragen;
      vragenBlok = document.createElement("div");
      vragenBlok.setAttribute("data-rapport-vragen", "");
      vragenBlok.style.cssText = "margin:.75rem 0;display:flex;flex-direction:column;gap:.85rem;";
      function jaNeeVraag(naam, tekst) {
        const groep = document.createElement("fieldset");
        groep.style.cssText = "border:0;margin:0;padding:0;min-width:0;";
        const legend = document.createElement("legend");
        legend.style.cssText = "font-size:.9rem;font-weight:600;line-height:1.4;margin:0 0 .35rem;padding:0;";
        legend.textContent = tekst + " ";
        const ster = document.createElement("span");
        ster.className = "contactModal__req";
        ster.setAttribute("aria-hidden", "true");
        ster.textContent = "*";
        legend.appendChild(ster);
        groep.appendChild(legend);
        const rij = document.createElement("div");
        rij.style.cssText = "display:flex;gap:1.25rem;flex-wrap:wrap;";
        [["ja", "Ja"], ["nee", "Nee"]].forEach(function (paar) {
          const l = document.createElement("label");
          l.style.cssText = "display:inline-flex;align-items:center;gap:.4rem;font-size:.9rem;cursor:pointer;";
          const r = document.createElement("input");
          r.type = "radio";
          r.name = naam;
          r.value = paar[0];
          // Zelfde reden als bij het toestemmingsvinkje: tenant-CSS zet input op 100%.
          r.style.cssText = "width:18px;height:18px;margin:0;flex:0 0 auto;";
          l.appendChild(r);
          l.appendChild(document.createTextNode(paar[1]));
          rij.appendChild(l);
        });
        groep.appendChild(rij);
        return groep;
      }
      // HET GESPREK ALS ONDERDEEL VAN DE DIENST (GESPREK_IN_DIENST, lib/rapport_wensen.js).
      // Geen ja/nee maar een vermelding van het gesprek, met een LEEG vakje om het af te
      // slaan. Nooit vooraf aangevinkt: zie de uitleg in lib/rapport_wensen.js.
      function gesprekInDienstBlok() {
        const blok = document.createElement("div");
        blok.setAttribute("data-gesprek-in-dienst", "");
        blok.style.cssText = "display:flex;flex-direction:column;gap:.4rem;padding:.75rem;border-radius:8px;background:rgba(0,0,0,.04);";
        const kop = document.createElement("strong");
        kop.style.cssText = "font-size:.95rem;line-height:1.4;";
        kop.textContent = v.gesprekKop || "";
        const tekst = document.createElement("p");
        tekst.style.cssText = "margin:0;font-size:.9rem;line-height:1.45;";
        tekst.textContent = v.gesprekTekst || "";
        const l = document.createElement("label");
        l.style.cssText = "display:inline-flex;align-items:center;gap:.45rem;font-size:.85rem;cursor:pointer;";
        const vak = document.createElement("input");
        vak.type = "checkbox";
        vak.name = "wensGeenGesprek";
        vak.checked = false;
        vak.style.cssText = "width:18px;height:18px;margin:0;flex:0 0 auto;";
        l.appendChild(vak);
        l.appendChild(document.createTextNode(v.geenGesprek || "Ik wil geen gesprek."));
        blok.appendChild(kop);
        blok.appendChild(tekst);
        blok.appendChild(l);
        return blok;
      }
      const expertVraag = v.gesprekInDienst ? gesprekInDienstBlok() : jaNeeVraag("wensExpert", v.expertGesprek);
      expertVraag.setAttribute("data-vraag", "expert");
      vragenBlok.appendChild(expertVraag);
      const rapportVraag = jaNeeVraag("wensRapport", v.rapport || "Wilt u het volledige rapport met alle details over dit scenario per e-mail ontvangen?");
      rapportVraag.setAttribute("data-vraag", "rapport");
      vragenBlok.appendChild(rapportVraag);
      const offerteVraag = jaNeeVraag("wensOffertes", v.offertes);
      offerteVraag.setAttribute("data-vraag", "offertes");
      vragenBlok.appendChild(offerteVraag);
      // De offerteaanvraag: één volledig scenario (vulOfferteKeuze).
      const offerteKeuze = document.createElement("div");
      offerteKeuze.setAttribute("data-vraag", "offerteKeuze");
      offerteKeuze.style.cssText = "display:flex;flex-direction:column;gap:.5rem;";
      const okKop = document.createElement("span");
      okKop.style.cssText = "font-size:.9rem;font-weight:600;line-height:1.4;";
      okKop.textContent = (v.offerteKeuze || "Voor welke scenario's wilt u een offerte ontvangen?") + " ";
      const okSter = document.createElement("span");
      okSter.className = "contactModal__req";
      okSter.setAttribute("aria-hidden", "true");
      okSter.textContent = "*";
      okKop.appendChild(okSter);
      offerteKeuze.appendChild(okKop);
      const okHulp = document.createElement("span");
      okHulp.style.cssText = "display:block;font-size:.85rem;opacity:.75;line-height:1.4;margin:-.25rem 0 .25rem;";
      okHulp.textContent = "U kunt meerdere scenario's aanvinken.";
      offerteKeuze.appendChild(okHulp);
      const okLijst = document.createElement("div");
      okLijst.setAttribute("data-offerte-keuze-lijst", "");
      okLijst.style.cssText = "display:flex;flex-direction:column;gap:.5rem;";
      offerteKeuze.appendChild(okLijst);
      vragenBlok.appendChild(offerteKeuze);
      // Het telefoonnummer verschijnt en verdwijnt met het antwoord op het expertgesprek.
      vragenBlok.addEventListener("change", function (e) {
        if (e.target && (e.target.name === "wensExpert" || e.target.name === "wensGeenGesprek" || e.target.name === "wensOffertes")) zetContactVelden();
      });

      const keuze = document.createElement("label");
      keuze.setAttribute("data-vraag", "scenario");
      keuze.style.cssText = "display:flex;flex-direction:column;gap:.35rem;";
      const kop = document.createElement("span");
      kop.style.cssText = "font-size:.9rem;font-weight:600;line-height:1.4;";
      kop.textContent = v.scenario + " ";
      const ster = document.createElement("span");
      ster.className = "contactModal__req";
      ster.setAttribute("aria-hidden", "true");
      ster.textContent = "*";
      kop.appendChild(ster);
      const select = document.createElement("select");
      select.name = "wensScenario";
      keuze.appendChild(kop);
      keuze.appendChild(select);
      vragenBlok.appendChild(keuze);

      // De privacyverklaring stond bij het toestemmingsvinkje, en dat staat hier niet in
      // beeld. Wie gevraagd wordt om contact moet kunnen lezen wat er met zijn gegevens
      // gebeurt.
      const privacyUrl = tenantData.lead && tenantData.lead.privacyUrl;
      if (privacyUrl) {
        const regel = document.createElement("p");
        regel.style.cssText = "margin:0;font-size:.8rem;line-height:1.4;opacity:.8;";
        regel.textContent = "Wij gaan zorgvuldig met uw gegevens om, zie de ";
        const a = document.createElement("a");
        a.href = privacyUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = "privacyverklaring";
        regel.appendChild(a);
        regel.appendChild(document.createTextNode("."));
        vragenBlok.appendChild(regel);
      }

      // EERST DE VRAGEN, DAN DE CONTACTGEGEVENS (feedback WoonWijzerWinkel, 24 november
      // 2026). De bezoeker beslist eerst wat hij wil -- een gesprek, offertes -- en ziet dan
      // pas welke gegevens daarvoor nodig zijn: het telefoonnummer alleen bij een gesprek.
      // Hiervoor stonden de vragen onder de contactvelden, boven het opmerkingenveld.
      const kopContact = $(modal, ".contactModal__sectionLabel") || $(modal, ".contactModal__grid");
      const berichtRij = message ? message.closest("label") : null;
      if (kopContact && kopContact.parentNode) kopContact.parentNode.insertBefore(vragenBlok, kopContact);
      else if (berichtRij && berichtRij.parentNode) berichtRij.parentNode.insertBefore(vragenBlok, berichtRij);
      else {
        const acties = submitBtn ? submitBtn.closest(".contactModal__actions") : null;
        if (acties && acties.parentNode) acties.parentNode.insertBefore(vragenBlok, acties);
        else form.appendChild(vragenBlok);
      }
      return vragenBlok;
    }

    /** De scenariolijst opnieuw vullen: het rapport kan sinds de vorige keer veranderd zijn. */
    function vulScenarios(source) {
      const select = vragenBlok?.querySelector("[name='wensScenario']");
      if (!select) return;
      const vorige = select.value;
      const opties = scenarioKeuzes();
      select.innerHTML = "";
      const leeg = document.createElement("option");
      leeg.value = "";
      leeg.textContent = "Maak een keuze";
      select.appendChild(leeg);
      // BIJ "RAPPORT MAILEN" OOK ALLE SCENARIO'S (Dennis, 29 december 2026). Het gemailde
      // rapport bevat ze alle drie, dus de bezoeker kiest een scenario of ze allemaal. "Alle
      // scenario's" neemt daar de plaats in van "Geen voorkeur": twee keuzes die op hetzelfde
      // neerkomen maken de lijst alleen onduidelijker. Bij de andere knoppen blijft het zoals het was.
      const slot = source === "snel_rapport_download"
        ? (tenantData.rapportVragen.alleScenarios || "Alle scenario's")
        : (tenantData.rapportVragen.geenVoorkeur || "Geen voorkeur");
      opties.concat([slot]).forEach(function (t) {
        const o = document.createElement("option");
        o.value = t;
        o.textContent = t;
        select.appendChild(o);
      });
      if (vorige && Array.from(select.options).some(function (o) { return o.value === vorige; })) select.value = vorige;
      // HET SCENARIO DAT DE BEZOEKER IN HET RAPPORT KOOS (Wouter, WoonWijzerWinkel,
      // 18 december 2026). Een pagina die de scenario's aantikbaar maakt, zet
      // window.__gekozenScenario op het volgnummer van de kaart (0, 1, 2) -- dezelfde
      // volgorde als scenarioKeuzes() -- en dan staat dat scenario hier al ingevuld.
      // Een eigen keuze in dit venster gaat voor.
      else if (!vorige) {
        const nr = Number(window.__gekozenScenario);
        if (Number.isInteger(nr) && nr >= 0 && nr < opties.length) select.value = opties[nr];
      }
    }

    /** Zet de vragen aan of uit voor deze bron. Geeft terug of ze in beeld staan. */
    function zetVragen(source) {
      const aan = vragenAan() && vragenBron(source);
      if (aan) {
        maakVragenBlok();
        // Een tenant kan per knop zelf kiezen welke vragen er staan (rapportVragen.perBron).
        const eigen = tenantData.rapportVragen.perBron && tenantData.rapportVragen.perBron[source];
        const welke = Array.isArray(eigen) ? eigen : (VRAGEN_PER_BRON[source] || []);
        $$(vragenBlok, "[data-vraag]").forEach(function (el) {
          el.style.display = welke.indexOf(el.getAttribute("data-vraag")) >= 0 ? "" : "none";
        });
        vulScenarios(source);
        if (welke.indexOf("offerteKeuze") >= 0) vulOfferteKeuze();
      }
      if (vragenBlok) vragenBlok.style.display = aan ? "flex" : "none";
      if (berichtLabel && berichtLabelTekst !== null) {
        berichtLabel.firstChild.nodeValue = aan
          ? (tenantData.rapportVragen.opmerkingen || "Aanvullende vragen of opmerkingen") + " "
          : berichtLabelTekst;
      }
      return aan;
    }

    /** De antwoorden, of null als de vragen niet in beeld staan. */
    function leesWensen() {
      if (!vragenBlok || vragenBlok.style.display === "none") return null;
      const gekozen = function (naam) {
        const r = vragenBlok.querySelector("input[name='" + naam + "']:checked");
        return r ? r.value : "";
      };
      // Alleen wat in beeld stond telt; een vraag die bij deze knop niet gesteld is, blijft leeg
      // (en heet in de leadmail niet "nee").
      // Bij het gesprek als onderdeel van de dienst is "ja" de stand zonder vinkje.
      const geenGesprek = vragenBlok.querySelector("input[name='wensGeenGesprek']");
      const uit = {
        expertGesprek: !vraagZichtbaar("expert") ? "" : geenGesprek ? (geenGesprek.checked ? "nee" : "ja") : gekozen("wensExpert"),
        offertes: vraagZichtbaar("offertes") ? gekozen("wensOffertes") : "",
        scenario: vraagZichtbaar("scenario") ? (vragenBlok.querySelector("[name='wensScenario']")?.value || "") : "",
      };
      if (vraagZichtbaar("rapport")) uit.rapport = gekozen("wensRapport");
      // WELKE KAART HET GEKOZEN SCENARIO IS (Dennis, 30 december 2026): bij Rapport mailen met
      // één scenario bevat de pdf alleen die kaart. Het volgnummer komt van de kaart zelf, niet
      // van de plek in de lijst: die lijst laat dubbele namen weg. Een pagina met eigen
      // scenarionamen (window.__scenarioKeuzes) geeft geen nummer mee; dan blijft de pdf heel.
      if (uit.scenario && typeof window.__scenarioKeuzes !== "function") {
        let kaarten = $$(document, ".mid-report .mid-kaart");
        if (!kaarten.length) kaarten = $$(document, ".mid-report .mid-mobile-card");
        const nr = kaarten.findIndex(function (k) { return scenarioTekst(k) === uit.scenario; });
        if (nr >= 0) uit.scenarioNummer = nr;
      }
      if (vraagZichtbaar("offerteKeuze")) {
        // Meerdere scenario's mogen (23-12): namen gescheiden door "; " (rapport_wensen kent dat),
        // de maatregelen van alle gekozen scenario's samen, zonder dubbele.
        const details = scenarioDetails();
        const gekozen = Array.prototype.slice
          .call(vragenBlok.querySelectorAll("input[name='offerteScenario']:checked"))
          .map(function (k) { return details[Number(k.value)]; })
          .filter(Boolean);
        uit.offertes = gekozen.length ? "ja" : "";
        uit.scenario = gekozen.map(function (d) { return d.naam; }).join("; ");
        // De maatregelen van de gekozen scenario's gaan mee, zodat de offerte erop te maken is.
        uit.maatregelen = gekozen.reduce(function (alle, d) {
          d.maatregelen.forEach(function (m) { if (alle.indexOf(m) < 0) alle.push(m); });
          return alle;
        }, []);
        uit.offerteAanvraag = true;
      }
      return uit;
    }

    // Toestemmingsvinkje voor de lead.
    //
    // De tekst komt van de runtime (/api/tenant), met de partnernaam er al in
    // verwerkt. Zo staat die zin op een plek in plaats van in vier kopieen van dit
    // bestand -- dezelfde reden als bij het gedeelde rapportprofiel.
    //
    // Zonder vinkje gaat de lead nog steeds als mail naar de partner; alleen de
    // centrale database krijgt hem niet, want die weigert een lead zonder
    // vastgelegde instemming. Lukt het ophalen niet, dan verandert er dus niets aan
    // wat de bezoeker kan: het formulier blijft werken.
    let akkoordVak = null;
    let akkoordSpan = null;
    let akkoordOrigineel = "";
    (async function plaatsToestemming() {
      try {
        const tenant = await haalTenant();
        // De naam van de partner komt uit diezelfde gegevens. Stond het venster al
        // open voordat ze binnen waren, dan stond er "onze partner"; nu niet meer.
        if (adviesModus || (vragenAan() && vragenBron(huidigeBron))) pasTekstenAan(huidigeBron);
        // De zin "met het versturen geeft u ... toestemming" boven de knoppen (23-12-2026).
        if (!form.querySelector("[data-contact-verklaring]")) {
          const verklaring = document.createElement("p");
          verklaring.setAttribute("data-contact-verklaring", "");
          verklaring.style.cssText = "margin:.75rem 0;padding:.6rem .75rem;border-left:3px solid currentColor;background:rgba(0,0,0,.04);font-size:.9rem;font-weight:600;line-height:1.4;display:none;";
          const actiesV = (submitBtn && submitBtn.closest(".contactModal__actions")) || null;
          if (actiesV && actiesV.parentNode) actiesV.parentNode.insertBefore(verklaring, actiesV);
          else form.appendChild(verklaring);
        }
        const tekst = tenant && tenant.lead && tenant.lead.tekst;
        if (!tekst || form.querySelector("[data-contact-akkoord]")) {
          if (modal.classList.contains("is-open")) zetStand(huidigeBron);
          return;
        }

        const rij = document.createElement("label");
        rij.setAttribute("data-contact-akkoord-rij", "");
        rij.style.cssText = "display:flex;gap:.5rem;align-items:flex-start;margin:.75rem 0;font-size:.875rem;line-height:1.4;";
        const vak = document.createElement("input");
        vak.type = "checkbox";
        // OPTIONEEL, en dat is het hele punt.
        //
        // Dit vinkje stond op `required`, terwijl de tekst om iets heel anders
        // vraagt dan om het rapport te mogen maken: toestemming om je gegevens
        // aan de opvolgpartner te geven. Je kon het volledige rapport dus niet
        // krijgen zonder die doorgifte te accepteren. Toestemming die je moet
        // geven om de dienst te krijgen is geen vrije toestemming, en de
        // privacyverklaring beloofde het tegendeel: "opvolging -- alleen als u
        // daar toestemming voor geeft".
        //
        // Het rapport zelf hangt hier niet aan: dat loopt via een eigen
        // aanroep (/api/internal/full/render) die het formulier na het
        // versturen doet. Zonder vinkje krijgt de bezoeker dus gewoon zijn
        // rapport, en gaat er niets naar de partner -- zie de advies_aanvraag-
        // route in index.js, die de partnermail sinds 18 oktober 2026 aan deze
        // instemming koppelt.
        vak.required = false;
        vak.setAttribute("data-contact-akkoord", "");
        // MAAT EXPLICIET, want de tenant-stylesheets zetten `input { width:100% }`
        // voor de formuliervelden. Zonder deze regel werd het vinkje even breed
        // als de hele rij (gemeten: 500 px) en werd de tekst ernaast tot een
        // kolom van een letter breed geperst. `flex:0 0 auto` helpt daar niet
        // tegen: dat regelt het groeien en krimpen, niet de breedte zelf.
        vak.style.cssText = "margin-top:.2rem;flex:0 0 auto;width:18px;height:18px;";
        const span = document.createElement("span");
        span.style.cssText = "flex:1 1 auto;min-width:0;";
        // "Optioneel:" VOORAAN, niet achteraan. Een vinkje dat verplicht oogt
        // wordt "voor de zekerheid" aangezet, en dan is de toestemming net zo
        // min vrij gegeven als toen hij echt verplicht was. Achteraan belandde
        // het woord bovendien tussen de slotzin en de privacylink in
        // ("... zie de privacyverklaring. (optioneel) Privacyverklaring"), en
        // dat leest als een voetnoot in plaats van als de kern.
        const tekstMetHint = `Optioneel: ${tekst.charAt(0).toLowerCase()}${tekst.slice(1)}`;
        akkoordOrigineel = tekstMetHint;
        akkoordSpan = span;
        span.textContent = tekstMetHint;
        if (tenant.lead.privacyUrl) {
          span.textContent = tekstMetHint + " ";
          const a = document.createElement("a");
          a.href = tenant.lead.privacyUrl;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = "Privacyverklaring";
          span.appendChild(a);
        }
        rij.appendChild(vak);
        rij.appendChild(span);
        // BOVEN DE KNOPPENRIJ, NIET ERIN.
        //
        // Dit zette de regel vlak voor de verstuurknop, en die staat in
        // .contactModal__actions -- een flexrij met de knoppen rechts. Een
        // zin van twee regels komt daar tussen de twee knoppen te staan, en
        // omdat een flexrij zijn kinderen even hoog maakt, rekten "Annuleren"
        // en "Versturen" mee tot blokken van ruim 200 pixels, met de tekst
        // eroverheen en een horizontale schuifbalk eronder. Live gezien op de
        // Softbee-pagina, 22 oktober 2026.
        //
        // De toestemming hoort boven de knoppen: je leest hem voordat je
        // verstuurt.
        const acties = (submitBtn && submitBtn.closest(".contactModal__actions")) || null;
        if (acties && acties.parentNode) acties.parentNode.insertBefore(rij, acties);
        else if (submitBtn && submitBtn.parentNode) submitBtn.parentNode.insertBefore(rij, submitBtn);
        else form.appendChild(rij);
        akkoordVak = vak;
        // DE STAND ER NOG EEN KEER OVER.
        //
        // Deze functie is async: de rij komt pas binnen nadat /api/tenant heeft geantwoord,
        // en dat kan ná het openen van het venster zijn. Zonder deze regel verscheen in de
        // poortstand alsnog een toestemmingsvinkje, een halve seconde later, bij een vraag
        // die daar niet gesteld wordt.
        if (modal.classList.contains("is-open")) zetStand(huidigeBron);
      } catch (_) {
        // Geen vinkje: de lead gaat dan alleen als mail, zoals voorheen.
      }
    })();

    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      errorBox?.setAttribute("hidden", "");
      successBox?.setAttribute("hidden", "");

      const data = {
        firstName: (form.firstName?.value || "").trim(),
        lastName:  (form.lastName?.value  || "").trim(),
        email:     (form.email?.value     || "").trim(),
        phone:     (form.phone?.value     || "").trim(),
        message:   (form.message?.value   || "").trim(),
        sourcePage: (form.sourcePage?.value || ""),
        // Website of digitale zuil in de winkel (assets/kiosk.js).
        kanaal: (window.OVKiosk && typeof window.OVKiosk.kanaal === "function") ? window.OVKiosk.kanaal() : "website",
        // De knop op de site waarmee de bezoeker binnenkwam (?bron=, via embed.js; Dennis 31-12-2026).
        bron: ovBron(),
        // Honeypot — real users should leave this empty. Bots fill all fields.
        website:   (form.website?.value   || ""),
        // Optional report context. Each page populates window.__leadContext
        // with whatever it has: mid_report sends the rendered report HTML
        // + confirmed data, full_start sends partial form data, full_done
        // sends just the order_id (server enriches the rest).
        context: (typeof window.__leadContext === "object" && window.__leadContext) ? window.__leadContext : null,
        // Alleen true als de bezoeker het vinkje werkelijk aanzette. De runtime
        // meldt de lead zonder dit niet bij de centrale database.
        akkoord: akkoordVak ? akkoordVak.checked === true : false,
      };

      // Met de rapportvragen in beeld zijn de antwoorden de toestemming: ja op het
      // expertgesprek of op offertes is de vraag om contact. De runtime rekent dat zelf
      // ook zo uit; dit is voor de pagina, die `akkoord` doorgeeft aan de aanvraag.
      const wensen = leesWensen();
      if (wensen) {
        data.wensen = wensen;
        data.akkoord = wensen.expertGesprek === "ja" || wensen.offertes === "ja";
      }
      // Toestemming voor contact (23-12-2026): versturen is akkoord bij de verklaring; bij een
      // vinkje telt het vinkje (ja op offertes blijft ook gelden).
      const ctStand = toestemmingStand(huidigeBron);
      const vinkjeAan = Boolean(akkoordVak && akkoordVak.checked);
      if (ctStand === "verklaring") data.akkoord = true;
      else if (ctStand) data.akkoord = vinkjeAan || data.akkoord === true;

      // DE POORT MELDT ZICHZELF.
      //
      // De runtime leest `context.productType` en mailt de poortaanvraag daarom niet. Dat
      // staat hier en niet bij de pagina: de bron van het venster weet wat dit is, en een
      // pagina die het vergeet zou de partner een mail bezorgen bij elke bezoeker.
      if (huidigeBron === POORT_BRON) {
        data.context = Object.assign({}, data.context || {}, { productType: POORT_BRON });
      }

      // Quick client-side checks. Server validates again.
      const missing = [];
      // Met de vragen in beeld: een optioneel naamveld (in firstName) en een telefoonnummer
      // alleen bij ja op het expertgesprek. Zie zetContactVelden().
      const kort = Boolean(wensen) && form.lastName && form.lastName.required === false;
      if (kort) data.lastName = "";
      // Volledig rapport (23-12-2026): telefoon verplicht, wij bellen om het door te spreken.
      const telefoonNodig = !wensen || wensen.expertGesprek === "ja"
        || (!betaaldeVariant() && (huidigeBron === "volledig_rapport" || huidigeBron === "mid_report_full_cta"));
      // Bij de offerteaanvraag is het telefoonnummer optioneel maar wel handig; het staat in beeld.
      if (!kort && !data.firstName) missing.push("Voornaam");
      if (!kort && !data.lastName)  missing.push("Achternaam");
      if (!data.email || !/^\S+@\S+\.\S+$/.test(data.email)) missing.push("E-mailadres");
      if (telefoonNodig && (!data.phone || data.phone.replace(/\D/g, "").length < 6)) missing.push("Telefoonnummer");
      if (!telefoonNodig) data.phone = "";
      if (wensen) {
        if (vraagZichtbaar("expert") && !wensen.expertGesprek) missing.push("gesprek met een expert (ja of nee)");
        if (vraagZichtbaar("rapport") && !wensen.rapport) missing.push("volledig rapport (ja of nee)");
        if (vraagZichtbaar("offertes") && !wensen.offertes) missing.push("offertes (ja of nee)");
        if (vraagZichtbaar("scenario") && !wensen.scenario) missing.push("voorkeursscenario");
        if (vraagZichtbaar("offerteKeuze") && !wensen.scenario) missing.push("het scenario voor de offerte");
      }
      if (ctStand === "vinkje" && akkoordVak && !vinkjeAan) missing.push("het vinkje voor de toestemming van de klant");
      if (missing.length) {
        if (errorBox) {
          errorBox.textContent = "Controleer de volgende velden: " + missing.join(", ") + ".";
          errorBox.removeAttribute("hidden");
        }
        return;
      }
      if (data.message.length > MAX_MESSAGE) {
        if (errorBox) {
          errorBox.textContent = "Opmerkingen mogen maximaal " + MAX_MESSAGE + " tekens bevatten.";
          errorBox.removeAttribute("hidden");
        }
        return;
      }

      submitBtn?.setAttribute("disabled", "");
      const originalLabel = submitBtn?.textContent;
      if (submitBtn) submitBtn.textContent = "Versturen…";

      try {
        const res = await fetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const json = await res.json().catch(function () { return null; });
        if (!res.ok || !json || json.ok !== true) {
          // De server geeft zelf een Nederlandse melding (validatie, te veel
          // aanvragen); zonder die melding blijft het een algemene zin, nooit
          // een statuscode.
          const fout = new Error(json?.error || "");
          fout.vanServer = Boolean(json?.error);
          throw fout;
        }
        // Success. De gegevens blijven in dit tabblad staan, zodat de toestemmingsvraag bij
        // het rapport ze niet opnieuw hoeft te stellen. Zie de kop van dit bestand.
        bewaarGegevens(data);
        form.reset();
        if (counter) counter.textContent = "0/" + MAX_MESSAGE;
        // Hide everything except the success box so the user gets a clean
        // confirmation. The form is restored next time the modal opens.
        // De toestemmingsregel staat er ook nog: die wordt los aangemaakt in
        // plaatsToestemming() en draagt geen van de klassen hierboven. Zonder
        // het laatste stukje van deze lijst bleef na het versturen een
        // aanvinkbaar vakje onder de bedankregel staan -- een keuze die niets
        // meer doet, bij een aanvraag die al verstuurd is.
        $$(modal, ".contactModal__sectionLabel, .contactModal__grid, .contactModal__field, .contactModal__actions, [data-contact-akkoord-rij], [data-contact-verklaring], [data-rapport-vragen]").forEach(function (el) {
          el.style.display = "none";
        });
        // Also collapse the lead paragraph so the modal feels resolved.
        const leadP = $(modal, ".contactModal__lead");
        if (leadP) leadP.style.display = "none";
        // Op de zuil: lukte het mailen van het rapport niet, dan zegt de bedankregel dat.
        if (json && json.rapport_gemaild === false && successBox) {
          const opZuil = window.OVKiosk && typeof window.OVKiosk.kanaal === "function" && window.OVKiosk.kanaal() === "kiosk";
          successBox.textContent = opZuil
            ? "Uw gegevens zijn ontvangen, maar het rapport kon niet worden gemaild. Vraag een medewerker in de winkel om het voor u te versturen."
            : "Uw gegevens zijn ontvangen, maar het rapport kon niet worden gemaild. Wij sturen het u zo snel mogelijk alsnog toe.";
        }
        // DE KLANTLINK (24-12-2026): na elke aanvraag de volgende stap, dat de hypotheekadviseur
        // contact opneemt over de financiering. De zin komt van /api/tenant (lib/klantlinks.js).
        const kl = tenantData && tenantData.klantlink;
        if (kl && kl.modus === "klant" && kl.volgendeStap && successBox && huidigeBron !== POORT_BRON) {
          successBox.textContent = (successBox.textContent || "").trim() + " " + kl.volgendeStap;
        }
        successBox?.removeAttribute("hidden");
        notifyHeightChange();
        // De pagina mag hierna nog iets doen met dezelfde gegevens -- bij
        // "volledig_rapport" is dat het aanmaken van de bestelling. Een
        // gebeurtenis en geen terugroep: dit bestand is gedeeld, en een
        // tenant die niets meeluistert hoort er niets van te merken.
        try {
          document.dispatchEvent(new CustomEvent("contact-lead-verstuurd", {
            detail: { bron: huidigeBron, gegevens: data, antwoord: json },
          }));
        } catch (_) {}
      } catch (err) {
        if (errorBox) {
          // Het terugvaladres stond hier per tenant hardgecodeerd; nu komt het uit
          // /api/tenant, zodat dit bestand voor iedereen hetzelfde kan zijn.
          var tenantMail = (tenantData && tenantData.contact && tenantData.contact.email) || "";
          // Een netwerkfout ("Failed to fetch", "Load failed") is technisch en
          // in het Engels; die zetten we om naar een gewone zin.
          var reden = err && err.vanServer
            ? String(err.message).trim().replace(/([^.!?])$/, "$1.")
            : (err instanceof TypeError ? "Er is geen verbinding. Probeer het later opnieuw." : "Probeer het later opnieuw.");
          errorBox.textContent = "Versturen mislukt. " + reden +
            (tenantMail ? " U kunt ook rechtstreeks mailen naar " + tenantMail + "." : "");
          errorBox.removeAttribute("hidden");
        }
      } finally {
        submitBtn?.removeAttribute("disabled");
        if (submitBtn && originalLabel) submitBtn.textContent = originalLabel;
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
