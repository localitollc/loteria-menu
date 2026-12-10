'use strict';
// The ONLY place that can change Square data. Every function:
//  1. refuses unless SQUARE_ALLOW_WRITES=true (and the dashboard kill switch isn't off),
//  2. re-reads the live object first (fresh version), 3. changes only Lotería's price,
//  4. reads the result back, 5. writes an audit log entry.
const crypto = require('crypto');
const config = require('../config');
const sq = require('./client');
const { audit } = require('../db');

function assertWritable() {
  if (config.demoMode) throw new Error('Demo mode: Square writes are disabled.');
  if (!sq.writesAllowed()) throw new Error('Read-only mode: set SQUARE_ALLOW_WRITES=true in Railway → Variables to let the app create combos and change prices in Square.');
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

// ---------- Combos in Square ----------
// A combo becomes a new item at Lotería only. The cashier still picks the meat (the main dish's modifier
// lists are attached) and the drink/side flavor (one variation per eligible flavor, all at the combo price).
function buildComboObject(combo, priceCents) {
  const { db, J } = require('../db');
  const i18n = require('../i18n');
  const loc = config.square.locationId;
  const comps = typeof combo.components === 'string' ? J(combo.components, []) : combo.components;
  const itemOf = (id) => db.prepare('SELECT * FROM items WHERE id=?').get(id);
  const varName = (id) => (db.prepare('SELECT name FROM variations WHERE id=?').get(id) || {}).name || '';
  const main = itemOf(comps[0].item_id);
  // the component whose flavor the customer chooses (first one with several eligible variations)
  const chooser = comps.slice(1).find((c) => (c.variation_ids || []).length > 1) || comps.find((c) => (c.variation_ids || []).length > 1);
  const flavorNames = chooser ? chooser.variation_ids.map((v) => i18n.shortEn(varName(v)) || 'Regular').filter(Boolean) : [];
  const names = flavorNames.length ? flavorNames : ['Regular'];
  const money = { amount: priceCents, currency: 'USD' };
  const mli = main ? J(main.modifier_list_info, []).map((m) => ({ modifier_list_id: m.id, enabled: true })) : [];
  const catIds = main ? J(main.category_ids, []) : [];
  const parts = comps.map((c) => { const it = itemOf(c.item_id); return `${c.qty > 1 ? c.qty + ' x ' : ''}${it ? it.name : 'item'}`; });
  return {
    type: 'ITEM', id: '#combo', present_at_all_locations: false, present_at_location_ids: [loc],
    item_data: {
      name: `Combo: ${combo.name_en}`.slice(0, 255),
      description: `Includes ${parts.join(' + ')}${chooser ? ' (choose flavor)' : ''}. Combo approved on the Lotería menu board.`,
      product_type: 'FOOD_AND_BEV',
      categories: catIds.length ? catIds.map((id) => ({ id })) : undefined,
      reporting_category: main && main.primary_category_id ? { id: main.primary_category_id } : undefined,
      modifier_list_info: mli.length ? mli : undefined,
      variations: names.map((n, i) => ({
        type: 'ITEM_VARIATION', id: `#combo-var-${i}`, present_at_all_locations: false, present_at_location_ids: [loc],
        item_variation_data: { name: n.slice(0, 255), ordinal: i, pricing_type: 'FIXED_PRICING', price_money: money },
      })),
    },
  };
}

async function createComboItem(combo, priceCents) {
  assertWritable();
  const object = buildComboObject(combo, priceCents);
  const res = await sq.write('POST', '/v2/catalog/object', { idempotency_key: crypto.randomUUID(), object });
  const id = res.catalog_object && res.catalog_object.id;
  const back = await sq.get(`/v2/catalog/object/${id}`);
  if (!back.object) throw new Error('Square did not confirm the new combo item');
  audit('square_combo_created', { comboId: combo.id, squareItemId: id, priceCents, variations: object.item_data.variations.length });
  return id;
}

// Re-reads the item, changes only the price and archived flag, and writes it back.
async function updateComboItem(squareItemId, { priceCents, archived }) {
  assertWritable();
  const cur = await sq.get(`/v2/catalog/object/${squareItemId}?include_related_objects=false`);
  const obj = cur.object;
  if (!obj || obj.type !== 'ITEM' || obj.is_deleted) throw new Error('Combo item no longer exists in Square');
  if (archived !== undefined) obj.item_data.is_archived = Boolean(archived);
  if (priceCents != null) for (const v of obj.item_data.variations || []) {
    v.item_variation_data.price_money = { amount: priceCents, currency: 'USD' };
    v.item_variation_data.pricing_type = 'FIXED_PRICING';
  }
  await sq.write('POST', '/v2/catalog/object', { idempotency_key: crypto.randomUUID(), object: obj });
  const back = await sq.get(`/v2/catalog/object/${squareItemId}`);
  const ok = back.object && (archived === undefined || Boolean(back.object.item_data.is_archived) === Boolean(archived));
  audit('square_combo_updated', { squareItemId, priceCents, archived, confirmed: Boolean(ok) });
  if (!ok) throw new Error('Square did not confirm the combo update');
  return true;
}

module.exports = { previewPriceChange, applyPriceChange, createComboItem, updateComboItem, buildComboObject, assertWritable };
