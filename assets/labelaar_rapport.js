/* labelaar_rapport.js -- GEDEELD, hoort bij de runtime
 *
 * "Rapport mailen" voor een energielabelaar (Dennis, 29 december 2026; eerst bij Softbee).
 * De labelaar vult zijn bedrijfsnaam, zijn eigen e-mailadres en dat van de klant in. Het
 * snelle rapport gaat als pdf naar de klant, met de labelaar in de cc. Met het vrije vinkje
 * verklaart de labelaar dat hij het namens de klant mag delen met de opvolgpartij (de
 * WoonWijzerWinkel); alleen dan gaat het daar ook heen. Zie lib/labelaar_rapport.js.
 *
 * Een eigen venster en niet een stand van contact_modal.js: dat venster gaat over de bezoeker
 * zelf (naam, telefoon, wensen, toestemming voor contact) en heeft al tien standen.
 *
 * Gebruik: window.OVLabelaarRapport.open(). De pagina zet het rapport klaar in
 * window.__leadContext (reportHtml, address), zoals voor het contactvenster. De opmaak leent
 * de klassen van het contactvenster, zodat de tenant-css het al kent.
 *
 * Aan per tenant met features.labelaarRapport; /api/tenant geeft dan `labelaarRapport` met de
 * naam van de partij, of false.
 */
(function () {
  "use strict";

  var ENDPOINT = "/api/labelaar/rapport";
  var partij = "de WoonWijzerWinkel";
  var venster = null;
  var vorigeFocus = null;
  var BEWAAR = "ovLabelaar";

  function esc(t) {
    return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // Zelfde tekst als delenVerklaring() in lib/labelaar_rapport.js.
  function verklaring(naam) {
    return "Ik heb toestemming van de klant om dit rapport en de contactgegevens namens hem of haar te delen met " + naam + ", zodat zij contact kunnen opnemen over de vervolgstappen (optioneel).";
  }

  // De labelaar mailt vaak meer rapporten na elkaar: zijn eigen gegevens blijven staan in deze
  // tab (sessionStorage), die van de klant niet.
  function bewaard() {
    try { return JSON.parse(sessionStorage.getItem(BEWAAR) || "null") || {}; } catch (e) { return {}; }
  }
  function bewaar(w) {
    try { sessionStorage.setItem(BEWAAR, JSON.stringify({ bedrijfsnaam: w.bedrijfsnaam, labelaarEmail: w.labelaarEmail })); } catch (e) {}
  }

  function bouw() {
    var el = document.createElement("div");
    el.className = "contactModal ovLabelaarModal";
    el.setAttribute("data-labelaar-modal", "");
    el.hidden = true;
    el.innerHTML =
      '<div class="contactModal__backdrop" data-labelaar-sluit></div>' +
      '<div class="contactModal__dialog" role="dialog" aria-modal="true" aria-labelledby="ovLabelaarTitel">' +
      '<button type="button" class="contactModal__close" data-labelaar-sluit aria-label="Sluiten">\u00d7</button>' +
      '<h2 id="ovLabelaarTitel" class="contactModal__title">Rapport mailen</h2>' +
      '<p class="contactModal__lead">Het rapport gaat als pdf naar uw klant, met u in de cc. Antwoordt de klant, dan komt dat bij u terecht.</p>' +
      '<form class="contactModal__form" data-labelaar-form novalidate>' +
      '<p class="contactModal__sectionLabel">UW GEGEVENS</p>' +
      '<div class="contactModal__grid">' +
      '<label class="contactModal__field contactModal__field--full"><span>Bedrijfsnaam <span class="contactModal__req" aria-hidden="true">*</span></span>' +
      '<input name="bedrijfsnaam" type="text" autocomplete="organization" maxlength="120" required /></label>' +
      '<label class="contactModal__field contactModal__field--full"><span>Uw e-mailadres <span class="contactModal__req" aria-hidden="true">*</span></span>' +
      '<input name="labelaarEmail" type="email" autocomplete="email" maxlength="200" required /></label>' +
      "</div>" +
      '<p class="contactModal__sectionLabel">DE KLANT</p>' +
      '<div class="contactModal__grid">' +
      '<label class="contactModal__field contactModal__field--full"><span>E-mailadres van de klant <span class="contactModal__req" aria-hidden="true">*</span></span>' +
      '<input name="klantEmail" type="email" autocomplete="off" maxlength="200" required /></label>' +
      "</div>" +
      '<label class="contactModal__akkoord" style="display:flex;gap:10px;align-items:flex-start;margin:14px 0 4px;">' +
      '<input type="checkbox" name="delenMetPartij" style="margin-top:3px;flex:none;width:auto;height:auto;" />' +
      '<span data-labelaar-verklaring></span></label>' +
      '<label class="contactModal__honeypot" aria-hidden="true">Website<input name="website" type="text" tabindex="-1" autocomplete="off" /></label>' +
      '<div class="contactModal__feedback contactModal__feedback--error" data-labelaar-fout hidden></div>' +
      '<div class="contactModal__feedback contactModal__feedback--ok" data-labelaar-ok hidden></div>' +
      '<div class="contactModal__actions">' +
      '<button type="button" class="btn btnSecondary" data-labelaar-sluit>Annuleren</button>' +
      '<button type="submit" class="btn primary" data-labelaar-verstuur>Rapport versturen</button>' +
      "</div></form></div>";
    document.body.appendChild(el);
    el.addEventListener("click", function (e) {
      if (e.target && e.target.closest && e.target.closest("[data-labelaar-sluit]")) { e.preventDefault(); sluit(); }
    });
    el.addEventListener("keydown", function (e) { if (e.key === "Escape") sluit(); });
    el.querySelector("[data-labelaar-form]").addEventListener("submit", verstuur);
    return el;
  }

  function q(sel) { return venster.querySelector(sel); }

  function open() {
    if (!venster) venster = bouw();
    vorigeFocus = document.activeElement;
    var form = q("[data-labelaar-form]");
    var b = bewaard();
    if (b.bedrijfsnaam && !form.elements.bedrijfsnaam.value) form.elements.bedrijfsnaam.value = b.bedrijfsnaam;
    if (b.labelaarEmail && !form.elements.labelaarEmail.value) form.elements.labelaarEmail.value = b.labelaarEmail;
    form.elements.klantEmail.value = "";
    form.elements.delenMetPartij.checked = false;
    q("[data-labelaar-verklaring]").textContent = verklaring(partij);
    q("[data-labelaar-fout]").hidden = true;
    q("[data-labelaar-ok]").hidden = true;
    Array.prototype.forEach.call(venster.querySelectorAll(".contactModal__sectionLabel, .contactModal__grid, .contactModal__akkoord, .contactModal__actions, .contactModal__lead"), function (x) { x.style.display = ""; });
    var knop = q("[data-labelaar-verstuur]");
    knop.disabled = false;
    knop.textContent = "Rapport versturen";
    // Na een geslaagde verzending stonden de verstuurknop weg en "Sluiten" op de andere.
    knop.style.display = "";
    var annuleer = venster.querySelector(".contactModal__actions [data-labelaar-sluit]");
    if (annuleer) annuleer.textContent = "Annuleren";
    venster.hidden = false;
    venster.classList.add("is-open");
    document.body.classList.add("modal-open");
    setTimeout(function () {
      var eerste = !form.elements.bedrijfsnaam.value ? form.elements.bedrijfsnaam : form.elements.klantEmail;
      if (eerste && eerste.focus) eerste.focus({ preventScroll: true });
    }, 30);
  }

  function sluit() {
    if (!venster) return;
    venster.classList.remove("is-open");
    venster.hidden = true;
    document.body.classList.remove("modal-open");
    if (vorigeFocus && vorigeFocus.focus) vorigeFocus.focus({ preventScroll: true });
  }

  function fout(t) {
    var f = q("[data-labelaar-fout]");
    f.textContent = t;
    f.hidden = false;
  }

  async function verstuur(e) {
    e.preventDefault();
    var form = e.currentTarget;
    q("[data-labelaar-fout]").hidden = true;
    var w = {
      bedrijfsnaam: String(form.elements.bedrijfsnaam.value || "").trim(),
      labelaarEmail: String(form.elements.labelaarEmail.value || "").trim(),
      klantEmail: String(form.elements.klantEmail.value || "").trim(),
      delenMetPartij: form.elements.delenMetPartij.checked === true,
      website: form.elements.website.value || "",
    };
    var mail = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
    if (!w.bedrijfsnaam) return fout("Vul uw bedrijfsnaam in.");
    if (!mail.test(w.labelaarEmail)) return fout("Vul een geldig e-mailadres in voor uzelf.");
    if (!mail.test(w.klantEmail)) return fout("Vul een geldig e-mailadres in voor de klant.");
    if (w.labelaarEmail.toLowerCase() === w.klantEmail.toLowerCase()) return fout("Het e-mailadres van de klant is hetzelfde als het uwe. Vul het adres van de klant in.");
    var ctx = window.__leadContext || {};
    if (!ctx.reportHtml) return fout("Er staat nog geen rapport klaar. Maak eerst het rapport.");
    var knop = q("[data-labelaar-verstuur]");
    knop.disabled = true;
    knop.textContent = "Versturen\u2026";
    try {
      var res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(Object.assign({}, w, { context: { address: ctx.address || null, reportHtml: ctx.reportHtml } })),
      });
      var json = null;
      try { json = await res.json(); } catch (x) {}
      if (!res.ok || !json || json.ok !== true) throw new Error((json && json.error) || "Versturen mislukt. Probeer het later opnieuw.");
      bewaar(w);
      var ok = q("[data-labelaar-ok]");
      ok.textContent = "Het rapport is verstuurd naar " + w.klantEmail + ", met een kopie naar u." +
        (json.gedeeld ? " Het is ook gedeeld met " + partij + "." : "");
      ok.hidden = false;
      Array.prototype.forEach.call(venster.querySelectorAll(".contactModal__sectionLabel, .contactModal__grid, .contactModal__akkoord, .contactModal__lead"), function (x) { x.style.display = "none"; });
      knop.style.display = "none";
      var annuleer = venster.querySelector(".contactModal__actions [data-labelaar-sluit]");
      if (annuleer) annuleer.textContent = "Sluiten";
    } catch (err) {
      fout(err && err.message ? err.message : "Versturen mislukt. Probeer het later opnieuw.");
      knop.disabled = false;
      knop.textContent = "Rapport versturen";
    }
  }

  fetch("/api/tenant", { headers: { Accept: "application/json" } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (t) { if (t && typeof t.labelaarRapport === "object" && t.labelaarRapport && t.labelaarRapport.delenMet) partij = t.labelaarRapport.delenMet; })
    .catch(function () {});

  window.OVLabelaarRapport = { open: function () { open(); }, sluit: sluit, verklaring: verklaring };
})();
