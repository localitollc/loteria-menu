'use strict';
// Admin API (password protected). Used by /admin from a phone or computer.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { db, J, now, getMeta, audit } = require('../db');
const settings = require('../settings');
const auth = require('../auth');
const sync = require('../square/sync');
const writes = require('../square/writes');
const sqClient = require('../square/client');
const analytics = require('../analytics');
const { bus } = require('../bus');
const builder = require('../menu/builder');

const router = express.Router();
const json = express.json({ limit: '200kb' });
const ah = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(e.status || 400).json({ error: e.message }));
const changed = () => bus.emit('menu-changed');

// ---------- session ----------
router.post('/login', json, ah(async (req, res) => {
  if (auth.rateLimited(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!auth.ensurePassword()) return res.status(503).json({ error: 'No admin password configured. Set ADMIN_PASSWORD in .env and restart.' });
  if (!auth.verifyPassword(String((req.body || {}).password || ''), auth.getHash())) { auth.recordFailure(req.ip); return res.status(401).json({ error: 'Wrong password' }); }
  auth.issueSession(res); audit('login', { ip: req.ip });
  res.json({ ok: true });
}));
router.post('/logout', (req, res) => { auth.clearSession(res); res.json({ ok: true }); });

router.use(auth.requireAdmin);
router.use(require('../music').adminRouter);
router.use(require('../themes').router);
router.get('/session', (req, res) => res.json({ ok: true }));
router.put('/password', json, ah(async (req, res) => {
  const { current, next } = req.body || {};
  if (!auth.verifyPassword(String(current || ''), auth.getHash())) return res.status(401).json({ error: 'Current password is wrong' });
  auth.setPassword(String(next || '')); auth.issueSession(res); res.json({ ok: true });
}));

// ---------- status ----------
function minutesSince(iso) { return iso ? Math.round((Date.now() - new Date(iso).getTime()) / 60000) : null; }
router.get('/status', (req, res) => {
  const catAt = getMeta('catalog_synced_at'); const ordAt = getMeta('orders_synced_at');
  const stale = config.squareConfigured && (minutesSince(catAt) == null || minutesSince(catAt) > config.sync.staleAfterMinutes + config.sync.catalogPollMinutes)
    && (minutesSince(getMeta('catalog_checked_at')) == null || minutesSince(getMeta('catalog_checked_at')) > config.sync.staleAfterMinutes);
  res.json({
    demoMode: config.demoMode, squareConfigured: config.squareConfigured, locationId: config.square.locationId,
    location: J(getMeta('location'), null),
    catalog: { syncedAt: catAt, checkedAt: getMeta('catalog_checked_at'), minutesAgo: minutesSince(catAt), error: getMeta('catalog_last_error') || null,
      items: db.prepare('SELECT COUNT(*) n FROM items').get().n, soldOut: db.prepare('SELECT COUNT(*) n FROM items WHERE sold_out=1').get().n },
    orders: { syncedAt: ordAt, minutesAgo: minutesSince(ordAt), error: getMeta('orders_last_error') || null,
      count: db.prepare('SELECT COUNT(*) n FROM orders').get().n, newest: getMeta('orders_max_closed_at') },
    analytics: { computedAt: getMeta('analytics_computed_at') },
    stale, staleAfterMinutes: config.sync.staleAfterMinutes,
    writes: { envAllowed: config.square.allowWrites, dashboardEnabled: settings.get('square').writesEnabled !== false, effective: config.squareConfigured && sqClient.writesAllowed(), combosToSquare: settings.get('combos').autoCreateInSquare !== false },
    webhooks: { configured: Boolean(config.square.webhookSignatureKey), lastEvent: (db.prepare("SELECT ts FROM sync_log WHERE kind='webhook' AND status='ok' ORDER BY id DESC LIMIT 1").get() || {}).ts || null },
    apiCalls: sqClient.stats().callCount,
    screens: db.prepare('SELECT id,key,name,last_seen_at,client_info FROM screens ORDER BY id').all().map((s) => ({ ...s, client_info: J(s.client_info, {}), minutesAgo: minutesSince(s.last_seen_at) })),
    log: db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 40').all(),
  });
});

router.post('/sync/:what', ah(async (req, res) => {
  if (!config.squareConfigured) return res.status(400).json({ error: config.demoMode ? 'Demo mode uses sample data — no Square sync.' : 'Square access token not configured.' });
  const w = req.params.what; let out = {};
  if (w === 'catalog' || w === 'all') out.catalog = await sync.syncCatalog('manual');
  if (w === 'orders' || w === 'all') out.orders = await sync.syncOrders('manual');
  if (w === 'history') out.orders = await sync.syncOrders('manual full history', { fullHistory: true });
  analytics.recompute('manual sync');
  res.json({ ok: true, ...out });
}));
router.post('/analytics/recompute', ah(async (req, res) => { const r = analytics.recompute('manual'); res.json({ ok: true, orders: r.analysis.orders }); }));

// ---------- settings ----------
router.get('/settings', (req, res) => res.json(settings.getAll()));
router.put('/settings/:section', json, ah(async (req, res) => {
  const sec = req.params.section;
  if (sec === 'square' && req.body && req.body.writesEnabled === true && !config.square.allowWrites) {
    return res.status(400).json({ error: 'Add SQUARE_ALLOW_WRITES=true in Railway → Variables first.' });
  }
  const out = settings.update(sec, req.body || {});
  audit('settings_updated', { section: sec });
  if (['analytics', 'combos', 'pricing', 'hours'].includes(sec)) analytics.recompute('settings change');
  else if (sec === 'music') bus.emit('music-settings');
  else changed();
  res.json(out);
}));

// ---------- menu / catalog ----------
router.get('/menu', (req, res) => {
  const idx = analytics.catalogIndex();
  const overrides = new Map(db.prepare('SELECT * FROM item_overrides').all().map((o) => [o.item_id, o]));
  const catOv = new Map(db.prepare('SELECT * FROM category_overrides').all().map((o) => [o.category_id, o]));
  const costs = new Map(db.prepare('SELECT * FROM costs').all().map((c) => [`${c.target_type}:${c.target_id}`, c.cost_cents]));
  const { costOf } = require('../analytics/costs');
  res.json({
    categories: [...idx.cats.values()].filter((c) => c.category_type !== 'MENU_CATEGORY').map((c) => ({ ...c, override: catOv.get(c.id) || null })),
    items: idx.items.map((it) => ({
      id: it.id, name: it.name, description: it.description, family: it.family, pack_count: it.pack_count, role: it.role,
      category: it.category ? { id: it.category.id, name: it.category.name } : null, sold_out: Boolean(it.sold_out),
      images: J(it.image_ids, []).map((id) => `/media/img/${id}`), override: overrides.get(it.id) || null,
      itemCost: costs.get(`item:${it.id}`) ?? null,
      variations: it.variations.map((v) => ({ id: v.id, name: v.name, price_cents: v.price_cents, sold_out: Boolean(v.sold_out), cost: costOf(v.id) })),
      modifierLists: J(it.modifier_list_info, []).map((m) => m.id),
    })),
    modifierLists: db.prepare('SELECT * FROM modifier_lists').all().map((l) => ({ ...l, modifiers: db.prepare('SELECT * FROM modifiers WHERE list_id=? ORDER BY ordinal').all(l.id) })),
  });
});

const OV_FIELDS = ['name_en', 'name_es', 'desc_en', 'desc_es', 'image_file', 'hidden', 'featured', 'sort', 'depends_on_modifiers'];
router.put('/items/:id/override', json, ah(async (req, res) => {
  const id = req.params.id;
  if (!db.prepare('SELECT 1 FROM items WHERE id=?').get(id)) return res.status(404).json({ error: 'Unknown item' });
  const cur = db.prepare('SELECT * FROM item_overrides WHERE item_id=?').get(id) || { item_id: id };
  const b = req.body || {};
  for (const f of OV_FIELDS) if (f in b) cur[f] = f === 'depends_on_modifiers' ? JSON.stringify(b[f] || []) : (['hidden', 'featured'].includes(f) ? (b[f] ? 1 : 0) : (b[f] === '' ? null : b[f]));
  db.prepare(`INSERT INTO item_overrides(item_id,${OV_FIELDS.join(',')}) VALUES(@item_id,${OV_FIELDS.map((f) => '@' + f).join(',')})
    ON CONFLICT(item_id) DO UPDATE SET ${OV_FIELDS.map((f) => `${f}=excluded.${f}`).join(',')}`).run(Object.fromEntries([['item_id', id], ...OV_FIELDS.map((f) => [f, cur[f] ?? null])]));
  audit('item_override', { id, fields: Object.keys(b) });
  if ('featured' in b) analytics.recompute('featured change'); else changed();
  res.json({ ok: true });
}));
router.put('/categories/:id/override', json, ah(async (req, res) => {
  const b = req.body || {}; const id = req.params.id;
  const cur = db.prepare('SELECT * FROM category_overrides WHERE category_id=?').get(id) || {};
  const row = { category_id: id, visible: 'visible' in b ? (b.visible ? 1 : 0) : (cur.visible ?? 1), name_es: b.name_es ?? cur.name_es ?? null, name_en: b.name_en ?? cur.name_en ?? null, sort: b.sort ?? cur.sort ?? null };
  db.prepare(`INSERT INTO category_overrides(category_id,visible,name_es,name_en,sort) VALUES(@category_id,@visible,@name_es,@name_en,@sort)
    ON CONFLICT(category_id) DO UPDATE SET visible=excluded.visible,name_es=excluded.name_es,name_en=excluded.name_en,sort=excluded.sort`).run(row);
  changed(); res.json({ ok: true });
}));

// ---------- uploads (photos, logo, promo art) ----------
const MAGIC = [{ ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff }, { ext: 'png', test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'webp', test: (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' }, { ext: 'gif', test: (b) => b.slice(0, 4).toString() === 'GIF8' }];
router.post('/upload', express.json({ limit: '12mb' }), ah(async (req, res) => {
  const data = String((req.body || {}).dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(data, 'base64');
  if (!buf.length || buf.length > 8 * 1024 * 1024) return res.status(400).json({ error: 'Image must be under 8 MB' });
  const kind = MAGIC.find((m) => m.test(buf));
  if (!kind) return res.status(400).json({ error: 'Only JPG, PNG, WEBP or GIF images are accepted' });
  const file = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${kind.ext}`;
  fs.writeFileSync(path.join(config.dataDir, 'uploads', file), buf);
  audit('upload', { file, bytes: buf.length });
  res.json({ file, url: `/media/uploads/${file}` });
}));

// ---------- costs & ingredients ----------
router.put('/costs', json, ah(async (req, res) => {
  const { target_type, target_id, cost_cents } = req.body || {};
  if (!['variation', 'item', 'modifier'].includes(target_type) || !target_id) return res.status(400).json({ error: 'Bad target' });
  if (cost_cents === null || cost_cents === '' || cost_cents === undefined) db.prepare('DELETE FROM costs WHERE target_type=? AND target_id=?').run(target_type, target_id);
  else db.prepare(`INSERT INTO costs(target_type,target_id,cost_cents,updated_at) VALUES(?,?,?,?) ON CONFLICT(target_type,target_id) DO UPDATE SET cost_cents=excluded.cost_cents, updated_at=excluded.updated_at`)
    .run(target_type, target_id, Math.max(0, Math.round(Number(cost_cents))), now());
  analytics.recompute('cost change'); res.json({ ok: true });
}));
router.get('/ingredients', (req, res) => res.json({
  ingredients: db.prepare('SELECT * FROM ingredients ORDER BY name').all(),
  recipes: db.prepare('SELECT * FROM recipe_lines').all(),
}));
router.post('/ingredients', json, ah(async (req, res) => {
  const { id, name, unit, unit_cost_cents } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Name required' });
  if (id) db.prepare('UPDATE ingredients SET name=?,unit=?,unit_cost_cents=?,updated_at=? WHERE id=?').run(name, unit || '', Number(unit_cost_cents) || 0, now(), id);
  else db.prepare('INSERT INTO ingredients(name,unit,unit_cost_cents,updated_at) VALUES(?,?,?,?)').run(name, unit || '', Number(unit_cost_cents) || 0, now());
  analytics.recompute('ingredient change'); res.json({ ok: true });
}));
router.delete('/ingredients/:id', ah(async (req, res) => { db.prepare('DELETE FROM ingredients WHERE id=?').run(req.params.id); analytics.recompute('ingredient change'); res.json({ ok: true }); }));
router.put('/recipes/:variationId', json, ah(async (req, res) => {
  const lines = Array.isArray(req.body) ? req.body : [];
  db.transaction(() => {
    db.prepare('DELETE FROM recipe_lines WHERE variation_id=?').run(req.params.variationId);
    const ins = db.prepare('INSERT INTO recipe_lines(variation_id,ingredient_id,qty) VALUES(?,?,?)');
    for (const l of lines) if (l.ingredient_id && Number(l.qty) > 0) ins.run(req.params.variationId, l.ingredient_id, Number(l.qty));
  })();
  analytics.recompute('recipe change'); res.json({ ok: true });
}));

// ---------- analytics ----------
router.get('/analytics', (req, res) => res.json({ analysis: analytics.cached(), labels: analytics.allLabels() }));

// ---------- combos ----------
router.get('/combos', (req, res) => res.json(analytics.listCombos()));
router.post('/combos/:id/:action', json, ah(async (req, res) => {
  const c = db.prepare('SELECT * FROM combos WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Unknown combo' });
  const a = req.params.action; const b = req.body || {};
  const squareOn = config.squareConfigured && sqClient.writesAllowed() && settings.get('combos').autoCreateInSquare !== false;
  let square = null; // what happened in Square, reported back to the dashboard
  if (a === 'approve') {
    const price = b.price_cents != null ? Math.round(Number(b.price_cents)) : c.suggested_cents;
    if (!(price > 0) || price > c.normal_cents * 1.5) return res.status(400).json({ error: 'Invalid price' });
    db.prepare("UPDATE combos SET status='approved', approved_cents=?, name_en=COALESCE(?,name_en), name_es=COALESCE(?,name_es), decided_at=? WHERE id=?").run(price, b.name_en || null, b.name_es || null, now(), c.id);
    if (squareOn) {
      const fresh = db.prepare('SELECT * FROM combos WHERE id=?').get(c.id);
      try {
        if (fresh.square_item_id) {
          try { await writes.updateComboItem(fresh.square_item_id, { priceCents: price, archived: false }); square = { ok: true, action: 'updated' }; }
          catch (e) { if (!/no longer exists/.test(e.message)) throw e; db.prepare('UPDATE combos SET square_item_id=NULL WHERE id=?').run(c.id); fresh.square_item_id = null; }
        }
        if (!fresh.square_item_id) {
          const id = await writes.createComboItem(fresh, price);
          db.prepare('UPDATE combos SET square_item_id=? WHERE id=?').run(id, c.id);
          square = { ok: true, action: 'created' };
        }
        sync.syncCatalog('combo saved in Square').catch(() => {});
      } catch (e) { square = { ok: false, error: e.message }; }
    }
  } else if (a === 'reject') {
    db.prepare("UPDATE combos SET status='rejected', decided_at=? WHERE id=?").run(now(), c.id);
    if (squareOn && c.square_item_id) {
      try { await writes.updateComboItem(c.square_item_id, { archived: true }); square = { ok: true, action: 'archived' }; sync.syncCatalog('combo archived').catch(() => {}); }
      catch (e) { square = { ok: false, error: e.message }; }
    }
  } else if (a === 'reset') db.prepare("UPDATE combos SET status='suggested', approved_cents=NULL, decided_at=NULL WHERE id=?").run(c.id);
  else if (a === 'preview') {
    return res.json({ squareOn, object: writes.buildComboObject(c, b.price_cents ? Math.round(Number(b.price_cents)) : (c.approved_cents || c.suggested_cents)) });
  } else return res.status(400).json({ error: 'Unknown action' });
  audit(`combo_${a}`, { id: c.id, name: c.name_en, square });
  changed(); res.json({ ok: true, square });
}));
router.post('/combos', json, ah(async (req, res) => {
  // manual combo: [{item_id, variation_ids, qty}]
  const b = req.body || {};
  const comps = (b.components || []).filter((x) => x.item_id && x.variation_ids && x.variation_ids.length);
  if (comps.length < 2) return res.status(400).json({ error: 'Pick at least two items' });
  let normal = 0;
  for (const cp of comps) { const v = db.prepare('SELECT price_cents FROM variations WHERE id=?').get(cp.variation_ids[0]); if (!v) return res.status(400).json({ error: 'Unknown variation' }); cp.unit_cents = v.price_cents; normal += v.price_cents * (cp.qty || 1); }
  const sig = 'manual:' + comps.map((x) => `${x.item_id}x${x.qty || 1}`).join('+');
  db.prepare(`INSERT INTO combos(signature,name_en,name_es,components,normal_cents,suggested_cents,approved_cents,status,source,evidence,created_at,updated_at,decided_at)
    VALUES(?,?,?,?,?,?,?,'approved','manual',?,?,?,?) ON CONFLICT(signature) DO UPDATE SET approved_cents=excluded.approved_cents,status='approved'`)
    .run(sig, b.name_en, b.name_es || b.name_en, JSON.stringify(comps), normal, b.price_cents || normal, b.price_cents || normal, JSON.stringify({ why: 'Created manually' }), now(), now(), now());
  changed(); res.json({ ok: true });
}));

// ---------- pricing ----------
router.get('/pricing', (req, res) => res.json(analytics.listPricing()));
router.post('/pricing/:id/:action', json, ah(async (req, res) => {
  const r = db.prepare('SELECT * FROM price_recommendations WHERE id=?').get(req.params.id);
  if (!r) return res.status(404).json({ error: 'Unknown recommendation' });
  const a = req.params.action;
  if (a === 'reject') db.prepare("UPDATE price_recommendations SET status='rejected', decided_at=? WHERE id=?").run(now(), r.id);
  else if (a === 'approve') db.prepare("UPDATE price_recommendations SET status='approved', decided_at=? WHERE id=?").run(now(), r.id);
  else if (a === 'preview-apply') {
    if (!r.variation_id || !r.suggested_cents) return res.status(400).json({ error: 'Nothing to apply' });
    if (!config.squareConfigured) return res.status(400).json({ error: 'Square not connected' });
    const p = await writes.previewPriceChange(r.variation_id, req.body.price_cents || r.suggested_cents);
    return res.json({ preview: { variation_id: r.variation_id, from: p.current, to: p.newCents, mode: p.mode }, writesAllowed: sqClient.writesAllowed() });
  } else if (a === 'apply') {
    if (r.status !== 'approved') return res.status(400).json({ error: 'Approve the recommendation first' });
    if (!(req.body || {}).confirm) return res.status(400).json({ error: 'Explicit confirmation required' });
    const out = await writes.applyPriceChange(r.variation_id, Math.round(req.body.price_cents || r.suggested_cents));
    db.prepare("UPDATE price_recommendations SET status='applied', applied_at=? WHERE id=?").run(now(), r.id);
    sync.syncCatalog('price change applied').catch(() => {});
    return res.json({ ok: true, ...out });
  } else return res.status(400).json({ error: 'Unknown action' });
  audit(`pricing_${a}`, { id: r.id }); res.json({ ok: true });
}));

// ---------- promotions ----------
const PROMO_FIELDS = ['kind', 'title_en', 'title_es', 'body_en', 'body_es', 'image_file', 'item_ids', 'price_text', 'start_date', 'end_date', 'days', 'start_time', 'end_time', 'priority', 'active', 'screen_ids'];
router.get('/promotions', (req, res) => res.json(db.prepare('SELECT * FROM promotions ORDER BY active DESC, priority DESC, id DESC').all().map((p) => ({ ...p, item_ids: J(p.item_ids, []), days: J(p.days, null), screen_ids: J(p.screen_ids, []) }))));
router.post('/promotions', json, ah(async (req, res) => {
  const b = req.body || {}; const row = {};
  for (const f of PROMO_FIELDS) row[f] = ['item_ids', 'days', 'screen_ids'].includes(f) ? JSON.stringify(b[f] || null) : (b[f] === '' ? null : b[f] ?? null);
  row.kind = ['promo', 'event', 'special', 'feature'].includes(row.kind) ? row.kind : 'promo';
  row.active = b.active === false ? 0 : 1; row.priority = parseInt(b.priority, 10) || 0;
  if (b.id) db.prepare(`UPDATE promotions SET ${PROMO_FIELDS.map((f) => `${f}=@${f}`).join(',')} WHERE id=@id`).run({ ...row, id: b.id });
  else db.prepare(`INSERT INTO promotions(${PROMO_FIELDS.join(',')},created_at) VALUES(${PROMO_FIELDS.map((f) => '@' + f).join(',')},@created_at)`).run({ ...row, created_at: now() });
  audit('promotion_saved', { title: b.title_en }); changed(); res.json({ ok: true });
}));
router.delete('/promotions/:id', (req, res) => { db.prepare('DELETE FROM promotions WHERE id=?').run(req.params.id); changed(); res.json({ ok: true }); });

// ---------- screens ----------
router.get('/screens', (req, res) => res.json(db.prepare('SELECT * FROM screens ORDER BY id').all().map((s) => ({ ...s, settings: J(s.settings, {}), client_info: J(s.client_info, {}) }))));
router.post('/screens', json, ah(async (req, res) => {
  const b = req.body || {};
  const key = String(b.key || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30);
  if (!key || !b.name) return res.status(400).json({ error: 'Name and key required (letters, numbers, dashes)' });
  if (b.id) db.prepare('UPDATE screens SET key=?, name=?, settings=? WHERE id=?').run(key, b.name, JSON.stringify(b.settings || {}), b.id);
  else db.prepare('INSERT INTO screens(key,name,location_id,settings,created_at) VALUES(?,?,?,?,?)').run(key, b.name, config.square.locationId, JSON.stringify(b.settings || {}), now());
  changed(); res.json({ ok: true });
}));
router.delete('/screens/:id', (req, res) => {
  const s = db.prepare('SELECT key FROM screens WHERE id=?').get(req.params.id);
  if (s && s.key === 'main') return res.status(400).json({ error: 'The main screen cannot be deleted' });
  db.prepare('DELETE FROM screens WHERE id=?').run(req.params.id); res.json({ ok: true });
});
router.post('/screens/:id/reload', (req, res) => { bus.emit('menu-changed'); res.json({ ok: true }); });

// ---------- discounts from Square ----------
router.get('/discounts', (req, res) => res.json(db.prepare('SELECT id,name,kind,show_on_display,image_file FROM square_discounts ORDER BY name').all()));
router.put('/discounts/:id/image', json, (req, res) => {
  const f = req.body && req.body.file ? String(req.body.file) : null;
  if (f && !/^[\w.-]+\.(jpg|png|webp|gif)$/.test(f)) return res.status(400).json({ error: 'Bad file' });
  db.prepare('UPDATE square_discounts SET image_file=? WHERE id=?').run(f, req.params.id); changed(); res.json({ ok: true });
});
router.put('/discounts/:id', json, (req, res) => { db.prepare('UPDATE square_discounts SET show_on_display=? WHERE id=?').run(req.body && req.body.show ? 1 : 0, req.params.id); changed(); res.json({ ok: true }); });

// ---------- legacy name aliases ----------
router.get('/aliases', (req, res) => res.json({
  aliases: db.prepare('SELECT * FROM family_aliases ORDER BY pattern').all(),
  unmapped: db.prepare(`SELECT l.item_name, l.variation_name, l.family, l.pack_count, COUNT(*) n FROM order_lines l
    WHERE l.item_name IS NOT NULL AND (l.family NOT IN (SELECT family FROM items)) GROUP BY 1,2 ORDER BY n DESC LIMIT 60`).all(),
  families: db.prepare('SELECT DISTINCT family FROM items ORDER BY family').all().map((r) => r.family),
}));
router.post('/aliases', json, ah(async (req, res) => {
  const { pattern, family, pack_count } = req.body || {};
  if (!pattern || !family) return res.status(400).json({ error: 'pattern and family required' });
  db.prepare('INSERT INTO family_aliases(pattern,family,pack_count) VALUES(?,?,?) ON CONFLICT(pattern) DO UPDATE SET family=excluded.family, pack_count=excluded.pack_count')
    .run(String(pattern).toLowerCase(), family, pack_count ? parseInt(pack_count, 10) : null);
  sync.reclassifyHistory(); analytics.recompute('alias change'); res.json({ ok: true });
}));
router.delete('/aliases', json, ah(async (req, res) => { db.prepare('DELETE FROM family_aliases WHERE pattern=?').run(String((req.body || {}).pattern || '')); sync.reclassifyHistory(); analytics.recompute('alias change'); res.json({ ok: true }); }));

// ---------- preview & logs ----------
router.get('/preview/:key', (req, res) => {
  const s = db.prepare('SELECT * FROM screens WHERE key=?').get(req.params.key);
  res.json(builder.build(s));
});
router.get('/audit', (req, res) => res.json(db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200').all()));

module.exports = router;
