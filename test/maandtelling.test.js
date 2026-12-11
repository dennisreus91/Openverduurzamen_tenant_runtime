// test/maandtelling.test.js
//
// De telling voor de maandfactuur: snelle rapporten en warme leads per tenant
// (kaart wBoQFeZS, 9 december 2026). Zie lib/maandtelling.js.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maandtelling-"));
process.env.ORDERS_DATA_DIR = dir;
const { telGebeurtenis, leesTelling, maandOverzicht, maandOverzichtCsv, maandVan, maakDoneWaarnemer } = await import("../lib/maandtelling.js");

test("alleen de twee factuurgebeurtenissen worden geteld, zonder persoonsgegevens", () => {
  assert.equal(telGebeurtenis({ gebeurtenis: "verzonnen", tenant: "t" }), false);
  assert.equal(telGebeurtenis({ gebeurtenis: "snel_rapport", tenant: "woonwijzerwinkel", kanaal: "kiosk" }), true);
  assert.equal(telGebeurtenis({ gebeurtenis: "warme_lead", tenant: "woonwijzerwinkel", bron: "snel_rapport_download", kanaal: "website" }), true);
  const regels = leesTelling();
  assert.equal(regels.length, 2);
  for (const r of regels) {
    assert.deepEqual(Object.keys(r).filter((k) => !["ts", "gebeurtenis", "tenant", "bron", "kanaal"].includes(k)), []);
  }
});

test("de maand volgt de Nederlandse klok, niet UTC", () => {
  assert.equal(maandVan("2026-12-31T23:30:00Z"), "2027-01");
  assert.equal(maandVan("2026-12-31T22:30:00Z"), "2026-12");
  assert.equal(maandVan("onzin"), null);
});

test("het overzicht telt per maand en tenant, nieuwste maand eerst", () => {
  const regels = [
    { ts: "2026-11-10T10:00:00Z", gebeurtenis: "snel_rapport", tenant: "der" },
    { ts: "2026-12-01T10:00:00Z", gebeurtenis: "snel_rapport", tenant: "woonwijzerwinkel" },
    { ts: "2026-12-02T10:00:00Z", gebeurtenis: "snel_rapport", tenant: "woonwijzerwinkel" },
    { ts: "2026-12-03T10:00:00Z", gebeurtenis: "warme_lead", tenant: "woonwijzerwinkel" },
    { ts: "2026-12-04T10:00:00Z", gebeurtenis: "volledig_rapport", tenant: "woonwijzerwinkel" },
    { ts: "2026-12-03T10:00:00Z", gebeurtenis: "opgezocht", tenant: "woonwijzerwinkel" },
  ];
  assert.deepEqual(maandOverzicht(regels), [
    { maand: "2026-12", tenant: "woonwijzerwinkel", snel_rapport: 2, snel_download: 0, volledig_rapport: 1, warme_lead: 1 },
    { maand: "2026-11", tenant: "der", snel_rapport: 1, snel_download: 0, volledig_rapport: 0, warme_lead: 0 },
  ]);
  assert.deepEqual(maandOverzicht(regels, { maand: "2026-11" }).map((r) => r.tenant), ["der"]);
  assert.equal(
    maandOverzichtCsv(maandOverzicht(regels, { maand: "2026-12" })),
    "maand;tenant;snel_rapport;snel_download;volledig_rapport;warme_lead\n2026-12;woonwijzerwinkel;2;0;1;1\n",
  );
});

test("een kapotte regel na een herstart breekt het lezen niet", () => {
  fs.appendFileSync(path.join(dir, "maandtelling.jsonl"), "{kapot\n");
  assert.equal(leesTelling().length, 2);
});

test("de stream telt pas mee als 'event: done' voorbijkomt, ook over twee brokken", () => {
  const a = maakDoneWaarnemer();
  a.voer("event: status\ndata: {}\n\nevent: do");
  assert.equal(a.klaar, false);
  a.voer(Buffer.from("ne\ndata: {}\n\n"));
  assert.equal(a.klaar, true);

  const b = maakDoneWaarnemer();
  b.voer("event: error\ndata: {\"message\":\"done\"}\n\n");
  assert.equal(b.klaar, false);
});

test("index.js telt het snelle rapport na done en de warme lead na de mail", () => {
  const bron = fs.readFileSync(new URL("../index.js", import.meta.url), "utf-8");
  assert.match(bron, /if \(done\.klaar\) telGebeurtenis\(\{ gebeurtenis: "snel_rapport"/);
  assert.match(bron, /if \(magMailen && !isPoort && !geenContactGewenst\) \{\s*telGebeurtenis\(\{ gebeurtenis: "warme_lead"/);
  assert.match(bron, /app\.get\("\/api\/admin\/maandtelling"/);
  // Download en volledig rapport tellen naast de postcodelog, ook als die uit staat.
  assert.equal((bron.match(/telGebeurtenis\(\{ gebeurtenis: "volledig_rapport"/g) || []).length, 2);
  assert.match(bron, /telGebeurtenis\(\{ gebeurtenis: "snel_download"/);
  // De route is dicht zonder ADMIN_API_KEY, net als de postcodes.
  const route = bron.slice(bron.indexOf('app.get("/api/admin/maandtelling"'));
  assert.match(route.slice(0, 400), /if \(!key \|\| gegeven !== key\) return res\.status\(401\)/);
});
