'use strict';
// Owner-editable settings (stored in SQLite). Defaults are tuned for Lotería.
const { db, J } = require('./db');

const DEFAULTS = {
  branding: {
    restaurantName: 'Lotería!',
    tagline_en: 'Authentic Mexican Street Food',
    tagline_es: 'Auténtica Comida Callejera Mexicana',
    logoFile: '',            // uploaded logo (data/uploads/...). Empty → Square location logo
    colors: {
      background: '#14110F',
      surface: '#221C18',
      text: '#FFF4E0',
      muted: '#CDBFA8',
      primary: '#E4007C',   // rosa mexicano
      secondary: '#F5A623', // cempasúchil
      accent: '#1FB5AD',    // turquesa
      success: '#2BB673',
      price: '#F5A623',
    },
    fonts: { display: 'Alfa Slab One', heading: 'Barlow Condensed', body: 'Barlow' },
    showPapelPicado: true,
    footer_en: '113 W Innes St · Salisbury, NC · Order at the counter',
    footer_es: '113 W Innes St · Salisbury, NC · Ordena en el mostrador',
    instagram: '@loteria_97',
  },
  display: {
    language: 'both',          // en | es | both | alternate
    slideSeconds: 14,
    screenMode: 'single',     // single = whole menu on one screen + pop-ins | rotate = pages that take turns
    popSeconds: 10,           // single mode: how long a combo/promo pop-in stays
    popGapSeconds: 18,        // single mode: pause between pop-ins
    transition: 'slide',       // slide | fade | none
    soldOutMode: 'badge',      // hide | badge
    showDescriptions: true,
    showModifierChoices: true, // e.g. meat options under tacos
    showLabels: true,
    showCombos: true,
    showFeaturedSlide: true,
    showDrinksSlide: true,
    performance: 'auto', // auto | lite | full
    showJmartSlide: true,
    hiddenCategoryIds: [],
    categoryOrder: [],         // array of category ids; empty = Square order
    layout: 'cards',           // cards | list
    density: 'comfortable',    // comfortable | compact
    priceStyle: 'dollars',     // dollars ($13.99) | plain (13.99)
  },
  hours: {
    // Lotería business hours (from Square). Used for lunch/dinner dayparts.
    lunchStart: '11:00', lunchEnd: '15:00', dinnerStart: '17:00', dinnerEnd: '22:00',
  },
  analytics: {
    windowDays: 90,
    recentDays: 30,
    trendingRecentDays: 7,
    trendingBaselineDays: 28,
    trendingMinRatio: 1.25,
    trendingMinOrders: 8,
    pairMinOrders: 6,
    pairMinLift: 1.1,
    excludeSources: [],                 // e.g. ['DoorDash'] to analyze only in-store traffic
    priceSources: ['Point of Sale', 'Square Online', 'Kiosk'], // in-store channels used for price analysis
  },
  combos: {
    maxDiscountPct: 10,
    minMarginPct: 55,          // never suggest a combo price whose estimated gross margin falls below this
    assumedFoodCostPct: 32,    // used ONLY when you haven't entered a cost (clearly marked as an estimate)
    attachUpliftPts: 8,        // assumed extra attach rate from advertising a combo (percentage points)
    priceEnding: 99,           // .99 / .49 endings
    maxSuggestions: 8,
    autoCreateInSquare: true,  // approving a combo creates it in Square (when Square writes are allowed)
  },
  pricing: {
    targetMarginPct: 65,
    maxIncreasePct: 6,
    roundTo: [49, 99],
  },
  jmart: {
    title_en: 'Visit J-Mart!', title_es: '¡Visita J-Mart!',
    body_en: 'Ramen bar & mini Asian market at 126 W Innes St.',
    body_es: 'Bar de ramen y mini mercado asiático en 126 W Innes St.',
    imageFile: '',
    logoUrl: '/static/img/jmart-logo.png',
    everyNSlides: 6,
  },
  themes: {
    mode: 'calendar',            // calendar = switch by date | fixed = always use `fixed`
    fixed: 'classic',
    fallback: 'classic',         // used on dates the calendar doesn't cover
    calendar: [                  // MM-DD ranges (may wrap over New Year). First match wins. "easter±N" = days from Easter Sunday.
      { theme: 'valentines', from: '02-01', to: '02-14' },
      { theme: 'easter', from: 'easter-14', to: 'easter+1' },
      { theme: 'summer', from: '06-01', to: '08-31' },
      { theme: 'patrias', from: '09-01', to: '09-16' },
      { theme: 'hispanidad', from: '09-17', to: '10-15' },
      { theme: 'halloween', from: '10-16', to: '10-27' },
      { theme: 'muertos', from: '10-28', to: '11-02' },
      { theme: 'fall', from: '11-03', to: '11-30' },
      { theme: 'navidad', from: '12-01', to: '01-06' },
    ],
  },
  music: {
    enabled: true,               // plays only when you have uploaded songs
    mode: 'auto',                // auto = follow the schedule, on = play now, off = paused
    volume: 55,                  // 0–100
    busyVolume: 45,              // volume during busy windows (lunch rush) so staff can hear orders
    busyWindows: [{ days: [2, 3, 4, 5, 6], start: '11:30', end: '13:30' }],
    followBusinessHours: true,   // use Lotería's opening hours from Square as the music schedule
    windows: [{ days: [2, 3, 4, 5, 6], start: '11:00', end: '20:00' }],
    shuffle: true,
    fadeSeconds: 3,
    command: null,
  },
  square: {
    writesEnabled: true,  // kill switch; writes happen only when SQUARE_ALLOW_WRITES=true in Railway/.env
  },
};

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    out[k] = (k in base) ? deepMerge(base[k], over[k]) : over[k];
  }
  return out;
}

function getAll() {
  const rows = db.prepare('SELECT key,value FROM settings').all();
  const stored = {};
  for (const r of rows) stored[r.key] = J(r.value, {});
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = deepMerge(DEFAULTS[k], stored[k] || {});
  return out;
}
function get(section) { return getAll()[section]; }

function update(section, patch) {
  if (!(section in DEFAULTS)) throw new Error('Unknown settings section: ' + section);
  const current = get(section);
  const next = deepMerge(current, patch);
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(section, JSON.stringify(next));
  return next;
}

module.exports = { DEFAULTS, getAll, get, update };
