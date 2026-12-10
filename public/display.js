/* Lotería TV display. Runs unattended: auto-scales, rotates, updates itself, and keeps working offline. */
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var SCREEN = (params.get('screen') || 'main').replace(/[^a-z0-9-]/gi, '');
  var PREVIEW = params.get('preview') === '1';
  var START = parseInt(params.get('slide') || '0', 10) || 0; var HOLD = params.get('hold') === '1';
  var CACHE_KEY = 'lm_payload_' + SCREEN;
  // Lite mode: lighter effects for low-power TV boxes (onn, Fire TV, smart-TV browsers).
  var LITE_PARAM = params.get('lite'); var slowFps = false;
  var TV_BOX = /Android/i.test(navigator.userAgent) && !/Mobile/i.test(navigator.userAgent) || /AFT|BRAVIA|SmartTV|Tizen|Web0S|GoogleTV|AndroidTV/i.test(navigator.userAgent);
  function isLite(p) {
    if (LITE_PARAM === '1') return true; if (LITE_PARAM === '0') return false;
    var m = p && p.display && p.display.performance || 'auto';
    if (m === 'lite') return true; if (m === 'full') return false;
    return TV_BOX || slowFps;
  }
  // measure real frame rate for ~5s after start; if the box can't keep up, switch to lite
  (function () { var n = 0, t0 = 0; function tick(t) { if (!t0) t0 = t; n++; if (t - t0 < 5000) requestAnimationFrame(tick); else if (n / ((t - t0) / 1000) < 40) { slowFps = true; if (state.payload && !document.documentElement.classList.contains('lite')) { document.documentElement.classList.add('lite'); if (state.built) { state.built = false; try { build(); } catch (e) {} } } } }
    setTimeout(function () { requestAnimationFrame(tick); }, 4000); })();
  var stage = document.getElementById('stage');
  var state = { payload: null, pending: null, slides: [], index: -1, timer: null, online: navigator.onLine, cycle: 0, lang: 'both', built: false };

  // Colour variants (computed here instead of CSS color-mix so older TV browsers render correctly)
  var MIXES = [['accent', 14, 'a'], ['accent', 55, 'k'], ['primary', 16, 'a'], ['primary', 60, 'k'], ['primary', 70, 'k'], ['primary', 75, 'k'], ['primary', 85, 'k'], ['secondary', 60, 'a'], ['surface', 92, 'a'], ['text', 8, 'a'], ['text', 12, 'a'], ['text', 14, 'a'], ['text', 18, 'a'], ['text', 25, 'a'], ['text', 82, 'b'], ['text', 92, 'b']];

  // ---------------- utilities ----------------
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hexToRgb(h) { h = String(h || '#000').replace('#', ''); if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join(''); var n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function money(c) { if (c == null) return ''; var s = (c / 100).toFixed(2); return (state.payload && state.payload.display.priceStyle === 'plain') ? s : '$' + s; }
  function moneyShort(c) { var s = money(c); return s.replace(/\.00$/, ''); }

  function langMode() { var m = state.payload ? state.payload.display.language : 'both'; return m === 'alternate' ? (state.cycle % 2 ? 'es' : 'en') : m; }
  function P(t) { if (!t) return ''; return state.lang === 'es' ? (t.es || t.en) : (t.en || t.es); }          // primary text
  function S(t) { if (!t || state.lang !== 'both') return ''; return (t.es && t.es.toLowerCase() !== (t.en || '').toLowerCase()) ? t.es : ''; } // secondary (Spanish) line

  function tzNow() {
    var tz = (state.payload && state.payload.timezone) || 'America/New_York';
    var parts = {};
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })
      .formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
    var h = String(parseInt(parts.hour, 10) % 24).padStart(2, '0');
    return { date: parts.year + '-' + parts.month + '-' + parts.day, hm: h + ':' + parts.minute, dow: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday] };
  }
  function pad(t) { if (!t) return t; var p = String(t).split(':'); return String(parseInt(p[0], 10)).padStart(2, '0') + ':' + (p[1] || '00').slice(0, 2); }
  function isActive(w) {
    if (!w) return true;
    var n = tzNow();
    if (w.startDate && n.date < w.startDate) return false;
    if (w.endDate && n.date > w.endDate) return false;
    if (w.days && w.days.length && w.days.indexOf(n.dow) < 0) return false;
    if (w.start && n.hm < pad(w.start)) return false;
    if (w.end && n.hm >= pad(w.end)) return false;
    return true;
  }

  // ---------------- scaling ----------------
  function fit() {
    var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    stage.style.transform = 'scale(' + s + ')';
  }
  window.addEventListener('resize', fit);
  fit();

  // ---------------- theme ----------------
  // Seasonal looks. Built-in: classic, navidad, muertos, patrias. Uploaded packs start from one of them.
  var FESTIVE = {
    navidad: { colors: { background: '#3D0D0D', surface: '#521414', text: '#FFFFFF', muted: '#F6D9B8', primary: '#D21F2B', secondary: '#FFD21F', accent: '#2E9E4F', success: '#2E9E4F', price: '#FFD21F' },
      vars: { title: '#FFD21F', tag: '#E8B05F', tagText: '#3D0D0D', rule: 'rgba(255,210,31,.32)', label: '#FF8F1F', cardBg: 'rgba(20,0,0,.28)', ph1: '#7a1414' },
      particles: 'snow', flybys: ['santa', 'reyes'] },
    muertos: { colors: { background: '#1B0F2E', surface: '#2A1745', text: '#FFFFFF', muted: '#E9D5FF', primary: '#E4007C', secondary: '#FF9F1C', accent: '#8E44AD', success: '#2BB673', price: '#FF9F1C' },
      vars: { title: '#FF9F1C', tag: '#FF9F1C', tagText: '#1B0F2E', rule: 'rgba(255,159,28,.35)', label: '#FF4FA8', cardBg: 'rgba(10,0,25,.35)', ph1: '#4a2470' },
      papel: ['#E4007C', '#FF9F1C', '#8E44AD', '#2BB673', '#00B4D8', '#FFD166'], particles: 'petals', corners: 'ofrenda' },
    valentines: { colors: { background: '#4A0A1E', surface: '#5E1029', text: '#FFFFFF', muted: '#FFD6E0', primary: '#E5383B', secondary: '#FF8FAB', accent: '#FFC2D1', success: '#2BB673', price: '#FF8FAB' },
      vars: { title: '#FF8FAB', tag: '#FFC2D1', tagText: '#4A0A1E', rule: 'rgba(255,143,171,.35)', label: '#FFC2D1', cardBg: 'rgba(40,0,15,.30)', ph1: '#8a1a3a' },
      papel: ['#E5383B', '#FF8FAB', '#FFFFFF', '#FFC2D1'], particles: 'hearts' },
    easter: { colors: { background: '#2E2350', surface: '#3A2D63', text: '#FFFFFF', muted: '#E6DDFF', primary: '#FF8FAB', secondary: '#FFE066', accent: '#B8F2E6', success: '#2BB673', price: '#FFE066' },
      vars: { title: '#FFE066', tag: '#B8F2E6', tagText: '#2E2350', rule: 'rgba(184,242,230,.35)', label: '#FF8FAB', cardBg: 'rgba(20,10,45,.30)', ph1: '#55448a' },
      papel: ['#FFB5C2', '#FFE066', '#B8F2E6', '#C3B1E1', '#A0E7A0'], particles: 'pastel', corners: 'eggs' },
    summer: { colors: { background: '#053B4A', surface: '#0A4D5F', text: '#FFFFFF', muted: '#CFF4FC', primary: '#FF5D73', secondary: '#FFD23F', accent: '#3BCEAC', success: '#2BB673', price: '#FFD23F' },
      vars: { title: '#FFD23F', tag: '#FFD23F', tagText: '#053B4A', rule: 'rgba(255,210,63,.35)', label: '#FF8C42', cardBg: 'rgba(0,25,35,.30)', ph1: '#0f6f86' },
      papel: ['#FF5D73', '#FFD23F', '#3BCEAC', '#FF8C42', '#00B4D8'], corners: 'sun' },
    hispanidad: { colors: { background: '#12263A', surface: '#1A3550', text: '#FFFFFF', muted: '#DCE8F5', primary: '#E63946', secondary: '#F2C14E', accent: '#2A9D8F', success: '#2BB673', price: '#F2C14E' },
      vars: { title: '#F2C14E', tag: '#F2C14E', tagText: '#12263A', rule: 'rgba(242,193,78,.35)', label: '#E63946', cardBg: 'rgba(5,15,30,.30)', ph1: '#244d72' },
      papel: ['#E63946', '#F2C14E', '#2A9D8F', '#FFFFFF', '#0077B6', '#0B8F4E', '#FCBF49'] },
    halloween: { colors: { background: '#140A1F', surface: '#22122F', text: '#FFFFFF', muted: '#E5D4F5', primary: '#7B2CBF', secondary: '#FF7518', accent: '#80B918', success: '#80B918', price: '#FF7518' },
      vars: { title: '#FF7518', tag: '#FF7518', tagText: '#140A1F', rule: 'rgba(255,117,24,.35)', label: '#B983FF', cardBg: 'rgba(5,0,15,.35)', ph1: '#3d1f5c' },
      papel: ['#FF7518', '#7B2CBF', '#80B918', '#1a1a1a'], corners: 'pumpkins', flybys: ['bats'] },
    fall: { colors: { background: '#3B1F0E', surface: '#4D2A14', text: '#FFFFFF', muted: '#F7DFC6', primary: '#C0392B', secondary: '#F4A259', accent: '#8C9A3B', success: '#8C9A3B', price: '#F4A259' },
      vars: { title: '#F4A259', tag: '#F4A259', tagText: '#3B1F0E', rule: 'rgba(244,162,89,.35)', label: '#E9C46A', cardBg: 'rgba(25,10,0,.30)', ph1: '#6e3a18' },
      papel: ['#C0392B', '#F4A259', '#E9C46A', '#8C9A3B', '#A0522D'], particles: 'leaves' },
    patrias: { colors: { background: '#0B3B24', surface: '#0F4D30', text: '#FFFFFF', muted: '#D9F2E3', primary: '#CE1126', secondary: '#FFFFFF', accent: '#E8B05F', success: '#2BB673', price: '#FFFFFF' },
      vars: { title: '#FFFFFF', tag: '#FFFFFF', tagText: '#0B3B24', rule: 'rgba(255,255,255,.35)', label: '#E8B05F', cardBg: 'rgba(0,20,10,.30)', ph1: '#146b42' },
      papel: ['#0B8F4E', '#FFFFFF', '#CE1126'], particles: 'confetti' },
  };
  function inRange(md, from, to) { return from <= to ? (md >= from && md <= to) : (md >= from || md <= to); }
  function easterMD(spec, y) {
    var m = /^easter([+-]\d+)?$/.exec(spec || ''); if (!m) return spec;
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    var h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, mm = Math.floor((a + 11 * h + 22 * l) / 451);
    var mo = Math.floor((h + l - 7 * mm + 114) / 31), da = ((h + l - 7 * mm + 114) % 31) + 1;
    var dt = new Date(Date.UTC(y, mo - 1, da)); dt.setUTCDate(dt.getUTCDate() + parseInt(m[1] || '0', 10));
    return dt.toISOString().slice(5, 10);
  }
  function resolveThemeId(p) {
    var forced = params.get('theme'); if (forced) return forced;
    var th = p.themes; if (!th) return 'classic';
    if (th.mode === 'fixed') return th.fixed || 'classic';
    var today = tzNow().date; var md = today.slice(5); var yr = +today.slice(0, 4);
    for (var i = 0; i < (th.calendar || []).length; i++) { var c = th.calendar[i]; if (c && c.theme && inRange(md, easterMD(c.from, yr), easterMD(c.to, yr))) return c.theme; }
    return th.fallback || 'classic';
  }
  function resolveTheme(p) {
    var id = resolveThemeId(p); var custom = p.themes && p.themes.custom && p.themes.custom[id];
    if (custom) return { id: id, base: custom.base || 'classic', custom: custom, decorations: custom.decorations !== false };
    return { id: FESTIVE[id] || id === 'classic' ? id : 'classic', base: FESTIVE[id] ? id : 'classic', custom: null, decorations: true };
  }
  function applyTheme(p) {
    var t = state.theme = resolveTheme(p);
    var fest = FESTIVE[t.base] || null;
    state.navidad = t.base === 'navidad';
    var c = Object.assign({}, p.branding.colors || {}, fest ? fest.colors : {}, t.custom ? t.custom.colors : {}); var root = document.documentElement.style;
    Object.keys(c).forEach(function (k) { root.setProperty('--' + k, c[k]); });
    if (fest) {
      var v = Object.assign({}, fest.vars, t.custom ? { title: c.title || c.secondary, tag: c.tag || c.price, tagText: c.tagText || c.background } : {});
      root.setProperty('--title', v.title); root.setProperty('--tag', v.tag); root.setProperty('--tag-text', v.tagText); root.setProperty('--rule', v.rule);
      root.setProperty('--label', v.label); root.setProperty('--card-bg', v.cardBg); root.setProperty('--ph1', v.ph1);
    }
    var rgb = {}; ['bg', 'surface', 'text', 'muted', 'primary', 'secondary', 'accent', 'success'].forEach(function (k) { rgb[k] = hexToRgb(c[k === 'bg' ? 'background' : k] || getComputedStyle(document.documentElement).getPropertyValue('--' + k).trim()); });
    root.setProperty('--bg', c.background || '#14110F');
    MIXES.forEach(function (m) {
      var a = rgb[m[0]]; var f = m[1] / 100; var v2;
      if (m[2] === 'a') v2 = 'rgba(' + a.join(',') + ',' + f + ')';
      else { var b = m[2] === 'k' ? [0, 0, 0] : rgb.bg; v2 = 'rgb(' + a.map(function (x, i) { return Math.round(x * f + b[i] * (1 - f)); }).join(',') + ')'; }
      root.setProperty('--' + m[0] + '-' + m[2] + m[1], v2);
    });
    var f = Object.assign({}, p.branding.fonts || {}, fest ? { heading: 'Poppins', body: 'Poppins' } : {}, t.custom ? t.custom.fonts : {});
    if (f.display) root.setProperty('--font-display', "'" + f.display + "', Georgia, serif");
    if (f.heading) root.setProperty('--font-heading', "'" + f.heading + "', 'Arial Narrow', sans-serif");
    if (f.body) root.setProperty('--font-body', "'" + f.body + "', Arial, sans-serif");
    var d = p.display;
    document.documentElement.classList.toggle('lite', isLite(p));
    stage.className = ['t-' + (d.transition || 'slide'), d.density === 'compact' ? 'dense' : '', p.branding.showPapelPicado === false && !fest ? 'no-papel' : '',
      fest ? 'festive theme-' + t.base : 'theme-classic', t.custom ? 'theme-custom' : '', 'lang-' + state.lang].join(' ');
  }

  function papelPicado(colors, list) {
    var cols = list || [colors.primary, colors.secondary, colors.accent, colors.success || '#2BB673', '#8E44AD', '#F25C54'];
    var w = 96, n = Math.ceil(1920 / w) + 1, svg = '<svg viewBox="0 0 1920 58" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg"><path d="M0 4 Q960 14 1920 4" stroke="rgba(255,255,255,.5)" stroke-width="2" fill="none"/>';
    for (var i = 0; i < n; i++) {
      var x = i * w, c = cols[i % cols.length], d = (i % 3) * 0.7;
      svg += '<g class="flag" style="animation-delay:-' + d + 's"><path fill="' + c + '" d="M' + (x + 6) + ' 6 h' + (w - 12) + ' v40 l-' + ((w - 12) / 6) + ' 8 l-' + ((w - 12) / 6) + ' -8 l-' + ((w - 12) / 6) + ' 8 l-' + ((w - 12) / 6) + ' -8 l-' + ((w - 12) / 6) + ' 8 l-' + ((w - 12) / 6) + ' -8z"/>' +
        '<circle cx="' + (x + w / 2) + '" cy="24" r="7" fill="#14110F" opacity=".55"/>' +
        '<path d="M' + (x + w / 2 - 22) + ' 24 l6 -6 l6 6 l-6 6z M' + (x + w / 2 + 10) + ' 24 l6 -6 l6 6 l-6 6z" fill="#14110F" opacity=".55"/>' +
        '<circle cx="' + (x + 20) + '" cy="38" r="3" fill="#14110F" opacity=".5"/><circle cx="' + (x + w - 20) + '" cy="38" r="3" fill="#14110F" opacity=".5"/></g>';
    }
    return svg + '</svg>';
  }

  // Original Christmas decorations (drawn here, no outside images).
  function stringLights() {
    var cols = ['#E53935', '#FFD21F', '#1E88E5', '#2E9E4F', '#FF7043', '#26C6DA'];
    var svg = '<svg viewBox="0 0 1920 58" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg"><path d="M0 6';
    var seg = 160; for (var x = 0; x < 1920; x += seg) svg += ' Q' + (x + seg / 2) + ' 34 ' + (x + seg) + ' 6';
    svg += '" stroke="#1d3b1d" stroke-width="3" fill="none"/>';
    for (var i = 0, n = 0; i < 1920; i += 40, n++) {
      var t = (i % seg) / seg; var y = 6 + 28 * 4 * t * (1 - t) * 0.98; var c = cols[n % cols.length];
      svg += '<g class="bulb" style="animation-delay:-' + ((n * 0.37) % 2.4).toFixed(2) + 's"><rect x="' + (i - 3) + '" y="' + (y - 2) + '" width="6" height="6" rx="1" fill="#2b2b2b"/>' +
        '<ellipse cx="' + i + '" cy="' + (y + 11) + '" rx="6" ry="9" fill="' + c + '"/><ellipse cx="' + (i - 2) + '" cy="' + (y + 8) + '" rx="2" ry="3" fill="#fff" opacity=".6"/></g>';
    }
    return svg + '</svg>';
  }
  function ornament(color, len) {
    return '<svg viewBox="0 0 60 ' + (len + 60) + '" width="60" height="' + (len + 60) + '"><line x1="30" y1="0" x2="30" y2="' + len + '" stroke="#d9c7a3" stroke-width="2"/>' +
      '<rect x="24" y="' + (len - 2) + '" width="12" height="8" rx="2" fill="#c9a24a"/><circle cx="30" cy="' + (len + 26) + '" r="22" fill="' + color + '"/>' +
      '<path d="M12 ' + (len + 22) + ' Q30 ' + (len + 32) + ' 48 ' + (len + 22) + '" stroke="#fff" stroke-opacity=".55" stroke-width="2" fill="none"/>' +
      '<circle cx="22" cy="' + (len + 17) + '" r="5" fill="#fff" opacity=".35"/></svg>';
  }
  function tree() {
    var z = ''; var w = [18, 30, 42, 54]; var y = 30;
    for (var i = 0; i < w.length; i++) { z += '<path d="M' + (70 - w[i]) + ' ' + (y + 26) + ' L70 ' + y + ' L' + (70 + w[i]) + ' ' + (y + 26) + '" stroke="#2E9E4F" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'; y += 18; }
    return '<svg viewBox="0 0 140 140" width="140" height="140"><path d="M70 6 l5 11 12 1 -9 8 3 12 -11 -7 -11 7 3 -12 -9 -8 12 -1z" fill="#E53935"/>' + z +
      '<circle cx="58" cy="62" r="4" fill="#FFD21F"/><circle cx="86" cy="80" r="4" fill="#E53935"/><circle cx="60" cy="98" r="4" fill="#26C6DA"/><circle cx="96" cy="112" r="4" fill="#FFD21F"/>' +
      '<rect x="62" y="114" width="16" height="16" fill="#7a4a2a"/></svg>';
  }
  function gifts() {
    return '<svg viewBox="0 0 130 90" width="130" height="90"><rect x="8" y="34" width="56" height="52" rx="4" fill="#D21F2B"/><rect x="31" y="34" width="10" height="52" fill="#FFD21F"/><rect x="4" y="26" width="64" height="12" rx="3" fill="#E53935"/>' +
      '<path d="M36 26 C24 8 12 18 34 26 M36 26 C48 8 60 18 38 26" stroke="#FFD21F" stroke-width="5" fill="none"/>' +
      '<rect x="70" y="48" width="52" height="38" rx="4" fill="#2E9E4F"/><rect x="91" y="48" width="9" height="38" fill="#fff"/><rect x="66" y="42" width="60" height="10" rx="3" fill="#3CB35F"/></svg>';
  }
  // Santa's sleigh (dark silhouette) and the Three Wise Men following the star (gold silhouette). Original drawings.
  function reindeer(x) {
    return '<g transform="translate(' + x + ',0)">' +
      '<ellipse cx="0" cy="40" rx="26" ry="11"/>' +
      '<path d="M-20 38 Q-30 22 -34 14 L-40 12 Q-46 12 -46 16 L-38 20 Q-32 30 -24 42Z"/>' +
      '<path d="M-38 12 l-6 -12 M-41 7 l-8 -4 M-36 11 l2 -12 M-35 6 l6 -5" stroke-width="3" fill="none" stroke-linecap="round"/>' +
      '<g class="legs-a"><path d="M-16 46 l-10 16 M-10 46 l-4 18" stroke-width="5" stroke-linecap="round"/></g>' +
      '<g class="legs-b"><path d="M14 46 l10 14 M20 44 l16 10" stroke-width="5" stroke-linecap="round"/></g>' +
      '<path d="M24 36 l10 -6" stroke-width="4" stroke-linecap="round"/></g>';
  }
  function santaSvg() {
    return '<svg viewBox="0 0 560 110" width="560" height="110" class="sil santa">' +
      '<g fill="#140404" stroke="#140404">' + reindeer(40) + reindeer(130) + reindeer(220) +
      '<path d="M66 42 L300 58" stroke-width="2" fill="none"/>' +
      // sleigh
      '<path d="M300 50 Q300 92 360 92 L470 92 Q492 92 500 76 L492 74 Q486 84 470 84 L360 84 Q316 84 316 50Z"/>' +
      '<path d="M330 40 L470 40 Q488 40 490 58 L486 80 L340 80 Q326 80 326 62Z"/>' +
      // Santa + sack
      '<circle cx="420" cy="20" r="11"/><path d="M410 14 L432 6 L446 18 L434 14Z"/><circle cx="447" cy="19" r="4"/>' +
      '<path d="M400 44 Q404 26 420 28 Q438 28 442 44Z"/><path d="M398 34 L372 40" stroke-width="6" stroke-linecap="round"/>' +
      '<path d="M446 42 Q450 10 474 16 Q494 22 486 44Z"/>' +
      '</g></svg>';
  }
  function reyesSvg() {
    function camel(x, crown) {
      return '<g transform="translate(' + x + ',0)">' +
        '<path d="M0 70 Q6 44 26 46 Q34 30 46 42 Q56 30 66 46 Q78 48 82 62 L84 72 Z"/>' +
        '<path d="M80 60 Q90 40 92 26 Q94 16 104 16 L112 20 L108 24 L100 24 Q98 40 92 64Z"/>' +
        '<g class="legs-a"><path d="M14 70 l-4 30 M30 70 l2 30" stroke-width="5" stroke-linecap="round"/></g>' +
        '<g class="legs-b"><path d="M64 70 l6 30 M78 70 l-2 30" stroke-width="5" stroke-linecap="round"/></g>' +
        '<path d="M2 66 q-10 6 -8 18" stroke-width="3" fill="none"/>' +
        // rider: robe, head, crown
        '<path d="M34 46 L44 6 L58 46Z"/><circle cx="47" cy="2" r="7"/>' +
        (crown ? '<path d="M39 -4 L41 -14 L45 -8 L48 -16 L51 -8 L55 -14 L56 -4Z"/>' : '<path d="M38 -3 Q47 -16 57 -3Z"/>') +
        '<path d="M38 40 q-8 -14 -2 -24" stroke-width="4" fill="none"/></g>';
    }
    return '<svg viewBox="-20 -30 640 140" width="640" height="140" class="sil reyes">' +
      '<g fill="#E8B05F" stroke="#E8B05F">' + camel(0, true) + camel(150, false) + camel(300, true) + '</g>' +
      '<g class="star"><path d="M560 6 l9 20 22 2 -17 14 5 22 -19 -12 -19 12 5 -22 -17 -14 22 -2z" fill="#FFE680"/>' +
      '<path d="M556 30 L470 50" stroke="#FFE680" stroke-width="3" stroke-opacity=".5"/></g></svg>';
  }
  var flyTimer = null;
  function batsSvg() {
    var bat = function (x, y, s) { return '<g transform="translate(' + x + ',' + y + ') scale(' + s + ')"><path class="wing" d="M0 0 q-14 -16 -34 -10 q8 4 6 12 q-8 -4 -14 2 q12 2 16 10 q10 -6 26 -2z"/><path class="wing r" d="M0 0 q14 -16 34 -10 q-8 4 -6 12 q8 -4 14 2 q-12 2 -16 10 q-10 -6 -26 -2z"/><ellipse cx="0" cy="4" rx="6" ry="9"/><path d="M-4 -4 l-2 -7 4 3z M4 -4 l2 -7 -4 3z"/></g>'; };
    return '<svg viewBox="0 0 420 110" width="420" height="110" class="sil bats"><g fill="#0a0410">' + bat(50, 50, 1) + bat(150, 28, 0.7) + bat(240, 62, 0.85) + bat(330, 34, 0.6) + '</g></svg>';
  }
  function startFlybys(host, kinds) {
    clearTimeout(flyTimer);
    var order = kinds || ['santa', 'reyes'], k = 0;
    function run() {
      if (!document.body.contains(host)) return;
      var kind = order[k++ % order.length];
      var el2 = el('div', 'flyby ' + kind, kind === 'santa' ? santaSvg() : kind === 'bats' ? batsSvg() : reyesSvg());
      host.appendChild(el2);
      el2.addEventListener('animationend', function (e) { if (e.target === el2) el2.remove(); });
      flyTimer = setTimeout(run, 30000);
    }
    flyTimer = setTimeout(run, 3000);
  }

  var snowRAF = null;
  // Falling particles: snow (Navidad), marigold petals (Muertos), tricolor confetti (Patrias).
  function startSnow(canvas, kind) {
    cancelAnimationFrame(snowRAF);
    var ctx = canvas.getContext('2d'); if (!ctx) return;
    kind = kind || 'snow';
    var cols = kind === 'petals' ? ['#FF9F1C', '#FFB703', '#F77F00', '#E4007C'] : kind === 'confetti' ? ['#CE1126', '#FFFFFF', '#2BB673', '#E8B05F']
      : kind === 'hearts' ? ['#FF8FAB', '#E5383B', '#FFC2D1', '#FFFFFF'] : kind === 'leaves' ? ['#C0392B', '#F4A259', '#E9C46A', '#A0522D', '#8C9A3B']
      : kind === 'pastel' ? ['#FFB5C2', '#FFE066', '#B8F2E6', '#C3B1E1', '#A0E7A0'] : ['rgba(255,255,255,.88)'];
    var LITE = document.documentElement.classList.contains('lite');
    var n = kind === 'snow' ? 95 : kind === 'hearts' || kind === 'leaves' ? 34 : 60; if (LITE) n = Math.round(n * 0.45);
    var STEP = LITE ? 66 : 33;
    var flakes = []; for (var i = 0; i < n; i++) { var big = Math.random() < 0.25; flakes.push({ x: Math.random() * 1920, y: Math.random() * 1080, r: big ? 5 + Math.random() * 5 : 1.8 + Math.random() * 3, v: big ? 0.9 + Math.random() * 0.8 : 0.5 + Math.random() * 0.8, p: Math.random() * 6.28, a: Math.random() * 6.28, c: cols[i % cols.length] }); }
    var last = 0;
    function frame(t) {
      snowRAF = requestAnimationFrame(frame);
      if (t - last < STEP) return; last = t; // ~30 fps keeps streaming boxes cool
      ctx.clearRect(0, 0, 1920, 1080);
      if (kind === 'snow') ctx.fillStyle = cols[0], ctx.beginPath();
      for (var k = 0; k < flakes.length; k++) {
        var f = flakes[k]; f.y += f.v; f.p += 0.01; f.a += 0.03; f.x += Math.sin(f.p) * 0.4;
        if (f.y > 1090) { f.y = -10; f.x = Math.random() * 1920; }
        if (kind === 'snow') { ctx.moveTo(f.x + f.r, f.y); ctx.arc(f.x, f.y, f.r, 0, 6.283); }
        else {
          ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.a); ctx.fillStyle = f.c; ctx.globalAlpha = 0.85;
          if (kind === 'petals') { ctx.beginPath(); ctx.ellipse(0, 0, f.r + 2, (f.r + 2) * 0.45, 0, 0, 6.283); ctx.fill(); }
          else if (kind === 'hearts') { var z = f.r + 3; ctx.rotate(-f.a + Math.sin(f.p) * 0.4); ctx.beginPath(); ctx.moveTo(0, z * 0.3); ctx.bezierCurveTo(0, 0, -z, 0, -z, z * 0.3); ctx.bezierCurveTo(-z, z * 0.8, 0, z * 1.1, 0, z * 1.4); ctx.bezierCurveTo(0, z * 1.1, z, z * 0.8, z, z * 0.3); ctx.bezierCurveTo(z, 0, 0, 0, 0, z * 0.3); ctx.fill(); }
          else if (kind === 'leaves') { var L = f.r + 6; ctx.beginPath(); ctx.moveTo(0, -L); ctx.quadraticCurveTo(L * 0.8, 0, 0, L); ctx.quadraticCurveTo(-L * 0.8, 0, 0, -L); ctx.fill(); ctx.strokeStyle = 'rgba(60,30,10,.6)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, -L); ctx.lineTo(0, L + 3); ctx.stroke(); }
          else if (kind === 'pastel') { ctx.beginPath(); ctx.arc(0, 0, f.r * 0.8, 0, 6.283); ctx.fill(); }
          else ctx.fillRect(-f.r, -f.r * 0.4, f.r * 2, f.r * 0.8);
          ctx.restore();
        }
      }
      if (kind === 'snow') ctx.fill();
    }
    snowRAF = requestAnimationFrame(frame);
  }
  function marigolds(n) {
    var svg = '<svg viewBox="0 0 220 120" width="220" height="120">';
    var spots = [[40, 80, 30], [100, 70, 36], [165, 84, 28], [70, 40, 22], [140, 36, 24]].slice(0, n || 5);
    spots.forEach(function (sp, i) {
      for (var r = 0; r < 12; r++) { var an = r / 12 * 6.283; svg += '<circle cx="' + (sp[0] + Math.cos(an) * sp[2] * 0.55).toFixed(1) + '" cy="' + (sp[1] + Math.sin(an) * sp[2] * 0.55).toFixed(1) + '" r="' + (sp[2] * 0.45).toFixed(1) + '" fill="' + (i % 2 ? '#F77F00' : '#FF9F1C') + '"/>'; }
      svg += '<circle cx="' + sp[0] + '" cy="' + sp[1] + '" r="' + (sp[2] * 0.35) + '" fill="#FFB703"/>';
    });
    return svg + '</svg>';
  }
  function eggs() {
    var e = function (x, y, c1, c2, rot) { return '<g transform="translate(' + x + ',' + y + ') rotate(' + rot + ')"><ellipse rx="22" ry="29" fill="' + c1 + '"/><path d="M-21 -4 q7 -7 14 0 t14 0 t14 0" stroke="' + c2 + '" stroke-width="4" fill="none"/><path d="M-20 10 h40" stroke="' + c2 + '" stroke-width="3" stroke-dasharray="4 4"/></g>'; };
    return '<svg viewBox="0 0 170 90" width="170" height="90">' + e(30, 56, '#FFB5C2', '#FFFFFF', -12) + e(82, 52, '#B8F2E6', '#C3B1E1', 6) + e(134, 58, '#FFE066', '#FF8FAB', 14) + '</svg>';
  }
  function sun() {
    var r = ''; for (var i = 0; i < 12; i++) { var a = i / 12 * 6.283; r += '<line x1="' + (60 + Math.cos(a) * 34).toFixed(1) + '" y1="' + (60 + Math.sin(a) * 34).toFixed(1) + '" x2="' + (60 + Math.cos(a) * 52).toFixed(1) + '" y2="' + (60 + Math.sin(a) * 52).toFixed(1) + '" stroke="#FFD23F" stroke-width="6" stroke-linecap="round"/>'; }
    return '<svg viewBox="0 0 120 120" width="120" height="120"><g class="spin">' + r + '</g><circle cx="60" cy="60" r="27" fill="#FFD23F"/><circle cx="51" cy="56" r="3" fill="#053B4A"/><circle cx="69" cy="56" r="3" fill="#053B4A"/><path d="M50 67 q10 9 20 0" stroke="#053B4A" stroke-width="3" fill="none" stroke-linecap="round"/></svg>';
  }
  function pumpkins() {
    var pk = function (x, s, face) { return '<g transform="translate(' + x + ',0) scale(' + s + ')"><ellipse cx="0" cy="62" rx="34" ry="28" fill="#FF7518"/><ellipse cx="0" cy="62" rx="14" ry="28" fill="#F06A0C"/><rect x="-4" y="26" width="8" height="12" rx="2" fill="#4b7a1e"/>' +
      (face ? '<path class="glow" d="M-16 54 l6 -8 6 8z M4 54 l6 -8 6 8z M-16 70 q16 12 32 0 l-6 2 -4 -4 -4 4 -4 -4 -4 4 -4 -4z" fill="#FFE066"/>' : '') + '</g>'; };
    return '<svg viewBox="-40 0 200 100" width="200" height="100">' + pk(0, 1, true) + pk(80, 0.75, false) + '</svg>';
  }
  function candles() {
    return '<svg viewBox="0 0 120 110" width="120" height="110"><g class="flame-g"><path class="flame" d="M30 20 q8 12 0 22 q-8 -10 0 -22z" fill="#FFD166"/><path class="flame" d="M74 8 q9 14 0 26 q-9 -12 0 -26z" fill="#FFD166"/></g>' +
      '<rect x="22" y="44" width="16" height="60" rx="3" fill="#F8F1E5"/><rect x="65" y="36" width="18" height="70" rx="3" fill="#F8F1E5"/></svg>';
  }

  // ---------------- card rendering ----------------
  function photo(card) {
    var box = el('div', 'photo');
    if (card.image) {
      var img = el('img'); img.alt = ''; img.decoding = 'async'; img.src = card.image;
      img.onerror = function () { box.innerHTML = '<div class="ph">' + esc(P(card.name).charAt(0)) + '</div>'; };
      box.appendChild(img);
    } else box.innerHTML = '<div class="ph">' + esc(P(card.name).charAt(0)) + '</div>';
    return box;
  }
  function activeLabel(card) {
    if (!state.payload.display.showLabels) return null;
    for (var i = 0; i < (card.labels || []).length; i++) if (isActive(card.labels[i].when)) return card.labels[i];
    return null;
  }
  function badge(l) {
    var b = el('div', 'badge k-' + l.key);
    var es = S(l.text);
    b.innerHTML = esc(P(l.text)) + (es ? ' <span class="es">· ' + esc(es) + '</span>' : '');
    return b;
  }
  function compress(labels) {
    // "Guava Jarrito · Mandarin Jarrito · Mango Jarrito · Piña" -> "Jarrito: Guava, Mandarin, Mango · Piña"
    var parts = labels.split(' · '); if (parts.length < 3) return labels;
    var last = {}; parts.forEach(function (p) { var w = p.split(' '); if (w.length > 1) { var k = w[w.length - 1]; (last[k] = last[k] || []).push(w.slice(0, -1).join(' ')); } });
    var key = Object.keys(last).sort(function (a, b) { return last[b].length - last[a].length; })[0];
    if (!key || last[key].length < 2 || !/^[A-Za-zÀ-ÿ]{4,}$/.test(key)) return labels;
    var rest = parts.filter(function (p) { return !(p.split(' ').length > 1 && p.split(' ').slice(-1)[0] === key); });
    return key + ': ' + last[key].join(', ') + (rest.length ? ' · ' + rest.join(' · ') : '');
  }

  function renderCard(card) {
    var d = state.payload.display;
    var c = el('div', 'card enter' + (card.soldOut ? ' sold-out' : '') + (card.image ? '' : ' no-photo'));
    var lab = card.soldOut ? null : activeLabel(card);
    if (lab) { c.appendChild(badge(lab)); c.classList.add('has-badge'); }
    if (card.image) c.appendChild(photo(card));
    var info = el('div', 'info');
    var row = el('div', 'name-row');
    row.appendChild(el('div', 'name', esc(P(card.name))));
    var single = !card.isPack && card.prices.length === 1;
    if (single) row.appendChild(el('div', 'price-solo', esc(money(card.prices[0].cents))));
    info.appendChild(row);
    var es = S(card.name); if (es) info.appendChild(el('div', 'name-es', esc(es)));
    if (lab && lab.key === 'perfect_pairing' && lab.partner) info.appendChild(el('div', 'pair-note', esc(P(state.payload.ui.pairsWith)) + ' ' + esc(P(lab.partner))));
    if (d.showDescriptions && P(card.desc)) info.appendChild(el('div', 'desc', esc(P(card.desc))));
    if (single && card.prices[0].options) {
      info.appendChild(el('div', 'opts', card.prices[0].options.map(function (o) { return '<span class="' + (o.soldOut ? 'so' : '') + '">' + esc(P(o)) + '</span>'; }).join(' · ')));
    }
    c.appendChild(info);

    if (card.isPack) {
      var lad = el('div', 'ladder');
      card.prices.forEach(function (p) { lad.appendChild(el('div', 'chip' + (p.soldOut ? ' so' : ''), '<span class="q">' + esc(p.qty) + (card.unitWord && P(card.unitWord).length <= 8 ? ' ' + esc(p.qty === 1 ? singular(P(card.unitWord)) : P(card.unitWord)) : '') + '</span><span class="p">' + esc(money(p.cents)) + '</span>')); });
      c.appendChild(lad);
    } else if (!single) {
      var long = card.prices.some(function (p) { return p.label && P(p.label).length > 20; });
      var rows = el('div', 'rows'); if (long) rows.style.gridTemplateColumns = '1fr';
      card.prices.forEach(function (p) {
        var label = p.label ? compress(P(p.label)) : '';
        rows.appendChild(el('div', 'r' + (p.soldOut ? ' so' : ''), '<span>' + esc(label) + '</span><span class="lead"></span><span class="p">' + esc(money(p.cents)) + '</span>'));
      });
      c.appendChild(rows);
    }
    if (d.showModifierChoices && card.choices && sig(card.choices) !== state.footerChoices) {
      var ch = el('div', 'choices');
      ch.innerHTML = '<b>' + esc(P(card.choices.title)) + '</b>' + card.choices.options.map(function (o) {
        return '<span class="' + (o.soldOut ? 'so' : '') + '">' + esc(o.name) + (o.extraCents ? ' <em>+' + esc(moneyShort(o.extraCents)) + '</em>' : '') + '</span>';
      }).join(' · ');
      c.appendChild(ch);
    }
    if (card.soldOut) c.appendChild(el('div', 'stamp', esc(P(state.payload.ui.soldOut))));
    return c;
  }
  function singular(w) { w = String(w || ''); return /ales$/.test(w) ? w.slice(0, -2) : w.replace(/s$/, ''); }
  function sig(ch) { return ch.options.map(function (o) { return o.name; }).join('|'); }

  function catHead(cat, n, cont) {
    var h = el('div', 'cat-head enter');
    var es = S(cat.name);
    h.innerHTML = '<span class="cat-no">' + String(n).padStart(2, '0') + '</span><span class="cat-name">' + esc(P(cat.name)) + '</span>' +
      (es ? '<span class="cat-es">' + esc(es) + '</span>' : '') + (cont ? '<span class="cat-cont">(cont.)</span>' : '');
    return h;
  }

  // ---------------- menu packing (no scrolling: overflow becomes another slide) ----------------
  // Each category becomes a block; blocks are placed first-fit into 3 columns so gaps get filled,
  // and anything that doesn't fit flows onto another menu slide.
  function packMenu(container) {
    var p = state.payload; var pages = [];
    var probe = el('div', 'slide active'); probe.style.visibility = 'hidden'; probe.style.transition = 'none'; probe.style.transform = 'none';
    var cols = el('div', 'cols'); probe.appendChild(cols); var mcol = el('div', 'col'); cols.appendChild(mcol); cols.appendChild(el('div', 'col')); cols.appendChild(el('div', 'col'));
    container.appendChild(probe);
    var avail = cols.clientHeight; mcol.style.height = 'auto'; mcol.style.alignSelf = 'start';
    var gap = parseFloat(getComputedStyle(mcol).rowGap || getComputedStyle(mcol).gap) || 16;
    function measure(nodes) { mcol.innerHTML = ''; nodes.forEach(function (n) { mcol.appendChild(n); }); var h = mcol.offsetHeight; mcol.innerHTML = ''; return h; }

    // 1) build blocks (split oversize categories)
    var blocks = [];
    p.categories.forEach(function (cat, ci) {
      var cards = cat.cardIds.map(function (id) { return p.cards[id]; }).filter(Boolean);
      if (!cards.length) return;
      var cur = [catHead(cat, ci + 1, false)];
      cards.forEach(function (card) {
        var node = renderCard(card);
        if (measure(cur.concat(node)) > avail && cur.length > 1) { blocks.push(cur); cur = [catHead(cat, ci + 1, true)]; }
        cur.push(node);
      });
      blocks.push(cur);
    });
    blocks = blocks.map(function (nodes, order) { return { nodes: nodes, h: measure(nodes), order: order }; });
    if (params.get('debug')) console.log('pack avail=' + avail + ' gap=' + gap + ' blocks=' + blocks.map(function (b) { return b.h; }).join(','));

    // 2) first-fit into columns, page by page
    var queue = blocks.slice();
    while (queue.length) {
      var page = { cols: [[], [], []], blocks: [[], [], []], avail: avail, gap: gap };
      for (var c = 0; c < 3 && queue.length; c++) {
        var used = 0;
        for (var i = 0; i < queue.length; i++) {
          var b = queue[i]; var need = b.h + (used ? gap : 0);
          if (used + need <= avail || (used === 0)) { page.cols[c] = page.cols[c].concat(b.nodes); page.blocks[c].push(b); used += need; queue.splice(i, 1); i--; }
          // keep continuation blocks right after their first part
          if (used && i >= 0 && queue[i + 1] && queue[i + 1].order === b.order + 1 && b.nodes[0].querySelector('.cat-cont') === null) { /* natural order */ }
        }
      }
      pages.push(page);
    }
    container.removeChild(probe);
    var last = queueLoad(pages[pages.length - 1]);
    pages.lastLoad = last / (3 * avail);
    return pages;
  }

  function queueLoad(page) { var h = 0; if (!page) return 0; page.cols.forEach(function (c) { c.forEach(function (n) { h += n.offsetHeight || 0; }); }); return h; }

  // Pack the menu; if the last page would be nearly empty, try the compact layout and keep it when it saves a slide.
  function packAdaptive(host) {
    var pages = packMenu(host);
    if (state.payload.display.density !== 'compact' && pages.length > 1) {
      stage.classList.add('dense');
      var dense = packMenu(host);
      if (dense.length < pages.length) return dense;
      stage.classList.remove('dense');
      pages = packMenu(host);
    }
    return pages;
  }

  // ---------------- slide builders ----------------
  // Spread a page's category blocks evenly over the 3 columns (keeping their order), so short pages don't leave one tall column and empty space.
  function balance(page) {
    if (!page.blocks) return page.cols;
    var flat = [].concat(page.blocks[0], page.blocks[1], page.blocks[2]); var n = flat.length; if (n < 2) return page.cols;
    var g = page.gap || 16;
    function h(a, b) { var t = 0; for (var k = a; k < b; k++) t += flat[k].h + (k > a ? g : 0); return t; }
    var best = null;
    for (var x = 0; x <= n; x++) for (var y = x; y <= n; y++) {
      var m = Math.max(h(0, x), h(x, y), h(y, n));
      var empties = (x === 0) + (y === x) + (y === n);
      var score = m + empties * 0.5; // prefer using every column when it costs nothing
      if (!best || score < best.s) best = { s: score, x: x, y: y };
    }
    var groups = [flat.slice(0, best.x), flat.slice(best.x, best.y), flat.slice(best.y)];
    return groups.map(function (gr) { return [].concat.apply([], gr.map(function (b) { return b.nodes; })); });
  }
  // After a menu page is on screen, grow it (CSS zoom) until its tallest column fills the space: bigger lettering on short pages.
  function fitMenuSlide(s) {
    var cols = s.querySelector('.cols'); if (!cols) return;
    cols.classList.add('measuring');
    try { fitZoom(cols); } finally { cols.classList.remove('measuring'); cols.classList.add('fill'); }
  }
  function fitZoom(cols) {
    if (!('zoom' in cols.style)) return;
    var maxZ = 1.6;
    function reset() { cols.style.zoom = ''; }
    reset();
    var box0 = cols.getBoundingClientRect(); var top = box0.top, avail = box0.height; // measured unzoomed, in screen units
    function bottom() { var w = 0; Array.prototype.forEach.call(cols.children, function (col) { var last = col.lastElementChild; if (last) w = Math.max(w, last.getBoundingClientRect().bottom - top); }); return w; }
    var base = bottom(); if (!base) return;
    if (base > avail + 1) { // too tall (one-screen mode): shrink until everything fits
      var lo2 = 0.4, hi2 = 1; for (var q = 0; q < 8; q++) { var md = (lo2 + hi2) / 2; if (fits(md)) lo2 = md; else hi2 = md; }
      cols.style.zoom = Math.floor(lo2 * 100) / 100; if (params.get('debug')) console.log('menu zoom (shrink)', cols.style.zoom); return;
    }
    if (base >= avail - 4) return; // page already full
    function wide() { var bad = false; Array.prototype.forEach.call(cols.querySelectorAll('.card .rows, .card .ladder, .card .name-row, .card .r'), function (e) { if (e.scrollWidth > e.clientWidth + 2) bad = true; }); return bad; }
    function fits(z) { cols.style.zoom = z; return bottom() <= avail + 1 && cols.scrollWidth <= cols.clientWidth + 2 && !wide(); }
    var lo = 1, hi = Math.min(maxZ, avail / base * 1.02);
    if (fits(hi)) lo = hi; else for (var k = 0; k < 7; k++) { var mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    lo = Math.floor(lo * 100) / 100;
    if (lo < 1.03) return reset();
    fits(lo);
    if (params.get('debug')) console.log('menu zoom', lo);
  }
  if (params.get('debug')) window.__fitMenu = function (s) { s.querySelector('.cols').classList.remove('fill'); fitMenuSlide(s); };
  // Split blocks (in order) into n columns with the smallest possible tallest column.
  function balanceN(blocks, n, g) {
    var m = blocks.length; if (!m) return [];
    var pre = [0]; blocks.forEach(function (b, k) { pre.push(pre[k] + b.h); });
    function h(a, b) { return b <= a ? 0 : pre[b] - pre[a] + g * (b - a - 1); }
    var INF = 1e15, best = [], cut = [];
    for (var c = 0; c <= n; c++) { best.push(new Array(m + 1).fill(INF)); cut.push(new Array(m + 1).fill(0)); }
    best[0][0] = 0;
    for (c = 1; c <= n; c++) for (var j = 0; j <= m; j++) for (var i = 0; i <= j; i++) {
      var v = Math.max(best[c - 1][i], h(i, j)); if (v < best[c][j]) { best[c][j] = v; cut[c][j] = i; }
    }
    var groups = [], end = m; for (c = n; c >= 1; c--) { var st = cut[c][end]; groups.unshift(blocks.slice(st, end)); end = st; }
    return groups.map(function (gr) { return [].concat.apply([], gr.map(function (b) { return b.nodes; })); });
  }
  function singleMenuSlide(pages, ncols) {
    var blocks = []; pages.forEach(function (pg) { (pg.blocks || []).forEach(function (cb) { blocks = blocks.concat(cb); }); });
    var g = (pages[0] && pages[0].gap) || 16;
    var s = el('div', 'slide single-menu'); var cols = el('div', 'cols'); cols.style.gridTemplateColumns = 'repeat(' + ncols + ', minmax(0, 1fr))'; var i = 0;
    balanceN(blocks, ncols, g).forEach(function (list) { var col = el('div', 'col'); list.forEach(function (n) { n.style.setProperty('--i', i++); col.appendChild(n); }); cols.appendChild(col); });
    s.appendChild(cols);
    return { el: s, title: { en: 'Menu', es: 'Menú' }, kind: 'menu' };
  }
  function menuSlide(page) {
    var s = el('div', 'slide'); var cols = el('div', 'cols'); var i = 0;
    balance(page).forEach(function (list) { var col = el('div', 'col'); list.forEach(function (n) { n.style.setProperty('--i', i++); col.appendChild(n); }); cols.appendChild(col); });
    s.appendChild(cols);
    return { el: s, title: { en: 'Menu', es: 'Menú' }, kind: 'menu' };
  }
  function minPrice(card) { return Math.min.apply(null, card.prices.map(function (p) { return p.cents; })); }
  function favoritesSlide(def) {
    var p = state.payload; var cards = def.cardIds.map(function (id) { return p.cards[id]; }).filter(function (c) { return c && !c.soldOut; });
    if (cards.length < 2) return null;
    var s = el('div', 'slide'); var g = el('div', 'fav-grid'); g.style.gridTemplateColumns = 'repeat(' + cards.length + ', 1fr)';
    cards.forEach(function (c, i) {
      var f = el('div', 'fav enter'); f.style.setProperty('--i', i);
      var lab = activeLabel(c);
      var img = el('div', 'img'); var ph = '<div class="ph">' + esc(P(c.name).charAt(0)) + '</div>';
      if (c.image) { var im = el('img'); im.src = c.image; im.alt = ''; im.onerror = function () { img.innerHTML = ph; }; img.appendChild(im); } else img.innerHTML = ph;
      f.appendChild(img); if (lab) f.appendChild(badge(lab));
      var from = c.isPack || c.prices.length > 1;
      var es = S(c.name);
      f.appendChild(el('div', 'body', '<div><div class="nm">' + esc(P(c.name)) + (es ? '<span class="es">' + esc(es) + '</span>' : '') + '</div></div>' +
        '<div class="pr">' + (from ? '<small>' + (state.lang === 'es' ? 'desde' : 'from') + '</small>' : '') + esc(money(minPrice(c))) + '</div>'));
      g.appendChild(f);
    });
    s.appendChild(g);
    return { el: s, title: def.title, kind: 'favorites' };
  }
  function drinksSlide(def) {
    var p = state.payload; var cards = def.cardIds.map(function (id) { return p.cards[id]; }).filter(function (c) { return c && !c.soldOut; });
    if (!cards.length) return null;
    var s = el('div', 'slide drinks-slide');
    var hes = S(def.headline);
    s.appendChild(el('div', 'drinks-head enter', '<h2>' + esc(P(def.headline)) + '</h2>' + (hes ? '<div class="es">' + esc(hes) + '</div>' : '')));
    var g = el('div', 'fav-grid drinks-grid'); g.style.gridTemplateColumns = 'repeat(' + cards.length + ', 1fr)';
    cards.forEach(function (c, i) {
      var f = el('div', 'fav enter'); f.style.setProperty('--i', i);
      var img = el('div', 'img'); var ph = '<div class="ph">' + esc(P(c.name).charAt(0)) + '</div>';
      if (c.image) { var im = el('img'); im.src = c.image; im.alt = ''; im.onerror = function () { img.innerHTML = ph; }; img.appendChild(im); } else img.innerHTML = ph;
      f.appendChild(img);
      var flav = c.prices.length > 1 ? c.prices.filter(function (x) { return !x.soldOut; }).map(function (x) { return P(x.label || x.name || ''); }).filter(Boolean).join(' · ') : '';
      var es = S(c.name);
      f.appendChild(el('div', 'body', '<div><div class="nm">' + esc(P(c.name)) + (es ? '<span class="es">' + esc(es) + '</span>' : '') + '</div>' + (flav ? '<div class="flav">' + esc(flav) + '</div>' : '') + '</div>' +
        '<div class="pr">' + esc(money(minPrice(c))) + '</div>'));
      g.appendChild(f);
    });
    s.appendChild(g);
    return { el: s, title: def.title, kind: 'drinks' };
  }
  function dealBadge(b) {
    return '<svg class="deal-badge" viewBox="0 0 400 400" aria-hidden="true">' +
      '<polygon points="' + (function () { var pts = []; for (var i = 0; i < 48; i++) { var r = i % 2 ? 172 : 196, a = Math.PI * 2 * i / 48; pts.push((200 + r * Math.cos(a)).toFixed(1) + ',' + (200 + r * Math.sin(a)).toFixed(1)); } return pts.join(' '); })() + '" fill="var(--secondary)"/>' +
      '<circle cx="200" cy="200" r="150" fill="none" stroke="var(--bg)" stroke-width="6" stroke-dasharray="4 12" stroke-linecap="round"/>' +
      '<text x="200" y="215" text-anchor="middle" font-size="' + (b.big.length > 3 ? 104 : b.big.length > 2 ? 128 : 150) + '" font-weight="900" fill="var(--bg)" font-family="var(--font-heading)">' + esc(b.big) + '</text>' +
      '<text x="200" y="285" text-anchor="middle" font-size="' + (P(b.small).length > 5 ? 40 : 60) + '" font-weight="800" letter-spacing="6" fill="var(--bg)" font-family="var(--font-heading)">' + esc(P(b.small)) + '</text></svg>';
  }
  function combosSlide(def) {
    var s = el('div', 'slide'); var g = el('div', 'combo-grid'); g.style.gridTemplateColumns = 'repeat(' + def.combos.length + ', 1fr)';
    def.combos.forEach(function (c, i) {
      var box = el('div', 'combo enter'); box.style.setProperty('--i', i);
      var pics = el('div', 'pics');
      c.images.slice(0, 2).forEach(function (src) { var im = el('img'); im.src = src; im.alt = ''; im.onerror = function () { im.style.visibility = 'hidden'; }; pics.appendChild(im); });
      pics.appendChild(el('div', 'plus', '+'));
      box.appendChild(pics);
      var es = S(c.name);
      var save = c.saveCents > 0 ? '<span class="was">' + esc(money(c.normalCents)) + '</span><span class="save">' + esc(P(state.payload.ui.save)) + ' ' + esc(moneyShort(c.saveCents)) + '</span>'
        : '<span class="pairing">' + esc(state.lang === 'es' ? 'Combinación Perfecta' : 'Perfect Pairing') + '</span>';
      box.appendChild(el('div', 'body', '<div class="nm">' + esc(P(c.name)) + (es ? '<span class="es">' + esc(es) + '</span>' : '') + '</div><div class="pr"><span class="now">' + esc(money(c.priceCents)) + '</span>' + save + '</div>'));
      g.appendChild(box);
    });
    s.appendChild(g);
    return { el: s, title: def.title, kind: 'combos' };
  }
  function jmartSlide(def) {
    var s = el('div', 'slide jmart jm-brand'); var box = el('div', 'promo');
    var es = S(def.body);
    box.appendChild(el('div', 'content enter',
      '<img class="jm-logo" src="' + esc(def.logo) + '" alt="J-Mart">' +
      '<div class="jm-text"><div class="kicker">' + esc(state.lang === 'es' ? 'Justo enfrente' : 'Right across the street') + '</div>' +
      '<p>' + esc(P(def.body)) + '</p>' + (es ? '<p class="es">' + esc(es) + '</p>' : '') + '</div>'));
    box.appendChild(el('div', 'arrow left', '&larr;'));
    s.appendChild(box);
    return { el: s, title: def.title, kind: 'jmart' };
  }
  function promoSlide(def, jmart) {
    if (jmart && def.logo && !def.image) return jmartSlide(def);
    var s = el('div', 'slide' + (jmart ? ' jmart' : '')); var box = el('div', 'promo');
    if (def.image) { var im = el('img', 'bg'); im.src = def.image; im.alt = ''; box.appendChild(im); box.appendChild(el('div', 'shade')); } else box.appendChild(el('div', 'pattern'));
    if (def.badge && !def.image) { box.classList.add('has-badge-art'); box.appendChild(el('div', 'deal-art enter', dealBadge(def.badge))); }
    var kick = jmart ? (state.lang === 'es' ? 'Justo enfrente' : 'Right across the street') : ({ special: state.lang === 'es' ? 'Especial' : 'Special', event: state.lang === 'es' ? 'Evento' : 'Coming up', discount: state.lang === 'es' ? 'Promoción' : 'Deal' }[def.kind] || (state.lang === 'es' ? 'Promoción' : 'Promotion'));
    var tes = S(def.title); var bes = S(def.body);
    var c = el('div', 'content enter',
      '<div class="kicker">' + esc(kick) + '</div><h2>' + esc(P(def.title)) + '</h2>' + (tes ? '<h3>' + esc(tes) + '</h3>' : '') +
      (P(def.body) ? '<p>' + esc(P(def.body)) + '</p>' : '') + (bes ? '<p class="es">' + esc(bes) + '</p>' : '') +
      (def.priceText ? '<div class="price">' + esc(def.priceText) + '</div>' : ''));
    box.appendChild(c);
    if (jmart) box.appendChild(el('div', 'arrow left', '&larr;'));
    s.appendChild(box);
    return { el: s, title: def.title, kind: jmart ? 'jmart' : 'promo' };
  }

  // The modifier list shared by most items (e.g. meats) is shown once in the footer instead of on every card.
  function footerChoices() {
    var counts = {}, best = null, p = state.payload;
    Object.keys(p.cards).forEach(function (k) { var c = p.cards[k]; if (c.choices && !c.soldOut) { var g = sig(c.choices); counts[g] = (counts[g] || 0) + 1; if (!best || counts[g] > counts[sig(best)]) best = c.choices; } });
    state.footerChoices = best && counts[sig(best)] >= 2 ? sig(best) : null;
    return state.footerChoices ? best : null;
  }

  function chrome() {
    var p = state.payload; var b = p.branding;
    var frag = document.createDocumentFragment();
    var T = state.theme || { base: 'classic', decorations: true };
    var anim = p.display.transition !== 'none';
    cancelAnimationFrame(snowRAF); clearTimeout(flyTimer);
    if (T.custom && T.custom.background) {
      var bgd = el('div', 'theme-bg'); bgd.style.backgroundImage = 'url("' + T.custom.background + '")';
      bgd.appendChild(el('div', 'theme-dim')); bgd.lastChild.style.opacity = T.custom.backgroundDim == null ? 0.35 : T.custom.backgroundDim; frag.appendChild(bgd);
    }
    if (T.custom) (T.custom.overlays || []).forEach(function (o) {
      var im = el('img', 'theme-ov pos-' + o.position + (o.above ? ' above' : '')); im.src = o.url; im.alt = ''; im.style.opacity = o.opacity;
      if (o.width && o.position !== 'full') im.style.width = o.width + 'px';
      frag.appendChild(im);
    });
    if (!T.decorations) {
      if (T.base === 'classic') frag.appendChild(el('div', 'papel', papelPicado(b.colors || {})));
    } else if (FESTIVE[T.base] && !state.navidad) {
      var F = FESTIVE[T.base];
      if (anim && F.particles) { var cvf = el('canvas', 'snow'); cvf.width = 1920; cvf.height = 1080; frag.appendChild(cvf); startSnow(cvf, F.particles); }
      frag.appendChild(el('div', 'papel', papelPicado(b.colors || {}, F.papel)));
      if (F.corners === 'ofrenda') { frag.appendChild(el('div', 'deco-gifts', marigolds(5))); frag.appendChild(el('div', 'deco-tree candles', candles())); }
      if (F.corners === 'eggs') frag.appendChild(el('div', 'deco-gifts', eggs()));
      if (F.corners === 'sun') frag.appendChild(el('div', 'deco-tree sun', sun()));
      if (F.corners === 'pumpkins') frag.appendChild(el('div', 'deco-gifts', pumpkins()));
      if (anim && F.flybys) { var sky2 = el('div', 'sky'); frag.appendChild(sky2); startFlybys(sky2, F.flybys); }
    } else if (state.navidad) {
      if (anim) { var cv = el('canvas', 'snow'); cv.width = 1920; cv.height = 1080; frag.appendChild(cv); startSnow(cv, 'snow'); }
      frag.appendChild(el('div', 'papel lights', stringLights()));
      frag.appendChild(el('div', 'orn orn-l1', ornament('#D21F2B', 40))); frag.appendChild(el('div', 'orn orn-l2', ornament('#c9a24a', 110)));
      frag.appendChild(el('div', 'orn orn-r1', ornament('#2E9E4F', 70))); frag.appendChild(el('div', 'orn orn-r2', ornament('#D21F2B', 150)));
      frag.appendChild(el('div', 'deco-tree', tree())); frag.appendChild(el('div', 'deco-gifts', gifts()));
      if (anim) { var sky = el('div', 'sky'); frag.appendChild(sky); startFlybys(sky, FESTIVE.navidad.flybys); }
    } else {
      var pap = el('div', 'papel', papelPicado(b.colors || {})); frag.appendChild(pap);
    }
    var head = el('header', 'top');
    var logo = el('img', 'logo'); logo.src = b.logoUrl; logo.alt = ''; logo.onerror = function () { logo.src = '/static/img/logo-placeholder.svg'; };
    head.appendChild(logo);
    head.appendChild(el('div', 'brand', '<div class="brand-name">' + esc(b.name) + '</div><div class="brand-tag">' + esc(state.lang === 'es' ? b.tagline_es : b.tagline_en) + (state.lang === 'both' && b.tagline_es ? ' · ' + esc(b.tagline_es) : '') + '</div>'));
    var right = el('div', 'top-right'); right.appendChild(el('div', 'slide-title', '')); right.appendChild(el('div', 'dots')); head.appendChild(right);
    frag.appendChild(head);
    frag.appendChild(el('div', 'slides'));
    var foot = el('footer', 'bottom');
    var fc = footerChoices();
    var meats = fc && p.display.showModifierChoices ? '<span class="meats"><b>' + esc(P(fc.title)) + (S(fc.title) ? ' <i>' + esc(S(fc.title)) + '</i>' : '') + '</b>' + fc.options.map(function (o) {
      return '<span class="' + (o.soldOut ? 'so' : '') + '">' + esc(o.name) + (o.extraCents ? ' <em>+' + esc(moneyShort(o.extraCents)) + '</em>' : '') + '</span>'; }).join('<i class="sep">·</i>') + '</span>' : '';
    var ftxt = state.lang === 'es' ? b.footer_es : b.footer_en;
    foot.innerHTML = (meats || '<span>' + esc(ftxt) + '</span>') + '<span class="ig">' + esc(b.instagram || '') + '</span><span class="net"></span>';
    frag.appendChild(foot);
    return frag;
  }

  // Build every slide for the current moment (time windows, sold-outs and language are evaluated here).
  function build() {
    var p = state.payload; if (!p) return;
    state.lang = langMode();
    applyTheme(p);
    stage.innerHTML = '';
    stage.appendChild(chrome());
    var host = stage.querySelector('.slides');
    var list = [];
    var SINGLE = singleMode();
    stage.classList.toggle('single', SINGLE);
    clearTimeout(state.popTimer);
    if (SINGLE) return buildSingle(p, host);
    p.slides.forEach(function (def) {
      if (def.when && !isActive(def.when)) return;
      if (def.type === 'menu') packAdaptive(host).forEach(function (pg) { list.push(menuSlide(pg)); });
      else if (def.type === 'favorites') { var f = favoritesSlide(def); if (f) list.push(f); }
      else if (def.type === 'combos') list.push(combosSlide(def));
      else if (def.type === 'drinks') { var dk = drinksSlide(def); if (dk) list.push(dk); }
      else if (def.type === 'promo') list.push(promoSlide(def, false));
    });
    var jm = p.slides.filter(function (d) { return d.type === 'jmart'; })[0];
    if (jm && list.length) {
      var every = Math.max(2, jm.everyNSlides || 6); var out = [];
      list.forEach(function (s, i) { out.push(s); if ((i + 1) % every === 0) out.push(promoSlide(jm, true)); });
      if (list.length < every) out.push(promoSlide(jm, true));
      list = out;
    }
    if (!list.length) list.push(promoSlide({ title: { en: p.branding.name, es: p.branding.name }, body: { en: p.branding.tagline_en, es: p.branding.tagline_es } }, false));
    list.forEach(function (s) { host.appendChild(s.el); });
    list.forEach(function (s) { if (s.kind === 'menu') { try { fitMenuSlide(s.el); } catch (e) {} } });
    var dots = stage.querySelector('.dots'); dots.innerHTML = list.map(function () { return '<i></i>'; }).join('');
    state.slides = list; state.index = -1; state.built = true;
    setNet();
  }

  function singleMode() {
    var q = params.get('mode'); if (q) return q !== 'rotate';
    return (state.payload.display.screenMode || 'single') === 'single';
  }
  // ---- one-screen mode: the whole menu stays up; combos, promos, drinks and J-Mart pop in over a corner ----
  function buildSingle(p, host) {
    var pages = packMenu(host);
    var ncols = pages.reduce(function (a, pg) { return a + (pg.blocks || []).reduce(function (x, b) { return x + b.length; }, 0); }, 0) > 8 ? 4 : 3;
    var menu = singleMenuSlide(pages, ncols);
    host.appendChild(menu.el); menu.el.classList.add('active');
    try { fitMenuSlide(menu.el); } catch (e) {}
    var pops = [];
    p.slides.forEach(function (def) {
      if (def.when && !isActive(def.when)) return;
      var s = null;
      if (def.type === 'combos') s = combosSlide(def);
      else if (def.type === 'drinks') s = drinksSlide(def);
      else if (def.type === 'promo') s = promoSlide(def, false);
      else if (def.type === 'jmart') s = promoSlide(def, true);
      if (s) pops.push(s);
    });
    var box = el('div', 'pop-host'); host.appendChild(box);
    pops.forEach(function (s) { s.el.classList.add('pop-card'); box.appendChild(s.el); });
    state.slides = [menu]; state.pops = pops; state.popIndex = -1; state.index = 0; state.built = true;
    setNet();
    if (pops.length && !HOLD) state.popTimer = setTimeout(nextPop, 6000);
    else if (pops.length && params.get('slide') != null) { var k = +params.get('slide') - 1; if (pops[k]) { box.classList.add('on'); pops[k].el.classList.add('active'); } }
  }
  function nextPop() {
    var d = state.payload.display, pops = state.pops || []; if (!pops.length) return;
    var box = stage.querySelector('.pop-host'); if (!box) return;
    pops.forEach(function (s) { s.el.classList.remove('active'); });
    state.popIndex = (state.popIndex + 1) % pops.length;
    var cur = pops[state.popIndex]; void cur.el.offsetWidth; cur.el.classList.add('active');
    box.classList.add('on');
    state.popTimer = setTimeout(function () {
      box.classList.remove('on');
      state.popTimer = setTimeout(nextPop, (d.popGapSeconds || 18) * 1000);
    }, (d.popSeconds || 10) * 1000);
  }
  function show(i) {
    var list = state.slides; if (!list.length) return;
    var prev = list[state.index];
    state.index = i % list.length;
    var cur = list[state.index];
    if (prev && prev !== cur) { prev.el.classList.remove('active'); prev.el.classList.add('leaving'); setTimeout(function () { prev.el.classList.remove('leaving'); }, 900); }
    cur.el.classList.remove('leaving');
    void cur.el.offsetWidth; // restart entrance animations
    cur.el.classList.add('active');
    var t = stage.querySelector('.slide-title'); var es = S(cur.title);
    var showTitle = cur.kind !== 'promo' && cur.kind !== 'jmart';
    if (t) t.innerHTML = showTitle ? esc(P(cur.title)) + (es ? '<span class="es">' + esc(es) + '</span>' : '') : '';
    var dots = stage.querySelectorAll('.dots i'); for (var k = 0; k < dots.length; k++) dots[k].classList.toggle('on', k === state.index);
  }

  function tick() {
    clearTimeout(state.timer);
    if (state.payload && singleMode()) {
      if (state.pending) { state.payload = state.pending; state.pending = null; state.cycle++; build(); }
      else if (!state.built) build();
      if (!HOLD) state.timer = setTimeout(tick, 15000);
      return;
    }
    var next = state.index + 1;
    // At the end of each rotation (or when an update is waiting) rebuild so time-based promos, sold-outs and language stay current.
    if (state.index < 0 && START) next = START;
    if (next >= state.slides.length || state.pending) {
      if (state.pending) { state.payload = state.pending; state.pending = null; }
      state.cycle++;
      build(); next = 0;
    }
    show(next);
    var secs = (state.payload.display.slideSeconds || 14);
    var kind = state.slides[state.index] && state.slides[state.index].kind;
    if (kind === 'jmart' || kind === 'promo') secs = Math.max(6, Math.round(secs * 0.75));
    if (state.slides.length === 1) secs = Math.max(secs, 60); // single slide: refresh once a minute
    if (!HOLD) state.timer = setTimeout(tick, secs * 1000);
  }

  // ---------------- data & resilience ----------------
  function setNet() { var n = stage.querySelector('footer .net'); if (n) n.classList.toggle('offline', !state.online); }
  var bootAppVersion = null;
  function checkAppVersion(v) {
    if (!v || PREVIEW) return;
    if (bootAppVersion === null) { bootAppVersion = v; return; }
    if (v !== bootAppVersion) setTimeout(function () { location.reload(); }, 1500); // new app deployed: load the new code
  }
  function accept(p) {
    if (!p || !p.slides) return;
    checkAppVersion(p.appVersion);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(p)); } catch (e) { /* storage full or unavailable */ }
    if (!state.payload) { state.payload = p; startRotation(); }
    else if (p.version !== state.payload.version) state.pending = p;
  }
  function load() {
    return fetch('/api/display/' + SCREEN, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (p) { state.online = true; setNet(); accept(p); })
      .catch(function () {
        state.online = false; setNet();
        if (!state.payload) { try { var c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c) { state.payload = c; startRotation(); } } catch (e) { /* ignore */ } }
      });
  }
  function startRotation() {
    var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    ready.then(function () { build(); tick(); });
  }
  function listen() {
    if (!window.EventSource) return;
    var es = new EventSource('/api/display/' + SCREEN + '/events');
    es.addEventListener('hello', function (e) { state.online = true; setNet(); try { checkAppVersion(JSON.parse(e.data).appVersion); var v = JSON.parse(e.data).version; if (!state.payload || v !== state.payload.version) load(); } catch (x) { /* ignore */ } });
    es.addEventListener('update', function () { load(); });
    es.addEventListener('music', function () { musicLoad(); });
    es.onerror = function () { state.online = false; setNet(); };
  }
  function heartbeat() {
    if (PREVIEW) return;
    fetch('/api/display/' + SCREEN + '/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: state.payload && state.payload.version, online: state.online, slide: state.slides[state.index] ? state.slides[state.index].kind : '', w: window.innerWidth, h: window.innerHeight, music: musicStatus() }) })
      .then(function () { state.online = true; setNet(); }).catch(function () { state.online = false; setNet(); });
  }


  // ---------------- background music ----------------
  // Plays the owner's uploaded songs on the schedule set in the dashboard. Controlled remotely; no one at the shop needs to touch it.
  var bgm = document.getElementById('bgm'); var tapHint = document.getElementById('tapToPlay');
  var M = { cfg: null, queue: [], current: null, lastCmd: null, blocked: false, fading: false, wantPlaying: false };
  function inWindows(list) { if (!list || !list.length) return false; for (var i = 0; i < list.length; i++) if (isActive({ days: list[i].days, start: list[i].start, end: list[i].end })) return true; return false; }
  function musicLoad() {
    return fetch('/api/display/' + SCREEN + '/music', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (c) {
      if (!c) return;
      try { localStorage.setItem(CACHE_KEY + '_music', JSON.stringify(c)); } catch (e) { /* ignore */ }
      var cmd = c.command && c.command.id; var isNewCmd = M.cfg && cmd && cmd !== M.lastCmd;
      M.cfg = c; if (M.lastCmd === null) M.lastCmd = cmd || 0;
      if (isNewCmd) { M.lastCmd = cmd; if (c.command.action === 'skip') nextTrack(true); }
      musicTick();
    }).catch(function () { if (!M.cfg) { try { M.cfg = JSON.parse(localStorage.getItem(CACHE_KEY + '_music') || 'null'); } catch (e) { /* ignore */ } musicTick(); } });
  }
  function shouldPlay() {
    var c = M.cfg; if (!c || PREVIEW || !c.enabled || c.allowedOnScreen === false || !c.tracks || !c.tracks.length) return false;
    if (c.mode === 'on') return true; if (c.mode === 'off') return false;
    return inWindows(c.windows);
  }
  function targetVolume() { var c = M.cfg; var v = inWindows(c.busyWindows) ? c.busyVolume : c.volume; return Math.max(0, Math.min(100, v || 0)) / 100; }
  function refill() {
    var t = M.cfg.tracks.slice();
    if (M.cfg.shuffle) for (var i = t.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var x = t[i]; t[i] = t[j]; t[j] = x; }
    if (M.current && t.length > 1 && t[0].id === M.current.id) t.push(t.shift()); // avoid repeating the same song back-to-back
    M.queue = t;
  }
  function fadeTo(vol, secs, done) {
    var start = bgm.volume, steps = Math.max(1, Math.round((secs || 0) * 10)), k = 0;
    clearInterval(M.fadeTimer); M.fading = true;
    M.fadeTimer = setInterval(function () { k++; bgm.volume = Math.max(0, Math.min(1, start + (vol - start) * k / steps)); if (k >= steps) { clearInterval(M.fadeTimer); M.fading = false; if (done) done(); } }, 100);
  }
  function startPlayback() {
    var p = bgm.play();
    if (p && p.catch) p.then(function () { M.blocked = false; tapHint.hidden = true; fadeTo(targetVolume(), M.cfg.fadeSeconds || 3); })
      .catch(function () { M.blocked = true; tapHint.hidden = false; });
  }
  function nextTrack(force) {
    if (!M.cfg || !M.cfg.tracks.length) return;
    if (!M.queue.length) refill();
    M.current = M.queue.shift();
    M.pausing = true; bgm.src = M.current.url; M.pausing = false; bgm.volume = 0;
    if (force || M.wantPlaying) startPlayback();
  }
  function musicTick() {
    if (!M.cfg) return;
    var want = shouldPlay(); M.wantPlaying = want;
    if (want) {
      // drop tracks that were deleted from the library
      if (M.current && !M.cfg.tracks.some(function (t) { return t.id === M.current.id; })) { M.current = null; M.queue = []; }
      if (!M.current) nextTrack(true);
      else if (bgm.paused) startPlayback();
      else if (!M.fading && Math.abs(bgm.volume - targetVolume()) > 0.01) fadeTo(targetVolume(), 2);
    } else if (!bgm.paused) {
      fadeTo(0, M.cfg.fadeSeconds || 3, function () { M.pausing = true; bgm.pause(); M.pausing = false; });
    } else { tapHint.hidden = true; }
  }
  bgm.addEventListener('ended', function () { nextTrack(true); });
  // Some browsers start playback, then pause it when the volume comes up without a button press: treat that as blocked.
  bgm.addEventListener('pause', function () { if (!M.pausing && M.wantPlaying && !bgm.ended && bgm.src) { M.blocked = true; tapHint.hidden = false; } });
  bgm.addEventListener('playing', function () { if (!bgm.paused) { M.blocked = false; tapHint.hidden = true; } });
  bgm.addEventListener('error', function () { setTimeout(function () { nextTrack(true); }, 2000); });
  // Fallback if the browser blocks autoplay: any button on the remote starts the music.
  function userStart() { if (M.blocked && M.wantPlaying) startPlayback(); }
  document.addEventListener('keydown', userStart); document.addEventListener('click', userStart);
  setInterval(musicTick, 15000);
  setInterval(musicLoad, 5 * 60000);
  function musicStatus() { return { playing: !bgm.paused, title: M.current ? M.current.title : '', blocked: M.blocked, volume: Math.round(bgm.volume * 100) }; }

  window.addEventListener('online', function () { state.online = true; load(); musicLoad(); });
  window.addEventListener('offline', function () { state.online = false; setNet(); });
  setInterval(load, 60000);             // polling fallback (cheap: payload is cached server-side)
  setInterval(heartbeat, 60000);
  // nightly refresh to keep long-running TV browsers healthy (only if the server is reachable)
  setInterval(function () { var n = tzNow(); if (n.hm === '03:30' && state.online && !PREVIEW) location.reload(); }, 50000);

  // keep the screen awake where supported
  function wake() { try { if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(function () {}); } catch (e) { /* unsupported */ } }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) wake(); });
  wake();

  if ('serviceWorker' in navigator && !PREVIEW) navigator.serviceWorker.register('/sw.js').catch(function () {});
  load().then(function () { listen(); heartbeat(); musicLoad(); });
})();
