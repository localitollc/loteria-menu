'use strict';
// Combo recommendations from market-basket analysis + a profit model.
// Never touches Square: combos are suggestions until you approve them (and optionally create them in Square).
const { db, J, now } = require('../db');
const settings = require('../settings');
const { catalogIndex, round } = require('./engine');
const { costOrEstimate } = require('./costs');
const i18n = require('../i18n');

// Owner's requested starting ideas (scored with real data like any other candidate).
const SEED_COMBOS = [
  { main: 'taco', pack: 4, add: 'bottle mexican soda', addPrefer: /jarrito/i },
  { main: 'quesabirria', pack: 4, add: 'bottle mexican soda' },
  { main: 'birria ramen', add: 'esquite' },
  { main: 'torta', add: 'agua fresca' },
  { main: 'tamal', add: 'agua fresca' },
  { main: 'tamal', add: 'bottle mexican soda' },
];

function priceEndings(cents, endings) {
  // nearest price at or below `cents` that ends in one of `endings` (e.g. 49 / 99)
  const dollars = Math.floor(cents / 100);
  const cands = [];
  for (let d = dollars; d >= dollars - 3; d--) for (const e of endings) { const p = d * 100 + e; if (p <= cents) cands.push(p); }
  return Math.max(...cands);
}

// Pick the item (pack size) and the eligible variations for a family.
function pickComponent(family, idx, famStats, wantPack, prefer) {
  const items = (idx.familyItems.get(family) || []);
  if (!items.length) return null;
  let item = items[0];
  if (items.length > 1) {
    const mix = famStats ? Object.entries(famStats.packMix || {}).sort((a, b) => b[1] - a[1]).map(([p]) => parseInt(p, 10)) : [];
    const target = wantPack || mix.find((p) => p >= 2 && items.some((it) => it.pack_count === p)) || items[Math.floor(items.length / 2)].pack_count;
    item = items.reduce((best, it) => (Math.abs(it.pack_count - target) < Math.abs(best.pack_count - target) ? it : best), items[0]);
  }
  const vars = item.variations.filter((v) => v.price_cents != null);
  if (!vars.length) return null;
  // group variations by price; prefer the group customers buy most (or matching `prefer`)
  const groups = new Map();
  for (const v of vars) { if (!groups.has(v.price_cents)) groups.set(v.price_cents, []); groups.get(v.price_cents).push(v); }
  const sales = (famStats && famStats.variationQty) || {};
  const scoreGroup = (list) => list.reduce((s, v) => s + (sales[v.name] || 0) + (prefer && prefer.test(v.name) ? 1e6 : 0), 0) + list.length * 0.01;
  const best = [...groups.entries()].sort((a, b) => scoreGroup(b[1]) - scoreGroup(a[1]))[0];
  const qty = (item.pack_count === 1 && famStats && famStats.qtyPerOrder >= 1.6) ? 2 : 1; // e.g. tamales are usually bought in twos
  return { item, variations: best[1], priceCents: best[0], qty };
}

function componentLabel(c, lang) {
  const it = c.item;
  const baseEn = it.name.replace(/^bottled?\s+/i, '');
  const baseEs = i18n.es(it.name) || baseEn;
  const vnames = c.variations.map((v) => v.name).filter((n) => n && !/^regular$/i.test(n));
  const allVars = it.variations.length;
  let en = baseEn; let es = baseEs;
  if (vnames.length === 1 && allVars > 1 && !vnames[0].toLowerCase().includes(it.name.toLowerCase())) { en = vnames[0]; es = i18n.es(vnames[0]) || vnames[0]; }
  else if (vnames.length > 1 && vnames.length < allVars) {
    const common = /jarrito/i.test(vnames.join(' ')) && vnames.every((n) => /jarrito/i.test(n)) ? 'Jarrito' : null;
    if (common) { en = 'Jarrito'; es = 'Jarrito'; }
  }
  if (c.qty > 1) { en = `${c.qty} ${en.replace(/s$/, '')}s`; es = `${c.qty} ${es}`; }
  return lang === 'es' ? es : en;
}

function evaluate(compA, compB, pair, famA, S) {
  const C = S.combos;
  const priceA = compA.priceCents * compA.qty; const priceB = compB.priceCents * compB.qty;
  const normal = priceA + priceB;
  const costA = costOrEstimate(compA.variations[0].id, compA.priceCents, C.assumedFoodCostPct);
  const costB = costOrEstimate(compB.variations[0].id, compB.priceCents, C.assumedFoodCostPct);
  const cost = costA.cents * compA.qty + costB.cents * compB.qty;
  const c = pair ? pair.conf : 0;                    // today's attach rate of B among orders containing A
  const ordersPerWeek = famA ? famA.orders / Math.max(1, famA.weeksSpan || 1) : 0;

  const candidates = new Set([normal]);
  const floor = Math.round(normal * (1 - C.maxDiscountPct / 100));
  for (let p = normal; p >= floor; p -= 25) candidates.add(priceEndings(p, [49, 99]));
  let best = null;
  for (const p of candidates) {
    if (p < floor || p > normal) continue;
    const margin = (p - cost) / p;
    if (margin * 100 < C.minMarginPct) continue;
    const discPct = (normal - p) / normal * 100;
    const u = Math.min(0.5, (C.attachUpliftPts + 0.5 * discPct) / 100);
    // Δ profit per order of A: new attachers (u) bring B's profit at combo price; existing attachers (c) now pay less.
    const delta = (c + u) * (p - cost) - c * (normal - cost) - u * (priceA - costA.cents * compA.qty);
    if (!best || delta > best.delta + 0.01) best = { price: p, delta, margin, discPct, uplift: u };
  }
  if (!best) return null;
  return {
    normalCents: normal, suggestedCents: best.price, estCostCents: cost, costEstimated: costA.estimated || costB.estimated,
    marginPct: round(best.margin * 100, 1), discountPct: round(best.discPct, 1), attachRate: round(c, 3), lift: pair ? pair.lift : null,
    together: pair ? pair.together : 0, weeklyProfitCents: Math.round(best.delta * ordersPerWeek), ordersPerWeek: round(ordersPerWeek, 1),
    assumedUpliftPts: round(best.uplift * 100, 1),
  };
}

function generateCombos(analysis) {
  const S = settings.getAll();
  const idx = catalogIndex();
  const famMap = new Map(analysis.families.map((f) => [f.family, { ...f, weeksSpan: analysis.weeksSpan }]));
  const pairIndex = new Map();
  for (const p of analysis.pairs) {
    pairIndex.set(`${p.a}>${p.b}`, { conf: p.confAB, lift: p.lift, together: p.together });
    pairIndex.set(`${p.b}>${p.a}`, { conf: p.confBA, lift: p.lift, together: p.together });
  }
  const cands = new Map();
  const consider = (mainFam, addFam, seed) => {
    if (!idx.familyItems.has(mainFam) || !idx.familyItems.has(addFam)) return;
    const compA = pickComponent(mainFam, idx, famMap.get(mainFam), seed && seed.pack);
    const compB = pickComponent(addFam, idx, famMap.get(addFam), null, seed && seed.addPrefer);
    if (!compA || !compB) return;
    const pair = pairIndex.get(`${mainFam}>${addFam}`);
    const ev = evaluate(compA, compB, pair, famMap.get(mainFam), S);
    if (!ev) return;
    const components = [compA, compB].map((c) => ({ item_id: c.item.id, variation_ids: c.variations.map((v) => v.id), qty: c.qty, unit_cents: c.priceCents }));
    const signature = components.map((c) => `${c.item_id}x${c.qty}`).join('+');
    const nameEn = `${componentLabel(compA, 'en')} + ${componentLabel(compB, 'en')}`;
    const nameEs = `${componentLabel(compA, 'es')} + ${componentLabel(compB, 'es')}`;
    const mainName = (famMap.get(mainFam) || {}).name || mainFam;
    const addName = (famMap.get(addFam) || {}).name || addFam;
    const why = pair
      ? `${Math.round(pair.conf * 100)}% of ${mainName} orders already include ${addName} (${pair.together} orders, ${pair.lift}x lift).`
      : `Requested pairing — no strong purchase history yet; scored with the assumed ${S.combos.attachUpliftPts}-pt uplift.`;
    const advice = ev.suggestedCents === ev.normalCents
      ? 'Best as a "Perfect Pairing" at full price — a discount would mostly give money to customers who already buy both.'
      : `Small discount (${ev.discountPct}%) is expected to pay for itself through extra add-ons.`;
    cands.set(signature, { signature, name_en: nameEn, name_es: nameEs, components, ...ev, evidence: { why, advice, ...ev, seed: Boolean(seed) }, source: seed ? 'seed' : 'data' });
  };

  // data-driven: main → drink/side pairs with lift
  for (const p of analysis.pairs) {
    const pairs = [];
    if (p.roleA === 'main' && p.roleB !== 'main') pairs.push([p.a, p.b]);
    if (p.roleB === 'main' && p.roleA !== 'main') pairs.push([p.b, p.a]);
    for (const [m, a] of pairs) if (p.lift >= S.analytics.pairMinLift) consider(m, a, null);
  }
  for (const s of SEED_COMBOS) consider(s.main, s.add, s);

  const list = [...cands.values()].sort((a, b) => b.weeklyProfitCents - a.weeklyProfitCents).slice(0, S.combos.maxSuggestions + SEED_COMBOS.length);
  const ts = now();
  const upsert = db.prepare(`INSERT INTO combos(signature,name_en,name_es,components,normal_cents,suggested_cents,est_cost_cents,score,evidence,status,source,created_at,updated_at)
    VALUES(@signature,@name_en,@name_es,@components,@normal_cents,@suggested_cents,@est_cost_cents,@score,@evidence,'suggested',@source,@ts,@ts)
    ON CONFLICT(signature) DO UPDATE SET normal_cents=excluded.normal_cents, suggested_cents=excluded.suggested_cents, est_cost_cents=excluded.est_cost_cents,
      score=excluded.score, evidence=excluded.evidence, updated_at=excluded.updated_at,
      name_en=CASE WHEN combos.status='suggested' THEN excluded.name_en ELSE combos.name_en END,
      name_es=CASE WHEN combos.status='suggested' THEN excluded.name_es ELSE combos.name_es END,
      components=CASE WHEN combos.status='suggested' THEN excluded.components ELSE combos.components END`);
  db.transaction(() => {
    for (const c of list) upsert.run({
      signature: c.signature, name_en: c.name_en, name_es: c.name_es, components: JSON.stringify(c.components),
      normal_cents: c.normalCents, suggested_cents: c.suggestedCents, est_cost_cents: c.estCostCents, score: c.weeklyProfitCents,
      evidence: JSON.stringify(c.evidence), source: c.source, ts,
    });
  })();
  return list;
}

// Is every component of a combo currently available?
function comboAvailable(combo, idx) {
  const comps = typeof combo.components === 'string' ? J(combo.components, []) : combo.components;
  return comps.every((c) => {
    const it = idx.items.find((i) => i.id === c.item_id);
    if (!it || it.sold_out) return false;
    return c.variation_ids.some((vid) => { const v = idx.varById.get(vid); return v && !v.sold_out; });
  });
}

function listCombos() {
  const idx = catalogIndex();
  return db.prepare("SELECT * FROM combos ORDER BY CASE status WHEN 'approved' THEN 0 WHEN 'suggested' THEN 1 ELSE 2 END, score DESC").all()
    .map((c) => ({ ...c, components: J(c.components, []), evidence: J(c.evidence, {}), available: comboAvailable(c, idx) }));
}

module.exports = { generateCombos, listCombos, comboAvailable, evaluate, priceEndings, SEED_COMBOS };
