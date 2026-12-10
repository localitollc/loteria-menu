'use strict';
const express = require('express');
const path = require('path');
const config = require('./config');
const { db, now, getMeta } = require('./db');
const auth = require('./auth');
const scheduler = require('./scheduler');
const webhooks = require('./square/webhooks');
const publicRoutes = require('./routes/public');
const adminRoutes = require('./routes/admin');
const analytics = require('./analytics');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

// Security headers. Images may come from Square's CDN until they are cached locally.
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https://*.squarecdn.com https://items-images-production.s3.us-west-2.amazonaws.com; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'self'",
  });
  next();
});

// Webhooks need the raw body for signature verification.
app.post('/webhooks/square', express.raw({ type: '*/*', limit: '1mb' }), webhooks.handler(scheduler));

app.use(publicRoutes.router);
app.use(require('./music').publicRouter);
app.use('/api/admin', adminRoutes);

const pub = path.join(config.root, 'public');
// Always revalidate app files (cheap 304s) so updates reach the TVs right away.
app.use('/static', express.static(pub, { maxAge: 0, etag: true, setHeaders: (res, file) => { if (/\.(png|jpe?g|webp|gif|svg)$/i.test(file)) res.set('Cache-Control', 'public, max-age=86400'); else res.set('Cache-Control', 'no-cache'); } }));
app.use('/fonts', express.static(path.join(config.root, 'node_modules', '@fontsource'), { maxAge: '30d' }));
app.get('/', (req, res) => res.redirect('/display'));
app.get('/display', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(pub, 'display.html')));
app.get('/sw.js', (req, res) => res.set('Service-Worker-Allowed', '/').sendFile(path.join(pub, 'sw.js')));
app.get('/admin', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(pub, 'admin.html')));

function ensureDefaults() {
  if (!db.prepare("SELECT 1 FROM screens WHERE key='main'").get()) {
    db.prepare('INSERT INTO screens(key,name,location_id,settings,created_at) VALUES(?,?,?,?,?)').run('main', 'Main TV', config.square.locationId, '{}', now());
  }
}

function start() {
  ensureDefaults();
  if (config.demoMode) {
    const demo = require('./demo/seed');
    if (!getMeta('demo_seeded')) demo.seed();
  }
  if (!auth.ensurePassword()) console.warn('⚠  No admin password. Set ADMIN_PASSWORD in .env (the dashboard stays locked until you do).');
  if (!config.squareConfigured && !config.demoMode) console.warn('⚠  SQUARE_ACCESS_TOKEN missing — showing the last cached menu only.');
  try { analytics.recompute('boot'); } catch (e) { console.error('[analytics boot]', e.message); }
  scheduler.start();
  const server = app.listen(config.port, config.host, () => {
    console.log(`Lotería menu board running${config.demoMode ? ' in DEMO mode' : ''}`);
    console.log(`  TV display: http://localhost:${config.port}/display`);
    console.log(`  Dashboard:  http://localhost:${config.port}/admin`);
    console.log(`  Square:     ${config.squareConfigured ? `location ${config.square.locationId}, ${config.square.allowWrites ? 'writes ALLOWED by env' : 'read-only'}` : 'not connected'}`);
  });
  return server;
}

if (require.main === module) start();
module.exports = { app, start };
