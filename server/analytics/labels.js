'use strict';
// Data-driven menu badges. Every label stores the evidence that earned it (visible in the dashboard).
const { db, now } = require('../db');
const settings = require('../settings');

const LABEL_TEXT = {
  most_popular: { en: 'Most Popular', es: 'El Más Popular' },
  customer_favorite: { en: 'Customer Favorite', es: 'Favorito de Clientes' },
  trending_today: { en: 'Trending Today', es: 'Tendencia de Hoy' },
  trending_week: { en: 'Trending', es: 'En Tendencia' },
  top_drink: { en: 'Most Popular Drink', es: 'Bebida Favorita' },
  top_side: { en: 'Most Popular Side', es: 'Acompañante Favorito' },
  perfect_pairing: { en: 'Perfect Pairing', es: 'Combinación Perfecta' },
  lunch_special: { en: 'Lunch Favorite', es: 'Favorito del Almuerzo' },
  dinner_favorite: { en: 'Dinner Favorite', es: 'Favorito de la Cena' },
  recommended_combo: { en: 'Recommended Combo', es: 'Combo Recomendado' },
  featured: { en: "Chef's Pick", es: 'Recomendación del Chef' },
};
// When an item earns several labels, the display shows the highest-priority one.
const PRIORITY = ['featured', 'trending_today', 'most_popular', 'lunch_special', 'dinner_favorite', 'trending_week', 'customer_favorite', 'top_drink', 'top_side', 'perfect_pairing'];

function pct(x) { return `${Math.round(x * 100)}%`; }

function computeLabels(analysis) {
  const A = settings.get('analytics');
  const out = [];
  const fams = analysis.families.filter((f) => f.inCatalog);
  const mains = fams.filter((f) => f.role === 'main' && f.orders >= 5);
  const add = (family, label, rank, evidence, daypart = null) => out.push({ target_type: 'family', target_id: family, label, rank, evidence, daypart });

  // Most Popular: #1 main by number of orders in the last `recentDays` (approximated by recent-window orders).
  const byRecent = [...mains].sort((a, b) => b.recentOrders - a.recentOrders || b.orders - a.orders);
  if (byRecent[0] && byRecent[0].recentOrders > 0) {
    const f = byRecent[0];
    add(f.family, 'most_popular', 1, `#1 item in the last ${A.trendingRecentDays} days (${f.recentOrders} orders); in ${pct(f.share)} of all orders over ${analysis.windowDays} days.`);
  }
  // Customer Favorites: top 3 mains by share of orders across the whole window.
  [...mains].sort((a, b) => b.orders - a.orders).slice(0, 3).forEach((f, i) => {
    add(f.family, 'customer_favorite', i + 1, `Ranked #${i + 1} over ${analysis.windowDays} days — ordered in ${pct(f.share)} of ${analysis.orders} orders.`);
  });
  // Trending: recent share vs. baseline share.
  for (const f of fams) {
    if (f.recentOrders >= A.trendingMinOrders && f.trendRatio >= A.trendingMinRatio && f.trendRatio < 9) {
      add(f.family, 'trending_week', 0, `Share of orders up ${Math.round((f.trendRatio - 1) * 100)}% in the last ${A.trendingRecentDays} days vs. the prior ${A.trendingBaselineDays} days (${f.recentOrders} recent orders).`);
    }
    if (analysis.today.orders >= 10 && f.todayOrders >= 4 && f.sameDowShare > 0 && f.todayShare >= f.sameDowShare * 1.3) {
      add(f.family, 'trending_today', 0, `In ${pct(f.todayShare)} of today's ${analysis.today.orders} orders vs. ${pct(f.sameDowShare)} on a typical ${analysis.dowNames[new Date(analysis.today.date + 'T12:00:00').getDay()]}.`);
    }
  }
  // Popular drinks & sides
  const drinks = fams.filter((f) => f.role === 'drink').sort((a, b) => b.orders - a.orders);
  if (drinks[0]) add(drinks[0].family, 'top_drink', 1, `Most-ordered drink: in ${pct(drinks[0].share)} of orders${drinks[0].topVariation ? ` (top flavor: ${drinks[0].topVariation.name})` : ''}.`);
  const sides = fams.filter((f) => f.role === 'side').sort((a, b) => b.orders - a.orders);
  if (sides[0]) add(sides[0].family, 'top_side', 1, `Most-ordered side: in ${pct(sides[0].share)} of orders${sides[0].topVariation ? ` (top: ${sides[0].topVariation.name})` : ''}.`);

  // Perfect Pairing: drink/side with the strongest lift alongside a main.
  const famIn = new Set(fams.map((f) => f.family));
  const pairCands = analysis.pairs.filter((p) => famIn.has(p.a) && famIn.has(p.b) && p.lift >= A.pairMinLift)
    .map((p) => (p.roleA === 'main' && p.roleB !== 'main') ? { main: p.a, add: p.b, conf: p.confAB, lift: p.lift, n: p.together }
      : (p.roleB === 'main' && p.roleA !== 'main') ? { main: p.b, add: p.a, conf: p.confBA, lift: p.lift, n: p.together } : null)
    .filter(Boolean).sort((a, b) => b.lift * Math.sqrt(b.n) - a.lift * Math.sqrt(a.n));
  const usedAdd = new Set();
  for (const c of pairCands) {
    if (usedAdd.has(c.add)) continue;
    usedAdd.add(c.add);
    const mainName = (analysis.families.find((f) => f.family === c.main) || {}).name || c.main;
    add(c.add, 'perfect_pairing', 0, `Bought with ${mainName} in ${c.n} orders — ${c.lift}x more often than chance (${pct(c.conf)} of ${mainName} orders).|${c.main}`);
    if (usedAdd.size >= 3) break;
  }
  // Lunch / dinner favourites: over-index in that daypart.
  const lunch = mains.filter((f) => f.orders >= 15).sort((a, b) => b.lunchIndex - a.lunchIndex)[0];
  if (lunch && lunch.lunchIndex >= 1.1) add(lunch.family, 'lunch_special', 1, `Ordered ${Math.round((lunch.lunchIndex - 1) * 100)}% more often at lunch (11–3) than its average.`, 'lunch');
  const dinner = mains.filter((f) => f.orders >= 15 && (!lunch || f.family !== lunch.family)).sort((a, b) => b.dinnerIndex - a.dinnerIndex)[0];
  if (dinner && dinner.dinnerIndex >= 1.1) add(dinner.family, 'dinner_favorite', 1, `Ordered ${Math.round((dinner.dinnerIndex - 1) * 100)}% more often at dinner than its average.`, 'dinner');

  const ts = now();
  db.transaction(() => {
    db.prepare("DELETE FROM labels WHERE label != 'featured'").run();
    const ins = db.prepare('INSERT OR REPLACE INTO labels(target_type,target_id,label,rank,evidence,daypart,computed_at) VALUES(?,?,?,?,?,?,?)');
    for (const l of out) ins.run(l.target_type, l.target_id, l.label, l.rank, l.evidence, l.daypart, ts);
  })();
  return out;
}

function allLabels() { return db.prepare('SELECT * FROM labels ORDER BY label, rank').all(); }

module.exports = { computeLabels, allLabels, LABEL_TEXT, PRIORITY };
