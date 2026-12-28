/*
 * assets/klantlink.js -- de klantlink in de tool (runtime, lib/klantlinks.js; Dennis 24-12-2026).
 *
 * Twee standen, die /api/tenant per bezoeker meegeeft (`klantlink.modus`):
 *
 * ADVISEUR (ingelogd): een knop "Deel met klant" in de adviseursbalk en bij het rapport. Het
 *   venster vraagt eerst het kanaal: WhatsApp (naam + telefoonnummer), e-mail (naam +
 *   e-mailadres) of de link zelf kopiëren (naam optioneel; Dennis 28-12). WhatsApp opent met het bericht en de link klaar; e-mail verstuurt de tool zelf.
 *   "Link kopieren" staat er altijd bij. Is er al een woning ingevuld, dan gaat die mee: de klant
 *   ziet dan alleen die woning.
 *
 * KLANT (via de link, zonder inlog): een vaste balk bovenaan met de naam van de adviseur, het
 *   adres vast (de woninggegevens zelf blijven aan te passen), geen uploads en geen "Ander
 *   adres". De downloadknop wordt "Rapport mailen" (eerst "Rapport naar uw e-mail", Dennis 28-12); bij elke aanvraag staat de verklaring dat
 *   het rapport naar de adviseur en de opvolgpartij gaat (die zet de runtime in het venster).
 *   Bij het versturen gaan de scenario's als tekst mee voor het financieringsblok van de adviseur.
 *
 * Alles hangt aan wat er al op de pagina staat (de knoppen van mid_app.js en contact_modal.js),
 * zodat dit bestand een tenant zonder klantlink niets doet.
 */
(function () {
  "use strict";

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function tekst(el) { return String((el && el.textContent) || "").replace(/\s+/g, " ").trim(); }

  var STIJL = [
    ".ovKlantBalk{background:#0f6a3f;color:#fff;padding:12px 18px;font:600 14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;}",
    ".ovKlantBalk__binnen{max-width:1100px;margin:0 auto;display:flex;gap:12px;align-items:flex-start;}",
    ".ovKlantBalk__icoon{flex:none;font-size:18px;line-height:1.2;}",
    ".ovKlantBalk small{display:block;font-weight:400;opacity:.9;margin-top:2px;}",
    "body.ovKlantModus [data-action='restart'],body.ovKlantModus [data-intake-routes],body.ovKlantModus [data-route-terug],body.ovKlantModus [data-pdf-upload],body.ovKlantModus .intakeOptie:not(:first-child),body.ovKlantModus .intakeKeuze__of{display:none!important;}",
    "body.ovKlantModus #postalcode[readonly],body.ovKlantModus #housenumber[readonly],body.ovKlantModus #houseaddition[readonly]{background:#f3f4f6;color:#374151;}",
    ".ovDeelKnop{display:inline-flex;align-items:center;gap:6px;}",
    ".adviseurBalk .ovDeelKnop{margin-left:auto;}",
    ".ovDeelVenster{position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;z-index:10000;padding:16px;}",
    ".ovDeelVenster__kaart{background:#fff;color:#0f172a;border-radius:14px;max-width:460px;width:100%;padding:22px;box-shadow:0 20px 50px rgba(0,0,0,.25);font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-height:92vh;overflow:auto;}",
    ".ovDeelVenster h2{margin:0 0 6px;font-size:19px;}",
    ".ovDeelVenster p{margin:0 0 12px;color:#475569;}",
    ".ovDeelVenster__kanalen{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin:10px 0 14px;}",
    // De kanaalknoppen dragen de knopklassen van de tenant (Dennis 28-12): e-mail als "Rapport mailen"
    // (btn, groen), WhatsApp als "Offertes aanvragen" (btn secondary), elk met de eigen hover. Hier
    // dus geen eigen kleuren meer; alleen de breedte en een ring om het gekozen kanaal.
    ".ovDeelVenster__kanaal{width:100%;}",
    ".ovDeelVenster__kanaal[aria-pressed='true']{outline:3px solid var(--brand-knop,#159a5b);outline-offset:2px;}",
    ".ovDeelVenster label{display:block;font-weight:600;margin:10px 0 4px;}",
    ".ovDeelVenster input[type=text],.ovDeelVenster input[type=email],.ovDeelVenster input[type=tel]{width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font:14px system-ui,Arial,sans-serif;}",
    ".ovDeelVenster__woning{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:9px 11px;margin:12px 0 4px;font-size:13px;}",
    ".ovDeelVenster__acties{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;}",
    ".ovDeelVenster__acties button{border-radius:9px;padding:10px 16px;font:600 14px system-ui,Arial,sans-serif;cursor:pointer;border:1.5px solid #159a5b;}",
    ".ovDeelVenster__verstuur{background:#159a5b!important;color:#fff!important;}",
    ".ovDeelVenster__kopieer{background:#fff!important;color:#0f6a3f!important;}",
    ".ovDeelVenster__sluit{position:absolute;right:14px;top:10px;border:0;background:none;font-size:22px;cursor:pointer;color:#64748b;}",
    ".ovDeelVenster__fout{color:#b91c1c;margin-top:10px;}",
    ".ovDeelVenster__ok{color:#0f6a3f;margin-top:10px;font-weight:600;}",
    ".ovDeelVenster__link{margin-top:8px;width:100%;box-sizing:border-box;padding:8px;border:1px dashed #94a3b8;border-radius:8px;font:12px ui-monospace,monospace;}",
  ].join("\n");

  function zetStijl() {
    if ($("#ovKlantlinkStijl")) return;
    var s = document.createElement("style");
    s.id = "ovKlantlinkStijl";
    s.textContent = STIJL;
    document.head.appendChild(s);
  }

  // ---------------------------------------------------------------------------
  // De scenario's als tekst, voor het blok "Voor het financieringsadvies" in de kopie aan de
  // adviseur. Uit de kaarten van het snelle rapport (report-api lib/mid_renderer.js): de naam,
  // de labels, de investering en de regels als "Besparing per maand" en "Waardestijging".
  // ---------------------------------------------------------------------------
  function scenarioSamenvatting() {
    var gekozen = typeof window.__gekozenScenario === "number" ? window.__gekozenScenario : -1;
    return $$("#reportPreview .mid-kaart").slice(0, 5).map(function (k, i) {
      var naamEl = $$("div", k).filter(function (d) { return /font-size:\s*17px/.test(d.getAttribute("style") || ""); })[0];
      var labels = $$("span", k).filter(function (sp) { return /^(A\+{0,4}|[B-G])$/.test(tekst(sp)); }).map(tekst);
      var invEl = $$("div", k).filter(function (d) { return /font-size:\s*24px/.test(d.getAttribute("style") || ""); })[0];
      var regels = [];
      $$("div", k).forEach(function (d) {
        var st = d.getAttribute("style") || "";
        if (!/justify-content:\s*space-between/.test(st) || !/border-bottom/.test(st)) return;
        var kind = d.children;
        if (kind.length < 2) return;
        var k1 = tekst(kind[0]);
        var waarde = tekst(kind[1].firstElementChild || kind[1]);
        if (k1 && waarde) regels.push([k1, waarde]);
      });
      return {
        naam: naamEl ? tekst(naamEl) : "Scenario " + (i + 1),
        labels: labels.length >= 2 ? labels[0] + " naar " + labels[labels.length - 1] : "",
        investering: invEl ? tekst(invEl) : "",
        gekozen: i === gekozen,
        regels: regels,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // KLANT
  // ---------------------------------------------------------------------------
  function klantModus(kl) {
    document.body.classList.add("ovKlantModus");

    // De balk bovenaan, die blijft staan.
    if (!$(".ovKlantBalk")) {
      var balk = document.createElement("div");
      balk.className = "ovKlantBalk";
      balk.setAttribute("role", "note");
      var binnen = document.createElement("div");
      binnen.className = "ovKlantBalk__binnen";
      var icoon = document.createElement("span");
      icoon.className = "ovKlantBalk__icoon";
      icoon.textContent = "\u2714";
      var t = document.createElement("div");
      t.textContent = kl.balk || "";
      var klein = document.createElement("small");
      klein.textContent = "Persoonlijke link: alleen voor uw eigen woning. U hoeft niet in te loggen.";
      t.appendChild(klein);
      binnen.appendChild(icoon);
      binnen.appendChild(t);
      balk.appendChild(binnen);
      document.body.insertBefore(balk, document.body.firstChild);
    }

    // De adresroute, zonder keuze tussen adres en label.
    var blok = $("#intakeBlok");
    if (blok) blok.dataset.route = "adres";

    var pc = $("#postalcode"), nr = $("#housenumber"), toev = $("#houseaddition");
    function zetVast(adres) {
      if (!adres) return;
      if (pc) { pc.value = adres.postalcode || ""; pc.readOnly = true; }
      if (nr) { nr.value = adres.housenumber || ""; nr.readOnly = true; }
      if (toev) { toev.value = adres.houseaddition || ""; toev.readOnly = true; }
    }
    if (kl.adres && kl.adres.postalcode) {
      zetVast(kl.adres);
      // Meteen de woninggegevens ophalen: de klant komt in de stap waar hij ze controleert.
      var knop = $("#btnGenerate");
      if (knop && !window.__ovKlantGestart) {
        window.__ovKlantGestart = true;
        setTimeout(function () { knop.click(); }, 150);
      }
    } else {
      // Nog geen adres in de link: na het eerste opzoeken staat het vast (de server bindt het).
      var origFetch = window.fetch;
      window.fetch = function (url) {
        var p = origFetch.apply(this, arguments);
        if (String(url || "").indexOf("/api/mid/lookup") >= 0) {
          p.then(function (r) {
            if (r && r.ok) zetVast({ postalcode: pc && pc.value, housenumber: nr && nr.value, houseaddition: toev && toev.value });
          }).catch(function () {});
        }
        return p;
      };
    }

    // "Ander adres" en opnieuw beginnen gaan niet via de link (ook verborgen met css).
    document.addEventListener("click", function (e) {
      var r = e.target && e.target.closest && e.target.closest("[data-action='restart']");
      if (r) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);

    // De download wordt "Rapport mailen" (Dennis 24-12, tekst 28-12, zoals DER zelf): het venster vraagt naam en e-mail en stuurt het rapport.
    document.addEventListener("click", function (e) {
      var d = e.target && e.target.closest && e.target.closest("[data-action='rapport-downloaden']");
      if (!d) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (typeof window.openContactModal === "function") window.openContactModal("snel_rapport_download");
    }, true);

    // De knopteksten bij het rapport. mid_app.js tekent ze bij elk rapport opnieuw.
    var voorbeeld = $("#reportPreview");
    function knopTeksten() {
      $$("[data-action='rapport-downloaden']", voorbeeld).forEach(function (b) {
        if (tekst(b) !== "Rapport mailen") b.textContent = "Rapport mailen";
      });
      $$("[data-contact-source='mid_report_full_cta']", voorbeeld).forEach(function (b) {
        var sp = b.querySelector("span") || b;
        if (tekst(sp) !== "Volledig rapport aanvragen") sp.textContent = "Volledig rapport aanvragen";
      });
    }
    if (voorbeeld && typeof MutationObserver === "function") {
      new MutationObserver(knopTeksten).observe(voorbeeld, { childList: true, subtree: true });
    }

    // De scenario's gaan mee met elke aanvraag (alleen tekst; de server schoont ze op).
    document.addEventListener("submit", function (e) {
      var form = e.target;
      if (!form || !form.closest || !form.closest(".contactModal, #contactModal, [data-contact-modal]")) return;
      try {
        window.__leadContext = Object.assign({}, window.__leadContext || {}, { scenarioSamenvatting: scenarioSamenvatting() });
      } catch (_) {}
    }, true);
  }

  // ---------------------------------------------------------------------------
  // ADVISEUR
  // ---------------------------------------------------------------------------
  function huidigeWoning() {
    var ctx = window.__leadContext || null;
    if (ctx && ctx.address && ctx.address.postalcode && ctx.address.housenumber) {
      return { address: ctx.address, confirmed_data: ctx.confirmedData || null };
    }
    var pc = $("#postalcode"), nr = $("#housenumber"), toev = $("#houseaddition");
    if (pc && nr && String(pc.value).trim() && String(nr.value).trim()) {
      return { address: { postalcode: String(pc.value).trim(), housenumber: String(nr.value).trim(), houseaddition: toev ? String(toev.value).trim() : "" }, confirmed_data: null };
    }
    return null;
  }

  function adresTekst(a) {
    if (!a) return "";
    return [String(a.postalcode || "").toUpperCase(), [a.housenumber, a.houseaddition].filter(Boolean).join(" ")].filter(Boolean).join(" ");
  }

  function element(tag, attrs, inhoud) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "class") el.className = attrs[k];
      else el.setAttribute(k, attrs[k]);
    });
    if (inhoud != null) el.textContent = inhoud;
    return el;
  }

  function openDeelVenster() {
    var oud = $(".ovDeelVenster");
    if (oud) oud.remove();
    var woning = huidigeWoning();
    var kanaal = "";

    var venster = element("div", { class: "ovDeelVenster", role: "dialog", "aria-modal": "true", "aria-labelledby": "ovDeelTitel" });
    var kaart = element("div", { class: "ovDeelVenster__kaart" });
    kaart.style.position = "relative";
    var sluit = element("button", { type: "button", class: "ovDeelVenster__sluit", "aria-label": "Sluiten" }, "\u00d7");
    kaart.appendChild(sluit);
    kaart.appendChild(element("h2", { id: "ovDeelTitel" }, "Deel met uw klant"));
    kaart.appendChild(element("p", {}, "Uw klant krijgt een persoonlijke link en kan het advies zonder inloggen bekijken, alleen voor de eigen woning. Aanvragen ontvangt u in kopie."));

    var kanalen = element("div", { class: "ovDeelVenster__kanalen" });
    var knopWa = element("button", { type: "button", class: "btn secondary ovDeelVenster__kanaal", "data-kanaal": "whatsapp", "aria-pressed": "false" }, "WhatsApp");
    var knopMail = element("button", { type: "button", class: "btn ovDeelVenster__kanaal", "data-kanaal": "email", "aria-pressed": "false" }, "E-mail");
    // DE LINK ZELF DELEN (Dennis 28-12): wie niet via WhatsApp of e-mail deelt, kopieert de link en
    // plakt hem waar hij wil. De server kent kanaal "link" al: geen naam, telefoon of e-mail verplicht.
    var knopLink = element("button", { type: "button", class: "btn secondary ovDeelVenster__kanaal", "data-kanaal": "link", "aria-pressed": "false" }, "Link kopi\u00ebren");
    kanalen.appendChild(knopWa);
    kanalen.appendChild(knopMail);
    kanalen.appendChild(knopLink);
    kaart.appendChild(element("label", {}, "Hoe wilt u delen?"));
    kaart.appendChild(kanalen);

    var velden = element("div", {});
    velden.hidden = true;
    var lNaam = element("label", { for: "ovDeelNaam" }, "Naam klant");
    var iNaam = element("input", { type: "text", id: "ovDeelNaam", autocomplete: "off" });
    var lTel = element("label", { for: "ovDeelTel" }, "Mobiel nummer klant");
    var iTel = element("input", { type: "tel", id: "ovDeelTel", placeholder: "06 12345678", autocomplete: "off" });
    var lMail = element("label", { for: "ovDeelMail" }, "E-mailadres klant");
    var iMail = element("input", { type: "email", id: "ovDeelMail", autocomplete: "off" });
    [lNaam, iNaam, lTel, iTel, lMail, iMail].forEach(function (x) { velden.appendChild(x); });

    var woningBlok = element("div", { class: "ovDeelVenster__woning" });
    var vinkWoning = null;
    if (woning) {
      var lw = element("label", {});
      lw.style.cssText = "display:flex!important;width:auto;gap:8px;align-items:flex-start;font-weight:400;margin:0;";
      vinkWoning = element("input", { type: "checkbox" });
      vinkWoning.checked = true;
      vinkWoning.style.cssText = "width:18px!important;height:18px!important;min-width:18px;margin:2px 0 0;padding:0;flex:0 0 18px;";
      lw.appendChild(vinkWoning);
      lw.appendChild(element("span", {}, "Woning meesturen: " + adresTekst(woning.address) + ". Uw klant ziet dan alleen deze woning en kan de gegevens aanpassen."));
      woningBlok.appendChild(lw);
    } else {
      woningBlok.textContent = "Nog geen woning ingevuld: uw klant vult zelf het adres in. Daarna staat de link vast op dat adres.";
    }
    velden.appendChild(woningBlok);

    var acties = element("div", { class: "ovDeelVenster__acties" });
    var verstuur = element("button", { type: "button", class: "ovDeelVenster__verstuur" }, "Versturen");
    var kopieer = element("button", { type: "button", class: "ovDeelVenster__kopieer" }, "Link kopi\u00ebren");
    acties.appendChild(verstuur);
    acties.appendChild(kopieer);
    velden.appendChild(acties);
    var melding = element("div", { "aria-live": "polite" });
    velden.appendChild(melding);
    kaart.appendChild(velden);
    venster.appendChild(kaart);
    document.body.appendChild(venster);

    function kies(k) {
      kanaal = k;
      knopWa.setAttribute("aria-pressed", k === "whatsapp" ? "true" : "false");
      knopMail.setAttribute("aria-pressed", k === "email" ? "true" : "false");
      knopLink.setAttribute("aria-pressed", k === "link" ? "true" : "false");
      lNaam.textContent = k === "link" ? "Naam klant (optioneel)" : "Naam klant";
      velden.hidden = false;
      lTel.style.display = iTel.style.display = k === "whatsapp" ? "" : "none";
      lMail.style.display = iMail.style.display = k === "email" ? "" : "none";
      verstuur.textContent = k === "whatsapp" ? "Open WhatsApp" : k === "link" ? "Link kopi\u00ebren" : "E-mail versturen";
      // Bij "Link kopiëren" doet de hoofdknop het kopiëren; de losse kopieerknop zou dubbel zijn.
      kopieer.style.display = k === "link" ? "none" : "";
      melding.textContent = "";
      melding.className = "";
      iNaam.focus();
    }
    knopWa.addEventListener("click", function () { kies("whatsapp"); });
    knopMail.addEventListener("click", function () { kies("email"); });
    knopLink.addEventListener("click", function () { kies("link"); });
    function dicht() { venster.remove(); }
    sluit.addEventListener("click", dicht);
    venster.addEventListener("click", function (e) { if (e.target === venster) dicht(); });
    document.addEventListener("keydown", function esc(e) {
      if (e.key === "Escape") { dicht(); document.removeEventListener("keydown", esc); }
    });

    function fout(t) { melding.className = "ovDeelVenster__fout"; melding.textContent = t; }
    function ok(t) { melding.className = "ovDeelVenster__ok"; melding.textContent = t; }

    function maakLink(metKanaal) {
      var body = {
        kanaal: metKanaal,
        naam: iNaam.value.trim(),
        telefoon: iTel.value.trim(),
        email: iMail.value.trim(),
      };
      if (woning && vinkWoning && vinkWoning.checked) {
        body.address = woning.address;
        if (woning.confirmed_data) body.confirmed_data = woning.confirmed_data;
      }
      return fetch("/api/klantlink", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok || !j.ok) {
            var fe = j && j.field_errors ? Object.keys(j.field_errors).map(function (k) { return j.field_errors[k]; }).join(" ") : "";
            throw new Error(fe || (j && j.error) || "Het maken van de link is mislukt.");
          }
          return j;
        });
      });
    }

    function toonLink(url) {
      var bestaand = $(".ovDeelVenster__link", kaart);
      if (bestaand) bestaand.remove();
      var veld = element("input", { type: "text", class: "ovDeelVenster__link", readonly: "readonly" });
      veld.value = url;
      velden.appendChild(veld);
      veld.select();
      return veld;
    }

    verstuur.addEventListener("click", function () {
      if (!kanaal) return;
      if (kanaal === "link") { kopieerLink(verstuur); return; }
      // WhatsApp: het venster nu al openen, in de klik zelf, anders houdt de pop-upblokkering het tegen.
      var wa = kanaal === "whatsapp" ? window.open("", "_blank") : null;
      verstuur.disabled = true;
      melding.textContent = "Bezig\u2026";
      maakLink(kanaal).then(function (j) {
        if (kanaal === "whatsapp") {
          if (wa && !wa.closed) { wa.location.href = j.whatsapp_url; }
          else { window.location.href = j.whatsapp_url; }
          ok("WhatsApp is geopend met het bericht en de link. Druk daar op verzenden.");
        } else if (j.gemaild) {
          ok("Verstuurd naar " + iMail.value.trim() + ". U staat zelf in de BCC.");
        } else {
          fout(j.mail_fout || "De e-mail kon niet worden verstuurd. Kopieer de link en stuur hem zelf.");
          toonLink(j.url);
        }
      }).catch(function (e) {
        if (wa && !wa.closed) wa.close();
        fout(e.message);
      }).then(function () { verstuur.disabled = false; });
    });

    function kopieerLink(knop) {
      knop.disabled = true;
      maakLink(kanaal || "link").then(function (j) {
        var veld = toonLink(j.url);
        var klaar = function () { ok("De link staat op het klembord. Plak hem in uw eigen bericht."); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(j.url).then(klaar, function () {
            veld.select();
            ok("Kopieer de link hieronder (Ctrl+C).");
          });
        } else {
          veld.select();
          try { document.execCommand("copy"); klaar(); } catch (_) { ok("Kopieer de link hieronder (Ctrl+C)."); }
        }
      }).catch(function (e) { fout(e.message); }).then(function () { knop.disabled = false; });
    }
    kopieer.addEventListener("click", function () { kopieerLink(kopieer); });
  }

  function deelKnop(klasse) {
    var b = element("button", { type: "button", class: "ovDeelKnop " + (klasse || ""), "data-ov-deel": "1" }, "Deel met klant");
    return b;
  }

  function adviseurModus() {
    var balk = $("#adviseurBalk");
    if (balk && !$("[data-ov-deel]", balk)) {
      var uit = $("#adviseurBalkUit");
      var k = deelKnop("adviseurBalk__knop");
      if (uit && uit.parentNode === balk) balk.insertBefore(k, uit);
      else balk.appendChild(k);
    }
    // Ook bij het rapport, in de rijen met knoppen die mid_app.js tekent.
    var voorbeeld = $("#reportPreview");
    function bijRapport() {
      $$(".ovTerugnavigatie__knoppen, .rapportActiesOnder", voorbeeld).forEach(function (rij) {
        if ($("[data-ov-deel]", rij)) return;
        rij.appendChild(deelKnop("btn secondary"));
      });
    }
    if (voorbeeld && typeof MutationObserver === "function") {
      new MutationObserver(bijRapport).observe(voorbeeld, { childList: true, subtree: true });
    }
    document.addEventListener("click", function (e) {
      var k = e.target && e.target.closest && e.target.closest("[data-ov-deel]");
      if (!k) return;
      e.preventDefault();
      openDeelVenster();
    });
  }

  function start() {
    fetch("/api/tenant", { headers: { Accept: "application/json" }, credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (t) {
        var kl = t && t.klantlink;
        if (!kl || typeof kl !== "object") return;
        zetStijl();
        if (kl.modus === "klant") klantModus(kl);
        else if (kl.modus === "adviseur") adviseurModus();
      })
      .catch(function () {});
  }

  window.OVKlantlink = { scenarioSamenvatting: scenarioSamenvatting };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
