/* Lotería TV display. Runs unattended: auto-scales, rotates, updates itself, and keeps working offline. */
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var SCREEN = (params.get('screen') || 'main').replace(/[^a-z0-9-]/gi, '');
  var PREVIEW = params.get('preview') === '1';
  var START = parseInt(params.get('slide') || '0', 10) || 0; var HOLD = params.get('hold') === '1';
  var CACHE_KEY = 'lm_payload_' + SCREEN;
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
  function applyTheme(p) {
    var c = p.branding.colors || {}; var root = document.documentElement.style;
    Object.keys(c).forEach(function (k) { root.setProperty('--' + k, c[k]); });
    var rgb = {}; ['bg', 'surface', 'text', 'muted', 'primary', 'secondary', 'accent', 'success'].forEach(function (k) { rgb[k] = hexToRgb(c[k === 'bg' ? 'background' : k] || getComputedStyle(document.documentElement).getPropertyValue('--' + k).trim()); });
    root.setProperty('--bg', c.background || '#14110F');
    MIXES.forEach(function (m) {
      var a = rgb[m[0]]; var f = m[1] / 100; var v;
      if (m[2] === 'a') v = 'rgba(' + a.join(',') + ',' + f + ')';
      else { var b = m[2] === 'k' ? [0, 0, 0] : rgb.bg; v = 'rgb(' + a.map(function (x, i) { return Math.round(x * f + b[i] * (1 - f)); }).join(',') + ')'; }
      root.setProperty('--' + m[0] + '-' + m[2] + m[1], v);
    });
    var f = p.branding.fonts || {};
    if (f.display) root.setProperty('--font-display', "'" + f.display + "', Georgia, serif");
    if (f.heading) root.setProperty('--font-heading', "'" + f.heading + "', 'Arial Narrow', sans-serif");
    if (f.body) root.setProperty('--font-body', "'" + f.body + "', Arial, sans-serif");
    var d = p.display;
    stage.className = ['t-' + (d.transition || 'slide'), d.density === 'compact' ? 'dense' : '', p.branding.showPapelPicado === false ? 'no-papel' : '', 'lang-' + state.lang].join(' ');
  }

  function papelPicado(colors) {
    var cols = [colors.primary, colors.secondary, colors.accent, colors.success || '#2BB673', '#8E44AD', '#F25C54'];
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
    if (lab) c.appendChild(badge(lab));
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
      card.prices.forEach(function (p) { lad.appendChild(el('div', 'chip' + (p.soldOut ? ' so' : ''), '<span class="q">' + esc(p.qty) + ' ' + esc(p.qty === 1 && card.unitWord ? singular(P(card.unitWord)) : P(card.unitWord) || '') + '</span><span class="p">' + esc(money(p.cents)) + '</span>')); });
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
      var page = { cols: [[], [], []] };
      for (var c = 0; c < 3 && queue.length; c++) {
        var used = 0;
        for (var i = 0; i < queue.length; i++) {
          var b = queue[i]; var need = b.h + (used ? gap : 0);
          if (used + need <= avail || (used === 0)) { page.cols[c] = page.cols[c].concat(b.nodes); used += need; queue.splice(i, 1); i--; }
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
  function menuSlide(page) {
    var s = el('div', 'slide'); var cols = el('div', 'cols'); var i = 0;
    page.cols.forEach(function (list) { var col = el('div', 'col'); list.forEach(function (n) { n.style.setProperty('--i', i++); col.appendChild(n); }); cols.appendChild(col); });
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
  function promoSlide(def, jmart) {
    var s = el('div', 'slide' + (jmart ? ' jmart' : '')); var box = el('div', 'promo');
    if (def.image) { var im = el('img', 'bg'); im.src = def.image; im.alt = ''; box.appendChild(im); box.appendChild(el('div', 'shade')); } else box.appendChild(el('div', 'pattern'));
    var kick = jmart ? (state.lang === 'es' ? 'Justo enfrente' : 'Right across the street') : ({ special: state.lang === 'es' ? 'Especial' : 'Special', event: state.lang === 'es' ? 'Evento' : 'Coming up', discount: state.lang === 'es' ? 'Promoción' : 'Deal' }[def.kind] || (state.lang === 'es' ? 'Promoción' : 'Promotion'));
    var tes = S(def.title); var bes = S(def.body);
    var c = el('div', 'content enter',
      '<div class="kicker">' + esc(kick) + '</div><h2>' + esc(P(def.title)) + '</h2>' + (tes ? '<h3>' + esc(tes) + '</h3>' : '') +
      (P(def.body) ? '<p>' + esc(P(def.body)) + '</p>' : '') + (bes ? '<p class="es">' + esc(bes) + '</p>' : '') +
      (def.priceText ? '<div class="price">' + esc(def.priceText) + '</div>' : ''));
    box.appendChild(c);
    if (jmart) box.appendChild(el('div', 'arrow', '&rarr;'));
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
    var pap = el('div', 'papel', papelPicado(b.colors || {})); frag.appendChild(pap);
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
    p.slides.forEach(function (def) {
      if (def.when && !isActive(def.when)) return;
      if (def.type === 'menu') packAdaptive(host).forEach(function (pg) { list.push(menuSlide(pg)); });
      else if (def.type === 'favorites') { var f = favoritesSlide(def); if (f) list.push(f); }
      else if (def.type === 'combos') list.push(combosSlide(def));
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
    var dots = stage.querySelector('.dots'); dots.innerHTML = list.map(function () { return '<i></i>'; }).join('');
    state.slides = list; state.index = -1; state.built = true;
    setNet();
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
  function accept(p) {
    if (!p || !p.slides) return;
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
    es.addEventListener('hello', function (e) { state.online = true; setNet(); try { var v = JSON.parse(e.data).version; if (!state.payload || v !== state.payload.version) load(); } catch (x) { /* ignore */ } });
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
