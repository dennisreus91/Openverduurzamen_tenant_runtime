/* betaalpoort.js -- GEDEELD, hoort bij de runtime
 *
 * De betaalstap van de betaalde variant (lib/varianten.js, Dennis 23 december 2026).
 *
 * Op het adres van een variant met betaalVoorAdvies betaalt de bezoeker voordat hij het
 * scenario-advies ziet. Daarna zijn het volledige rapport en de offertes gratis. Op het
 * gewone adres geeft /api/tenant geen betaalVoorAdvies, en dan doet dit script niets:
 * actief() geeft false en de app werkt zoals altijd.
 *
 * GEBRUIK (mid_app.js van de tenant)
 *   if (await window.OVBetaalpoort?.actief()) {
 *     window.OVBetaalpoort.start({ invoer, onRapport, onAnnuleer, doel });  // i.p.v. /api/mid/stream
 *   }
 *   window.OVBetaalpoort?.hervat({ onRapport });          // bij het laden van de pagina
 * onRapport(view) krijgt { html, invoer: { address, confirmed_data }, klant, ... }.
 *
 * MOLLIE NOOIT IN HET FRAME
 * De tool staat als iframe op een andere site. Betaalpagina's en bank-apps werken daar
 * niet betrouwbaar in, dus de betaalpagina opent in een nieuw venster (ingebed) of in het
 * hele venster (niet ingebed). Het frame wacht intussen op de betaling en toont het
 * advies zodra het er is. Mollie stuurt de klant daarna terug naar /?advies=<id>&t=<token>
 * op dit adres; ook daar verschijnt het advies.
 */
(function () {
  "use strict";

  var OPSLAG = "ov_betaald_advies";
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
    return tenant().then(function (t) { return Boolean(t && t.betaalVoorAdvies && t.betaalVoorAdvies.priceEur > 0); });
  }

  function ingebed() {
    try { return window.top !== window.self; } catch (_) { return true; }
  }

  function euro(n) {
    return "\u20ac\u00a0" + Number(n).toFixed(2).replace(".", ",");
  }

  // Hover in de stijl van de tenant: zelfde knopkleur en donkere hoverkleur als de
  // gewone knoppen (--brand-knop / --brand-active), met de merkkleur als terugval.
  function knopStijl(kleur) {
    if (document.getElementById("ovBetaalKnopStijl")) return;
    var st = document.createElement("style");
    st.id = "ovBetaalKnopStijl";
    st.textContent =
      ".ovBetaal .ovBetaalKnop{background:var(--brand-knop," + kleur + ");color:var(--brand-knop-inkt,#fff);transition:background .15s ease,transform .05s ease,box-shadow .15s ease}" +
      ".ovBetaal .ovBetaalKnop:hover:not(:disabled){background:var(--brand-active," + kleur + ");box-shadow:0 4px 12px rgba(15,23,42,.18)}" +
      ".ovBetaal .ovBetaalKnop:active:not(:disabled){transform:translateY(1px)}" +
      ".ovBetaal .ovBetaalKnop:focus-visible{outline:2px solid var(--brand-knop," + kleur + ");outline-offset:2px}" +
      ".ovBetaal .ovBetaalKnop:disabled{opacity:.7;cursor:wait}";
    document.head.appendChild(st);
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

  // De hoogte van het frame volgt vanzelf (ResizeObserver in mid_app.js).
  function hoogte() {}

  // ---------------------------------------------------------------------
  // Het venster
  // ---------------------------------------------------------------------
  function venster(t, opties) {
    var invoer = opties.invoer, onRapport = opties.onRapport;
    var b = t.betaalVoorAdvies;
    var merk = (t.contactToestemming && t.contactToestemming.partner) || (t.brand && t.brand.name) || "wij";
    var kleur = (t.brand && t.brand.accentColor) || "#e41e26";
    var voorwaarden = "/algemene-voorwaarden.html";
    var privacy = "/privacyverklaring.html";

    // In de pagina, op de plek waar straks het advies komt (opties.doel), en niet als
    // zwevend venster: in een iframe met automatische hoogte zou dat buiten beeld vallen.
    var achter = el("div", { "class": "ovBetaal", role: "region", "aria-labelledby": "ovBetaalTitel",
      style: "display:flex;justify-content:center;padding:8px 0 16px;" });
    var kaart = el("div", { style: "background:#fff;max-width:560px;width:100%;box-sizing:border-box;border:1px solid #e2e8f0;border-radius:14px;padding:22px 22px 18px;box-shadow:0 8px 24px rgba(15,23,42,.08);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;" });
    achter.appendChild(kaart);

    var veld = function (naam, label, type, auto) {
      var inp = el("input", { name: naam, type: type || "text", autocomplete: auto || "on", required: "required",
        style: "width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font:inherit;margin-top:4px;" });
      return { inp: inp, blok: el("label", { style: "display:block;margin:0 0 10px;font-weight:600;font-size:14px;" }, [label, inp]) };
    };
    // Alleen het e-mailadres is verplicht (Dennis 23-12): daar komt het advies naartoe.
    var vn = veld("naam", "Naam (optioneel)", "text", "name");
    var em = veld("email", "E-mailadres", "email", "email");
    var tel = veld("telefoon", "Telefoonnummer (optioneel)", "tel", "tel");

    var vinkje = function (naam, html, verplicht) {
      // Eigen maten met !important: de pagina van de tenant geeft elk invoerveld de volle breedte.
      var cb = el("input", { type: "checkbox", name: naam, style: "width:18px !important;height:18px !important;min-width:18px;padding:0 !important;margin:2px 10px 0 0 !important;flex:none;appearance:auto;-webkit-appearance:checkbox;" });
      if (verplicht) cb.setAttribute("required", "required");
      var tekst = el("span", { style: "flex:1;font-weight:400;" });
      tekst.innerHTML = html;
      return { cb: cb, blok: el("label", { style: "display:flex !important;align-items:flex-start;gap:0;margin:0 0 10px;font-size:14px;line-height:1.45;font-weight:400;" }, [cb, tekst]) };
    };
    var vw = vinkje("akkoord_voorwaarden", 'Ik ga akkoord met de <a href="' + voorwaarden + '" target="_blank" rel="noopener">algemene voorwaarden</a> en de <a href="' + privacy + '" target="_blank" rel="noopener">privacyverklaring</a>.', true);
    var ct = vinkje("contact_gewenst", "Ja, " + escapeHtml(merk) + " mag contact met mij opnemen over mijn advies.", false);

    var fout = el("div", { role: "alert", style: "display:none;color:#b91c1c;font-size:14px;margin:6px 0 8px;" });
    knopStijl(kleur);
    var knop = el("button", { type: "submit", "class": "ovBetaalKnop", style: "width:100%;padding:12px 14px;border:0;border-radius:10px;font:600 16px system-ui,sans-serif;cursor:pointer;" }, ["Betaal " + euro(b.priceEur) + " en bekijk uw advies"]);
    var terug = el("button", { type: "button", style: "width:100%;margin-top:8px;padding:10px;border:0;background:none;color:#475569;font:inherit;cursor:pointer;text-decoration:underline;" }, ["Terug naar uw gegevens"]);

    var form = el("form", { novalidate: "novalidate" }, [
      el("h2", { id: "ovBetaalTitel", style: "margin:0 0 6px;font-size:20px;" }, ["Uw persoonlijke verduurzamingsadvies"]),
      el("p", { style: "margin:0 0 14px;color:#334155;" }, ["Uw advies staat klaar om berekend te worden: de scenario's om uw woning te verduurzamen, met investering, subsidie, rendement en het nieuwe energielabel. Na betaling ziet u het direct en krijgt u het ook per e-mail."]),
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;margin:0 0 14px;" }, [
        el("span", { text: b.omschrijving || "Persoonlijk verduurzamingsadvies" }),
        el("strong", { text: euro(b.priceEur) + " incl. btw" }),
      ]),
      vn.blok, em.blok, tel.blok, vw.blok, ct.blok, fout, knop, terug,
      el("p", { style: "margin:10px 0 0;font-size:12px;color:#64748b;text-align:center;" }, ["Veilig betalen via Mollie (iDEAL, Bancontact, creditcard)."]),
    ]);
    kaart.appendChild(form);

    function sluit() { achter.remove(); hoogte(); }
    terug.addEventListener("click", function () { sluit(); if (opties.onAnnuleer) opties.onAnnuleer(); });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      fout.style.display = "none";
      var klant = { voornaam: vn.inp.value.trim(), achternaam: "", email: em.inp.value.trim(), telefoon: tel.inp.value.trim() };
      var mis = [];
      if (!/^\S+@\S+\.\S+$/.test(klant.email)) mis.push("een geldig e-mailadres");
      if (klant.telefoon && klant.telefoon.replace(/\D/g, "").length < 6) mis.push("een geldig telefoonnummer");
      if (!vw.cb.checked) mis.push("akkoord met de voorwaarden");
      if (mis.length) {
        fout.textContent = "Vul " + mis.join(", ") + " in.";
        fout.style.display = "block";
        return;
      }
      // Het venster voor Mollie NU openen, in de klik: na de await blokkeert de browser het.
      var popup = ingebed() ? window.open("", "_blank") : null;
      if (popup) {
        try { popup.document.write('<p style="font:16px system-ui;padding:24px">Betaalpagina openen\u2026</p>'); } catch (_) {}
      }
      knop.disabled = true;
      knop.textContent = "Betaling starten\u2026";
      fetch("/api/mid/betaling", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ invoer: invoer, klant: klant, akkoord_voorwaarden: true, contact_gewenst: ct.cb.checked }),
      })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || "De betaling kon niet worden gestart."); return d; }); })
        .then(function (d) {
          if (popup && !popup.closed) {
            popup.location.href = d.checkout_url;
          } else if (ingebed()) {
            // Geen nieuw venster toegestaan: een gewone link, die werkt altijd.
            kaart.innerHTML = "";
            var link = el("a", { href: d.checkout_url, target: "_blank", rel: "noopener", "class": "ovBetaalKnop", style: "display:block;text-align:center;padding:12px;border-radius:10px;font-weight:600;text-decoration:none;" }, ["Open de betaalpagina"]);
            kaart.appendChild(el("p", { text: "Uw browser opende de betaalpagina niet vanzelf." }));
            kaart.appendChild(link);
          } else {
            window.location.href = d.checkout_url;
            return;
          }
          sluit();
          wacht({ id: d.id, t: d.token }, onRapport);
        })
        .catch(function (err) {
          if (popup && !popup.closed) popup.close();
          fout.textContent = err.message;
          fout.style.display = "block";
          knop.disabled = false;
          knop.textContent = "Betaal " + euro(b.priceEur) + " en bekijk uw advies";
        });
    });

    (opties.doel || document.body).appendChild(achter);
    vn.inp.focus();
    hoogte();
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }

  // De url terug naar het begin zetten zodra het advies er staat: verversen toont het dan niet opnieuw.
  function schoonAdres() {
    try { sessionStorage.removeItem(OPSLAG); } catch (_) {}
    try {
      var u = new URL(window.location.href);
      if (!u.searchParams.has("advies")) return;
      u.searchParams.delete("advies");
      u.searchParams.delete("t");
      window.history.replaceState(null, "", u.pathname + (u.search || "") + u.hash);
    } catch (_) {}
  }

  function bewaar(o) {
    try { sessionStorage.setItem(OPSLAG, JSON.stringify(o)); } catch (_) {}
  }

  function bewaard() {
    try { return JSON.parse(sessionStorage.getItem(OPSLAG) || "null"); } catch (_) { return null; }
  }

  // ---------------------------------------------------------------------
  // Wachten op betaling en rapport
  // ---------------------------------------------------------------------
  var STATUSTEKST = {
    payment_created: "Wij wachten op uw betaling\u2026",
    betaald: "Betaling ontvangen. Uw advies wordt berekend\u2026",
    bezig: "Betaling ontvangen. Uw advies wordt berekend\u2026",
  };

  function melding(tekst, metKnop) {
    var vak = document.getElementById("ovBetaalStatus");
    if (!vak) {
      vak = el("div", { id: "ovBetaalStatus", role: "status", style: "margin:16px auto;max-width:640px;padding:16px 18px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;font:15px/1.5 system-ui,sans-serif;color:#0f172a;" });
      var doel = document.getElementById("reportPreview");
      if (doel && doel.parentNode) doel.parentNode.insertBefore(vak, doel);
      else document.body.appendChild(vak);
    }
    vak.textContent = tekst;
    if (metKnop) {
      var k = el("button", { type: "button", style: "display:block;margin-top:10px;padding:8px 12px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font:inherit;" }, ["Opnieuw beginnen"]);
      k.addEventListener("click", function () { try { sessionStorage.removeItem(OPSLAG); } catch (_) {} window.location.href = "/"; });
      vak.appendChild(k);
    }
    hoogte();
  }

  function weg() {
    var vak = document.getElementById("ovBetaalStatus");
    if (vak) vak.remove();
  }

  function wacht(ref, onRapport) {
    var gestart = Date.now();
    var tik = function () {
      fetch("/api/mid/advies/" + encodeURIComponent(ref.id) + "?t=" + encodeURIComponent(ref.t), { cache: "no-store", headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (v) {
          if (!v) return melding("Dit advies is niet gevonden.", true);
          if (v.status === "klaar") {
            weg();
            schoonAdres();
            onRapport(v);
            onthoudGegevens(v);
            meldLead(ref, v);
            // Het betaalvenster dat de tool in het frame opende: daar staat het advies al.
            if (window.opener) setTimeout(function () { try { window.close(); } catch (_) {} }, 1500);
            return;
          }
          if (v.status === "terugbetaald") return melding("Het is helaas niet gelukt uw advies te maken. U krijgt het betaalde bedrag terug; u ontvangt daarover een e-mail.", true);
          if (["failed", "canceled", "expired"].indexOf(v.status) >= 0) return melding("De betaling is niet voltooid. Er is niets afgeschreven.", true);
          melding(STATUSTEKST[v.status] || "Even geduld\u2026");
          // Na een half uur zonder betaling stoppen we met vragen.
          if (Date.now() - gestart < 30 * 60 * 1000) setTimeout(tik, v.status === "payment_created" ? 3000 : 2000);
          else melding("Wij hebben geen betaling ontvangen.", true);
        })
        .catch(function () { setTimeout(tik, 5000); });
    };
    tik();
  }

  // De gegevens uit het betaalvenster voor de volgende formulieren (volledig rapport, offertes),
  // in de vorm die contact_modal.js leest: dan hoeft de klant ze niet opnieuw te typen.
  function onthoudGegevens(v) {
    if (!v.klant || !v.klant.email) return;
    try {
      sessionStorage.setItem("ov_poort_gegevens", JSON.stringify({ firstName: [v.klant.voornaam, v.klant.achternaam].filter(Boolean).join(" "), lastName: "", email: v.klant.email, phone: v.klant.telefoon || "" }));
    } catch (_) {}
  }

  // De lead voor de partner, zodra het betaalde advies in beeld staat (eenmalig; de server
  // weigert een tweede melding). Contact alleen als de klant daarom vroeg.
  function meldLead(ref, v) {
    // Het betaalvenster dat Mollie terugstuurde naar dit adres meldt niet: dat doet het frame
    // op de andere site al, en twee tegelijk zou twee mails kunnen geven.
    if (v.lead_verstuurd || !v.klant || !v.klant.email || window.opener) return;
    fetch("/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        firstName: v.klant.voornaam,
        lastName: v.klant.achternaam,
        email: v.klant.email,
        phone: v.klant.telefoon,
        sourcePage: "snel_rapport_download",
        akkoord: v.contact_gewenst === true,
        wensen: { expertGesprek: v.contact_gewenst === true ? "ja" : "nee", offertes: "nee" },
        context: {
          productType: "mid_report",
          address: v.invoer && v.invoer.address,
          confirmedData: v.invoer && v.invoer.confirmed_data,
          reportHtml: String(v.html || "").slice(0, 900000),
        },
        adviesOrder: ref,
      }),
    }).catch(function () {});
  }

  // Alleen op het adres van de betaalde variant; elders doet dit niets.
  function hervat(opties) {
    return actief().then(function (aan) {
      if (!aan) return false;
      var p = new URLSearchParams(window.location.search);
      var ref = p.get("advies") && p.get("t") ? { id: p.get("advies"), t: p.get("t") } : null;
      // Alleen terug uit Mollie (advies + t in de url). Opnieuw openen of verversen begint
      // weer bij het begin, net als de gewone tool (Dennis 23-12); het advies staat in de mail.
      if (!ref) return false;
      wacht(ref, opties.onRapport);
      return true;
    });
  }

  function start(opties) {
    return tenant().then(function (t) {
      if (!t || !t.betaalVoorAdvies) return false;
      venster(t, opties);
      return true;
    });
  }

  window.OVBetaalpoort = { actief: actief, start: start, hervat: hervat };
})();
