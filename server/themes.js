'use strict';
// Seasonal themes: built-in looks (decorations are drawn by the TV page) + owner-uploaded theme packs.
// A theme pack is a .zip with theme.json and images (PNG/JPG/WEBP/GIF). No code is accepted.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { db, J, now, audit } = require('./db');
const settings = require('./settings');
const { bus } = require('./bus');
const { readZip, writeZip } = require('./zip');

const DIR = path.join(config.dataDir, 'themes');
fs.mkdirSync(DIR, { recursive: true });
db.exec('CREATE TABLE IF NOT EXISTS custom_themes (id TEXT PRIMARY KEY, name TEXT, json TEXT, created_at TEXT)');

const BUILT_IN = [
  { id: 'classic', name: 'Classic Lotería', colors: { background: '#14110F', surface: '#221C18', text: '#FFF4E0', muted: '#CDBFA8', primary: '#E4007C', secondary: '#F5A623', accent: '#1FB5AD', price: '#F5A623' } },
  { id: 'valentines', name: "Valentine's Day / Día del Amor", colors: { background: '#4A0A1E', surface: '#5E1029', text: '#FFFFFF', muted: '#FFD6E0', primary: '#E5383B', secondary: '#FF8FAB', accent: '#FFC2D1', price: '#FF8FAB' } },
  { id: 'easter', name: 'Easter / Pascua', colors: { background: '#2E2350', surface: '#3A2D63', text: '#FFFFFF', muted: '#E6DDFF', primary: '#FF8FAB', secondary: '#FFE066', accent: '#B8F2E6', price: '#FFE066' } },
  { id: 'summer', name: 'Summer / Verano', colors: { background: '#053B4A', surface: '#0A4D5F', text: '#FFFFFF', muted: '#CFF4FC', primary: '#FF5D73', secondary: '#FFD23F', accent: '#3BCEAC', price: '#FFD23F' } },
  { id: 'patrias', name: 'Fiestas Patrias (Sept. 16)', colors: { background: '#0B3B24', surface: '#0F4D30', text: '#FFFFFF', muted: '#D9F2E3', primary: '#CE1126', secondary: '#FFFFFF', accent: '#E8B05F', price: '#FFFFFF' } },
  { id: 'hispanidad', name: 'Hispanic Heritage Month / Mes de la Hispanidad', colors: { background: '#12263A', surface: '#1A3550', text: '#FFFFFF', muted: '#DCE8F5', primary: '#E63946', secondary: '#F2C14E', accent: '#2A9D8F', price: '#F2C14E' } },
  { id: 'halloween', name: 'Halloween', colors: { background: '#140A1F', surface: '#22122F', text: '#FFFFFF', muted: '#E5D4F5', primary: '#7B2CBF', secondary: '#FF7518', accent: '#80B918', price: '#FF7518' } },
  { id: 'muertos', name: 'Día de Muertos', colors: { background: '#1B0F2E', surface: '#2A1745', text: '#FFFFFF', muted: '#E9D5FF', primary: '#E4007C', secondary: '#FF9F1C', accent: '#8E44AD', price: '#FF9F1C' } },
  { id: 'fall', name: 'Fall / Otoño', colors: { background: '#3B1F0E', surface: '#4D2A14', text: '#FFFFFF', muted: '#F7DFC6', primary: '#C0392B', secondary: '#F4A259', accent: '#8C9A3B', price: '#F4A259' } },
  { id: 'navidad', name: 'Navidad (Mexican Christmas)', colors: { background: '#3D0D0D', surface: '#521414', text: '#FFFFFF', muted: '#F6D9B8', primary: '#D21F2B', secondary: '#FFD21F', accent: '#2E9E4F', price: '#FFD21F' } },
];
const IMG = [
  { ext: 'png', test: (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', test: (b) => b.slice(0, 4).toString() === 'GIF8' },
  { ext: 'webp', test: (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' },
];
const POSITIONS = ['full', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'];
const HEX = /^#[0-9a-f]{6}$/i;
const FONTS = ['Alfa Slab One', 'Anton', 'Barlow Condensed', 'Barlow', 'Poppins'];

function easterSunday(y) { // Anonymous Gregorian algorithm
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}
function md(spec, year) {
  const m = /^easter([+-]\d+)?$/.exec(spec || '');
  if (!m) return spec;
  const d = easterSunday(year); d.setUTCDate(d.getUTCDate() + parseInt(m[1] || '0', 10));
  return d.toISOString().slice(5, 10);
}
function themeForDate(dateStr) { // dateStr YYYY-MM-DD (restaurant time zone)
  const s = settings.get('themes'); if (s.mode === 'fixed') return s.fixed;
  const y = parseInt(dateStr.slice(0, 4), 10); const today = dateStr.slice(5);
  for (const c of s.calendar || []) {
    const from = md(c.from, y); const to = md(c.to, y);
    if (from <= to ? (today >= from && today <= to) : (today >= from || today <= to)) return c.theme;
  }
  return s.fallback || 'classic';
}

function customList() {
  return db.prepare('SELECT * FROM custom_themes ORDER BY created_at').all().map((r) => ({ id: r.id, name: r.name, ...J(r.json, {}) }));
}
function allThemes() {
  return [...BUILT_IN.map((t) => ({ id: t.id, name: t.name, builtIn: true })), ...customList().map((t) => ({ id: t.id, name: t.name, builtIn: false }))];
}

// What the TV needs to pick and draw a theme by itself (works offline across date changes).
function payload() {
  const s = settings.get('themes');
  const custom = {};
  for (const t of customList()) {
    const u = (f) => (f ? `/media/themes/${encodeURIComponent(t.id)}/${encodeURIComponent(f)}` : null);
    custom[t.id] = { name: t.name, base: t.base, colors: t.colors, fonts: t.fonts, background: u(t.background), backgroundDim: t.backgroundDim,
      overlays: (t.overlays || []).map((o) => ({ ...o, url: u(o.image) })), decorations: t.decorations !== false };
  }
  return { mode: s.mode, fixed: s.fixed, fallback: s.fallback, calendar: s.calendar, custom };
}

function sanitizeTheme(raw, files) {
  const t = {};
  t.name = String(raw.name || 'My theme').slice(0, 60);
  t.base = BUILT_IN.some((b) => b.id === raw.base) ? raw.base : 'classic';
  t.colors = {};
  for (const [k, v] of Object.entries(raw.colors || {})) if (/^[a-zA-Z]{2,20}$/.test(k) && HEX.test(String(v))) t.colors[k] = v;
  t.fonts = {};
  for (const k of ['display', 'heading', 'body']) if (raw.fonts && FONTS.includes(raw.fonts[k])) t.fonts[k] = raw.fonts[k];
  const has = (f) => typeof f === 'string' && files.has(f);
  t.background = has(raw.background) ? raw.background : null;
  t.backgroundDim = Math.max(0, Math.min(0.9, Number(raw.backgroundDim ?? 0.35)));
  t.overlays = (Array.isArray(raw.overlays) ? raw.overlays : []).filter((o) => o && has(o.image)).slice(0, 12).map((o) => ({
    image: o.image, position: POSITIONS.includes(o.position) ? o.position : 'full',
    opacity: Math.max(0.05, Math.min(1, Number(o.opacity ?? 1))), width: o.width ? Math.max(40, Math.min(1920, parseInt(o.width, 10))) : null,
    above: Boolean(o.above),
  }));
  t.decorations = raw.decorations !== false;
  return t;
}

const router = express.Router();
router.get('/themes', (req, res) => {
  const { localParts } = require('./square/sync');
  const today = localParts(new Date().toISOString(), config.timezone).date;
  res.json({ settings: settings.get('themes'), themes: allThemes(), today, todayTheme: themeForDate(today) });
});

router.post('/themes/upload', express.raw({ type: '*/*', limit: '40mb' }), (req, res) => {
  try {
    const entries = readZip(req.body);
    // allow the pack to be zipped inside one folder
    const base = (n) => n.split('/').pop();
    const jsonEntry = entries.find((e) => base(e.name).toLowerCase() === 'theme.json');
    if (!jsonEntry) throw new Error('The zip must contain a theme.json file');
    let raw; try { raw = JSON.parse(jsonEntry.data.toString('utf8')); } catch { throw new Error('theme.json is not valid JSON'); }
    const images = new Map();
    for (const e of entries) {
      const n = base(e.name);
      if (n.toLowerCase() === 'theme.json' || n.toLowerCase().endsWith('.txt') || n.toLowerCase().endsWith('.md')) continue;
      if (!/^[A-Za-z0-9_.\- ]{1,80}$/.test(n)) throw new Error(`Rename "${n}": use letters, numbers, dashes or underscores`);
      const kind = IMG.find((k) => k.test(e.data));
      if (!kind) throw new Error(`"${n}" is not a PNG, JPG, GIF or WEBP image (themes can't contain code)`);
      if (e.data.length > 15 * 1024 * 1024) throw new Error(`"${n}" is over 15 MB`);
      images.set(n, e.data);
    }
    const t = sanitizeTheme(raw, new Set(images.keys()));
    const id = 'custom-' + crypto.randomBytes(4).toString('hex');
    const dir = path.join(DIR, id); fs.mkdirSync(dir, { recursive: true });
    for (const [n, d] of images) fs.writeFileSync(path.join(dir, n.replace(/ /g, '_')), d);
    const fix = (f) => (f ? f.replace(/ /g, '_') : f);
    t.background = fix(t.background); t.overlays.forEach((o) => { o.image = fix(o.image); });
    db.prepare('INSERT INTO custom_themes(id,name,json,created_at) VALUES(?,?,?,?)').run(id, t.name, JSON.stringify(t), now());
    audit('theme_upload', { id, name: t.name, images: images.size });
    bus.emit('menu-changed');
    res.json({ ok: true, id, name: t.name });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.delete('/themes/:id', (req, res) => {
  const id = String(req.params.id);
  if (!/^custom-[a-f0-9]{8}$/.test(id)) return res.status(400).json({ error: 'Built-in themes cannot be deleted' });
  db.prepare('DELETE FROM custom_themes WHERE id=?').run(id);
  fs.rmSync(path.join(DIR, id), { recursive: true, force: true });
  bus.emit('menu-changed'); res.json({ ok: true });
});

// Download any theme as a pack: a starting point to customise and upload again.
router.get('/themes/:id/export', (req, res) => {
  const id = String(req.params.id);
  const b = BUILT_IN.find((x) => x.id === id);
  let json; const files = [];
  if (b) {
    json = { name: `${b.name} (my version)`, base: b.id, colors: b.colors, fonts: {}, background: null, backgroundDim: 0.35, overlays: [], decorations: true };
  } else {
    const row = db.prepare('SELECT * FROM custom_themes WHERE id=?').get(id);
    if (!row) return res.status(404).end();
    json = J(row.json, {});
    const dir = path.join(DIR, id);
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) files.push({ name: f, data: fs.readFileSync(path.join(dir, f)) });
  }
  const readme = Buffer.from(README, 'utf8');
  const zip = writeZip([{ name: 'theme.json', data: Buffer.from(JSON.stringify(json, null, 2)) }, { name: 'README.txt', data: readme }, ...files]);
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="theme-${id}.zip"` }).send(zip);
});

const README = `LOTERIA MENU THEME PACK
=======================
Edit theme.json, add your images (PNG, JPG, GIF or WEBP), zip everything again, and upload it in
Dashboard > Settings > Themes. Animated GIFs (for example falling snow) play on the TV.

theme.json fields:
  name            Name shown in the dashboard.
  base            Built-in look to start from: classic, valentines, easter, summer, patrias, hispanidad,
                  halloween, muertos, fall or navidad.
  decorations     true = keep the base theme's drawn decorations (lights, snow, Santa...), false = only your images.
  colors          background, surface, text, muted, primary, secondary, accent, price  (hex like "#3D0D0D").
  fonts           display / heading / body: one of Alfa Slab One, Anton, Barlow Condensed, Barlow, Poppins.
  background      An image file name to fill the screen behind the menu (optional).
  backgroundDim   0 to 0.9 - darkens the background image so text stays readable (default 0.35).
  overlays        A list of images placed on the screen:
                    { "image": "snow.gif", "position": "full", "opacity": 0.8, "above": true }
                    { "image": "tree.png", "position": "bottom-right", "width": 180 }
                  position: full, top, bottom, left, right, top-left, top-right, bottom-left, bottom-right, center
                  above: true draws over the menu (keep it light, like snow); false draws behind it.
`;

module.exports = { router, payload, allThemes, BUILT_IN, sanitizeTheme, DIR, themeForDate, easterSunday };
