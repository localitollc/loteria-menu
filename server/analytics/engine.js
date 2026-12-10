'use strict';
// Sales analytics with plain, explainable statistics (no paid AI APIs).
// Everything here is computed from the orders table, which mirrors Square order history.
const { db, J, now } = require('../db');
const settings = require('../settings');
const config = require('../config');
const { localParts } = require('../square/sync');

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---------- Product roles (main / drink / side / dessert) ----------
const DRINK_RE = /(drink|bebida|agua|soda|refresco|water|jarrito|coke|coca|cheerwine|slush|horchata|jamaica|limonada|juice|tea|coffee|cafe)/i;
const SIDE_RE = /(side|extra|corn|esquite|elote|rice|bean|chips|salsa|guac|queso)/i;
const DESSERT_RE = /(dessert|postre|helado|paleta|churro|flan)/i;

function catalogIndex() {
  const cats = new Map(db.prepare('SELECT id,name,category_type,ordinal FROM categories').all().map((c) => [c.id, c]));
  // combo items the app created in Square are shown on the combo slides, not as regular menu cards
  const comboIds = new Set(db.prepare('SELECT square_item_id FROM combos WHERE square_item_id IS NOT NULL').all().map((r) => r.square_item_id));
  const items = db.prepare('SELECT * FROM items').all().filter((it) => !comboIds.has(it.id) && !/^combo:/i.test(it.name));
  const vars = db.prepare('SELECT * FROM variations ORDER BY ordinal').all();
  const varsByItem = new Map();
  for (const v of vars) { if (!varsByItem.has(v.item_id)) varsByItem.set(v.item_id, []); varsByItem.get(v.item_id).push(v); }
  const familyItems = new Map();
  for (const it of items) {
    it.categoryIds = J(it.category_ids, []);
    const regular = it.categoryIds.map((id) => cats.get(id)).filter((c) => c && c.category_type !== 'MENU_CATEGORY');
    it.category = regular[0] || cats.get(it.primary_category_id) || null;
    it.variations = varsByItem.get(it.id) || [];
    it.role = roleOf(it.family, it.category ? it.category.name : '', it.name);
    if (!familyItems.has(it.family)) familyItems.set(it.family, []);
    familyItems.get(it.family).push(it);
  }
  for (const list of familyItems.values()) list.sort((a, b) => a.pack_count - b.pack_count);
  return { cats, items, familyItems, varById: new Map(vars.map((v) => [v.id, v])) };
}

function roleOf(family, categoryName = '', itemName = '') {
  const hay = `${categoryName} ${itemName} ${family}`;
  if (DESSERT_RE.test(hay)) return 'dessert';
  if (/drink|bebida|agua fresca|aguas frescas/i.test(categoryName) || DRINK_RE.test(`${itemName} ${family}`)) return 'drink';
  if (/side|extra|corn|elote/i.test(categoryName) || SIDE_RE.test(`${itemName} ${family}`)) return 'side';
  return 'main';
}

function familyDisplayName(family, idx) {
  const list = idx.familyItems.get(family);
  if (list && list.length) {
    if (list.length > 1 || list[0].pack_count > 1) {
      // "4 Tacos" -> "Tacos"
      return list[list.length - 1].name.replace(/^\s*\d+\s*/, '');
    }
    return list[0].name;
  }
  return family.replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---------- Data loading ----------
function loadOrders(days, { excludeSources = [] } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const orders = db.prepare('SELECT * FROM orders WHERE closed_at >= ? ORDER BY closed_at').all(since)
    .filter((o) => !excludeSources.includes(o.source || ''));
  const lines = db.prepare('SELECT l.* FROM order_lines l JOIN orders o ON o.id=l.order_id WHERE o.closed_at >= ?').all(since);
  const byOrder = new Map(orders.map((o) => [o.id, { ...o, lines: [] }]));
  for (const l of lines) { const o = byOrder.get(l.order_id); if (o) o.lines.push(l); }
  return [...byOrder.values()];
}

function daypartOf(hour, hours) {
  const h = (s) => parseInt(String(s).split(':')[0], 10);
  if (hour >= h(hours.lunchStart) && hour < h(hours.lunchEnd)) return 'lunch';
  if (hour >= h(hours.dinnerStart) && hour < Math.max(h(hours.dinnerEnd), 23)) return 'dinner';
  return 'other';
}

const median = (arr) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

function linearSlope(ys) {
  const n = ys.length; if (n < 3) return 0;
  const xm = (n - 1) / 2; const ym = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0; let den = 0;
  ys.forEach((y, x) => { num += (x - xm) * (y - ym); den += (x - xm) ** 2; });
  return den ? num / den : 0;
}

// ---------- Main analysis ----------
function analyze() {
  const S = settings.getAll();
  const A = S.analytics;
  const idx = catalogIndex();
  const nowMs = Date.now();
  const orders = loadOrders(Math.max(A.windowDays, 84), { excludeSources: A.excludeSources });
  const inWindow = (o, days) => new Date(o.closed_at).getTime() >= nowMs - days * 86400000;
  const winOrders = orders.filter((o) => inWindow(o, A.windowDays));
  const N = winOrders.length;

  const famRole = new Map();
  const roleFor = (fam) => {
    if (!famRole.has(fam)) {
      const it = (idx.familyItems.get(fam) || [])[0];
      famRole.set(fam, it ? it.role : roleOf(fam, '', fam));
    }
    return famRole.get(fam);
  };

  // --- transaction value ---
  const totals = winOrders.map((o) => o.total_cents).filter((t) => t > 0);
  const bySource = {};
  for (const o of winOrders) {
    const k = o.source || 'Other';
    bySource[k] = bySource[k] || { orders: 0, total: 0 };
    bySource[k].orders++; bySource[k].total += o.total_cents;
  }
  const byDaypart = { lunch: { orders: 0, total: 0 }, dinner: { orders: 0, total: 0 }, other: { orders: 0, total: 0 } };
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  const openDays = new Set(); const recentOpenDays = new Set(); const baseOpenDays = new Set();
  for (const o of winOrders) {
    const dp = daypartOf(o.hour, S.hours);
    byDaypart[dp].orders++; byDaypart[dp].total += o.total_cents;
    heat[o.dow][o.hour]++;
    openDays.add(o.local_date);
  }

  // --- per-family stats ---
  const fam = new Map();
  const F = (k) => {
    if (!fam.has(k)) fam.set(k, { family: k, orders: 0, units: 0, qty: 0, revenue: 0, recentOrders: 0, baseOrders: 0, lunchOrders: 0, dinnerOrders: 0, dow: Array(7).fill(0), weekly: {}, unitPrices: [], packs: {}, variations: {}, todayOrders: 0 });
    return fam.get(k);
  };
  const recentCut = nowMs - A.trendingRecentDays * 86400000;
  const baseCut = recentCut - A.trendingBaselineDays * 86400000;
  const today = localParts(new Date().toISOString(), config.timezone).date;
  const todayDow = new Date(`${today}T12:00:00`).getDay();
  let recentN = 0; let baseN = 0; let lunchN = 0; let dinnerN = 0; let todayN = 0; const dowN = Array(7).fill(0);
  const weekKey = (ms) => Math.floor((nowMs - ms) / (7 * 86400000)); // 0 = last 7 days
  const weeklyN = {};

  const baskets = [];
  for (const o of winOrders) {
    const t = new Date(o.closed_at).getTime();
    const isRecent = t >= recentCut; const isBase = t >= baseCut && t < recentCut;
    const dp = daypartOf(o.hour, S.hours);
    const wk = weekKey(t);
    if (isRecent) { recentN++; recentOpenDays.add(o.local_date); }
    if (isBase) { baseN++; baseOpenDays.add(o.local_date); }
    if (dp === 'lunch') lunchN++; if (dp === 'dinner') dinnerN++;
    if (o.local_date === today) todayN++;
    dowN[o.dow]++;
    weeklyN[wk] = (weeklyN[wk] || 0) + 1;
    const famsInOrder = new Set();
    for (const l of o.lines) {
      if (!l.family) continue;
      const f = F(l.family);
      f.units += l.units || 0; f.qty += l.qty || 0; f.revenue += l.gross_cents || 0;
      f.packs[l.pack_count] = (f.packs[l.pack_count] || 0) + l.qty;
      const vkey = l.variation_name && !/^regular$/i.test(l.variation_name) ? l.variation_name : null;
      if (vkey) f.variations[vkey] = (f.variations[vkey] || 0) + l.qty;
      if (A.priceSources.includes(o.source) && l.units > 0 && l.gross_cents > 0) f.unitPrices.push(l.gross_cents / l.units);
      famsInOrder.add(l.family);
    }
    for (const k of famsInOrder) {
      const f = F(k);
      f.orders++;
      if (isRecent) f.recentOrders++;
      if (isBase) f.baseOrders++;
      if (dp === 'lunch') f.lunchOrders++;
      if (dp === 'dinner') f.dinnerOrders++;
      if (o.local_date === today) f.todayOrders++;
      f.dow[o.dow]++;
      f.weekly[wk] = (f.weekly[wk] || 0) + 1;
    }
    if (famsInOrder.size) baskets.push(famsInOrder);
  }

  const weeks = 12;
  const families = [...fam.values()].map((f) => {
    const role = roleFor(f.family);
    const share = N ? f.orders / N : 0;
    const recentShare = recentN ? f.recentOrders / recentN : 0;
    const baseShare = baseN ? f.baseOrders / baseN : 0;
    const trendRatio = baseShare > 0 ? recentShare / baseShare : (f.recentOrders > 0 ? 9.99 : 0);
    const weeklyShare = [];
    for (let w = weeks - 1; w >= 0; w--) weeklyShare.push(weeklyN[w] ? (f.weekly[w] || 0) / weeklyN[w] : 0);
    const slope = linearSlope(weeklyShare);
    const last4 = weeklyShare.slice(-4).reduce((a, b) => a + b, 0) / 4;
    const prior8 = weeklyShare.slice(0, 8).reduce((a, b) => a + b, 0) / 8;
    const lunchIndex = lunchN && share ? (f.lunchOrders / lunchN) / share : 0;
    const dinnerIndex = dinnerN && share ? (f.dinnerOrders / dinnerN) / share : 0;
    const todayShare = todayN ? f.todayOrders / todayN : 0;
    const dowShare = dowN[todayDow] ? f.dow[todayDow] / dowN[todayDow] : 0;
    const topVariation = Object.entries(f.variations).sort((a, b) => b[1] - a[1])[0];
    const avgPack = f.qty ? f.units / f.qty : 1;
    return {
      family: f.family, name: familyDisplayName(f.family, idx), role, inCatalog: idx.familyItems.has(f.family),
      orders: f.orders, units: Math.round(f.units), revenueCents: f.revenue, share: round(share, 4),
      recentOrders: f.recentOrders, trendRatio: round(trendRatio, 2), weeklyShare: weeklyShare.map((s) => round(s, 4)),
      slope: round(slope, 5), declining: f.orders >= 10 && prior8 > 0 && last4 < prior8 * 0.75 && slope < 0 && trendRatio < 1,
      lunchIndex: round(lunchIndex, 2), dinnerIndex: round(dinnerIndex, 2),
      todayOrders: f.todayOrders, todayShare: round(todayShare, 4), sameDowShare: round(dowShare, 4),
      medianUnitPriceCents: Math.round(median(f.unitPrices)), avgPack: round(avgPack, 2), qtyPerOrder: round(f.orders ? f.qty / f.orders : 1, 2),
      variationQty: Object.fromEntries(Object.entries(f.variations).map(([k, v]) => [k, Math.round(v)])),
      packMix: Object.fromEntries(Object.entries(f.packs).map(([k, v]) => [k, Math.round(v)])),
      topVariation: topVariation ? { name: topVariation[0], qty: Math.round(topVariation[1]) } : null,
      dowIndex: f.dow.map((c, d) => (dowN[d] && share ? round((c / dowN[d]) / share, 2) : 0)),
    };
  }).sort((a, b) => b.orders - a.orders);

  // --- pairs (market-basket) ---
  const pairCounts = new Map();
  for (const b of baskets) {
    const arr = [...b].sort();
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
      const k = arr[i] + '||' + arr[j];
      pairCounts.set(k, (pairCounts.get(k) || 0) + 1);
    }
  }
  const famOrders = new Map(families.map((f) => [f.family, f.orders]));
  const pairs = [];
  for (const [k, n] of pairCounts) {
    if (n < A.pairMinOrders) continue;
    const [a, b] = k.split('||');
    const na = famOrders.get(a) || 1; const nb = famOrders.get(b) || 1;
    const lift = (n * N) / (na * nb);
    pairs.push({ a, b, together: n, confAB: round(n / na, 3), confBA: round(n / nb, 3), lift: round(lift, 2), roleA: roleFor(a), roleB: roleFor(b) });
  }
  pairs.sort((x, y) => y.together - x.together);

  // --- attach rates for mains ---
  const attach = {};
  for (const f of families.filter((x) => x.role === 'main' && x.orders >= 10)) attach[f.family] = { drink: 0, side: 0, orders: f.orders };
  for (const b of baskets) {
    const hasDrink = [...b].some((x) => roleFor(x) === 'drink');
    const hasSide = [...b].some((x) => roleFor(x) === 'side');
    for (const x of b) if (attach[x]) { if (hasDrink) attach[x].drink++; if (hasSide) attach[x].side++; }
  }
  for (const k of Object.keys(attach)) { const a = attach[k]; a.drinkRate = round(a.drink / a.orders, 3); a.sideRate = round(a.side / a.orders, 3); }

  const allDrinkAttach = baskets.length ? baskets.filter((b) => [...b].some((x) => roleFor(x) === 'drink')).length / baskets.length : 0;
  const allSideAttach = baskets.length ? baskets.filter((b) => [...b].some((x) => roleFor(x) === 'side')).length / baskets.length : 0;

  const weeksSpan = Math.max(1, Math.min(A.windowDays, (nowMs - new Date(winOrders[0] ? winOrders[0].closed_at : nowMs).getTime()) / 86400000) / 7);
  const atv = totals.length ? totals.reduce((a, b) => a + b, 0) / totals.length : 0;

  const result = {
    computedAt: now(), windowDays: A.windowDays, orders: N, openDays: openDays.size, weeksSpan: round(weeksSpan, 1),
    firstOrderAt: winOrders[0] ? winOrders[0].closed_at : null, lastOrderAt: winOrders.length ? winOrders[winOrders.length - 1].closed_at : null,
    atv: {
      meanCents: Math.round(atv), medianCents: Math.round(median(totals)),
      itemsPerOrder: round(winOrders.reduce((a, o) => a + o.lines.reduce((s, l) => s + (l.qty || 0), 0), 0) / (N || 1), 2),
      bySource: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, { orders: v.orders, meanCents: Math.round(v.total / v.orders) }])),
      byDaypart: Object.fromEntries(Object.entries(byDaypart).map(([k, v]) => [k, { orders: v.orders, meanCents: v.orders ? Math.round(v.total / v.orders) : 0 }])),
    },
    ordersPerWeek: round(N / weeksSpan, 1),
    heatmap: heat, dowTotals: dowN, dowNames: DOW_NAMES,
    families, pairs: pairs.slice(0, 60), attach,
    drinkAttachRate: round(allDrinkAttach, 3), sideAttachRate: round(allSideAttach, 3),
    today: { date: today, orders: todayN },
  };
  result.opportunities = opportunities(result);
  db.prepare('INSERT INTO analytics_cache(key,value,computed_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, computed_at=excluded.computed_at')
    .run('analysis', JSON.stringify(result), result.computedAt);
  return result;
}

function cached() {
  const r = db.prepare("SELECT value FROM analytics_cache WHERE key='analysis'").get();
  return r ? J(r.value) : null;
}

// Plain-language opportunities to raise order value, each with an estimated weekly $ impact.
function opportunities(r) {
  const out = [];
  const drinks = r.families.filter((f) => f.role === 'drink' && f.inCatalog);
  const sides = r.families.filter((f) => f.role === 'side' && f.inCatalog);
  const avgPrice = (list) => { const p = list.map((f) => f.medianUnitPriceCents).filter(Boolean); return p.length ? median(p) : 0; };
  const drinkPrice = avgPrice(drinks); const sidePrice = avgPrice(sides);
  const bestDrinkRate = Math.max(0, ...Object.values(r.attach).filter((a) => a.orders >= 30).map((a) => a.drinkRate));
  for (const f of r.families.filter((x) => x.role === 'main' && x.inCatalog && r.attach[x.family])) {
    const a = r.attach[f.family];
    const perWeek = a.orders / r.weeksSpan;
    if (drinkPrice && a.drinkRate < bestDrinkRate - 0.05) {
      const gain = perWeek * Math.min(0.1, bestDrinkRate - a.drinkRate) * drinkPrice;
      out.push({ kind: 'drink_attach', family: f.family, text: `Only ${Math.round(a.drinkRate * 100)}% of ${f.name} orders include a drink (best item: ${Math.round(bestDrinkRate * 100)}%). Advertise a drink pairing next to ${f.name}.`, weeklyCents: Math.round(gain) });
    }
    if (sidePrice && a.sideRate < 0.12 && perWeek > 3) {
      const gain = perWeek * 0.05 * sidePrice;
      out.push({ kind: 'side_attach', family: f.family, text: `${Math.round(a.sideRate * 100)}% of ${f.name} orders add a side. Showing esquite or rice & beans beside it could lift that.`, weeklyCents: Math.round(gain) });
    }
  }
  for (const f of r.families.filter((x) => x.role === 'main' && x.inCatalog && x.avgPack > 1)) {
    const mix = Object.entries(f.packMix).sort((a, b) => b[1] - a[1]);
    if (mix.length > 1) out.push({ kind: 'pack_mix', family: f.family, text: `${f.name}: customers buy ${f.avgPack} per order on average (most common: ${mix[0][0]}). A small per-unit break on the next size up can nudge larger orders.`, weeklyCents: 0 });
  }
  return out.sort((a, b) => b.weeklyCents - a.weeklyCents).slice(0, 12);
}

module.exports = { analyze, cached, catalogIndex, roleOf, daypartOf, familyDisplayName, median, round };
