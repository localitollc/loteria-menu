'use strict';
// The ONLY place that can change Square data. Every function:
//  1. refuses unless writes are enabled in BOTH .env (SQUARE_ALLOW_WRITES=true) and the dashboard,
//  2. re-reads the live object first (fresh version), 3. changes only Lotería's price,
//  4. reads the result back, 5. writes an audit log entry.
const crypto = require('crypto');
const config = require('../config');
const sq = require('./client');
const { audit } = require('../db');

function assertWritable() {
  if (config.demoMode) throw new Error('Demo mode: Square writes are disabled.');
  if (!sq.writesAllowed()) throw new Error('Read-only mode: enable SQUARE_ALLOW_WRITES=true in .env and "Allow writes to Square" in Settings first.');
}

async function previewPriceChange(variationId, newCents) {
  const res = await sq.get(`/v2/catalog/object/${variationId}`);
  const obj = res.object;
  if (!obj || obj.type !== 'ITEM_VARIATION') throw new Error('Variation not found in Square');
  const vd = obj.item_variation_data;
  const loc = config.square.locationId;
  const ov = (vd.location_overrides || []).find((o) => o.location_id === loc);
  const onlyHere = !obj.present_at_all_locations && (obj.present_at_location_ids || []).length === 1 && obj.present_at_location_ids[0] === loc;
  const current = ov && ov.price_money ? ov.price_money.amount : (vd.price_money || {}).amount;
  return { obj, current, newCents, mode: ov && ov.price_money ? 'location_override' : onlyHere ? 'base_price' : 'add_location_override' };
}

async function applyPriceChange(variationId, newCents) {
  assertWritable();
  const p = await previewPriceChange(variationId, newCents);
  const obj = JSON.parse(JSON.stringify(p.obj));
  const vd = obj.item_variation_data;
  const loc = config.square.locationId;
  const money = { amount: newCents, currency: 'USD' };
  if (p.mode === 'base_price') { vd.price_money = money; vd.pricing_type = 'FIXED_PRICING'; }
  else {
    vd.location_overrides = vd.location_overrides || [];
    let ov = vd.location_overrides.find((o) => o.location_id === loc);
    if (!ov) { ov = { location_id: loc }; vd.location_overrides.push(ov); }
    ov.price_money = money; ov.pricing_type = 'FIXED_PRICING';
  }
  const res = await sq.write('POST', '/v2/catalog/object', { idempotency_key: crypto.randomUUID(), object: obj });
  const check = await previewPriceChange(variationId, newCents);
  audit('square_price_change', { variationId, from: p.current, to: newCents, mode: p.mode, confirmed: check.current === newCents });
  if (check.current !== newCents) throw new Error(`Square did not confirm the new price (reads ${check.current})`);
  return { from: p.current, to: newCents, version: res.catalog_object && res.catalog_object.version };
}

// Creates a combo as a new item at Lotería only.
async function createComboItem(combo, priceCents, categoryId) {
  assertWritable();
  const loc = config.square.locationId;
  const body = {
    idempotency_key: crypto.randomUUID(),
    object: {
      type: 'ITEM', id: '#combo', present_at_all_locations: false, present_at_location_ids: [loc],
      item_data: {
        name: `Combo: ${combo.name_en}`, description: `${combo.name_en} / ${combo.name_es}`, product_type: 'FOOD_AND_BEV',
        categories: categoryId ? [{ id: categoryId }] : undefined,
        variations: [{ type: 'ITEM_VARIATION', id: '#combo-var', present_at_all_locations: false, present_at_location_ids: [loc],
          item_variation_data: { name: 'Regular', pricing_type: 'FIXED_PRICING', price_money: { amount: priceCents, currency: 'USD' } } }],
      },
    },
  };
  const res = await sq.write('POST', '/v2/catalog/object', body);
  const id = res.catalog_object && res.catalog_object.id;
  const back = await sq.get(`/v2/catalog/object/${id}`);
  audit('square_combo_created', { comboId: combo.id, squareItemId: id, priceCents, confirmed: Boolean(back.object) });
  return id;
}

module.exports = { previewPriceChange, applyPriceChange, createComboItem, assertWritable };
