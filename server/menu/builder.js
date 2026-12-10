'use strict';
// Builds the public TV payload. Contains ONLY what customers may see: no costs, sales figures or tokens.
const crypto = require('crypto');
const { db, J, getMeta } = require('../db');
const settings = require('../settings');
const config = require('../config');
const { catalogIndex, cached: analyticsCached } = require('../analytics/engine');
const { LABEL_TEXT, PRIORITY } = require('../analytics/labels');
const { comboAvailable } = require('../analytics/combos');
const i18n = require('../i18n');

const ROLE_ORDER = { main: 0, side: 1, dessert: 2, drink: 3 };

function imageUrl(imageId) {
  if (!imageId) return null;
  const r = db.prepare('SELECT id,url,local_file FROM images WHERE id=?').get(imageId);
  if (!r) return null;
  return r.local_file ? `/media/img/${encodeURIComponent(r.id)}` : r.url;
}
const uploadUrl = (f) => (f ? `/media/uploads/${encodeURIComponent(f)}` : null);
const T = (en, es) => ({ en: en || '', es: es || en || '' });

function splitBilingual(name) {
  // "Asada / Chopped Steak" -> { main: 'Asada', sub: 'Chopped Steak' }
  const [a, b] = String(name).split('/').map((s) => s.trim());
  return { main: a, sub: b || '' };
}

function buildCatalogView(S, screenSettings) {
  const idx = catalogIndex();
  const overrides = new Map(db.prepare('SELECT * FROM item_overrides').all().map((o) => [o.item_id, o]));
  const catOverrides = new Map(db.prepare('SELECT * FROM category_overrides').all().map((o) => [o.category_id, o]));
  const modLists = new Map(db.prepare('SELECT * FROM modifier_lists').all().map((m) => [m.id, m]));
  const mods = db.prepare('SELECT * FROM modifiers ORDER BY ordinal').all();
  const modsByList = new Map(); const modById = new Map();
  for (const m of mods) { modById.set(m.id, m); if (!modsByList.has(m.list_id)) modsByList.set(m.list_id, []); modsByList.get(m.list_id).push(m); }
  const hideSoldOut = (screenSettings.soldOutMode || S.display.soldOutMode) === 'hide';

  // --- effective availability (Square sold-out flags + required modifiers + owner-defined dependencies) ---
  for (const it of idx.items) {
    const ov = overrides.get(it.id) || {};
    let soldOut = Boolean(it.sold_out) || it.variations.every((v) => v.sold_out);
    for (const mli of J(it.modifier_list_info, [])) {
      const list = modLists.get(mli.id); const opts = modsByList.get(mli.id) || [];
      const required = (mli.min != null && mli.min > 0) || (list && list.selection_type === 'SINGLE' && opts.some((o) => o.on_by_default));
      if (required && opts.length && opts.every((o) => o.sold_out)) soldOut = true;
    }
    for (const mid of J(ov.depends_on_modifiers, [])) { const m = modById.get(mid); if (m && m.sold_out) soldOut = true; }
    it.effectiveSoldOut = soldOut;
    it.override = ov;
  }

  // --- family cards ---
  const cards = new Map();
  for (const [family, items] of idx.familyItems) {
    const visibleItems = items.filter((i) => !(i.override && i.override.hidden));
    if (!visibleItems.length) continue;
    const first = visibleItems[0]; const ov = first.override || {};
    const isPack = visibleItems.length > 1 || first.pack_count > 1;
    const baseName = (isPack ? visibleItems[visibleItems.length - 1].name.replace(/^\s*\d+\s*/, '') : first.name).replace(/^bottled?\s+/i, '');
    const allSoldOut = visibleItems.every((i) => i.effectiveSoldOut);
    if (allSoldOut && hideSoldOut) continue;

    const prices = [];
    if (isPack) {
      for (const it of visibleItems) {
        const v = it.variations[0]; if (!v || v.price_cents == null) continue;
        if (it.effectiveSoldOut && hideSoldOut) continue;
        prices.push({ label: T(String(it.pack_count), String(it.pack_count)), qty: it.pack_count, cents: v.price_cents, soldOut: it.effectiveSoldOut });
      }
    } else {
      const groups = new Map();
      for (const v of first.variations) {
        if (v.price_cents == null) continue;
        const so = first.effectiveSoldOut || v.sold_out;
        if (so && hideSoldOut) continue;
        if (!groups.has(v.price_cents)) groups.set(v.price_cents, []);
        groups.get(v.price_cents).push({ ...v, so });
      }
      const multi = groups.size > 1;
      for (const [cents, vs] of groups) {
        const clean = (n) => { const x = i18n.shortEn(String(n || '')).replace(new RegExp('^' + first.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*', 'i'), '').trim(); return x || n; };
        const names = vs.map((v) => clean(v.name)).filter((n) => n && (multi || !/^regular$/i.test(n)));
        prices.push({
          label: names.length && (multi || names.length === 1) ? T(names.join(' · '), vs.map((v) => i18n.es(v.name) || i18n.es(clean(v.name)) || clean(v.name)).join(' · ')) : null,
          options: !multi && names.length > 1 ? vs.map((v) => ({ ...T(clean(v.name), i18n.es(v.name) || i18n.es(clean(v.name)) || clean(v.name)), soldOut: v.so })) : null,
          cents, soldOut: vs.every((v) => v.so),
          optionSoldOut: vs.filter((v) => v.so).map((v) => v.name),
        });
      }
    }
    if (!prices.length) continue;

    // modifier "choices" (e.g. meats) shown under the item
    let choices = null;
    const mliList = J(first.modifier_list_info, []);
    for (const mli of mliList) {
      const list = modLists.get(mli.id);
      if (!list || list.selection_type !== 'SINGLE') continue;
      const opts = (modsByList.get(mli.id) || []).filter((o) => !/^no\b/i.test(o.name) && !(hideSoldOut && o.sold_out));
      if (opts.length < 2) continue;
      choices = {
        title: /meat|carne/i.test(list.name) ? T(i18n.UI.chooseMeat.en, i18n.UI.chooseMeat.es) : T(list.name, i18n.es(list.name) || list.name),
        options: opts.map((o) => { const b = splitBilingual(o.name); return { name: b.main, sub: b.sub, extraCents: o.price_cents || 0, soldOut: Boolean(o.sold_out) }; }),
      };
      break;
    }

    const imgId = ov.image_file ? null : (J(first.image_ids, [])[0] || visibleItems.map((i) => J(i.image_ids, [])[0]).find(Boolean));
    const descEn = ov.desc_en || i18n.descEn(family) || first.description || '';
    const descEs = ov.desc_es || i18n.descEs(family) || descEn;
    cards.set(family, {
      id: family, itemIds: visibleItems.map((i) => i.id), role: first.role,
      name: T(ov.name_en || baseName, ov.name_es || i18n.es(baseName) || baseName),
      desc: T(shorten(descEn), shorten(descEs)),
      image: ov.image_file ? uploadUrl(ov.image_file) : imageUrl(imgId),
      isPack, unitWord: isPack ? T(baseName.toLowerCase(), (i18n.es(baseName) || baseName).toLowerCase()) : null,
      prices, choices, soldOut: allSoldOut, featured: Boolean(ov.featured), labels: [],
      categoryId: first.category ? first.category.id : null, sort: ov.sort ?? null,
    });
  }

  // --- labels ---
  const labels = db.prepare('SELECT * FROM labels').all();
  const showLabels = screenSettings.showLabels ?? S.display.showLabels;
  for (const l of labels) {
    const card = cards.get(l.target_id);
    if (!card || card.soldOut || !showLabels) continue;
    const text = LABEL_TEXT[l.label]; if (!text) continue;
    const [, partner] = String(l.evidence || '').split('|');
    const partnerCard = partner ? cards.get(partner) : null;
    card.labels.push({
      key: l.label, text: T(text.en, text.es), priority: PRIORITY.indexOf(l.label),
      when: l.daypart ? daypartWindow(l.daypart, S.hours) : null,
      partner: partnerCard ? partnerCard.name : null,
    });
  }
  for (const card of cards.values()) {
    if (card.featured && !card.soldOut) card.labels.push({ key: 'featured', text: T(LABEL_TEXT.featured.en, LABEL_TEXT.featured.es), priority: 0 });
    card.labels.sort((a, b) => a.priority - b.priority);
  }

  // --- categories ---
  const order = (screenSettings.categoryOrder && screenSettings.categoryOrder.length ? screenSettings.categoryOrder : S.display.categoryOrder) || [];
  const hidden = new Set([...(S.display.hiddenCategoryIds || []), ...(screenSettings.hiddenCategoryIds || [])]);
  const only = screenSettings.categoryIds && screenSettings.categoryIds.length ? new Set(screenSettings.categoryIds) : null;
  const catMap = new Map();
  for (const card of cards.values()) {
    const cid = card.categoryId || 'other';
    if (!catMap.has(cid)) {
      const c = idx.cats.get(cid); const co = catOverrides.get(cid) || {};
      const nm = co.name_en || (c ? c.name : 'More');
      catMap.set(cid, { id: cid, name: T(nm, co.name_es || i18n.es(nm) || nm), ordinal: c ? c.ordinal : 9e18, cards: [], visible: co.visible !== 0, role: card.role, sort: co.sort });
    }
    catMap.get(cid).cards.push(card);
  }
  const pop = new Map(((analyticsCached() || {}).families || []).map((f) => [f.family, f.orders]));
  for (const c of catMap.values()) c.popularity = c.cards.reduce((a, card) => a + (pop.get(card.id) || 0), 0);
  let categories = [...catMap.values()].filter((c) => c.visible && !hidden.has(c.id) && (!only || only.has(c.id)));
  // sold-out items drop to the bottom so available food keeps the best spots
  categories.forEach((c) => c.cards.sort((a, b) => (a.soldOut - b.soldOut) || (a.sort ?? 999) - (b.sort ?? 999) || a.name.en.localeCompare(b.name.en)));
  for (const c of categories) c.allSoldOut = c.cards.every((x) => x.soldOut);
  categories.sort((a, b) => {
    const ia = order.indexOf(a.id); const ib = order.indexOf(b.id);
    if (a.allSoldOut !== b.allSoldOut) return a.allSoldOut ? 1 : -1;
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    // default: mains first (best sellers first), then sides, then drinks
    return (ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) || ((a.sort ?? 999) - (b.sort ?? 999)) || (b.popularity - a.popularity) || (a.ordinal - b.ordinal);
  });
  return { idx, cards, categories };
}

function shorten(s, max = 150) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max); const dot = cut.lastIndexOf('. ');
  return dot > 60 ? cut.slice(0, dot + 1) : cut.replace(/[ ,;]+\S*$/, '') + '…';
}

function daypartWindow(dp, hours) {
  if (dp === 'lunch') return { start: hours.lunchStart, end: hours.lunchEnd };
  if (dp === 'dinner') return { start: hours.dinnerStart, end: hours.dinnerEnd };
  return null;
}

function promoWhen(p) {
  return {
    startDate: p.start_date || null, endDate: p.end_date || null,
    days: J(p.days, null), start: p.start_time || null, end: p.end_time || null,
  };
}

function build(screen) {
  const S = settings.getAll();
  const ss = { ...(screen ? J(screen.settings, {}) : {}) };
  const disp = { ...S.display, ...Object.fromEntries(Object.entries(ss).filter(([, v]) => v !== null && v !== undefined && v !== '')) };
  const { idx, cards, categories } = buildCatalogView(S, ss);
  const loc = J(getMeta('location'), {}) || {};
  const B = S.branding;

  const slides = [];
  const slideTypes = ss.slideTypes || ['menu', 'favorites', 'combos', 'promo', 'jmart'];

  if (slideTypes.includes('menu')) slides.push({ type: 'menu', id: 'menu' }); // expanded into pages by the display

  if (slideTypes.includes('favorites') && disp.showFeaturedSlide) {
    const fav = [...cards.values()].filter((c) => !c.soldOut && c.image && (c.featured || c.labels.some((l) => !['perfect_pairing'].includes(l.key))))
      .sort((a, b) => favRank(a) - favRank(b)).slice(0, 4);
    if (fav.length >= 2) slides.push({ type: 'favorites', id: 'favorites', title: T(i18n.UI.favorites.en, i18n.UI.favorites.es), cardIds: fav.map((c) => c.id) });
  }

  if (slideTypes.includes('drinks') || (!ss.slideTypes && disp.showDrinksSlide !== false)) {
    const drinks = [...cards.values()].filter((c) => c.role === 'drink' && !c.soldOut)
      .sort((a, b) => (/agua/i.test(b.id) ? 1 : 0) - (/agua/i.test(a.id) ? 1 : 0) || (b.image ? 1 : 0) - (a.image ? 1 : 0)).slice(0, 4);
    if (drinks.length) slides.push({ type: 'drinks', id: 'drinks', title: T('Drinks', 'Bebidas'), cardIds: drinks.map((c) => c.id),
      headline: T('Make it a meal — add a drink!', '¡Acompáñalo con una bebida!'), sub: T('Fresh aguas frescas made in house', 'Aguas frescas hechas aquí') });
  }

  if (slideTypes.includes('combos') && disp.showCombos) {
    const combos = db.prepare("SELECT * FROM combos WHERE status='approved' ORDER BY score DESC").all()
      .filter((c) => comboAvailable(c, idx))
      .map((c) => {
        const comps = J(c.components, []);
        const price = c.approved_cents || c.suggested_cents || c.normal_cents;
        return {
          id: `combo-${c.id}`, name: T(c.name_en, c.name_es), priceCents: price, normalCents: c.normal_cents,
          saveCents: Math.max(0, c.normal_cents - price),
          images: comps.map((cp) => { const it = idx.items.find((i) => i.id === cp.item_id); const card = it ? cards.get(it.family) : null; return card ? card.image : null; }).filter(Boolean),
        };
      });
    if (combos.length) {
      for (let i = 0; i < combos.length; i += 3) slides.push({ type: 'combos', id: `combos-${i}`, title: T(i18n.UI.combos.en, i18n.UI.combos.es), combos: combos.slice(i, i + 3) });
    }
  }

  if (slideTypes.includes('promo')) {
    const screenId = screen ? screen.id : null;
    const promos = db.prepare("SELECT * FROM promotions WHERE active=1 AND kind IN ('promo','event','special') ORDER BY priority DESC, id").all()
      .filter((p) => { const ids = J(p.screen_ids, null); return !ids || !ids.length || (screenId && ids.includes(screenId)); });
    for (const p of promos) {
      const itemIds = J(p.item_ids, []);
      const linked = itemIds.map((id) => { const it = idx.items.find((i) => i.id === id); return it ? cards.get(it.family) : null; }).filter(Boolean);
      if (linked.length && linked.every((c) => c.soldOut)) continue; // don't advertise sold-out promos
      slides.push({
        type: 'promo', id: `promo-${p.id}`, kind: p.kind, title: T(p.title_en, p.title_es), body: T(p.body_en, p.body_es), priceText: p.price_text || '',
        image: p.image_file ? uploadUrl(p.image_file) : (linked[0] ? linked[0].image : null), when: promoWhen(p), priority: p.priority,
      });
    }
    for (const d of db.prepare('SELECT * FROM square_discounts WHERE show_on_display=1').all()) {
      const dd = J(d.data, {});
      const amt = dd.percentage ? `${parseFloat(dd.percentage)}% off` : dd.amount_money ? `$${(dd.amount_money.amount / 100).toFixed(2)} off` : '';
      const es = i18n.es(d.name) || (/next time you visit/i.test(d.name) ? `¡${parseFloat(dd.percentage || 0)}% de descuento en tu próxima visita!` : d.name);
      slides.push({ type: 'promo', id: `disc-${d.id}`, kind: 'discount', title: T(d.name, es), body: T('Ask at the counter', 'Pregunta en el mostrador'), priceText: '',
        image: d.image_file ? uploadUrl(d.image_file) : null,
        badge: dd.percentage ? { big: `${parseFloat(dd.percentage)}%`, small: T('OFF', 'DESCUENTO') } : dd.amount_money ? { big: `$${Math.round(dd.amount_money.amount / 100)}`, small: T('OFF', 'DESCUENTO') } : null, when: null });
    }
  }

  // featured-item promotions (kind=feature) mark cards as featured during their window
  for (const p of db.prepare("SELECT * FROM promotions WHERE active=1 AND kind='feature'").all()) {
    for (const id of J(p.item_ids, [])) {
      const it = idx.items.find((i) => i.id === id); const card = it ? cards.get(it.family) : null;
      if (card && !card.soldOut) card.labels.unshift({ key: 'featured', text: p.title_en ? T(p.title_en, p.title_es) : T(LABEL_TEXT.featured.en, LABEL_TEXT.featured.es), priority: -1, when: promoWhen(p) });
    }
  }

  if (slideTypes.includes('jmart') && disp.showJmartSlide) {
    const jm = S.jmart;
    slides.push({ type: 'jmart', id: 'jmart', title: T(jm.title_en, jm.title_es), body: T(jm.body_en, jm.body_es), image: uploadUrl(jm.imageFile), logo: jm.logoUrl || null, everyNSlides: jm.everyNSlides });
  }

  const logo = B.logoFile ? uploadUrl(B.logoFile)
    : (db.prepare("SELECT local_file,url FROM images WHERE id='location-logo'").get() || {}).local_file ? '/media/img/location-logo'
    : (loc.logo_url || '/static/img/logo-placeholder.svg');

  const payload = {
    screen: screen ? { key: screen.key, name: screen.name } : { key: 'main', name: 'Main' },
    branding: { ...B, logoUrl: logo, name: B.restaurantName || loc.name },
    display: disp, hours: S.hours, timezone: config.timezone,
    categories: categories.map((c) => ({ id: c.id, name: c.name, cardIds: c.cards.map((x) => x.id) })),
    cards: Object.fromEntries([...cards.values()].map((c) => [c.id, publicCard(c)])),
    slides, ui: i18n.UI, themes: require('../themes').payload(),
    demo: config.demoMode,
  };
  const version = crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
  return { ...payload, version, appVersion: config.appVersion, generatedAt: new Date().toISOString(), menuSyncedAt: getMeta('catalog_synced_at') };
}

// Favorites slide order: owner-featured, then proven best-sellers, then trending items.
const FAV_ORDER = ['featured', 'most_popular', 'customer_favorite', 'trending_today', 'lunch_special', 'dinner_favorite', 'trending_week', 'top_side', 'top_drink'];
function favRank(card) {
  if (card.featured) return -1;
  let best = 99;
  for (const l of card.labels) { const i = FAV_ORDER.indexOf(l.key); if (i >= 0 && i < best) best = i; }
  return best;
}

function publicCard(c) {
  const { itemIds, sort, categoryId, ...rest } = c; // eslint-disable-line no-unused-vars
  return rest;
}

module.exports = { build, buildCatalogView, shorten };
