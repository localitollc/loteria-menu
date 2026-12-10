'use strict';
// Square webhook receiver. Verifies the HMAC signature, de-duplicates events, and triggers a debounced re-sync.
// Subscribe (in the Square Developer Dashboard) to: catalog.version.updated, inventory.count.updated,
// order.created, order.updated, location.updated.  URL: https://<your-domain>/webhooks/square
const crypto = require('crypto');
const config = require('../config');
const { db, now, logSync } = require('../db');

function verify(rawBody, signature, url) {
  if (!config.square.webhookSignatureKey || !signature) return false;
  const expected = crypto.createHmac('sha256', config.square.webhookSignatureKey).update(url + rawBody).digest('base64');
  const a = Buffer.from(expected); const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function handler(scheduler) {
  return (req, res) => {
    const raw = req.body instanceof Buffer ? req.body.toString('utf8') : '';
    const url = (config.publicBaseUrl || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '') + req.originalUrl;
    if (!verify(raw, req.get('x-square-hmacsha256-signature'), url)) {
      logSync('webhook', 'rejected', 'Invalid signature');
      return res.status(401).send('invalid signature');
    }
    let evt; try { evt = JSON.parse(raw); } catch { return res.status(400).send('bad json'); }
    res.status(200).send('ok'); // acknowledge fast; work happens async
    if (evt.event_id) {
      const dup = db.prepare('SELECT 1 FROM webhook_events WHERE event_id=?').get(evt.event_id);
      if (dup) return;
      db.prepare('INSERT INTO webhook_events(event_id,type,received_at) VALUES(?,?,?)').run(evt.event_id, evt.type, now());
      db.prepare("DELETE FROM webhook_events WHERE received_at < datetime('now','-7 days')").run();
    }
    if (evt.data && evt.data.object && evt.data.object.order_updated && evt.data.object.order_updated.location_id
      && evt.data.object.order_updated.location_id !== config.square.locationId) return; // J-Mart order: ignore
    const type = String(evt.type || '');
    if (type.startsWith('catalog.') || type.startsWith('inventory.') || type.startsWith('location.')) scheduler.requestCatalogSync(`webhook ${type}`);
    else if (type.startsWith('order.') || type.startsWith('payment.')) scheduler.requestOrdersSync(`webhook ${type}`);
    logSync('webhook', 'ok', type);
  };
}

module.exports = { handler, verify };
