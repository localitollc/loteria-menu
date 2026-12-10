'use strict';
const engine = require('./engine');
const labels = require('./labels');
const combos = require('./combos');
const pricing = require('./pricing');
const { logSync, setMeta, now } = require('../db');
const { bus } = require('../bus');

function recompute(reason = 'manual') {
  const t0 = Date.now();
  const analysis = engine.analyze();
  const l = labels.computeLabels(analysis);
  const c = combos.generateCombos(analysis);
  const p = pricing.generatePricing(analysis);
  setMeta('analytics_computed_at', now());
  logSync('analytics', 'ok', `${analysis.orders} orders → ${l.length} labels, ${c.length} combo ideas, ${p.length} pricing notes (${reason})`, Date.now() - t0);
  bus.emit('menu-changed');
  return { analysis, labels: l, combos: c, pricing: p };
}

module.exports = { recompute, ...engine, ...labels, ...combos, ...pricing };
