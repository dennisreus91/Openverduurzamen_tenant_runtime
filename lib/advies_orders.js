// lib/advies_orders.js
//
// De betalingen voor het snelle advies (betaalde variant, lib/varianten.js).
//
// BEWUST EEN EIGEN BESTAND, NIET full_orders.json
// De bestellingen van het volledige rapport hebben een herstelronde, een beheeroverzicht,
// een melding aan de centrale database en een terugbetaalroute die allemaal over
// full_orders.json lopen. Een order van een ander soort daartussen zou door elk daarvan
// als volledig rapport behandeld kunnen worden. Hier kan dat niet: niets van die code
// leest dit bestand.
//
// Een order bewaart de invoer van het formulier (zodat het rapport na de betaling precies
// met die invoer wordt gemaakt, en niet met wat de browser daarna stuurt) en het
// gemaakte rapport (zodat de klant terug kan komen zonder dat het opnieuw berekend wordt).

import fs from "fs";
import path from "path";
import crypto from "crypto";

function bestand() {
  const dir = process.env.ORDERS_DATA_DIR || "/var/data";
  return { dir, pad: path.join(dir, "advies_orders.json") };
}

function lees() {
  const { dir, pad } = bestand();
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(pad)) return { orders: [] };
  try {
    const db = JSON.parse(fs.readFileSync(pad, "utf-8") || "{}");
    return { orders: Array.isArray(db.orders) ? db.orders : [] };
  } catch {
    return { orders: [] };
  }
}

function schrijf(db) {
  const { dir, pad } = bestand();
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${pad}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db), "utf-8");
  fs.renameSync(tmp, pad);
}

export function nieuwAdviesId() {
  return `adv_${crypto.randomBytes(10).toString("hex")}`;
}

export function nieuwAdviesToken() {
  return crypto.randomBytes(20).toString("hex");
}

export function maakAdviesOrder(order) {
  const db = lees();
  db.orders.push(order);
  schrijf(db);
  return order;
}

export function adviesOrder(id) {
  return lees().orders.find((o) => o.id === id) || null;
}

/** Past een order aan met een functie op de huidige stand; geeft de nieuwe stand of null. */
export function wijzigAdviesOrder(id, fn) {
  const db = lees();
  const i = db.orders.findIndex((o) => o.id === id);
  if (i < 0) return null;
  db.orders[i] = { ...fn({ ...db.orders[i] }), updated_at: new Date().toISOString() };
  schrijf(db);
  return db.orders[i];
}

export function adviesOrders() {
  return lees().orders;
}

/** Klopt het token bij deze order? Vergelijking in constante tijd. */
export function tokenKlopt(order, token) {
  const a = Buffer.from(String(order?.token || ""));
  const b = Buffer.from(String(token || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Mollie-status naar de status van de order. */
export function statusUitMollie(mollieStatus, huidig) {
  if (["paid", "authorized"].includes(mollieStatus)) {
    return ["payment_created", "failed", "canceled", "expired"].includes(huidig) ? "betaald" : huidig;
  }
  if (["failed", "canceled", "expired"].includes(mollieStatus) && huidig === "payment_created") return mollieStatus;
  return huidig;
}

/** Wat de browser van een order te zien krijgt. Nooit de invoer of het token. */
export function publiekeAdviesView(order) {
  if (!order) return null;
  return {
    id: order.id,
    status: order.status,
    bedrag_eur: order.bedrag_eur,
    adres: order.adres || null,
    html: order.status === "klaar" ? order.rapport_html || "" : undefined,
    lead_verstuurd: Boolean(order.lead_at),
    contact_gewenst: order.contact_gewenst === true,
    klant: order.status === "klaar"
      ? { voornaam: order.klant?.voornaam || "", achternaam: order.klant?.achternaam || "", email: order.klant?.email || "", telefoon: order.klant?.telefoon || "" }
      : undefined,
    invoer: order.status === "klaar"
      ? { address: order.invoer?.address || null, confirmed_data: order.invoer?.confirmed_data || null }
      : undefined,
  };
}

/**
 * Bouwt de html van het snelle rapport uit de SSE-stroom van de report-api, zoals de
 * browser dat doet (mid_app.js): delta's aan elkaar, een replace vervangt alles.
 * Geeft { klaar, html, fout }.
 */
export function leesAdviesStroom(tekst) {
  let html = "";
  let klaar = false;
  let fout = null;
  for (const frame of String(tekst || "").split("\n\n")) {
    let event = "message";
    const data = [];
    for (const ln of frame.split("\n")) {
      if (ln.startsWith("event:")) event = ln.slice(6).trim();
      else if (ln.startsWith("data:")) data.push(ln.slice(5).trim());
    }
    if (!data.length) continue;
    let d = null;
    try { d = JSON.parse(data.join("\n")); } catch { d = null; }
    if (event === "delta" && d?.delta) html += d.delta;
    else if (event === "replace" && d?.html) html = d.html;
    else if (event === "done") klaar = true;
    else if (event === "error") fout = d?.message || d?.error || "Onbekende fout";
  }
  return { klaar: klaar && !fout && Boolean(html.trim()), html, fout };
}
