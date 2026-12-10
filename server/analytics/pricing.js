'use strict';
// Pricing intelligence. Produces recommendations only — nothing changes in Square without your approval.
const { db, J, now } = require('../db');
const settings = require('../settings');
const { catalogIndex, round } = require('./engine');
const { costOf } = require('./costs');
const { priceEndings } = require('./combos');

const money = (c) => `$${(c / 100).toFixed(2)}`;
function roundUpEnding(cents, endings) {
  const dollars = Math.floor(cents / 100);
  for (let d = dollars; d <= dollars + 2; d++) for (const e of [...endings].sort((a, b) => a - b)) { const p = d * 100 + e; if (p >= cents) return p; }
  return cents;
}

function generatePricing(analysis) {
  const S = settings.getAll(); const P = S.pricing;
  const idx = catalogIndex();
  const famStats = new Map(analysis.families.map((f) => [f.family, f]));
  const mains = analysis.families.filter((f) => f.inCatalog && f.role === 'main' && f.orders >= 10);
  const q75 = (() => { const s = mains.map((f) => f.orders).sort((a, b) => a - b); return s[Math.floor(s.length * 0.75)] || Infinity; })();
  const recs = [];
  const add = (r) => recs.push({ ...r, signature: `${r.kind}:${r.variation_id || r.item_id || r.family}:${r.suggested_cents || ''}` });

  // for multi-size families (tacos), test price moves only on the size customers buy most
  const mainPack = (fam) => {
    const items = idx.familyItems.get(fam) || [];
    if (items.length < 2) return null;
    const f = famStats.get(fam); const mix = f ? Object.entries(f.packMix).sort((a, b) => b[1] - a[1]).map(([p]) => +p) : [];
    return mix.find((p) => items.some((i) => i.pack_count === p)) || items[0].pack_count;
  };
  for (const it of idx.items) {
    const f = famStats.get(it.family);
    const isMainSize = mainPack(it.family) == null || mainPack(it.family) === it.pack_count;
    for (const v of it.variations) {
      if (v.price_cents == null || v.price_cents <= 0) continue;
      const cost = costOf(v.id);
      const margin = cost ? (v.price_cents - cost.cents) / v.price_cents : null;
      // 1) Margin below target → increase (needs real cost)
      if (cost && margin * 100 < P.targetMarginPct) {
        const target = Math.min(v.price_cents * (1 + P.maxIncreasePct / 100), cost.cents / (1 - P.targetMarginPct / 100));
        const sug = roundUpEnding(Math.round(target), P.roundTo);
        if (sug > v.price_cents) add({ kind: 'increase', item_id: it.id, variation_id: v.id, current_cents: v.price_cents, suggested_cents: sug,
          reason: `Estimated margin ${round(margin * 100, 1)}% is below your ${P.targetMarginPct}% target (cost ${money(cost.cents)}).`,
          evidence: { marginPct: round(margin * 100, 1), costCents: cost.cents, orders: f ? f.orders : 0 } });
      }
      // 2) Strong, steady demand → test a modest increase
      if (f && isMainSize && f.role === 'main' && f.orders >= q75 && !f.declining && f.trendRatio >= 0.95 && (!cost || margin * 100 < P.targetMarginPct + 15)) {
        const sug = roundUpEnding(Math.round(v.price_cents * 1.03), P.roundTo);
        if (sug > v.price_cents && sug <= v.price_cents * (1 + P.maxIncreasePct / 100)) add({ kind: 'increase_test', item_id: it.id, variation_id: v.id, current_cents: v.price_cents, suggested_cents: sug,
          reason: `${f.name} is a top-quartile seller (${f.orders} orders, ${Math.round(f.share * 100)}% of all orders) with steady demand — a small increase is low-risk. Watch volume for 2–3 weeks.`,
          evidence: { orders: f.orders, share: f.share, trendRatio: f.trendRatio } });
      }
      // 3) Declining item with healthy margin → consider a small reduction or bundling
      if (f && isMainSize && f.role === 'main' && f.declining && (!cost || margin * 100 > P.targetMarginPct + 10)) {
        const sug = priceEndings(Math.round(v.price_cents * 0.95), P.roundTo);
        add({ kind: 'decrease', item_id: it.id, variation_id: v.id, current_cents: v.price_cents, suggested_cents: sug,
          reason: `${f.name} share of orders fell from ${Math.round(avg(f.weeklyShare.slice(0, 8)) * 100)}% to ${Math.round(avg(f.weeklyShare.slice(-4)) * 100)}% over the last 4 weeks.${cost ? '' : ' Enter a cost to confirm the margin can absorb it.'} Bundling it into a combo is an alternative.`,
          evidence: { weeklyShare: f.weeklyShare } });
      }
      // 4) High-margin item worth promoting
      if (cost && margin * 100 >= P.targetMarginPct + 10 && f && f.orders < q75) add({ kind: 'promote', item_id: it.id, variation_id: v.id, current_cents: v.price_cents, suggested_cents: null,
        reason: `${it.name}${v.name && !/regular/i.test(v.name) ? ` (${v.name})` : ''} earns a ${round(margin * 100, 0)}% margin but is not a top seller — feature it on the menu.`, evidence: { marginPct: round(margin * 100, 1) } });
    }
  }

  // 5) Quantity-based pricing for pack families (tacos, mulitas, quesabirrias)
  for (const [fam, items] of idx.familyItems) {
    const packs = items.filter((i) => i.pack_count > 1 || items.length > 1);
    if (packs.length < 3) continue;
    const f = famStats.get(fam);
    const per = packs.map((i) => ({ i, v: i.variations[0], unit: i.variations[0].price_cents / i.pack_count }));
    const spread = (Math.max(...per.map((p) => p.unit)) - Math.min(...per.map((p) => p.unit))) / Math.max(...per.map((p) => p.unit));
    const largest = per[per.length - 1]; const smallest = per[0];
    if (spread < 0.04) {
      const cost = costOf(largest.v.id);
      const sug = priceEndings(Math.round(largest.v.price_cents * 0.95), P.roundTo);
      const okMargin = !cost || (sug - cost.cents) / sug * 100 >= P.targetMarginPct;
      if (okMargin) add({ kind: 'quantity_pricing', item_id: largest.i.id, variation_id: largest.v.id, family: fam, current_cents: largest.v.price_cents, suggested_cents: sug,
        reason: `Every ${f ? f.name : fam} size costs the same per piece (${money(Math.round(smallest.unit))} each). Customers average ${f ? f.avgPack : '?'} per order. A volume break on the ${largest.i.name} (${money(sug)}) gives a reason to size up.`,
        evidence: { ladder: per.map((p) => ({ name: p.i.name, price: p.v.price_cents, unit: Math.round(p.unit) })), packMix: f ? f.packMix : null } });
      const single = per.find((p) => p.i.pack_count === 1);
      if (single) {
        const sug1 = roundUpEnding(single.v.price_cents + 25, P.roundTo);
        add({ kind: 'quantity_pricing', item_id: single.i.id, variation_id: single.v.id, family: fam, current_cents: single.v.price_cents, suggested_cents: sug1,
          reason: `${single.i.name} is priced at the same per-piece rate as larger orders. A small single-unit premium is standard and nudges customers to the multi-packs.`,
          evidence: { ladder: per.map((p) => ({ name: p.i.name, price: p.v.price_cents })) } });
      }
    }
  }

  // 6) Low performers worth reconsidering
  for (const f of analysis.families.filter((x) => x.inCatalog && x.role === 'main')) {
    if (f.share < 0.01 || (f.share < 0.03 && (f.declining || f.trendRatio < 0.9))) {
      const it = (idx.familyItems.get(f.family) || [])[0];
      if (it) add({ kind: 'low_performer', item_id: it.id, variation_id: null, family: f.family, current_cents: null, suggested_cents: null,
        reason: `${f.name} appears in ${Math.round(f.share * 1000) / 10}% of orders (${f.orders} over ${analysis.windowDays} days)${f.declining ? ' and is declining' : ''}. Consider reworking, bundling, or removing it to simplify prep.`,
        evidence: { orders: f.orders, share: f.share } });
    }
  }

  const ts = now();
  db.transaction(() => {
    db.prepare("DELETE FROM price_recommendations WHERE status='pending'").run();
    const ins = db.prepare(`INSERT INTO price_recommendations(signature,kind,variation_id,item_id,current_cents,suggested_cents,reason,evidence,status,created_at)
      VALUES(?,?,?,?,?,?,?,?,'pending',?) ON CONFLICT(signature) DO NOTHING`);
    for (const r of recs) ins.run(r.signature, r.kind, r.variation_id, r.item_id, r.current_cents, r.suggested_cents, r.reason, JSON.stringify(r.evidence || {}), ts);
  })();
  return recs;
}
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

function listPricing() {
  return db.prepare(`SELECT p.*, i.name AS item_name, v.name AS variation_name FROM price_recommendations p
    LEFT JOIN items i ON i.id=p.item_id LEFT JOIN variations v ON v.id=p.variation_id
    ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END, p.kind, p.id`).all().map((r) => ({ ...r, evidence: J(r.evidence, {}) }));
}

module.exports = { generatePricing, listPricing };
