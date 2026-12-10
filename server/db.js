'use strict';
// SQLite storage (single file, zero hosting cost). Schema is created/migrated on boot.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(path.join(config.dataDir, 'images'), { recursive: true });
fs.mkdirSync(path.join(config.dataDir, 'uploads'), { recursive: true });

const dbFile = process.env.DB_FILE || path.join(config.dataDir, config.demoMode ? 'demo.sqlite' : 'menu.sqlite');
const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const SCHEMA_VERSION = 1;

const schema = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- ---------- Catalog snapshot (only objects present at the configured location) ----------
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY, location_id TEXT NOT NULL, name TEXT NOT NULL, ordinal REAL DEFAULT 0,
  category_type TEXT, parent_id TEXT, data TEXT, synced_at TEXT
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, location_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT,
  category_ids TEXT, primary_category_id TEXT, family TEXT, pack_count INTEGER DEFAULT 1,
  image_ids TEXT, modifier_list_info TEXT, is_archived INTEGER DEFAULT 0, sold_out INTEGER DEFAULT 0,
  data TEXT, square_version INTEGER, synced_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_family ON items(family);
CREATE TABLE IF NOT EXISTS variations (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL, name TEXT, price_cents INTEGER, ordinal INTEGER DEFAULT 0,
  sold_out INTEGER DEFAULT 0, track_inventory INTEGER DEFAULT 0, inventory_qty REAL, data TEXT,
  FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_var_item ON variations(item_id);
CREATE TABLE IF NOT EXISTS modifier_lists (
  id TEXT PRIMARY KEY, name TEXT, selection_type TEXT, data TEXT
);
CREATE TABLE IF NOT EXISTS modifiers (
  id TEXT PRIMARY KEY, list_id TEXT NOT NULL, name TEXT, price_cents INTEGER DEFAULT 0, ordinal INTEGER DEFAULT 0,
  sold_out INTEGER DEFAULT 0, on_by_default INTEGER DEFAULT 0,
  FOREIGN KEY(list_id) REFERENCES modifier_lists(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY, url TEXT, local_file TEXT, fetched_at TEXT, source TEXT DEFAULT 'square'
);
CREATE TABLE IF NOT EXISTS square_discounts (
  id TEXT PRIMARY KEY, name TEXT, kind TEXT, data TEXT, show_on_display INTEGER DEFAULT 0
);

-- ---------- Sales history (no customer PII is stored) ----------
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, location_id TEXT NOT NULL, closed_at TEXT NOT NULL, local_date TEXT, dow INTEGER, hour INTEGER,
  source TEXT, total_cents INTEGER, tax_cents INTEGER, tip_cents INTEGER, discount_cents INTEGER, line_count INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_closed ON orders(closed_at);
CREATE TABLE IF NOT EXISTS order_lines (
  order_id TEXT NOT NULL, idx INTEGER NOT NULL, variation_id TEXT, item_name TEXT, variation_name TEXT,
  qty REAL, gross_cents INTEGER, base_price_cents INTEGER, family TEXT, pack_count INTEGER, units REAL,
  modifiers TEXT,
  PRIMARY KEY(order_id, idx),
  FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_lines_family ON order_lines(family);

-- Maps renamed / retired Square items onto current product families so history is not lost.
CREATE TABLE IF NOT EXISTS family_aliases (
  pattern TEXT PRIMARY KEY, family TEXT NOT NULL, pack_count INTEGER, note TEXT
);

-- ---------- Owner inputs ----------
CREATE TABLE IF NOT EXISTS costs (
  target_type TEXT NOT NULL, target_id TEXT NOT NULL, cost_cents INTEGER NOT NULL, note TEXT, updated_at TEXT,
  PRIMARY KEY(target_type, target_id)
);
CREATE TABLE IF NOT EXISTS ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, unit TEXT, unit_cost_cents REAL NOT NULL DEFAULT 0, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS recipe_lines (
  variation_id TEXT NOT NULL, ingredient_id INTEGER NOT NULL, qty REAL NOT NULL,
  PRIMARY KEY(variation_id, ingredient_id),
  FOREIGN KEY(ingredient_id) REFERENCES ingredients(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS item_overrides (
  item_id TEXT PRIMARY KEY, name_en TEXT, name_es TEXT, desc_en TEXT, desc_es TEXT, image_file TEXT,
  hidden INTEGER DEFAULT 0, featured INTEGER DEFAULT 0, sort INTEGER, depends_on_modifiers TEXT
);
CREATE TABLE IF NOT EXISTS category_overrides (
  category_id TEXT PRIMARY KEY, visible INTEGER DEFAULT 1, name_es TEXT, name_en TEXT, sort INTEGER, show_modifier_list TEXT
);

-- ---------- Recommendations ----------
CREATE TABLE IF NOT EXISTS combos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, signature TEXT UNIQUE, name_en TEXT, name_es TEXT,
  components TEXT NOT NULL, normal_cents INTEGER, suggested_cents INTEGER, approved_cents INTEGER,
  est_cost_cents INTEGER, score REAL, evidence TEXT, status TEXT NOT NULL DEFAULT 'suggested',
  source TEXT DEFAULT 'data', square_item_id TEXT, created_at TEXT, updated_at TEXT, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS labels (
  target_type TEXT NOT NULL, target_id TEXT NOT NULL, label TEXT NOT NULL, rank INTEGER DEFAULT 0,
  evidence TEXT, daypart TEXT, computed_at TEXT,
  PRIMARY KEY(target_type, target_id, label)
);
CREATE TABLE IF NOT EXISTS price_recommendations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, signature TEXT UNIQUE, kind TEXT, variation_id TEXT, item_id TEXT,
  current_cents INTEGER, suggested_cents INTEGER, reason TEXT, evidence TEXT, status TEXT DEFAULT 'pending',
  created_at TEXT, decided_at TEXT, applied_at TEXT
);
CREATE TABLE IF NOT EXISTS analytics_cache (key TEXT PRIMARY KEY, value TEXT, computed_at TEXT);

-- ---------- Promotions & screens ----------
CREATE TABLE IF NOT EXISTS promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL DEFAULT 'promo', title_en TEXT, title_es TEXT,
  body_en TEXT, body_es TEXT, image_file TEXT, item_ids TEXT, price_text TEXT,
  start_date TEXT, end_date TEXT, days TEXT, start_time TEXT, end_time TEXT,
  priority INTEGER DEFAULT 0, active INTEGER DEFAULT 1, screen_ids TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS screens (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, name TEXT NOT NULL, location_id TEXT,
  settings TEXT, last_seen_at TEXT, last_ip TEXT, client_info TEXT, created_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, kind TEXT, status TEXT, message TEXT, duration_ms INTEGER
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, action TEXT, details TEXT
);
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY, type TEXT, received_at TEXT
);
`;

db.exec(schema);
// light migrations
for (const [t, col, type] of [['square_discounts', 'image_file', 'TEXT']]) {
  if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${type}`);
}
const cur = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
if (!cur) db.prepare("INSERT INTO meta(key,value) VALUES('schema_version',?)").run(String(SCHEMA_VERSION));

// ---------- helpers ----------
const now = () => new Date().toISOString();
const J = (v, d = null) => { if (v == null) return d; try { return JSON.parse(v); } catch { return d; } };

function getMeta(key, d = null) {
  const r = db.prepare('SELECT value FROM meta WHERE key=?').get(key);
  return r ? r.value : d;
}
function setMeta(key, value) {
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value == null ? null : String(value));
}

function logSync(kind, status, message, durationMs = 0) {
  db.prepare('INSERT INTO sync_log(ts,kind,status,message,duration_ms) VALUES(?,?,?,?,?)').run(now(), kind, status, String(message || '').slice(0, 2000), durationMs);
  db.prepare('DELETE FROM sync_log WHERE id < (SELECT MAX(id) - 500 FROM sync_log)').run();
}
function audit(action, details) {
  db.prepare('INSERT INTO audit_log(ts,action,details) VALUES(?,?,?)').run(now(), action, typeof details === 'string' ? details : JSON.stringify(details || {}));
}

module.exports = { db, now, J, getMeta, setMeta, logSync, audit, dbFile };
