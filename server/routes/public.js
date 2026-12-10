'use strict';
// Public (TV) endpoints. Only the sanitised menu payload leaves the server here.
const express = require('express');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db, now, J } = require('../db');
const { bus } = require('../bus');
const builder = require('../menu/builder');

const router = express.Router();

function screenByKey(key) {
  return db.prepare('SELECT * FROM screens WHERE key=?').get(String(key || 'main'));
}

// Cache built payloads per screen; invalidated when the menu changes.
const cache = new Map();
function payloadFor(screen) {
  const k = screen ? screen.key : 'main';
  if (!cache.has(k)) cache.set(k, builder.build(screen));
  return cache.get(k);
}
bus.on('menu-changed', () => { cache.clear(); notifyAll(); });
bus.on('catalog-updated', () => { cache.clear(); notifyAll(); });
bus.on('music-changed', () => { for (const c of clients) { try { c.res.write('event: music\ndata: {}\n\n'); } catch { /* gone */ } } });

const clients = new Set();
function notifyAll() {
  for (const c of clients) {
    try { const p = payloadFor(c.screen); c.res.write(`event: update\ndata: ${JSON.stringify({ version: p.version })}\n\n`); } catch { /* client gone */ }
  }
}

router.get('/api/display/:key', (req, res) => {
  const screen = screenByKey(req.params.key);
  if (!screen) return res.status(404).json({ error: 'Unknown screen' });
  const p = payloadFor(screen);
  res.set('Cache-Control', 'no-cache');
  res.set('ETag', `"${p.version}"`);
  if (req.get('If-None-Match') === `"${p.version}"`) return res.status(304).end();
  res.json(p);
});

// Server-Sent Events: instant push of menu changes (sold-out, prices) to every TV.
router.get('/api/display/:key/events', (req, res) => {
  const screen = screenByKey(req.params.key);
  if (!screen) return res.status(404).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const client = { res, screen };
  clients.add(client);
  res.write(`retry: 5000\nevent: hello\ndata: ${JSON.stringify({ version: payloadFor(screen).version, appVersion: config.appVersion })}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(client); });
});

router.post('/api/display/:key/heartbeat', express.json({ limit: '4kb' }), (req, res) => {
  const screen = screenByKey(req.params.key);
  if (!screen) return res.status(404).end();
  const b = req.body || {};
  const m = b.music && typeof b.music === 'object' ? b.music : null;
  const info = { version: String(b.version || '').slice(0, 32), online: Boolean(b.online), slide: String(b.slide || '').slice(0, 40), w: b.w | 0, h: b.h | 0, ua: String(req.get('user-agent') || '').slice(0, 160),
    music: m ? { playing: Boolean(m.playing), title: String(m.title || '').slice(0, 120), blocked: Boolean(m.blocked), volume: m.volume | 0 } : null };
  db.prepare('UPDATE screens SET last_seen_at=?, last_ip=?, client_info=? WHERE id=?').run(now(), req.ip, JSON.stringify(info), screen.id);
  res.json({ ok: true, serverTime: Date.now() });
});

const SAFE = /^[A-Za-z0-9_.\-]+$/;
router.get('/media/img/:id', (req, res) => {
  const id = req.params.id;
  if (!SAFE.test(id)) return res.status(400).end();
  const r = db.prepare('SELECT url,local_file FROM images WHERE id=?').get(id);
  if (!r) return res.status(404).end();
  if (r.local_file) {
    const f = path.join(config.dataDir, 'images', r.local_file);
    if (fs.existsSync(f)) return res.set('Cache-Control', 'public, max-age=604800').sendFile(f);
  }
  if (r.url) return res.redirect(302, r.url);
  res.status(404).end();
});
router.get('/media/uploads/:file', (req, res) => {
  const file = req.params.file;
  if (!SAFE.test(file)) return res.status(400).end();
  const f = path.join(config.dataDir, 'uploads', file);
  if (!fs.existsSync(f)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=604800').set('X-Content-Type-Options', 'nosniff').sendFile(f);
});

router.get('/media/themes/:id/:file', (req, res) => {
  const { id, file } = req.params;
  if (!/^custom-[a-f0-9]{8}$/.test(id) || !SAFE.test(file)) return res.status(400).end();
  const f = path.join(config.dataDir, 'themes', id, file);
  if (!fs.existsSync(f)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=604800').set('X-Content-Type-Options', 'nosniff').sendFile(f);
});

router.get('/healthz', (req, res) => res.json({ ok: true, time: now() }));

module.exports = { router, payloadFor, clearCache: () => cache.clear(), notifyAll, J };
