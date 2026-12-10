'use strict';
// Background music: your own licensed audio files, played by the TV page on a schedule.
// The TV page plays it (so it works on streaming boxes that only run one app at a time).
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { db, J, now, getMeta, audit } = require('./db');
const settings = require('./settings');
const { bus } = require('./bus');

const MUSIC_DIR = path.join(config.dataDir, 'music');
fs.mkdirSync(MUSIC_DIR, { recursive: true });

db.exec(`CREATE TABLE IF NOT EXISTS music_tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL, title TEXT, bytes INTEGER, mime TEXT,
  enabled INTEGER DEFAULT 1, sort INTEGER DEFAULT 0, created_at TEXT
)`);

// Default schedule = Lotería's Square business hours (Tue–Fri 11–3 & 5–8, Fri until 10, Sat 11–4).
const DEFAULT_WINDOWS = [
  { days: [2, 3, 4, 5], start: '11:00', end: '15:00' },
  { days: [2, 3, 4], start: '17:00', end: '20:00' },
  { days: [5], start: '17:00', end: '22:00' },
  { days: [6], start: '11:00', end: '16:00' },
];
const DOW = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };

function businessHourWindows() {
  const loc = J(getMeta('location'), null);
  const periods = loc && loc.business_hours && loc.business_hours.periods;
  if (!periods || !periods.length) return DEFAULT_WINDOWS;
  return periods.map((p) => ({ days: [DOW[p.day_of_week]], start: p.start_local_time.slice(0, 5), end: p.end_local_time.slice(0, 5) }));
}

function state() {
  const m = settings.get('music');
  const tracks = db.prepare('SELECT id,title,file,mime FROM music_tracks WHERE enabled=1 ORDER BY sort, id').all();
  return {
    enabled: m.enabled, mode: m.mode, volume: m.volume, busyVolume: m.busyVolume, shuffle: m.shuffle,
    windows: m.followBusinessHours ? businessHourWindows() : m.windows,
    busyWindows: m.busyWindows, fadeSeconds: m.fadeSeconds,
    command: m.command || null, timezone: config.timezone,
    tracks: tracks.map((t) => ({ id: t.id, title: t.title, url: `/media/music/${encodeURIComponent(t.file)}` })),
  };
}

function changed() { bus.emit('music-changed'); }

// ---- public (TV) ----
const publicRouter = express.Router();
publicRouter.get('/api/display/:key/music', (req, res) => {
  const s = db.prepare('SELECT settings FROM screens WHERE key=?').get(String(req.params.key));
  if (!s) return res.status(404).end();
  const allowed = J(s.settings, {}).music !== false;
  res.set('Cache-Control', 'no-cache').json({ ...state(), allowedOnScreen: allowed });
});
publicRouter.get('/media/music/:file', (req, res) => {
  const f = req.params.file;
  if (!/^[A-Za-z0-9_.\-]+$/.test(f)) return res.status(400).end();
  const p = path.join(MUSIC_DIR, f);
  if (!fs.existsSync(p)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=604800').sendFile(p); // supports Range requests
});

// ---- admin ----
const AUDIO = [
  { ext: 'mp3', mime: 'audio/mpeg', test: (b) => b.slice(0, 3).toString() === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  { ext: 'm4a', mime: 'audio/mp4', test: (b) => b.slice(4, 8).toString() === 'ftyp' },
  { ext: 'ogg', mime: 'audio/ogg', test: (b) => b.slice(0, 4).toString() === 'OggS' },
  { ext: 'wav', mime: 'audio/wav', test: (b) => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WAVE' },
];
const adminRouter = express.Router();
adminRouter.get('/music', (req, res) => {
  const screens = db.prepare('SELECT name,key,last_seen_at,client_info FROM screens').all().map((s) => ({ name: s.name, key: s.key, last_seen_at: s.last_seen_at, music: (J(s.client_info, {}) || {}).music || null }));
  res.json({
    settings: settings.get('music'), businessHours: businessHourWindows(), screens,
    tracks: db.prepare('SELECT id,title,bytes,enabled,created_at FROM music_tracks ORDER BY sort, id').all(),
  });
});
adminRouter.post('/music/upload', express.raw({ type: '*/*', limit: '60mb' }), (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 1000) return res.status(400).json({ error: 'Empty file' });
  const kind = AUDIO.find((a) => a.test(buf));
  if (!kind) return res.status(400).json({ error: 'Only MP3, M4A, OGG or WAV audio files are accepted' });
  const name = decodeURIComponent(String(req.get('x-filename') || 'Song')).replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').slice(0, 120);
  const file = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${kind.ext}`;
  fs.writeFileSync(path.join(MUSIC_DIR, file), buf);
  const sort = (db.prepare('SELECT MAX(sort) m FROM music_tracks').get().m || 0) + 1;
  db.prepare('INSERT INTO music_tracks(file,title,bytes,mime,enabled,sort,created_at) VALUES(?,?,?,?,1,?,?)').run(file, name, buf.length, kind.mime, sort, now());
  audit('music_upload', { title: name, bytes: buf.length });
  changed(); res.json({ ok: true });
});
adminRouter.put('/music/tracks/:id', express.json(), (req, res) => {
  const b = req.body || {};
  if ('title' in b) db.prepare('UPDATE music_tracks SET title=? WHERE id=?').run(String(b.title).slice(0, 120), req.params.id);
  if ('enabled' in b) db.prepare('UPDATE music_tracks SET enabled=? WHERE id=?').run(b.enabled ? 1 : 0, req.params.id);
  changed(); res.json({ ok: true });
});
adminRouter.delete('/music/tracks/:id', (req, res) => {
  const t = db.prepare('SELECT file FROM music_tracks WHERE id=?').get(req.params.id);
  if (t) { fs.rmSync(path.join(MUSIC_DIR, t.file), { force: true }); db.prepare('DELETE FROM music_tracks WHERE id=?').run(req.params.id); }
  changed(); res.json({ ok: true });
});
// play / pause / skip / auto (back to the schedule)
adminRouter.post('/music/command', express.json(), (req, res) => {
  const a = String((req.body || {}).action || '');
  if (!['play', 'pause', 'skip', 'auto'].includes(a)) return res.status(400).json({ error: 'Unknown action' });
  const patch = { command: { id: Date.now(), action: a } };
  if (a === 'play') patch.mode = 'on';
  if (a === 'pause') patch.mode = 'off';
  if (a === 'auto') patch.mode = 'auto';
  if (a === 'play' || a === 'auto') patch.enabled = true;
  settings.update('music', patch);
  changed(); res.json({ ok: true });
});
bus.on('music-settings', changed);

module.exports = { publicRouter, adminRouter, state, businessHourWindows, MUSIC_DIR };
