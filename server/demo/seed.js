'use strict';
// Demo mode: loads a snapshot of Lotería's real menu and generates realistic SAMPLE sales.
// The sample sales follow Lotería's actual mix (taco & quesabirria heavy, Tue–Sat, lunch 11–3 / dinner 5–8)
// but are randomly generated — no real orders or customer data are bundled with the app.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db, setMeta, now } = require('../db');
const sync = require('../square/sync');

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function pick(r, weights) {
  const entries = Object.entries(weights); const total = entries.reduce((a, [, w]) => a + w, 0);
  let x = r() * total; for (const [k, w] of entries) { x -= w; if (x <= 0) return k; } return entries[entries.length - 1][0];
}

const MAIN_WEIGHTS = { taco: 27, quesabirria: 17, burrito: 10.6, mulita: 9.6, tamal: 7.8, quesadilla: 6.6, torta: 6.4, 'burrito bowl': 4.6, 'birria ramen': 3.7, 'torta cubana': 2.9, acp: 0 /* sold out in demo */ };
const PACKS = { taco: { 2: 15, 3: 20, 4: 40, 5: 15, 6: 10 }, quesabirria: { 1: 5, 2: 15, 3: 20, 4: 60 }, mulita: { 1: 15, 2: 30, 3: 40, 4: 15 } };
const DRINK_ATTACH = { taco: 0.37, quesabirria: 0.35, burrito: 0.28, mulita: 0.37, tamal: 0.31, quesadilla: 0.33, torta: 0.30, 'burrito bowl': 0.22, 'birria ramen': 0.32, 'torta cubana': 0.42 };
const SIDE_ATTACH = { taco: 0.12, quesabirria: 0.12, burrito: 0.12, mulita: 0.14, tamal: 0.17, quesadilla: 0.13, torta: 0.16, 'burrito bowl': 0.09, 'birria ramen': 0.30, 'torta cubana': 0.17 };
const DRINK_TYPE = { soda: 50, agua: 28, water: 22 };
const SODA = { 'Coca 1/2 Lt': 45, 'Mandarin Jarrito': 20, 'Guava Jarrito': 16, 'Mango Jarrito': 14, 'Piña': 5 };
const AGUA = { Horchata: 67, Jamaica: 20, 'Piña': 9, Limonada: 4 };
const DOW = { 2: 19, 3: 18, 4: 19, 5: 25, 6: 14 };
const HOURS = { 11: 247, 12: 526, 13: 389, 14: 278, 15: 40, 17: 245, 18: 382, 19: 382, 20: 120, 21: 90 };
const MEATS = { 'Asada / Chopped Steak': 40, 'Al Pastor / Marinated Pork': 25, 'Pollo / Chicken': 12, 'Chorizo / Mexican Sausage': 6, 'Campechano / Chorizo & Asada': 5, 'Birria': 10, 'Choripollo / Chorizo & Pollo Mix': 2 };
const SOURCES = { 'Point of Sale': 81, DoorDash: 11, 'Square Online': 5, Kiosk: 3 };

function loadCatalog() {
  const snap = JSON.parse(fs.readFileSync(path.join(__dirname, 'catalog.json'), 'utf8'));
  const rows = sync.transformCatalog(snap.objects, config.square.locationId);
  sync.saveCatalog(rows);
  setMeta('location', JSON.stringify(snap.location));
  db.prepare("INSERT INTO images(id,url,source) VALUES('location-logo',?,'square') ON CONFLICT(id) DO UPDATE SET url=excluded.url").run(snap.location.logo_url);
  setMeta('catalog_synced_at', now());
  return snap;
}

function generateOrders(days = 120, seed = 97) {
  const r = rng(seed);
  const items = db.prepare('SELECT * FROM items').all();
  const vars = db.prepare('SELECT * FROM variations').all();
  const mods = db.prepare('SELECT m.* FROM modifiers m JOIN modifier_lists l ON l.id=m.list_id WHERE l.name=\'Meat Choice\'').all();
  const byFam = {}; for (const it of items) (byFam[it.family] = byFam[it.family] || []).push(it);
  const varsOf = (itemId) => vars.filter((v) => v.item_id === itemId);
  const itemFor = (fam, pack) => (byFam[fam] || []).find((i) => i.pack_count === pack) || (byFam[fam] || [])[0];
  const line = (it, v, qty, extra = []) => ({
    catalog_object_id: v.id, name: it.name, variation_name: v.name, quantity: String(qty),
    base_price_money: { amount: v.price_cents }, gross_sales_money: { amount: v.price_cents * qty + extra.reduce((a, m) => a + (m.price || 0) * qty, 0) },
    modifiers: extra.map((m) => ({ catalog_object_id: m.id, name: m.name, quantity: '1' })),
  });
  const varByName = (it, name) => varsOf(it.id).find((v) => v.name === name) || varsOf(it.id)[0];

  const orders = [];
  const nowMs = Date.now();
  for (let d = days; d >= 0; d--) {
    const day = new Date(nowMs - d * 86400000);
    const local = sync.localParts(day.toISOString(), config.timezone);
    const dow = local.dow;
    if (!DOW[dow]) continue;
    const base = 28 * DOW[dow] / 19;
    const n = Math.round(base * (0.8 + r() * 0.4));
    for (let k = 0; k < n; k++) {
      const hour = parseInt(pick(r, HOURS), 10);
      if (dow === 6 && hour >= 16) continue; // Saturdays close at 4
      const minute = Math.floor(r() * 60);
      // construct a timestamp at local hour (approximate EST/EDT using the zone offset of that day)
      const probe = new Date(`${local.date}T12:00:00Z`);
      const offsetH = 12 - sync.localParts(probe.toISOString(), config.timezone).hour;
      const closed = new Date(Date.UTC(...local.date.split('-').map((x, i) => (i === 1 ? parseInt(x, 10) - 1 : parseInt(x, 10))), hour + offsetH, minute, Math.floor(r() * 60)));
      if (closed.getTime() > nowMs) continue;
      const trendW = { 'birria ramen': d < 10 ? 2.2 : 1, 'torta cubana': d < 28 ? 0.35 : 1.3, esquite: 1 };
      const lines = [];
      const nMains = r() < 0.72 ? 1 : r() < 0.86 ? 2 : 3;
      const fams = [];
      for (let m = 0; m < nMains; m++) {
        const w = Object.fromEntries(Object.entries(MAIN_WEIGHTS).map(([f, x]) => [f, x * (trendW[f] || 1)]));
        const fam = pick(r, w); fams.push(fam);
        const pack = PACKS[fam] ? parseInt(pick(r, PACKS[fam]), 10) : 1;
        const it = itemFor(fam, pack); if (!it) continue;
        let v = varsOf(it.id)[Math.floor(r() * varsOf(it.id).length)];
        const qty = fam === 'tamal' ? (r() < 0.6 ? 2 : 1) : (r() < 0.08 ? 2 : 1);
        const meat = ['taco', 'mulita', 'burrito', 'torta', 'quesadilla', 'burrito bowl'].includes(fam) ? mods.find((m) => m.name === pick(r, MEATS)) : null;
        lines.push(line(it, v, qty, meat ? [{ id: meat.id, name: meat.name, price: meat.price_cents }] : []));
      }
      const lead = fams[0];
      // lunch-time customers skew toward tortas & burritos; birria ramen pairs strongly with esquite
      if (r() < (DRINK_ATTACH[lead] || 0.3) + (hour < 15 ? 0.03 : 0)) {
        const t = pick(r, DRINK_TYPE);
        if (t === 'soda') { const it = byFam['bottle mexican soda'][0]; lines.push(line(it, varByName(it, pick(r, SODA)), r() < 0.15 ? 2 : 1)); }
        else if (t === 'agua') { const it = byFam['agua fresca'][0]; lines.push(line(it, varByName(it, pick(r, AGUA)), r() < 0.15 ? 2 : 1)); }
        else { const it = byFam['bottle water'][0]; lines.push(line(it, varsOf(it.id)[0], 1)); }
      }
      if (r() < (SIDE_ATTACH[lead] || 0.12)) {
        if (r() < 0.85) { const it = byFam.esquite[0]; lines.push(line(it, varsOf(it.id)[r() < 0.5 ? 0 : 1], 1)); }
        else { const it = byFam.side[0]; const vs = varsOf(it.id); lines.push(line(it, vs[Math.floor(r() * vs.length)], 1)); }
      }
      if (!lines.length) continue;
      const sub = lines.reduce((a, l) => a + l.gross_sales_money.amount, 0);
      orders.push({
        id: `demo-${local.date}-${k}`, location_id: config.square.locationId, closed_at: closed.toISOString(),
        source: { name: pick(r, SOURCES) }, total_money: { amount: Math.round(sub * 1.07) }, total_tax_money: { amount: Math.round(sub * 0.07) },
        total_tip_money: { amount: 0 }, total_discount_money: { amount: 0 }, line_items: lines,
      });
    }
  }
  sync.saveOrders(orders);
  setMeta('orders_synced_at', now());
  setMeta('orders_max_closed_at', orders.length ? orders[orders.length - 1].closed_at : null);
  return orders.length;
}

function seedOwnerData() {
  const vid = (itemName, varName) => {
    const row = db.prepare('SELECT v.id FROM variations v JOIN items i ON i.id=v.item_id WHERE i.name=? ' + (varName ? 'AND v.name=?' : '') + ' LIMIT 1').get(...(varName ? [itemName, varName] : [itemName]));
    return row ? row.id : null;
  };
  // SAMPLE costs (replace with yours in Dashboard → Costs)
  const sampleCosts = [['4 Tacos', null, 410], ['2 Tacos', null, 210], ['3 Tacos', null, 310], ['5 Tacos', null, 515], ['6 Tacos', null, 620],
    ['4 Quesabirrias', null, 560], ['Burrito', null, 420], ['Birria Ramen', null, 470], ['Torta', null, 400], ['Esquite', 'Regular', 120], ['Esquite', 'Takiesquite', 160],
    ['Bottle Mexican Soda', 'Mandarin Jarrito', 115], ['Bottle Mexican Soda', 'Guava Jarrito', 115], ['Bottle Mexican Soda', 'Mango Jarrito', 115], ['Bottle Mexican Soda', 'Coca 1/2 Lt', 175],
    ['Agua Fresca', 'Horchata', 55], ['Agua Fresca', 'Jamaica', 45], ['Tamales', 'Green Salsa, Chicken Tamal', 140], ['Tamales', 'Red Salsa, Chicken Tamal', 140]];
  const ins = db.prepare("INSERT OR REPLACE INTO costs(target_type,target_id,cost_cents,note,updated_at) VALUES('variation',?,?,'demo sample',?)");
  for (const [i, v, c] of sampleCosts) { const id = vid(i, v); if (id) ins.run(id, c, now()); }

  const ts = now();
  db.prepare(`INSERT INTO promotions(kind,title_en,title_es,body_en,body_es,price_text,days,start_time,end_time,priority,active,created_at)
    VALUES('special','Lunch Rush Special','Especial del Almuerzo','Any torta + agua fresca, Tue–Fri 11–3','Cualquier torta + agua fresca, mar–vie 11–3','$16.99','[2,3,4,5]','11:00','15:00',5,1,?)`).run(ts);
  db.prepare(`INSERT INTO promotions(kind,title_en,title_es,body_en,body_es,priority,active,created_at)
    VALUES('event','Catering for your next party!','¡Catering para tu próxima fiesta!','Taco bars for 20–200 guests. Ask at the counter or call 704-216-1990.','Taquizas para 20–200 personas. Pregunta en el mostrador o llama al 704-216-1990.',1,1,?)`).run(ts);
}

function seed() {
  loadCatalog();
  const n = generateOrders();
  seedOwnerData();
  const { recompute } = require('../analytics');
  recompute('demo seed');
  // approve the two best combo ideas so the combo slide is visible in the demo
  for (const c of db.prepare("SELECT id,suggested_cents FROM combos WHERE status='suggested' ORDER BY score DESC LIMIT 2").all()) {
    db.prepare("UPDATE combos SET status='approved', approved_cents=?, decided_at=? WHERE id=?").run(c.suggested_cents, now(), c.id);
  }
  setMeta('demo_seeded', now());
  console.log(`Demo data loaded: real Lotería menu snapshot + ${n} sample orders.`);
}

module.exports = { seed, loadCatalog, generateOrders };
