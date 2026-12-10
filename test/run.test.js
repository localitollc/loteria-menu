'use strict';
// Run with: npm test   (uses Node's built-in test runner; no extra packages)
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loteria-test-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'test.sqlite');
process.env.DEMO_MODE = 'true';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.SQUARE_ACCESS_TOKEN = '';
process.env.PORT = '0';

const { familyOf, packOf, classify } = require('../server/analytics/normalize');
const sync = require('../server/square/sync');
const { db, getMeta } = require('../server/db');
const demo = require('../server/demo/seed');
const { app } = require('../server/index');
const builder = require('../server/menu/builder');
const client = require('../server/square/client');
const webhooks = require('../server/square/webhooks');

let server; let base;
test.before(async () => {
  demo.seed();
  db.prepare("INSERT OR IGNORE INTO screens(key,name,settings,created_at) VALUES('main','Main TV','{}',datetime('now'))").run();
  await new Promise((r) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); });
});
test.after(() => { server.close(); });

test('product families group renamed Square items', () => {
  assert.equal(familyOf('4 Tacos'), 'taco');
  assert.equal(familyOf('Tacos (Four per Order)'), 'taco');
  assert.equal(familyOf('Tamales'), 'tamal');
  assert.equal(familyOf('3 Quesabirrias'), 'quesabirria');
  assert.equal(packOf('Tacos', 'Orden de Tacos (4)'), 4);
  assert.equal(packOf('Mulitas', 'SIngle Mulita'), 1);
  assert.equal(classify('Quesabirria', 'Orden de Quesabirria (4)').pack, 4);
});

test('only items present at the Lotería location are kept', () => {
  const objs = [
    { type: 'ITEM', id: 'A', present_at_all_locations: false, present_at_location_ids: ['LDTV8P9KWC6VG'], item_data: { name: '4 Tacos', variations: [{ id: 'AV', present_at_location_ids: ['LDTV8P9KWC6VG'], item_variation_data: { name: 'Regular', price_money: { amount: 1399 } } }] } },
    { type: 'ITEM', id: 'B', present_at_all_locations: false, present_at_location_ids: ['LZZZBA10VRQBJ'], item_data: { name: 'Doritos', variations: [{ id: 'BV', present_at_location_ids: ['LZZZBA10VRQBJ'], item_variation_data: { name: 'Regular', price_money: { amount: 250 } } }] } },
  ];
  const rows = sync.transformCatalog(objs, 'LDTV8P9KWC6VG');
  assert.deepEqual(rows.items.map((i) => i.name), ['4 Tacos']);
});

test('location price overrides and sold-out flags are respected', () => {
  const objs = [{ type: 'ITEM', id: 'A', present_at_all_locations: true, item_data: { name: 'Burrito', variations: [{ id: 'AV', present_at_all_locations: true,
    item_variation_data: { name: 'Regular', price_money: { amount: 1000 }, location_overrides: [{ location_id: 'LDTV8P9KWC6VG', price_money: { amount: 1399 }, sold_out: true }] } }] } }];
  const rows = sync.transformCatalog(objs, 'LDTV8P9KWC6VG');
  assert.equal(rows.variations[0].price_cents, 1399);
  assert.equal(rows.variations[0].sold_out, 1);
  assert.equal(rows.items[0].sold_out, 1);
});

test('demo data produces data-driven labels, combos and pricing notes', () => {
  assert.ok(db.prepare('SELECT COUNT(*) n FROM orders').get().n > 500);
  const labels = db.prepare('SELECT * FROM labels').all();
  assert.ok(labels.some((l) => l.label === 'most_popular'));
  assert.ok(labels.every((l) => l.evidence && l.evidence.length > 10), 'every label carries evidence');
  assert.ok(db.prepare('SELECT COUNT(*) n FROM combos').get().n > 0);
  const c = db.prepare('SELECT * FROM combos LIMIT 1').get();
  assert.ok(c.suggested_cents <= c.normal_cents, 'combo never priced above normal');
});

test('public display payload never exposes costs, sales or secrets', async () => {
  const res = await fetch(`${base}/api/display/main`);
  assert.equal(res.status, 200);
  const text = await res.text();
  for (const bad of ['cost', 'revenue', 'evidence', 'SQUARE_ACCESS_TOKEN', 'margin', 'orders"']) assert.ok(!text.includes(bad), `payload must not contain "${bad}"`);
  const p = JSON.parse(text);
  assert.ok(p.slides.length >= 1 && Object.keys(p.cards).length > 5);
});

test('sold-out items are hidden or badged, and their combos are not advertised', () => {
  const acp = db.prepare("SELECT id FROM items WHERE name='ACP'").get();
  db.prepare('UPDATE items SET sold_out=1 WHERE id=?').run(acp.id);
  db.prepare("UPDATE variations SET sold_out=1 WHERE item_id=?").run(acp.id);
  let p = builder.build(null);
  assert.equal(p.cards.acp.soldOut, true);
  assert.equal(p.cards.acp.labels.length, 0, 'sold-out items lose their badges');
  require('../server/settings').update('display', { soldOutMode: 'hide' });
  p = builder.build(null);
  assert.equal(p.cards.acp, undefined);
  require('../server/settings').update('display', { soldOutMode: 'badge' });
  // a combo that contains a sold-out item must not be on the TV
  const taco = db.prepare("SELECT id FROM items WHERE name='4 Tacos'").get();
  db.prepare('UPDATE items SET sold_out=1 WHERE id=?').run(taco.id);
  p = builder.build(null);
  const comboText = JSON.stringify(p.slides.filter((s) => s.type === 'combos'));
  assert.ok(!/4 Tacos/.test(comboText), 'combos with sold-out items are hidden');
  db.prepare('UPDATE items SET sold_out=0 WHERE id=?').run(taco.id);
});

test('admin API requires a session', async () => {
  const r = await fetch(`${base}/api/admin/status`);
  assert.equal(r.status, 401);
  const bad = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'nope' }) });
  assert.equal(bad.status, 401);
  const ok = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-password-123' }) });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const st = await fetch(`${base}/api/admin/status`, { headers: { cookie } });
  assert.equal(st.status, 200);
  // state-changing calls without the custom header are refused (CSRF defence)
  const csrf = await fetch(`${base}/api/admin/analytics/recompute`, { method: 'POST', headers: { cookie } });
  assert.equal(csrf.status, 403);
});

test('Square client is read-only by default', async () => {
  assert.equal(client.writesAllowed(), false);
  process.env.SQUARE_ACCESS_TOKEN = 'x';
  require('../server/config').square.accessToken = 'x';
  await assert.rejects(() => client.request('POST', '/v2/catalog/object', {}), /read-only|Blocked/);
  await assert.rejects(() => client.request('DELETE', '/v2/catalog/object/abc'), /Blocked/);
  require('../server/config').square.accessToken = '';
});

test('webhook signatures are verified', () => {
  const config = require('../server/config');
  config.square.webhookSignatureKey = 'k';
  const crypto = require('crypto');
  const body = '{"type":"catalog.version.updated"}'; const url = 'https://example.com/webhooks/square';
  const sig = crypto.createHmac('sha256', 'k').update(url + body).digest('base64');
  assert.equal(webhooks.verify(body, sig, url), true);
  assert.equal(webhooks.verify(body, 'wrong', url), false);
  config.square.webhookSignatureKey = '';
});

test('music: only audio files are accepted and the TV gets the track list', async () => {
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-password-123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const H = { cookie, 'X-Requested-With': 'loteria-admin', 'Content-Type': 'application/octet-stream' };
  const bad = await fetch(`${base}/api/admin/music/upload`, { method: 'POST', headers: H, body: Buffer.alloc(5000, 65) });
  assert.equal(bad.status, 400);
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(5000)]);
  const ok = await fetch(`${base}/api/admin/music/upload`, { method: 'POST', headers: { ...H, 'X-Filename': 'Cumbia%20Uno.mp3' }, body: mp3 });
  assert.equal(ok.status, 200);
  const st = await (await fetch(`${base}/api/display/main/music`)).json();
  assert.equal(st.tracks.length, 1);
  assert.equal(st.tracks[0].title, 'Cumbia Uno');
  assert.ok(st.windows.length > 0, 'schedule follows business hours');
  const media = await fetch(`${base}${st.tracks[0].url}`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(media.status, 206, 'audio supports range requests');
});

test('themes: calendar picks the season and theme packs upload safely', async () => {
  const themes = require('../server/themes');
  assert.equal(themes.themeForDate('2026-12-24'), 'navidad');
  assert.equal(themes.themeForDate('2027-01-05'), 'navidad');
  assert.equal(themes.themeForDate('2027-03-25'), 'easter');       // Easter 2027 = Mar 28
  assert.equal(themes.themeForDate('2026-11-01'), 'muertos');
  assert.equal(themes.themeForDate('2026-05-20'), 'classic');
  const { writeZip } = require('../server/zip');
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-password-123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const H = { cookie, 'X-Requested-With': 'loteria-admin', 'Content-Type': 'application/zip' };
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(100)]);
  const pack = writeZip([{ name: 'theme.json', data: Buffer.from(JSON.stringify({ name: 'My Navidad', base: 'navidad', colors: { background: '#220000' }, overlays: [{ image: 'snow.gif', position: 'full', above: true }] })) }, { name: 'snow.gif', data: gif }]);
  const up = await fetch(`${base}/api/admin/themes/upload`, { method: 'POST', headers: H, body: pack });
  assert.equal(up.status, 200);
  const { id } = await up.json();
  const p = await (await fetch(`${base}/api/display/main`)).json();
  assert.equal(p.themes.custom[id].overlays[0].url.endsWith('snow.gif'), true);
  const evil = writeZip([{ name: 'theme.json', data: Buffer.from('{}') }, { name: 'x.js', data: Buffer.from('alert(1)') }]);
  const bad = await fetch(`${base}/api/admin/themes/upload`, { method: 'POST', headers: H, body: evil });
  assert.equal(bad.status, 400, 'code files are rejected');
  const exp = await fetch(`${base}/api/admin/themes/navidad/export`, { headers: { cookie } });
  assert.equal(exp.status, 200);
});

test('a combo becomes a Square item with meat choices and drink flavors, at Lotería only', () => {
  const writes = require('../server/square/writes');
  const taco = db.prepare("SELECT * FROM items WHERE name='4 Tacos'").get();
  const agua = db.prepare("SELECT * FROM items WHERE name='Agua Fresca'").get();
  const aguaVars = db.prepare('SELECT id FROM variations WHERE item_id=?').all(agua.id).map((v) => v.id);
  const tacoVar = db.prepare('SELECT id FROM variations WHERE item_id=?').get(taco.id).id;
  const obj = writes.buildComboObject({ name_en: '4 Tacos + Agua Fresca', components: [{ item_id: taco.id, variation_ids: [tacoVar], qty: 1 }, { item_id: agua.id, variation_ids: aguaVars, qty: 1 }] }, 1699);
  assert.deepEqual(obj.present_at_location_ids, ['LDTV8P9KWC6VG']);
  assert.equal(obj.item_data.variations.length, 4);
  assert.ok(obj.item_data.variations.every((v) => v.item_variation_data.price_money.amount === 1699 && v.present_at_location_ids[0] === 'LDTV8P9KWC6VG'));
  assert.ok(obj.item_data.modifier_list_info.some((m) => m.modifier_list_id === 'UV7QIZ3RSATRTBX6ZA4HRUI6'), 'meat choice attached');
  assert.ok(obj.item_data.name.startsWith('Combo:'));
});

test('order history keeps no customer details', () => {
  const cols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name).join(',');
  assert.ok(!/name|email|phone|customer|note/i.test(cols));
  assert.ok(getMeta('demo_seeded'));
});
