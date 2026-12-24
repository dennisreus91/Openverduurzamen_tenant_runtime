/* rapportbetaling.js -- GEDEELD, hoort bij de runtime
 *
 * Betalen voor het VOLLEDIGE rapport in de betaalde variant (lib/varianten.js,
 * betaalVoorRapport; Dennis 24 december 2026). De scenario's zijn daar gratis; wie op
 * "Volledig rapport aanvragen" klikt, ziet wat het rapport bevat, vult minimaal zijn
 * e-mailadres in en betaalt via Mollie. Daarna maakt de server het rapport en mailt het.
 *
 * Op het gewone adres geeft /api/tenant geen betaalVoorRapport: actief() is dan false en
 * de tenant gebruikt zijn gewone aanvraag.
 *
 * GEBRUIK (mid_app.js van de tenant)
 *   window.OVRapportBetaling.open({ invoer, leadContext, doel, voorVertrek })
 *   window.OVRapportBetaling.hervat({ herstel })   // bij het laden, terug uit Mollie
 *   invoer      = { address, confirmed_data, request_id, epa_model?, opname_correcties? }
 *   leadContext = window.__leadContext (gaat na de betaling mee in de leadmail)
 *   voorVertrek = functie die de pagina bewaart voordat het hele venster naar Mollie gaat
 *   herstel     = functie die die pagina terugzet; geeft true als dat lukte
 *
 * MOLLIE NOOIT IN HET FRAME: ingebed opent de betaalpagina in een nieuw venster (in de klik
 * zelf, anders blokkeert de browser het) en wacht het frame op de betaling. Niet ingebed
 * gaat het hele venster naar Mollie en terug naar /?rapport=<id>&t=<token>.
 */
(function () {
  "use strict";

  var OPSLAG_REF = "ov_rapport_betaling";
  var OPSLAG_KLAAR = "ov_rapport_aangevraagd";
  var tenantBelofte = null;

  function tenant() {
    if (!tenantBelofte) {
      tenantBelofte = fetch("/api/tenant", { headers: { Accept: "application/json" }, cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    }
    return tenantBelofte;
  }

  function actief() {
    return tenant().then(function (t) { return Boolean(t && t.betaalVoorRapport && t.betaalVoorRapport.priceEur > 0); });
  }

  function ingebed() {
    try { return window.top !== window.self; } catch (_) { return true; }
  }

  function euro(n) {
    return "\u20ac\u00a0" + Number(n).toFixed(2).replace(".", ",");
  }

  function el(tag, attrs, kinderen) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "style") e.style.cssText = attrs[k];
      else if (k === "text") e.textContent = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    (kinderen || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }

  function lees(sleutel) {
    try { return JSON.parse(sessionStorage.getItem(sleutel) || "null"); } catch (_) { return null; }
  }
  function schrijf(sleutel, waarde) {
    try { sessionStorage.setItem(sleutel, JSON.stringify(waarde)); } catch (_) {}
  }

  function adresSleutel(a) {
    a = a || {};
    return [a.postalcode, a.housenumber, a.houseaddition].map(function (x) { return String(x || "").trim().toUpperCase().replace(/\s+/g, ""); }).join("|");
  }

  /** Is het volledige rapport voor dit adres in deze sessie al betaald? Geeft het e-mailadres of "". */
  function alAangevraagd(adres) {
    var m = lees(OPSLAG_KLAAR) || {};
    return m[adresSleutel(adres)] || "";
  }
  function markeerAangevraagd(adres, email) {
    var m = lees(OPSLAG_KLAAR) || {};
    m[adresSleutel(adres)] = email || "uw e-mailadres";
    schrijf(OPSLAG_KLAAR, m);
  }

  function knopStijl(kleur) {
    if (document.getElementById("ovRapportBetaalStijl")) return;
    var st = document.createElement("style");
    st.id = "ovRapportBetaalStijl";
    st.textContent =
      ".ovRapportBetaal .ovBetaalKnop{background:var(--brand-knop," + kleur + ");color:var(--brand-knop-inkt,#fff);transition:background .15s ease,transform .05s ease,box-shadow .15s ease}" +
      ".ovRapportBetaal .ovBetaalKnop:hover:not(:disabled){background:var(--brand-active," + kleur + ");box-shadow:0 4px 12px rgba(15,23,42,.18)}" +
      ".ovRapportBetaal .ovBetaalKnop:active:not(:disabled){transform:translateY(1px)}" +
      ".ovRapportBetaal .ovBetaalKnop:focus-visible{outline:2px solid var(--brand-knop," + kleur + ");outline-offset:2px}" +
      ".ovRapportBetaal .ovBetaalKnop:disabled{opacity:.7;cursor:wait}";
    document.head.appendChild(st);
  }

  // ---------------------------------------------------------------------
  // De melding boven het rapport
  // ---------------------------------------------------------------------
  function melding(tekst, soort) {
    var vak = document.getElementById("ovRapportStatus");
    if (!vak) {
      vak = el("div", { id: "ovRapportStatus", role: "status" });
      var doel = document.getElementById("reportPreview");
      if (doel && doel.parentNode) doel.parentNode.insertBefore(vak, doel);
      else document.body.insertBefore(vak, document.body.firstChild);
    }
    var ok = soort === "ok";
    var fout = soort === "fout";
    vak.style.cssText = "margin:12px 0;padding:14px 16px;border-radius:12px;font-size:15px;line-height:1.5;font-family:inherit;" +
      (ok ? "background:var(--brand-soft,#dcfce7);border:1px solid var(--brand-border,#86efac);color:var(--brand-tint,#14532d);"
        : fout ? "background:#fef2f2;border:1px solid #fecaca;color:#991b1b;"
          : "background:#f8fafc;border:1px solid #e2e8f0;color:#0f172a;");
    vak.textContent = tekst;
    try { vak.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {}
    return vak;
  }

  function bedankt(email) {
    melding("Bedankt voor uw betaling. Uw volledige rapport wordt nu gemaakt en binnen enkele minuten naar " +
      (email || "uw e-mailadres") + " gestuurd. U kunt hier intussen offertes aanvragen of het rapport mailen.", "ok");
  }

  // ---------------------------------------------------------------------
  // Het venster bij "Volledig rapport aanvragen"
  // ---------------------------------------------------------------------
  var openKaart = null;

  function sluit() {
    if (openKaart && openKaart.parentNode) openKaart.parentNode.removeChild(openKaart);
    openKaart = null;
  }

  function kaartBasis(doel) {
    sluit();
    var achter = el("div", { "class": "ovRapportBetaal", role: "region", "aria-labelledby": "ovRapportBetaalTitel",
      style: "display:flex;justify-content:center;padding:8px 0 16px;" });
    var kaart = el("div", { style: "background:#fff;max-width:600px;width:100%;box-sizing:border-box;border:1px solid #e2e8f0;border-radius:14px;padding:22px 22px 18px;box-shadow:0 8px 24px rgba(15,23,42,.08);font-size:15px;line-height:1.5;font-family:inherit;color:#0f172a;" });
    achter.appendChild(kaart);
    var plek = doel || document.getElementById("reportPreview") || document.body;
    plek.insertBefore(achter, plek.firstChild);
    openKaart = achter;
    setTimeout(function () { try { achter.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_) {} }, 30);
    return kaart;
  }

  function alAangevraagdKaart(doel, email) {
    var kaart = kaartBasis(doel);
    var knop = el("button", { type: "button", "class": "ovBetaalKnop", style: "margin-top:12px;padding:10px 16px;border:0;border-radius:10px;font-weight:600;font-size:15px;font-family:inherit;cursor:pointer;" }, ["Sluiten"]);
    knop.addEventListener("click", sluit);
    kaart.appendChild(el("h2", { id: "ovRapportBetaalTitel", style: "margin:0 0 6px;font-size:20px;" }, ["Volledig rapport al aangevraagd"]));
    kaart.appendChild(el("p", { style: "margin:0;color:#334155;" }, ["U heeft het volledige rapport voor deze woning al aangevraagd en betaald. Het wordt naar " + email + " gestuurd; dat duurt enkele minuten. Kijk ook even in uw map met ongewenste e-mail."]));
    kaart.appendChild(knop);
  }

  function venster(t, opties) {
    var b = t.betaalVoorRapport;
    var merk = (t.contactToestemming && t.contactToestemming.partner) || (t.brand && t.brand.name) || "wij";
    var kleur = (t.brand && t.brand.accentColor) || "#16a34a";
    knopStijl(kleur);
    var kaart = kaartBasis(opties.doel);

    var veld = function (naam, label, type, auto) {
      var inp = el("input", { name: naam, type: type || "text", autocomplete: auto || "on",
        style: "width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font:inherit;margin-top:4px;" });
      return { inp: inp, blok: el("label", { style: "display:block;margin:0 0 10px;font-weight:600;font-size:14px;" }, [label, inp]) };
    };
    var vinkje = function (naam, html) {
      var cb = el("input", { type: "checkbox", name: naam, style: "width:18px !important;height:18px !important;min-width:18px;padding:0 !important;margin:2px 10px 0 0 !important;flex:none;appearance:auto;-webkit-appearance:checkbox;" });
      var tekst = el("span", { style: "flex:1;font-weight:400;" });
      tekst.innerHTML = html;
      return { cb: cb, blok: el("label", { style: "display:flex !important;align-items:flex-start;gap:0;margin:0 0 10px;font-size:14px;line-height:1.45;font-weight:400;" }, [cb, tekst]) };
    };
    // Alleen het e-mailadres is verplicht: daar gaat het rapport naartoe.
    var vn = veld("naam", "Naam (optioneel)", "text", "name");
    var em = veld("email", "E-mailadres", "email", "email");
    var tel = veld("telefoon", "Telefoonnummer (optioneel)", "tel", "tel");
    var vw = vinkje("akkoord_voorwaarden", 'Ik ga akkoord met de <a href="/algemene-voorwaarden.html" target="_blank" rel="noopener">algemene voorwaarden</a> en de <a href="/privacyverklaring.html" target="_blank" rel="noopener">privacyverklaring</a>.');
    var ct = vinkje("contact_gewenst", "Ja, " + escapeHtml(merk) + " mag contact met mij opnemen over mijn advies.");
    var bekend = lees("ov_poort_gegevens");
    if (bekend) {
      if (bekend.email) em.inp.value = bekend.email;
      if (bekend.firstName || bekend.lastName) vn.inp.value = [bekend.firstName, bekend.lastName].filter(Boolean).join(" ");
      if (bekend.phone) tel.inp.value = bekend.phone;
    }

    var fout = el("div", { role: "alert", style: "display:none;color:#b91c1c;font-size:14px;margin:6px 0 8px;" });
    var knopTekst = "Betaal " + euro(b.priceEur) + " en ontvang het volledige rapport";
    var knop = el("button", { type: "submit", "class": "ovBetaalKnop", style: "width:100%;padding:12px 14px;border:0;border-radius:10px;font-weight:600;font-size:16px;font-family:inherit;cursor:pointer;" }, [knopTekst]);
    var terug = el("button", { type: "button", style: "width:100%;margin-top:8px;padding:10px;border:0;background:none;color:#475569;font:inherit;cursor:pointer;text-decoration:underline;" }, ["Annuleren"]);
    var lijst = el("ul", { style: "margin:0 0 14px;padding-left:20px;color:#334155;" }, [
      el("li", { text: "inzicht in de specifieke maatregelen" }),
      el("li", { text: "wat elke maatregel apart kost en oplevert" }),
      el("li", { text: "een stappenplan per fase" }),
      el("li", { text: "de subsidies per maatregel en hoe u ze aanvraagt" }),
    ]);
    var form = el("form", { novalidate: "novalidate" }, [
      el("h2", { id: "ovRapportBetaalTitel", style: "margin:0 0 6px;font-size:20px;" }, ["Volledig rapport aanvragen"]),
      el("p", { style: "margin:0 0 8px;color:#334155;" }, ["In het volledige rapport vindt u alle detailinformatie over het advies en de maatregelen. Het rapport (circa 20 pagina's, per e-mail) toont onder andere:"]),
      lijst,
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;margin:0 0 14px;" }, [
        el("span", { text: b.omschrijving || "Volledig verduurzamingsrapport" }),
        el("strong", { text: euro(b.priceEur) + " incl. btw" }),
      ]),
      vn.blok, em.blok, tel.blok, vw.blok, ct.blok, fout, knop, terug,
      el("p", { style: "margin:10px 0 0;font-size:12px;color:#64748b;text-align:center;" }, ["Veilig betalen via Mollie (iDEAL, Bancontact, creditcard)."]),
    ]);
    kaart.appendChild(form);
    terug.addEventListener("click", sluit);

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      fout.style.display = "none";
      var klant = { naam: vn.inp.value.trim(), email: em.inp.value.trim(), telefoon: tel.inp.value.trim() };
      var mis = [];
      if (!/^\S+@\S+\.\S+$/.test(klant.email)) mis.push("een geldig e-mailadres");
      if (klant.telefoon && klant.telefoon.replace(/\D/g, "").length < 6) mis.push("een geldig telefoonnummer");
      if (!vw.cb.checked) mis.push("akkoord met de voorwaarden");
      if (mis.length) {
        fout.textContent = "Vul " + mis.join(", ") + " in.";
        fout.style.display = "block";
        return;
      }
      var contact = ct.cb.checked;
      // Het venster voor Mollie NU openen, in de klik: na de await blokkeert de browser het.
      var popup = ingebed() ? window.open("", "_blank") : null;
      if (popup) {
        try { popup.document.write('<p style="font:16px system-ui;padding:24px">Betaalpagina openen\u2026</p>'); } catch (_) {}
      }
      knop.disabled = true;
      knop.textContent = "Betaling starten\u2026";
      var invoer = opties.invoer || {};
      fetch("/api/full/betaling", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(Object.assign({}, invoer, {
          email: klant.email, naam: klant.naam, telefoon: klant.telefoon,
          akkoord_voorwaarden: true, contact_gewenst: contact,
        })),
      })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || "De betaling kon niet worden gestart."); return d; }); })
        .then(function (d) {
          var ref = { id: d.id, t: d.token, klant: klant, contact: contact, adres: invoer.address || null, leadContext: opties.leadContext || null };
          try { sessionStorage.setItem("ov_poort_gegevens", JSON.stringify({ firstName: klant.naam, lastName: "", email: klant.email, phone: klant.telefoon })); } catch (_) {}
          if (popup && !popup.closed) {
            popup.location.href = d.checkout_url;
          } else if (ingebed()) {
            kaart.innerHTML = "";
            kaart.appendChild(el("p", { text: "Uw browser opende de betaalpagina niet vanzelf." }));
            kaart.appendChild(el("a", { href: d.checkout_url, target: "_blank", rel: "noopener", "class": "ovBetaalKnop", style: "display:block;text-align:center;padding:12px;border-radius:10px;font-weight:600;text-decoration:none;" }, ["Open de betaalpagina"]));
          } else {
            if (typeof opties.voorVertrek === "function") { try { opties.voorVertrek(); } catch (_) {} }
            schrijf(OPSLAG_REF, ref);
            window.location.href = d.checkout_url;
            return;
          }
          if (popup) sluit();
          wacht(ref, popup);
        })
        .catch(function (err) {
          if (popup && !popup.closed) popup.close();
          fout.textContent = err.message;
          fout.style.display = "block";
          knop.disabled = false;
          knop.textContent = knopTekst;
        });
    });
    em.inp.focus({ preventScroll: true });
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }

  // ---------------------------------------------------------------------
  // Wachten op de betaling
  // ---------------------------------------------------------------------
  // venster = het betaalvenster dat het frame opende (ingebed). Sluit de klant het zonder te
  // betalen, dan blijft de betaling bij Mollie nog even open; we zeggen dat eerlijk en blijven
  // kijken, want een betaling die net binnenkomt telt nog.
  function wacht(ref, venster) {
    var gestart = Date.now();
    var gesloten = false;
    melding("Wij wachten op uw betaling\u2026");
    var tik = function () {
      fetch("/api/full/betaling/" + encodeURIComponent(ref.id) + "?t=" + encodeURIComponent(ref.t), { cache: "no-store", headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (v) {
          if (!v) return melding("Deze bestelling is niet gevonden.", "fout");
          if (v.stand === "betaald") {
            sluit();
            markeerAangevraagd(ref.adres, ref.klant && ref.klant.email);
            try { sessionStorage.removeItem(OPSLAG_REF); } catch (_) {}
            bedankt(ref.klant && ref.klant.email);
            if (!v.lead_verstuurd) meldLead(ref);
            return;
          }
          if (v.stand === "niet_betaald") return melding("De betaling is niet voltooid. Er is niets afgeschreven. U kunt het opnieuw proberen via \u201cVolledig rapport aanvragen\u201d.", "fout");
          if (venster && venster.closed && !gesloten) {
            gesloten = true;
            melding("Het betaalvenster is gesloten en wij hebben (nog) geen betaling ontvangen. U kunt het opnieuw proberen via \u201cVolledig rapport aanvragen\u201d.");
          }
          if (Date.now() - gestart < 30 * 60 * 1000) setTimeout(tik, 3000);
          else melding("Wij hebben geen betaling ontvangen. U kunt het opnieuw proberen via \u201cVolledig rapport aanvragen\u201d.", "fout");
        })
        .catch(function () { setTimeout(tik, 5000); });
    };
    tik();
  }

  // De lead voor de partner, eenmalig na de betaling (de server weigert een tweede).
  function meldLead(ref) {
    var k = ref.klant || {};
    if (!k.email) return;
    var ctx = Object.assign({}, ref.leadContext || {}, { productType: "advies_aanvraag", soort: "volledig_rapport" });
    if (!ctx.address && ref.adres) ctx.address = ref.adres;
    fetch("/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        firstName: k.naam || "",
        lastName: "",
        email: k.email,
        phone: k.telefoon || "",
        sourcePage: "volledig_rapport",
        akkoord: ref.contact === true,
        wensen: { expertGesprek: ref.contact === true ? "ja" : "nee", offertes: "nee" },
        context: ctx,
        rapportOrder: { id: ref.id, t: ref.t },
      }),
    }).catch(function () {});
  }

  function schoonAdres() {
    try {
      var u = new URL(window.location.href);
      if (!u.searchParams.has("rapport")) return;
      u.searchParams.delete("rapport");
      u.searchParams.delete("t");
      window.history.replaceState(null, "", u.pathname + (u.search || "") + u.hash);
    } catch (_) {}
  }

  // ---------------------------------------------------------------------
  // Publiek
  // ---------------------------------------------------------------------
  function open(opties) {
    opties = opties || {};
    return tenant().then(function (t) {
      if (!t || !t.betaalVoorRapport) return false;
      var al = alAangevraagd(opties.invoer && opties.invoer.address);
      if (al) alAangevraagdKaart(opties.doel, al);
      else venster(t, opties);
      return true;
    });
  }

  // Terug uit Mollie (/?rapport=<id>&t=<token>). Alleen op het adres van de variant.
  function hervat(opties) {
    opties = opties || {};
    return actief().then(function (aan) {
      if (!aan) return false;
      var p = new URLSearchParams(window.location.search);
      var id = p.get("rapport"), t = p.get("t");
      if (!id || !t) return false;
      schoonAdres();
      // Het nieuwe venster dat het frame op de andere site opende: daar wacht de tool al.
      if (window.opener) {
        document.body.innerHTML = "";
        document.body.appendChild(el("p", { style: "font:17px/1.5 system-ui,sans-serif;padding:32px;max-width:560px;margin:0 auto;" }, ["Bedankt voor uw betaling. U kunt dit venster sluiten; uw volledige rapport komt binnen enkele minuten per e-mail."]));
        setTimeout(function () { try { window.close(); } catch (_) {} }, 1800);
        return true;
      }
      var bewaard = lees(OPSLAG_REF);
      var ref = bewaard && bewaard.id === id ? bewaard : { id: id, t: t };
      ref.t = t;
      if (typeof opties.herstel === "function") { try { opties.herstel(); } catch (_) {} }
      wacht(ref);
      return true;
    });
  }

  window.OVRapportBetaling = { actief: actief, open: open, hervat: hervat, alAangevraagd: alAangevraagd };
})();
