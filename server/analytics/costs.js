'use strict';
// Product cost lookup: explicit variation cost → recipe (ingredients) → item cost → none.
const { db } = require('../db');

function recipeCost(variationId) {
  const r = db.prepare(`SELECT SUM(rl.qty * i.unit_cost_cents) AS c, COUNT(*) AS n
    FROM recipe_lines rl JOIN ingredients i ON i.id = rl.ingredient_id WHERE rl.variation_id = ?`).get(variationId);
  return r && r.n ? Math.round(r.c) : null;
}

function costOf(variationId) {
  const v = db.prepare("SELECT cost_cents FROM costs WHERE target_type='variation' AND target_id=?").get(variationId);
  if (v) return { cents: v.cost_cents, source: 'entered' };
  const rc = recipeCost(variationId);
  if (rc != null) return { cents: rc, source: 'recipe' };
  const it = db.prepare("SELECT c.cost_cents FROM variations va JOIN costs c ON c.target_type='item' AND c.target_id=va.item_id WHERE va.id=?").get(variationId);
  if (it) return { cents: it.cost_cents, source: 'entered' };
  return null;
}

// Cost to use in calculations: real cost when known, else an assumed food-cost % (flagged as an estimate).
function costOrEstimate(variationId, priceCents, assumedPct) {
  const c = costOf(variationId);
  if (c) return { ...c, estimated: false };
  return { cents: Math.round((priceCents || 0) * assumedPct / 100), source: 'assumed', estimated: true };
}

module.exports = { costOf, costOrEstimate, recipeCost };
