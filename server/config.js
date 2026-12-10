'use strict';
// Central configuration. All secrets come from environment variables (.env) and stay on the server.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// Minimal .env loader (no dependency). Existing process.env values win.
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadDotEnv(path.join(ROOT, '.env'));

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const bool = (k, d) => { const v = env(k, undefined); return v === undefined ? d : /^["']?\s*(1|true|yes|on)\s*["']?$/i.test(String(v)); };
const int = (k, d) => { const v = parseInt(env(k, ''), 10); return Number.isFinite(v) ? v : d; };

const config = {
  root: ROOT,
  port: int('PORT', 3000),
  host: env('HOST', '0.0.0.0'),
  publicBaseUrl: env('PUBLIC_BASE_URL', ''), // e.g. https://menu.example.com — needed for webhook signature checks
  dataDir: path.resolve(ROOT, env('DATA_DIR', './data')),

  demoMode: bool('DEMO_MODE', false),

  square: {
    accessToken: env('SQUARE_ACCESS_TOKEN', ''),
    environment: env('SQUARE_ENVIRONMENT', 'production'), // production | sandbox
    locationId: env('SQUARE_LOCATION_ID', 'LDTV8P9KWC6VG'),
    // Other locations on the same account (J-Mart). Never used for menu data — only for the optional promo slide.
    secondaryLocationId: env('SQUARE_SECONDARY_LOCATION_ID', 'LZZZBA10VRQBJ'),
    webhookSignatureKey: env('SQUARE_WEBHOOK_SIGNATURE_KEY', ''),
    apiVersion: env('SQUARE_API_VERSION', '2025-10-16'),
    // Hard safety switch. Even if the dashboard enables writes, nothing is written to Square unless this is true.
    allowWrites: bool('SQUARE_ALLOW_WRITES', false),
  },

  sync: {
    catalogPollMinutes: int('CATALOG_POLL_MINUTES', 5),
    ordersPollMinutes: int('ORDERS_POLL_MINUTES', 15),
    historyDays: int('ORDER_HISTORY_DAYS', 180),
    staleAfterMinutes: int('STALE_AFTER_MINUTES', 20),
  },

  admin: {
    password: env('ADMIN_PASSWORD', ''),
    sessionSecret: env('SESSION_SECRET', ''),
    sessionHours: int('SESSION_HOURS', 24 * 14),
    secureCookies: bool('SECURE_COOKIES', false),
  },

  timezone: env('TIMEZONE', 'America/New_York'),
};

config.square.baseUrl = config.square.environment === 'sandbox'
  ? 'https://connect.squareupsandbox.com'
  : 'https://connect.squareup.com';

// Changes on every deploy (Railway sets the commit SHA); TVs reload themselves when it changes.
config.appVersion = env('RAILWAY_GIT_COMMIT_SHA', '') || String(Date.now());

config.squareConfigured = Boolean(config.square.accessToken) && !config.demoMode;

module.exports = config;
