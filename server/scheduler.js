'use strict';
// Background jobs: polling fallback, debounced webhook syncs, analytics refresh.
const config = require('./config');
const sync = require('./square/sync');
const { bus } = require('./bus');
const { getMeta, logSync } = require('./db');
const { recompute } = require('./analytics');

const timers = {};
function debounce(key, ms, fn) { clearTimeout(timers[key]); timers[key] = setTimeout(fn, ms); }

const scheduler = {
  requestCatalogSync(reason) {
    debounce('catalog', 3000, () => sync.syncCatalog(reason).catch((e) => console.error('[catalog]', e.message)));
  },
  requestOrdersSync(reason) {
    debounce('orders', 60000, () => sync.syncOrders(reason).catch((e) => console.error('[orders]', e.message)));
  },
  start() {
    // analytics refresh after new sales or catalog changes (debounced, cheap: runs locally)
    bus.on('orders-updated', () => debounce('analytics', 5000, () => safeRecompute('new orders')));
    bus.on('catalog-updated', () => debounce('analytics', 5000, () => safeRecompute('catalog change')));
    // hourly refresh so time-based labels (trending today) stay current
    setInterval(() => safeRecompute('hourly'), 60 * 60000);

    if (!config.squareConfigured) return;
    const boot = async () => {
      try {
        await sync.syncLocationInfo().catch(() => {});
        await sync.syncCatalog('startup');
        await sync.syncOrders('startup', { fullHistory: !getMeta('orders_max_closed_at') });
      } catch (e) { console.error('[startup sync]', e.message); }
      safeRecompute('startup');
    };
    boot();
    // Polling fallback (works even without webhooks). Catalog poll is a 1-object "anything changed?" query.
    setInterval(async () => {
      try { if (await sync.catalogChangedSinceLastSync()) await sync.syncCatalog('poll: change detected'); setMeta('catalog_checked_at', new Date().toISOString()); }
      catch (e) { logSync('catalog', 'error', `poll: ${e.message}`); }
    }, config.sync.catalogPollMinutes * 60000);
    setInterval(() => sync.syncOrders('poll').catch(() => {}), config.sync.ordersPollMinutes * 60000);
  },
};
const { setMeta } = require('./db');

function safeRecompute(reason) {
  try { recompute(reason); } catch (e) { console.error('[analytics]', e); logSync('analytics', 'error', e.message); }
}

module.exports = scheduler;
