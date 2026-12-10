'use strict';
// Turns Square item names into stable "product families" + pack sizes.
// Lotería's catalog was restructured in Nov 2026 (e.g. "Tacos / Orden de Tacos (4)" became "4 Tacos"),
// so sales history is grouped by family ("taco") and pack size (4) rather than by catalog id alone.

const NUMBER_WORDS = { single: 1, one: 1, uno: 1, two: 2, dos: 2, three: 3, tres: 3, four: 4, cuatro: 4, five: 5, cinco: 5, six: 6, seis: 6, dozen: 12 };

function stripAccents(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, ''); }

function singular(word) {
  if (word.length <= 3) return word;
  if (/ies$/.test(word)) return word.slice(0, -3) + 'y';
  if (/ales$/.test(word)) return word.slice(0, -2);      // tamales -> tamal
  if (/(ss|us|is)$/.test(word)) return word;
  if (/s$/.test(word)) return word.slice(0, -1);
  return word;
}

function familyOf(itemName) {
  let s = stripAccents(itemName).toLowerCase();
  s = s.replace(/\(.*?\)/g, ' ');            // "(Four per Order)"
  s = s.replace(/^\s*\d+\s*x?\s*/, '');      // "4 Tacos" / "4x Tacos"
  s = s.replace(/[^a-z0-9 ]+/g, ' ').trim().replace(/\s+/g, ' ');
  if (!s) return 'unknown';
  const words = s.split(' ');
  words[words.length - 1] = singular(words[words.length - 1]);
  return words.join(' ');
}

function packFrom(text) {
  const s = stripAccents(text).toLowerCase();
  let m = s.match(/^\s*(\d+)\s+[a-z]/);          // leading number
  if (m) return parseInt(m[1], 10);
  m = s.match(/\((\d+)\)/);                      // "(4)"
  if (m) return parseInt(m[1], 10);
  for (const [w, n] of Object.entries(NUMBER_WORDS)) {
    if (new RegExp(`\\b${w}\\b`).test(s)) return n;
  }
  return null;
}

function packOf(itemName, variationName) {
  return packFrom(itemName) || packFrom(variationName || '') || 1;
}

// aliases: Map("item name|variation name" lowercased, {family, pack_count})
function classify(itemName, variationName, aliases) {
  if (aliases) {
    const k1 = `${String(itemName || '').toLowerCase()}|${String(variationName || '').toLowerCase()}`;
    const k2 = `${String(itemName || '').toLowerCase()}|*`;
    const a = aliases.get(k1) || aliases.get(k2);
    if (a) return { family: a.family, pack: a.pack_count || packOf(itemName, variationName) };
  }
  if (!itemName) return { family: null, pack: 1 };
  return { family: familyOf(itemName), pack: packOf(itemName, variationName) };
}

module.exports = { familyOf, packOf, classify, stripAccents };
