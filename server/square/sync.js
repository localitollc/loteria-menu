'use strict';
// Square → local snapshot synchronisation. Read-only. Only objects present at SQUARE_LOCATION_ID are kept.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const sq = require('./client');
const { db, now, J, getMeta, setMeta, logSync } = require('../db');
const { classify } = require('../analytics/normalize');
const { bus } = require('../bus');

const LOC = () => config.square.locationId;

function presentAt(obj, loc) {
  if (obj.is_deleted) return false;
  if (obj.present_at_all_locations) return !(obj.absent_at_location_ids || []).includes(loc);
  return (obj.present_at_location_ids || []).includes(loc);
}
function locOverride(overrides, loc) {
  return (overrides || []).find((o) => o.location_id === loc) || {};
}

async function searchAll(body) {
  const objects = []; const related = []; let cursor; let latest = null;
  do {
    const res = await sq.post('/v2/catalog/search', { ...body, cursor, limit: 1000 });
    objects.push(...(res.objects || []));
    related.push(...(res.related_objects || []));
    latest = res.latest_time || latest;
    cursor = res.cursor;
  } while (cursor);
  return { objects, related, latest };
}

// -------- Pure transform: raw Square catalog objects → rows (also used by demo mode & tests) --------
function transformCatalog(rawObjects, loc) {
  const allObjects = [...new Map(rawObjects.map((o) => [o.id, o])).values()]; // de-duplicate
  const categories = []; const items = []; const variations = []; const modLists = []; const modifiers = []; const images = []; const discounts = [];
  const neededLists = new Set(); const neededImages = new Set(); const neededCats = new Set();

  for (const o of allObjects) {
    if (o.type !== 'ITEM' || !presentAt(o, loc)) continue;
    const d = o.item_data || {};
    if (d.is_archived) continue;
    const vars = (d.variations || []).filter((v) => presentAt(v, loc));
    if (!vars.length) continue;
    const catIds = (d.categories || []).map((c) => c.id);
    catIds.forEach((c) => neededCats.add(c));
    if (d.reporting_category) neededCats.add(d.reporting_category.id);
    (d.image_ids || []).forEach((i) => neededImages.add(i));
    const mli = (d.modifier_list_info || []).filter((m) => m.enabled !== false);
    mli.forEach((m) => neededLists.add(m.modifier_list_id));

    let allSoldOut = true;
    vars.forEach((v, idx) => {
      const vd = v.item_variation_data || {};
      const ov = locOverride(vd.location_overrides, loc);
      const price = (ov.price_money && ov.price_money.amount != null) ? ov.price_money.amount : (vd.price_money ? vd.price_money.amount : null);
      const soldOut = ov.sold_out === true;
      if (!soldOut) allSoldOut = false;
      (vd.image_ids || []).forEach((i) => neededImages.add(i));
      variations.push({
        id: v.id, item_id: o.id, name: vd.name || '', price_cents: price, ordinal: vd.ordinal ?? idx,
        sold_out: soldOut ? 1 : 0, track_inventory: ov.track_inventory ? 1 : 0,
        data: JSON.stringify({ pricing_type: vd.pricing_type, image_ids: vd.image_ids || [], sku: vd.sku || null }),
      });
    });
    const fam = classify(d.name, '', null);
    items.push({
      id: o.id, location_id: loc, name: d.name, description: d.description_plaintext || d.description || '',
      category_ids: JSON.stringify(catIds), primary_category_id: (d.reporting_category && d.reporting_category.id) || null,
      family: fam.family, pack_count: fam.pack, image_ids: JSON.stringify(d.image_ids || []),
      modifier_list_info: JSON.stringify(mli.map((m) => ({ id: m.modifier_list_id, min: m.min_selected_modifiers, max: m.max_selected_modifiers }))),
      is_archived: 0, sold_out: allSoldOut ? 1 : 0, square_version: o.version || null,
      data: JSON.stringify({ product_type: d.product_type, label_color: d.label_color || null }),
    });
  }

  for (const o of allObjects) {
    if (o.type === 'CATEGORY' && !o.is_deleted) {
      const cd = o.category_data || {};
      // keep categories used by Lotería items (category objects are usually present at all locations)
      if (!neededCats.has(o.id)) continue;
      categories.push({
        id: o.id, location_id: loc, name: cd.name, ordinal: (cd.parent_category && cd.parent_category.ordinal) || 0,
        category_type: cd.category_type || 'REGULAR_CATEGORY', parent_id: (cd.parent_category && cd.parent_category.id) || null,
        data: JSON.stringify({ is_top_level: cd.is_top_level }),
      });
    } else if (o.type === 'MODIFIER_LIST' && neededLists.has(o.id) && !o.is_deleted) {
      const md = o.modifier_list_data || {};
      modLists.push({ id: o.id, name: md.name, selection_type: md.selection_type, data: JSON.stringify({ internal_name: md.internal_name }) });
      (md.modifiers || []).forEach((m, idx) => {
        if (m.is_deleted || !presentAt(m, loc)) return;
        const mdd = m.modifier_data || {};
        const ov = locOverride(mdd.location_overrides, loc);
        const price = (ov.price_money && ov.price_money.amount != null) ? ov.price_money.amount : (mdd.price_money ? mdd.price_money.amount : 0);
        modifiers.push({ id: m.id, list_id: o.id, name: mdd.name, price_cents: price || 0, ordinal: mdd.ordinal ?? idx, sold_out: ov.sold_out ? 1 : 0, on_by_default: mdd.on_by_default ? 1 : 0 });
      });
    } else if (o.type === 'IMAGE' && neededImages.has(o.id)) {
      images.push({ id: o.id, url: (o.image_data || {}).url });
    } else if (o.type === 'DISCOUNT' && presentAt(o, loc)) {
      discounts.push({ id: o.id, name: (o.discount_data || {}).name, kind: (o.discount_data || {}).discount_type, data: JSON.stringify(o.discount_data || {}) });
    }
  }
  return { categories, items, variations, modLists, modifiers, images, discounts };
}

function saveCatalog(rows) {
  const tx = db.transaction(() => {
    const ts = now();
    db.prepare('DELETE FROM variations').run();
    db.prepare('DELETE FROM modifiers').run();
    db.prepare('DELETE FROM modifier_lists').run();
    db.prepare('DELETE FROM items').run();
    db.prepare('DELETE FROM categories').run();
    const ic = db.prepare('INSERT INTO categories(id,location_id,name,ordinal,category_type,parent_id,data,synced_at) VALUES(@id,@location_id,@name,@ordinal,@category_type,@parent_id,@data,@ts)');
    rows.categories.forEach((r) => ic.run({ ...r, ts }));
    const ii = db.prepare(`INSERT INTO items(id,location_id,name,description,category_ids,primary_category_id,family,pack_count,image_ids,modifier_list_info,is_archived,sold_out,data,square_version,synced_at)
      VALUES(@id,@location_id,@name,@description,@category_ids,@primary_category_id,@family,@pack_count,@image_ids,@modifier_list_info,@is_archived,@sold_out,@data,@square_version,@ts)`);
    rows.items.forEach((r) => ii.run({ ...r, ts }));
    const iv = db.prepare('INSERT INTO variations(id,item_id,name,price_cents,ordinal,sold_out,track_inventory,data) VALUES(@id,@item_id,@name,@price_cents,@ordinal,@sold_out,@track_inventory,@data)');
    rows.variations.forEach((r) => iv.run(r));
    const iml = db.prepare('INSERT INTO modifier_lists(id,name,selection_type,data) VALUES(@id,@name,@selection_type,@data)');
    rows.modLists.forEach((r) => iml.run(r));
    const im = db.prepare('INSERT INTO modifiers(id,list_id,name,price_cents,ordinal,sold_out,on_by_default) VALUES(@id,@list_id,@name,@price_cents,@ordinal,@sold_out,@on_by_default)');
    rows.modifiers.forEach((r) => im.run(r));
    const img = db.prepare("INSERT INTO images(id,url,source) VALUES(@id,@url,'square') ON CONFLICT(id) DO UPDATE SET url=excluded.url");
    rows.images.forEach((r) => img.run(r));
    const disc = db.prepare('INSERT INTO square_discounts(id,name,kind,data) VALUES(@id,@name,@kind,@data) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,data=excluded.data');
    rows.discounts.forEach((r) => disc.run(r));
  });
  tx();
}

// Download Square images once so the TV keeps showing photos while offline.
async function cacheImages() {
  const dir = path.join(config.dataDir, 'images');
  const rows = db.prepare('SELECT id,url,local_file FROM images WHERE url IS NOT NULL').all();
  let fetched = 0;
  for (const r of rows) {
    if (r.local_file && fs.existsSync(path.join(dir, r.local_file))) continue;
    try {
      const res = await fetch(r.url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const type = res.headers.get('content-type') || '';
      const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : type.includes('gif') ? 'gif' : 'jpg';
      const file = `${r.id}.${ext}`;
      fs.writeFileSync(path.join(dir, file), Buffer.from(await res.arrayBuffer()));
      db.prepare('UPDATE images SET local_file=?, fetched_at=? WHERE id=?').run(file, now(), r.id);
      fetched++;
    } catch { /* offline: the display falls back to the remote URL / placeholder */ }
  }
  return fetched;
}

async function syncLocationInfo() {
  const res = await sq.get(`/v2/locations/${LOC()}`);
  const l = res.location || {};
  setMeta('location', JSON.stringify({
    id: l.id, name: l.business_name || l.name, timezone: l.timezone, phone: l.phone_number,
    address: l.address, business_hours: l.business_hours, logo_url: l.logo_url, instagram: l.instagram_username,
  }));
  if (l.logo_url) db.prepare("INSERT INTO images(id,url,source) VALUES('location-logo',?,'square') ON CONFLICT(id) DO UPDATE SET url=excluded.url").run(l.logo_url);
}

let catalogRunning = null;
async function syncCatalog(reason = 'manual') {
  if (catalogRunning) return catalogRunning;
  catalogRunning = (async () => {
    const t0 = Date.now();
    try {
      if (!getMeta('location')) await syncLocationInfo().catch(() => {});
      const { objects, related, latest } = await searchAll({
        object_types: ['ITEM', 'CATEGORY', 'MODIFIER_LIST', 'IMAGE', 'DISCOUNT'],
        include_related_objects: true, include_deleted_objects: false,
      });
      const all = [...objects, ...related];
      const uniq = [...new Map(all.map((o) => [o.id, o])).values()];
      const rows = transformCatalog(uniq, LOC());
      if (!rows.items.length) throw new Error('No items found for location ' + LOC() + ' — refusing to overwrite the cached menu');
      saveCatalog(rows);
      setMeta('catalog_synced_at', now());
      if (latest) setMeta('catalog_latest_time', latest);
      setMeta('catalog_last_error', '');
      logSync('catalog', 'ok', `${rows.items.length} items, ${rows.variations.length} variations (${reason})`, Date.now() - t0);
      bus.emit('catalog-updated');
      cacheImages().then((n) => { if (n) bus.emit('catalog-updated'); }).catch(() => {});
      return rows.items.length;
    } catch (e) {
      setMeta('catalog_last_error', e.message);
      logSync('catalog', 'error', e.message, Date.now() - t0);
      throw e;
    } finally { catalogRunning = null; }
  })();
  return catalogRunning;
}

// Cheap poll: asks Square only for objects changed since the last sync.
async function catalogChangedSinceLastSync() {
  const since = getMeta('catalog_latest_time');
  if (!since) return true;
  const res = await sq.post('/v2/catalog/search', { begin_time: since, include_deleted_objects: true, limit: 1 });
  return (res.objects || []).length > 0;
}

// -------- Orders --------
function localParts(iso, tz) {
  const d = new Date(iso);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: parseInt(parts.hour, 10) % 24, dow: dowMap[parts.weekday] };
}

function loadAliases() {
  return new Map(db.prepare('SELECT pattern,family,pack_count FROM family_aliases').all().map((a) => [a.pattern, a]));
}

// Only aggregate-safe fields are kept: no customer names, phone numbers, emails or notes.
function saveOrders(orders) {
  const aliases = loadAliases();
  const io = db.prepare(`INSERT INTO orders(id,location_id,closed_at,local_date,dow,hour,source,total_cents,tax_cents,tip_cents,discount_cents,line_count)
    VALUES(@id,@location_id,@closed_at,@local_date,@dow,@hour,@source,@total_cents,@tax_cents,@tip_cents,@discount_cents,@line_count)
    ON CONFLICT(id) DO UPDATE SET closed_at=excluded.closed_at,total_cents=excluded.total_cents,tax_cents=excluded.tax_cents,tip_cents=excluded.tip_cents,discount_cents=excluded.discount_cents,line_count=excluded.line_count`);
  const dl = db.prepare('DELETE FROM order_lines WHERE order_id=?');
  const il = db.prepare(`INSERT INTO order_lines(order_id,idx,variation_id,item_name,variation_name,qty,gross_cents,base_price_cents,family,pack_count,units,modifiers)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  const tx = db.transaction((list) => {
    for (const o of list) {
      if (!o.closed_at || o.location_id !== LOC()) continue;
      const lp = localParts(o.closed_at, config.timezone);
      const lines = o.line_items || [];
      io.run({
        id: o.id, location_id: o.location_id, closed_at: o.closed_at, local_date: lp.date, dow: lp.dow, hour: lp.hour,
        source: (o.source && o.source.name) || null,
        total_cents: (o.total_money || {}).amount || 0, tax_cents: (o.total_tax_money || {}).amount || 0,
        tip_cents: (o.total_tip_money || {}).amount || 0, discount_cents: (o.total_discount_money || {}).amount || 0,
        line_count: lines.length,
      });
      dl.run(o.id);
      lines.forEach((li, idx) => {
        const qty = parseFloat(li.quantity || '1') || 1;
        const c = classify(li.name, li.variation_name, aliases);
        const mods = (li.modifiers || []).map((m) => [m.catalog_object_id || null, m.name, parseFloat(m.quantity || '1') || 1]);
        il.run(o.id, idx, li.catalog_object_id || null, li.name || null, li.variation_name || null, qty,
          (li.gross_sales_money || {}).amount || 0, (li.base_price_money || {}).amount || 0,
          c.family, c.pack, qty * c.pack, JSON.stringify(mods));
      });
    }
  });
  tx(orders);
}

let ordersRunning = null;
async function syncOrders(reason = 'manual', { fullHistory = false } = {}) {
  if (ordersRunning) return ordersRunning;
  ordersRunning = (async () => {
    const t0 = Date.now();
    try {
      const last = getMeta('orders_max_closed_at');
      const start = (!last || fullHistory)
        ? new Date(Date.now() - config.sync.historyDays * 86400000).toISOString()
        : new Date(new Date(last).getTime() - 2 * 3600000).toISOString(); // 2h overlap for late updates
      let cursor; let count = 0; let maxClosed = last;
      do {
        const res = await sq.post('/v2/orders/search', {
          location_ids: [LOC()], limit: 500, cursor, return_entries: false,
          query: {
            filter: { state_filter: { states: ['COMPLETED'] }, date_time_filter: { closed_at: { start_at: start, end_at: new Date().toISOString() } } },
            sort: { sort_field: 'CLOSED_AT', sort_order: 'ASC' },
          },
        });
        const orders = res.orders || [];
        saveOrders(orders);
        for (const o of orders) if (!maxClosed || o.closed_at > maxClosed) maxClosed = o.closed_at;
        count += orders.length;
        cursor = res.cursor;
      } while (cursor);
      if (maxClosed) setMeta('orders_max_closed_at', maxClosed);
      setMeta('orders_synced_at', now());
      setMeta('orders_last_error', '');
      logSync('orders', 'ok', `${count} orders since ${start.slice(0, 10)} (${reason})`, Date.now() - t0);
      if (count) bus.emit('orders-updated');
      return count;
    } catch (e) {
      setMeta('orders_last_error', e.message);
      logSync('orders', 'error', e.message, Date.now() - t0);
      throw e;
    } finally { ordersRunning = null; }
  })();
  return ordersRunning;
}

// Re-classify stored history (after editing aliases).
function reclassifyHistory() {
  const aliases = loadAliases();
  const rows = db.prepare('SELECT order_id,idx,item_name,variation_name,qty FROM order_lines').all();
  const up = db.prepare('UPDATE order_lines SET family=?, pack_count=?, units=? WHERE order_id=? AND idx=?');
  db.transaction(() => {
    for (const r of rows) {
      const c = classify(r.item_name, r.variation_name, aliases);
      up.run(c.family, c.pack, r.qty * c.pack, r.order_id, r.idx);
    }
  })();
  return rows.length;
}

module.exports = {
  syncCatalog, syncOrders, syncLocationInfo, catalogChangedSinceLastSync, cacheImages,
  transformCatalog, saveCatalog, saveOrders, reclassifyHistory, localParts, presentAt,
};
