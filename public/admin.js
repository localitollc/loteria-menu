/* Lotería menu dashboard — plain JS, no build step. Works on phone and desktop. */
(function () {
  'use strict';
  var view = document.getElementById('view');
  var S = { status: null, settings: null, menu: null };

  // ---------- helpers ----------
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'html') e.innerHTML = v; // only used with static strings
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (k === 'checked') e.checked = !!v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, c) { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(function (x) { add(e, x); }); else e.appendChild(c.nodeType ? c : document.createTextNode(String(c))); }
  function money(c) { return c == null ? '—' : '$' + (c / 100).toFixed(2); }
  function pct(x) { return Math.round((x || 0) * 100) + '%'; }
  function ago(iso) { if (!iso) return 'never'; var m = Math.round((Date.now() - new Date(iso)) / 60000); if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; if (m < 1440) return Math.round(m / 60) + ' h ago'; return Math.round(m / 1440) + ' days ago'; }
  function toast(msg, bad) { var t = document.getElementById('toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(t._t); t._t = setTimeout(function () { t.hidden = true; }, 3500); }
  function api(method, path, body) {
    return fetch('/api/admin' + path, { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'loteria-admin' }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('Please sign in'); }
        return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ('Error ' + r.status)); return j; });
      });
  }
  function ask(msg, yes) {
    var bg = document.createElement('div'); bg.className = 'ask-bg';
    var box = document.createElement('div'); box.className = 'ask-box';
    var t = document.createElement('div'); t.className = 'ask-msg'; t.textContent = msg;
    var row = document.createElement('div'); row.className = 'row ask-row';
    var no = document.createElement('button'); no.className = 'btn'; no.textContent = 'Cancel';
    var ok = document.createElement('button'); ok.className = 'btn good'; ok.textContent = 'Yes, do it';
    function close() { bg.remove(); }
    no.onclick = close; bg.onclick = function (e) { if (e.target === bg) close(); };
    ok.onclick = function () { close(); yes(); };
    row.appendChild(no); row.appendChild(ok); box.appendChild(t); box.appendChild(row); bg.appendChild(box);
    document.body.appendChild(bg); ok.focus();
  }
  function act(promise, okMsg) { return promise.then(function (r) { if (okMsg) toast(okMsg); return r; }).catch(function (e) { toast(e.message, true); throw e; }); }
  function field(label, input) { return h('label', { class: 'f' }, label, input); }
  function chk(label, checked, onchange) { return h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: checked, onchange: function (e) { onchange(e.target.checked); } }), label); }
  function cents(v) { if (v === '' || v == null) return null; var n = Math.round(parseFloat(String(v).replace(/[$,]/g, '')) * 100); return isNaN(n) ? null : n; }
  function dollars(c) { return c == null ? '' : (c / 100).toFixed(2); }
  function uploadPicker(onDone, label) {
    var inp = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif', style: 'display:none', onchange: function () {
      var f = inp.files[0]; if (!f) return;
      if (f.size > 8 * 1024 * 1024) return toast('Image must be under 8 MB', true);
      var rd = new FileReader();
      rd.onload = function () { act(api('POST', '/upload', { dataBase64: rd.result }), 'Uploaded').then(function (r) { onDone(r.file, r.url); }); };
      rd.readAsDataURL(f);
    } });
    return h('span', null, inp, h('button', { class: 'btn small', type: 'button', onclick: function () { inp.click(); } }, label || 'Upload photo'));
  }

  // ---------- auth ----------
  function showLogin() { document.getElementById('app').hidden = true; document.getElementById('login').hidden = false; document.getElementById('pw').focus(); }
  document.getElementById('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    api('POST', '/login', { password: document.getElementById('pw').value })
      .then(function () { document.getElementById('login').hidden = true; boot(); })
      .catch(function (err) { document.getElementById('loginErr').textContent = err.message; });
  });
  document.getElementById('logout').onclick = function () { api('POST', '/logout').then(showLogin); };

  // ---------- shell ----------
  var TABS = [['overview', 'Overview'], ['preview', 'Preview'], ['menu', 'Menu & photos'], ['combos', 'Combos'], ['promos', 'Promotions'], ['music', 'Music'], ['pricing', 'Pricing'], ['sales', 'Sales'], ['costs', 'Costs'], ['screens', 'TV screens'], ['settings', 'Settings']];
  function nav() {
    var cur = (location.hash || '#overview').slice(1);
    var t = document.getElementById('tabs'); t.innerHTML = '';
    TABS.forEach(function (x) { t.appendChild(h('a', { href: '#' + x[0], class: cur === x[0] ? 'on' : '' }, x[1])); });
    return cur;
  }
  window.addEventListener('hashchange', route);
  function route() {
    var cur = nav(); view.innerHTML = '';
    var fn = { overview: overview, preview: preview, menu: menu, combos: combos, promos: promos, music: music, pricing: pricing, sales: sales, costs: costs, screens: screens, settings: settingsView }[cur] || overview;
    fn();
  }
  function refreshStatus() {
    return api('GET', '/status').then(function (s) {
      S.status = s;
      var p = document.getElementById('syncPill');
      if (s.demoMode) { p.className = 'pill demo'; p.textContent = 'Demo mode · sample data'; }
      else if (!s.squareConfigured) { p.className = 'pill stale'; p.textContent = 'Square not connected'; }
      else if (s.stale || s.catalog.error) { p.className = 'pill stale'; p.textContent = 'STALE · last sync ' + ago(s.catalog.syncedAt); }
      else { p.className = 'pill'; p.textContent = 'Synced ' + ago(s.catalog.checkedAt || s.catalog.syncedAt); }
      return s;
    });
  }
  function boot() {
    document.getElementById('app').hidden = false;
    Promise.all([refreshStatus(), api('GET', '/settings').then(function (x) { S.settings = x; })]).then(route);
    setInterval(refreshStatus, 60000);
  }

  // ---------- overview ----------
  function overview() {
    refreshStatus().then(function (s) {
      api('GET', '/analytics').then(function (a) {
        var an = a.analysis || { atv: {}, families: [], opportunities: [] };
        var staleNote = s.stale || s.catalog.error ? h('div', { class: 'note bad' }, h('b', null, 'Menu data may be out of date. '), 'Last successful Square sync: ' + ago(s.catalog.syncedAt) + '. ' + (s.catalog.error ? 'Error: ' + s.catalog.error + '. ' : '') + 'The TVs keep showing the last good menu.') : null;
        view.appendChild(h('div', { class: 'grid' },
          staleNote,
          s.demoMode ? h('div', { class: 'note warn' }, 'Demo mode: the menu is a snapshot of your real Square catalog, but all sales figures are randomly generated samples.') : null,
          h('div', { class: 'grid g4' },
            stat('Avg. order', money(an.atv.meanCents)), stat('Median order', money(an.atv.medianCents)),
            stat('Orders / week', an.ordersPerWeek || '—'), stat('Orders w/ a drink', pct(an.drinkAttachRate)),
            stat('Orders w/ a side', pct(an.sideAttachRate)), stat('Items in Square', s.catalog.items + ' (' + s.catalog.soldOut + ' sold out)')),
          h('div', { class: 'card' }, h('h2', null, 'Ways to raise order value'), h('p', { class: 'muted small' }, 'From your last ' + (an.windowDays || 90) + ' days of orders. Dollar amounts are rough weekly estimates.'),
            an.opportunities && an.opportunities.length ? h('table', null, h('tbody', null, an.opportunities.map(function (o) { return h('tr', null, h('td', null, o.text), h('td', { class: 'right nowrap' }, o.weeklyCents ? '≈ ' + money(o.weeklyCents) + '/wk' : '')); }))) : h('p', { class: 'muted' }, 'Not enough sales history yet.')),
          h('div', { class: 'grid g2' },
            h('div', { class: 'card' }, h('h2', null, 'Square sync'),
              kv('Location', (s.location && s.location.name ? s.location.name + ' · ' : '') + s.locationId),
              kv('Menu last synced', ago(s.catalog.syncedAt)), kv('Last change check', ago(s.catalog.checkedAt)),
              kv('Sales last synced', ago(s.orders.syncedAt) + ' (' + s.orders.count + ' orders stored)'),
              kv('Webhooks', s.webhooks.configured ? 'configured · last event ' + ago(s.webhooks.lastEvent) : 'not configured (polling every few minutes)'),
              kv('Square writes', s.writes.effective ? 'ENABLED' : 'Read-only (safe)'),
              kv('API calls since restart', s.apiCalls),
              h('div', { class: 'row', style: 'margin-top:10px' },
                h('button', { class: 'btn primary', disabled: !s.squareConfigured, onclick: function () { act(api('POST', '/sync/all'), 'Synced').then(overview2); } }, 'Sync now'),
                h('button', { class: 'btn', onclick: function () { act(api('POST', '/analytics/recompute'), 'Recalculated').then(overview2); } }, 'Recalculate recommendations'))),
            h('div', { class: 'card' }, h('h2', null, 'TV screens'),
              s.screens.map(function (sc) {
                var on = sc.minutesAgo != null && sc.minutesAgo < 3;
                return h('div', { class: 'row', style: 'padding:6px 0' }, h('span', { class: 'tag ' + (on ? 'good' : 'bad') }, on ? 'online' : 'offline'), h('b', null, sc.name), h('span', { class: 'muted small' }, 'last seen ' + ago(sc.last_seen_at)));
              }))),
          h('div', { class: 'card' }, h('h2', null, 'Activity'), h('div', { class: 'tablewrap' }, h('table', null, h('tbody', null, s.log.slice(0, 15).map(function (l) {
            return h('tr', null, h('td', { class: 'nowrap small muted' }, ago(l.ts)), h('td', null, h('span', { class: 'tag ' + (l.status === 'ok' ? 'good' : 'bad') }, l.kind)), h('td', { class: 'small' }, l.message));
          })))))));
      });
    });
  }
  function overview2() { refreshStatus(); route(); }
  function stat(l, v) { return h('div', { class: 'stat' }, h('div', { class: 'v' }, String(v)), h('div', { class: 'l' }, l)); }
  function kv(k, v) { return h('div', { class: 'row', style: 'padding:4px 0' }, h('span', { class: 'muted', style: 'min-width:170px' }, k), h('b', null, String(v))); }

  // ---------- preview ----------
  function preview() {
    api('GET', '/screens').then(function (list) {
      var sel = h('select', { onchange: function () { frame.src = '/display?screen=' + sel.value + '&preview=1'; } }, list.map(function (s) { return h('option', { value: s.key }, s.name); }));
      var frame = h('iframe', { class: 'preview-frame', src: '/display?screen=' + (list[0] ? list[0].key : 'main') + '&preview=1', title: 'TV preview' });
      view.appendChild(h('div', { class: 'card grid' }, h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, 'Live preview'), h('span', { class: 'spacer' }), sel,
        h('button', { class: 'btn small', onclick: function () { frame.src = frame.src; } }, 'Reload')),
        frame, h('p', { class: 'muted small' }, 'This is exactly what the TV shows (scaled down). Changes you save appear on the TVs within seconds.')));
    });
  }

  // ---------- menu ----------
  function menu() {
    api('GET', '/menu').then(function (m) {
      S.menu = m;
      var d = S.settings.display;
      var cats = m.categories.slice().sort(function (a, b) { var o = d.categoryOrder || []; return (o.indexOf(a.id) < 0 ? 99 : o.indexOf(a.id)) - (o.indexOf(b.id) < 0 ? 99 : o.indexOf(b.id)); });
      var catCard = h('div', { class: 'card' }, h('h2', null, 'Categories on the TV'), h('p', { class: 'muted small' }, 'Untick to hide. Use the arrows to set the order (otherwise best-sellers come first, then sides, then drinks).'),
        cats.map(function (c, i) {
          var hidden = (d.hiddenCategoryIds || []).indexOf(c.id) >= 0;
          return h('div', { class: 'row', style: 'padding:6px 0;border-bottom:1px solid var(--line)' },
            chk(c.name, !hidden, function (on) {
              var hs = (d.hiddenCategoryIds || []).filter(function (x) { return x !== c.id; }); if (!on) hs.push(c.id);
              act(api('PUT', '/settings/display', { hiddenCategoryIds: hs }), 'Saved').then(function (x) { S.settings.display = x; });
            }),
            h('span', { class: 'spacer' }),
            h('input', { placeholder: 'Spanish name', value: (c.override && c.override.name_es) || '', style: 'max-width:200px', onchange: function (e) { act(api('PUT', '/categories/' + c.id + '/override', { name_es: e.target.value }), 'Saved'); } }),
            h('button', { class: 'btn small', onclick: function () { move(cats, i, -1); } }, '↑'), h('button', { class: 'btn small', onclick: function () { move(cats, i, 1); } }, '↓'));
        }));
      var mods = {}; m.modifierLists.forEach(function (l) { l.modifiers.forEach(function (x) { mods[x.id] = l.name + ': ' + x.name; }); });
      var itemsCard = h('div', { class: 'card' }, h('h2', null, 'Items'), h('p', { class: 'muted small' }, 'Names, prices and sold-out status come from Square. Here you can feature items, hide them from the TV, add Spanish text and replace photos — nothing is changed in Square.'),
        m.items.map(function (it) { return itemRow(it, m); }));
      var soldCard = h('div', { class: 'card' }, h('h2', null, 'Sold-out items & meats (from Square)'),
        h('p', null, m.items.filter(function (i) { return i.sold_out || i.variations.some(function (v) { return v.sold_out; }); }).map(function (i) { return h('span', { class: 'tag bad' }, i.name); })),
        h('p', null, m.modifierLists.reduce(function (a, l) { return a.concat(l.modifiers.filter(function (x) { return x.sold_out; }).map(function (x) { return h('span', { class: 'tag bad' }, l.name + ': ' + x.name); })); }, [])),
        h('p', { class: 'muted small' }, 'Mark items sold out in Square as usual — the TV updates automatically. How sold-out items look on the TV is set in Settings.'));
      view.appendChild(soldCard); view.appendChild(catCard); view.appendChild(itemsCard);
    });
  }
  function move(cats, i, dir) {
    var j = i + dir; if (j < 0 || j >= cats.length) return;
    var ids = cats.map(function (c) { return c.id; }); var t = ids[i]; ids[i] = ids[j]; ids[j] = t;
    act(api('PUT', '/settings/display', { categoryOrder: ids }), 'Order saved').then(function (x) { S.settings.display = x; route(); });
  }
  function itemRow(it, m) {
    var ov = it.override || {};
    var img = ov.image_file ? '/media/uploads/' + ov.image_file : it.images[0];
    var save = function (patch, msg) { return act(api('PUT', '/items/' + it.id + '/override', patch), msg || 'Saved').then(function () { Object.assign(ov, patch); it.override = ov; }); };
    var deps = JSON.parse(ov.depends_on_modifiers || '[]');
    var modOpts = []; m.modifierLists.forEach(function (l) { l.modifiers.forEach(function (x) { if (!/^no\b/i.test(x.name)) modOpts.push([x.id, l.name + ': ' + x.name]); }); });
    var depSel = h('select', { multiple: true, size: 4, onchange: function () { save({ depends_on_modifiers: Array.prototype.filter.call(depSel.options, function (o) { return o.selected; }).map(function (o) { return o.value; }) }); } },
      modOpts.map(function (o) { var op = h('option', { value: o[0] }, o[1]); op.selected = deps.indexOf(o[0]) >= 0; return op; }));
    return h('div', { class: 'item' },
      img ? h('img', { src: img, alt: '' }) : h('div', { class: 'noimg' }),
      h('div', null,
        h('div', { class: 'row' }, h('span', { class: 't' }, it.name), it.sold_out ? h('span', { class: 'tag bad' }, 'sold out') : null, ov.featured ? h('span', { class: 'tag pink' }, 'featured') : null, ov.hidden ? h('span', { class: 'tag warn' }, 'hidden') : null,
          h('span', { class: 'muted small' }, (it.category ? it.category.name : '') + ' · ' + it.variations.map(function (v) { return (v.name && v.name !== 'Regular' ? v.name + ' ' : '') + money(v.price_cents) + (v.sold_out ? ' (sold out)' : ''); }).join(' · '))),
        h('div', { class: 'row', style: 'margin-top:6px' },
          chk('Feature on TV', !!ov.featured, function (v) { save({ featured: v }); }),
          chk('Hide from TV', !!ov.hidden, function (v) { save({ hidden: v }); }),
          uploadPicker(function (file) { save({ image_file: file }, 'Photo replaced').then(route); }, it.images.length ? 'Replace photo' : 'Add photo'),
          ov.image_file ? h('button', { class: 'btn small', onclick: function () { save({ image_file: '' }, 'Using Square photo').then(route); } }, 'Use Square photo') : null),
        h('details', null, h('summary', null, 'Text & availability'),
          h('div', { class: 'grid g2' },
            field('Display name (English)', h('input', { value: ov.name_en || '', placeholder: it.name, onchange: function (e) { save({ name_en: e.target.value }); } })),
            field('Nombre (español)', h('input', { value: ov.name_es || '', placeholder: 'automatic', onchange: function (e) { save({ name_es: e.target.value }); } })),
            field('Description (English)', h('textarea', { placeholder: it.description, onchange: function (e) { save({ desc_en: e.target.value }); } }, ov.desc_en || '')),
            field('Descripción (español)', h('textarea', { placeholder: 'automatic', onchange: function (e) { save({ desc_es: e.target.value }); } }, ov.desc_es || '')),
            field('Treat as sold out when any of these is sold out in Square (e.g. Birria Ramen ← Birria)', depSel)))));
  }

  // ---------- combos ----------
  function combos() {
    api('GET', '/combos').then(function (list) {
      var wa = S.status && S.status.writes.effective && S.status.writes.combosToSquare;
      view.appendChild(h('div', { class: 'note' + (wa ? '' : ' warn') }, wa
        ? 'Approving a combo also creates it in Square (Lotería only) with the meat choice and the drink/side flavors, so it rings up at the register. Changing the price updates Square; removing it archives it in Square.'
        : 'Square writes are off, so approved combos show on the TV but are not added to Square. To add them automatically, set SQUARE_ALLOW_WRITES=true in Railway → Variables.'));
      view.appendChild(h('div', { class: 'note' }, 'Combos come from what customers already buy together in Square. The suggested price is the one with the best estimated profit — often full price ("Perfect Pairing"), because a discount mostly goes to people who already buy both. Nothing shows on the TV until you approve it.'));
      ['approved', 'suggested', 'rejected'].forEach(function (st) {
        var rows = list.filter(function (c) { return c.status === st; });
        if (!rows.length) return;
        view.appendChild(h('div', { class: 'card' }, h('h2', null, { approved: 'On the TV', suggested: 'Suggestions', rejected: 'Rejected' }[st] + ' (' + rows.length + ')'),
          h('div', { class: 'grid g2' }, rows.map(function (c) { return comboCard(c, wa); }))));
      });
      view.appendChild(manualCombo());
    });
  }
  function comboCard(c, writesAllowed) {
    var ev = c.evidence || {};
    var priceIn = h('input', { value: dollars(c.approved_cents || c.suggested_cents), style: 'max-width:110px', inputmode: 'decimal' });
    var nameIn = h('input', { value: c.name_en }); var nameEs = h('input', { value: c.name_es });
    return h('div', { class: 'combo-card' + (c.status === 'approved' ? ' approved' : '') },
      h('div', { class: 'row' }, h('b', null, c.name_en), c.available ? null : h('span', { class: 'tag bad' }, 'paused: item sold out'), h('span', { class: 'tag ' + (c.source === 'data' ? 'accent' : '') }, c.source === 'data' ? 'from sales data' : c.source === 'seed' ? 'your idea' : 'manual')),
      h('div', { class: 'row' }, h('span', { class: 'price' }, money(c.approved_cents || c.suggested_cents)), h('span', { class: 'muted' }, 'normal ' + money(c.normal_cents)),
        ev.marginPct != null ? h('span', { class: 'tag ' + (ev.costEstimated ? 'warn' : 'good') }, 'margin ' + ev.marginPct + '%' + (ev.costEstimated ? ' (est.)' : '')) : null,
        ev.weeklyProfitCents != null ? h('span', { class: 'tag' }, '≈ ' + money(ev.weeklyProfitCents) + '/wk extra profit') : null),
      h('div', { class: 'small' }, ev.why || ''), h('div', { class: 'small muted' }, ev.advice || ''),
      ev.costEstimated ? h('div', { class: 'small muted' }, 'Margin uses an assumed food cost — enter real costs in the Costs tab for accurate numbers.') : null,
      h('details', null, h('summary', null, c.status === 'approved' ? 'Edit' : 'Approve with a price'),
        h('div', { class: 'grid', style: 'margin-top:8px' }, field('Name (English)', nameIn), field('Nombre (español)', nameEs), field('TV price ($)', priceIn))),
      h('div', { class: 'row' },
        h('button', { class: 'btn good small', onclick: function () {
          var price = cents(priceIn.value);
          var go = function () {
            api('POST', '/combos/' + c.id + '/approve', { price_cents: price, name_en: nameIn.value, name_es: nameEs.value }).then(function (r) {
              if (r.square && !r.square.ok) toast('On the TV, but Square said: ' + r.square.error, true);
              else toast(r.square ? (r.square.action === 'created' ? 'Approved — on the TV and added to Square' : 'Saved — updated in Square too') : 'Approved — showing on TV');
              route();
            }).catch(function (e) { toast(e.message, true); });
          };
          if (!writesAllowed) return go();
          api('POST', '/combos/' + c.id + '/preview', { price_cents: price }).then(function (p) {
            var d = p.object.item_data; var flav = d.variations.map(function (v) { return v.item_variation_data.name; }).join(', ');
            var msg = (c.square_item_id ? 'Update this combo in Square?' : 'Approve and add this item to Square?') + '\n\n' + d.name + '\nPrice: ' + money(price) + '\nChoices at the register: ' + flav + (d.modifier_list_info ? ' + meat choice' : '') + '\nLocation: Lotería only (J-Mart is not touched).';
            ask(msg, go);
          }).catch(function (e) { toast(e.message, true); });
        } }, c.status === 'approved' ? 'Save' : 'Approve'),
        c.status !== 'rejected' ? h('button', { class: 'btn bad small', onclick: function () {
          var doReject = function () { api('POST', '/combos/' + c.id + '/reject').then(function (r) { if (r.square && !r.square.ok) toast('Removed from TV, but Square said: ' + r.square.error, true); else toast(r.square ? 'Removed and archived in Square' : 'Rejected'); route(); }).catch(function (e) { toast(e.message, true); }); };
          if (c.square_item_id && writesAllowed) ask('Remove from the TV and archive "' + c.name_en + '" in Square? (You can approve it again later.)', doReject); else doReject();
        } }, c.status === 'approved' ? 'Remove from TV' : 'Reject') : h('button', { class: 'btn small', onclick: function () { act(api('POST', '/combos/' + c.id + '/reset'), 'Restored').then(route); } }, 'Restore'),
        c.square_item_id ? h('span', { class: 'tag good' }, 'in Square') : null));
  }
  function manualCombo() {
    var items = (S.menu && S.menu.items) || null;
    var box = h('div', { class: 'card' }, h('h2', null, 'Create your own combo'));
    var go = function (items) {
      var opts = []; items.forEach(function (it) { it.variations.forEach(function (v) { opts.push([it.id, v.id, it.name + (v.name && v.name !== 'Regular' ? ' — ' + v.name : '') + ' ' + money(v.price_cents), v.price_cents]); }); });
      var mk = function () { return h('select', null, h('option', { value: '' }, '— choose —'), opts.map(function (o, i) { return h('option', { value: i }, o[2]); })); };
      var a = mk(), b = mk(), c = mk(); var name = h('input', { placeholder: 'e.g. Taco Tuesday Deal' }); var nameEs = h('input'); var price = h('input', { inputmode: 'decimal', placeholder: '16.99' });
      add(box, h('div', { class: 'grid g3' }, field('Item 1', a), field('Item 2', b), field('Item 3 (optional)', c), field('Name', name), field('Nombre (español)', nameEs), field('TV price ($)', price)));
      add(box, h('button', { class: 'btn primary', style: 'margin-top:10px', onclick: function () {
        var comps = [a, b, c].filter(function (s) { return s.value !== ''; }).map(function (s) { var o = opts[s.value]; return { item_id: o[0], variation_ids: [o[1]], qty: 1 }; });
        act(api('POST', '/combos', { components: comps, name_en: name.value, name_es: nameEs.value, price_cents: cents(price.value) }), 'Combo added to TV').then(route);
      } }, 'Add combo'));
    };
    if (items) go(items); else api('GET', '/menu').then(function (m) { S.menu = m; go(m.items); });
    return box;
  }

  // ---------- promotions ----------
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function promos() {
    Promise.all([api('GET', '/promotions'), api('GET', '/menu'), api('GET', '/screens'), api('GET', '/discounts')]).then(function (r) {
      var list = r[0], m = r[1], scr = r[2], disc = r[3];
      view.appendChild(promoForm({}, m, scr));
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Scheduled promotions'), list.length ? list.map(function (p) {
        return h('div', { class: 'item', style: 'grid-template-columns:1fr' }, h('div', null,
          h('div', { class: 'row' }, h('b', null, p.title_en || '(untitled)'), h('span', { class: 'tag' }, p.kind), p.active ? h('span', { class: 'tag good' }, 'active') : h('span', { class: 'tag' }, 'paused'),
            h('span', { class: 'muted small' }, scheduleText(p)), h('span', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () { view.innerHTML = ''; view.appendChild(promoForm(p, m, scr)); } }, 'Edit'),
            h('button', { class: 'btn small', onclick: function () { p.active = !p.active; act(api('POST', '/promotions', p), 'Saved').then(route); } }, p.active ? 'Pause' : 'Activate'),
            h('button', { class: 'btn bad small', onclick: function () { ask('Delete this promotion?', function () { act(api('DELETE', '/promotions/' + p.id), 'Deleted').then(route); }); } }, 'Delete'))));
      }) : h('p', { class: 'muted' }, 'No promotions yet.')));
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Square discounts'), h('p', { class: 'muted small' }, 'Discounts that exist in your Square account. Tick to advertise one on the TV (e.g. Student Discount).'),
        disc.map(function (d) {
          return h('div', { class: 'row', style: 'align-items:center;gap:10px;margin:6px 0' },
            chk(d.name, !!d.show_on_display, function (v) { act(api('PUT', '/discounts/' + d.id, { show: v }), 'Saved'); }),
            d.show_on_display ? (d.image_file ? h('img', { src: '/media/uploads/' + d.image_file, style: 'height:44px;border-radius:6px' }) : h('span', { class: 'muted small' }, 'using the built-in badge picture')) : null,
            d.show_on_display ? uploadPicker(function (file) { act(api('PUT', '/discounts/' + d.id + '/image', { file: file }), 'Picture saved').then(route); }, d.image_file ? 'Change picture' : 'Add your own picture') : null,
            d.show_on_display && d.image_file ? h('button', { class: 'btn small', onclick: function () { act(api('PUT', '/discounts/' + d.id + '/image', { file: null }), 'Back to the badge').then(route); } }, 'Use badge') : null);
        })));
    });
  }
  function scheduleText(p) {
    var t = [];
    if (p.start_date || p.end_date) t.push((p.start_date || '…') + ' → ' + (p.end_date || '…'));
    if (p.days && p.days.length) t.push(p.days.map(function (d) { return DAYS[d]; }).join(' '));
    if (p.start_time || p.end_time) t.push((p.start_time || '') + '–' + (p.end_time || ''));
    return t.join(' · ') || 'always';
  }
  function promoForm(p, m, scr) {
    p = Object.assign({ kind: 'promo', days: [], item_ids: [], screen_ids: [], active: true, priority: 0 }, p);
    var f = {}; var inp = function (k, attrs) { f[k] = h('input', Object.assign({ value: p[k] || '' }, attrs || {})); return f[k]; };
    var ta = function (k) { f[k] = h('textarea', null, p[k] || ''); return f[k]; };
    var kind = h('select', null, [['promo', 'Promotion slide'], ['special', 'Special (e.g. Lunch Special)'], ['event', 'Special event'], ['feature', 'Feature items (badge only, no slide)']].map(function (o) { var op = h('option', { value: o[0] }, o[1]); op.selected = p.kind === o[0]; return op; }));
    var dayBoxes = DAYS.map(function (d, i) { return h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: (p.days || []).indexOf(i) >= 0, 'data-d': i }), d); });
    var itemSel = h('select', { multiple: true, size: 5 }, m.items.map(function (it) { var o = h('option', { value: it.id }, it.name); o.selected = (p.item_ids || []).indexOf(it.id) >= 0; return o; }));
    var scrSel = h('select', { multiple: true, size: Math.min(4, scr.length) }, scr.map(function (s) { var o = h('option', { value: s.id }, s.name); o.selected = (p.screen_ids || []).indexOf(s.id) >= 0; return o; }));
    var img = p.image_file || ''; var imgNote = h('span', { class: 'muted small' }, img ? 'image set' : 'no image (uses linked item photo)');
    return h('div', { class: 'card' }, h('h2', null, p.id ? 'Edit promotion' : 'New promotion'),
      h('div', { class: 'grid g2' }, field('Type', kind), field('Priority (higher shows first)', inp('priority', { type: 'number' })),
        field('Title (English)', inp('title_en')), field('Título (español)', inp('title_es')),
        field('Text (English)', ta('body_en')), field('Texto (español)', ta('body_es')),
        field('Price text (optional, e.g. $16.99)', inp('price_text')), h('div', { class: 'row' }, uploadPicker(function (file) { img = file; imgNote.textContent = 'image uploaded'; }, 'Upload image'), imgNote),
        field('Start date', inp('start_date', { type: 'date' })), field('End date', inp('end_date', { type: 'date' })),
        field('From time', inp('start_time', { type: 'time' })), field('Until time', inp('end_time', { type: 'time' })),
        field('Days (none = every day)', h('div', { class: 'row' }, dayBoxes)),
        field('Linked items (hidden automatically when they sell out)', itemSel),
        field('Only on these screens (none = all)', scrSel)),
      h('div', { class: 'row', style: 'margin-top:12px' }, h('button', { class: 'btn primary', onclick: function () {
        var body = { id: p.id, kind: kind.value, image_file: img, active: p.active !== false && p.active !== 0 };
        ['title_en', 'title_es', 'body_en', 'body_es', 'price_text', 'start_date', 'end_date', 'start_time', 'end_time', 'priority'].forEach(function (k) { body[k] = f[k].value; });
        body.days = dayBoxes.map(function (l) { return l.firstChild; }).filter(function (x) { return x.checked; }).map(function (x) { return +x.getAttribute('data-d'); });
        body.item_ids = Array.prototype.filter.call(itemSel.options, function (o) { return o.selected; }).map(function (o) { return o.value; });
        body.screen_ids = Array.prototype.filter.call(scrSel.options, function (o) { return o.selected; }).map(function (o) { return +o.value; });
        if (!body.title_en) return toast('Add a title', true);
        act(api('POST', '/promotions', body), 'Promotion saved').then(route);
      } }, 'Save promotion'), p.id ? h('button', { class: 'btn', onclick: route }, 'Cancel') : null));
  }


  // ---------- music ----------
  function music() {
    api('GET', '/music').then(function (d) {
      var m = d.settings;
      var save = function (patch, msg) { return act(api('PUT', '/settings/music', patch), msg || 'Saved'); };
      var cmd = function (a, msg) { return act(api('POST', '/music/command', { action: a }), msg).then(route); };
      view.appendChild(h('div', { class: 'note warn' }, h('b', null, 'Licensing: '), 'only upload music you are licensed to play in a business (for example, your own files plus ASCAP/BMI/SESAC/GMR licenses, or music sold with business performance rights). Personal Spotify or Apple Music accounts are not allowed in a restaurant.'));
      var modeText = { auto: 'Following the schedule', on: 'Playing (manual)', off: 'Paused (manual)' }[m.mode] || m.mode;
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Now playing'),
        d.screens.map(function (s) { var mu = s.music; var on = s.last_seen_at && (Date.now() - new Date(s.last_seen_at)) < 180000;
          return h('div', { class: 'row', style: 'padding:4px 0' }, h('b', null, s.name), !on ? h('span', { class: 'tag bad' }, 'TV offline') : !mu ? h('span', { class: 'tag' }, 'no music info yet') :
            mu.blocked ? h('span', { class: 'tag warn' }, 'Waiting: press OK on the TV remote once (or turn on autoplay in Fully Kiosk)') :
            mu.playing ? h('span', { class: 'tag good' }, '♪ ' + (mu.title || 'playing') + ' · vol ' + mu.volume) : h('span', { class: 'tag' }, 'silent')); }),
        h('p', { class: 'small muted' }, 'Mode: ' + modeText + '. Status updates about once a minute.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn good', onclick: function () { cmd('play', 'Music on'); } }, '▶ Play now'),
          h('button', { class: 'btn', onclick: function () { cmd('pause', 'Music paused'); } }, '❚❚ Pause'),
          h('button', { class: 'btn', onclick: function () { cmd('skip', 'Skipped'); } }, '⏭ Skip song'),
          h('button', { class: 'btn primary', onclick: function () { cmd('auto', 'Back to schedule'); } }, 'Follow schedule'))));
      var vol = function (k, label) { var out = h('b', null, m[k] + '%'); return field(label, h('div', { class: 'row' }, h('input', { type: 'range', min: 0, max: 100, value: m[k], style: 'flex:1', oninput: function (e) { out.textContent = e.target.value + '%'; }, onchange: function (e) { var p = {}; p[k] = +e.target.value; save(p, 'Volume saved'); } }), out)); };
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Volume'), h('div', { class: 'grid g2' }, vol('volume', 'Normal volume'), vol('busyVolume', 'Busy-time volume (e.g. lunch rush)')),
        h('p', { class: 'small muted' }, 'Tip: set the TV\'s own volume once to a comfortable level, then fine-tune here.')));
      var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      var winText = function (w) { return w.map(function (x) { return x.days.map(function (dd) { return DAYS[dd]; }).join(' ') + ' ' + x.start + '–' + x.end; }).join(' · '); };
      var editor = function (key, list) {
        var rows = h('div', { class: 'grid' }); var data = JSON.parse(JSON.stringify(list || []));
        var draw = function () { rows.innerHTML = ''; data.forEach(function (w, i) {
          add(rows, h('div', { class: 'row' }, DAYS.map(function (dn, di) { return h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: w.days.indexOf(di) >= 0, onchange: function (e) { if (e.target.checked) w.days.push(di); else w.days = w.days.filter(function (x) { return x !== di; }); } }), dn); }),
            h('input', { type: 'time', value: w.start, style: 'max-width:130px', onchange: function (e) { w.start = e.target.value; } }), '–',
            h('input', { type: 'time', value: w.end, style: 'max-width:130px', onchange: function (e) { w.end = e.target.value; } }),
            h('button', { class: 'btn small bad', onclick: function () { data.splice(i, 1); draw(); } }, 'Remove'))); }); };
        draw();
        return h('div', null, rows, h('div', { class: 'row', style: 'margin-top:8px' }, h('button', { class: 'btn small', onclick: function () { data.push({ days: [2, 3, 4, 5, 6], start: '11:00', end: '15:00' }); draw(); } }, '+ Add time'),
          h('button', { class: 'btn small primary', onclick: function () { var p = {}; p[key] = data; save(p, 'Schedule saved'); } }, 'Save')));
      };
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'When music plays'),
        chk('Follow Lotería\'s opening hours from Square', m.followBusinessHours, function (v) { save({ followBusinessHours: v }).then(route); }),
        m.followBusinessHours ? h('p', { class: 'small' }, 'Current hours: ' + winText(d.businessHours)) : editor('windows', m.windows),
        h('h3', { style: 'margin-top:14px' }, 'Busy times (uses the busy-time volume)'), editor('busyWindows', m.busyWindows),
        h('div', { style: 'margin-top:10px' }, chk('Shuffle songs', m.shuffle, function (v) { save({ shuffle: v }); }))));
      var input = h('input', { type: 'file', accept: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,audio/wav,.mp3,.m4a,.ogg,.wav', multiple: true, style: 'display:none' });
      var prog = h('span', { class: 'muted small' });
      input.onchange = function () {
        var files = Array.prototype.slice.call(input.files); var i = 0;
        var next = function () {
          if (i >= files.length) { toast('Upload finished'); return route(); }
          var f = files[i++]; prog.textContent = 'Uploading ' + i + ' of ' + files.length + ': ' + f.name;
          if (f.size > 60 * 1024 * 1024) { toast(f.name + ' is over 60 MB', true); return next(); }
          fetch('/api/admin/music/upload', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'loteria-admin', 'X-Filename': encodeURIComponent(f.name), 'Content-Type': 'application/octet-stream' }, body: f })
            .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(f.name + ': ' + (j.error || r.status)); }); })
            .catch(function (e) { toast(e.message, true); }).then(next);
        };
        next();
      };
      var total = d.tracks.reduce(function (a, t) { return a + (t.bytes || 0); }, 0);
      view.appendChild(h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, 'Songs (' + d.tracks.length + ')'), h('span', { class: 'muted small' }, (total / 1048576).toFixed(0) + ' MB'), h('span', { class: 'spacer' }),
          input, h('button', { class: 'btn primary', onclick: function () { input.click(); } }, 'Upload songs')), prog,
        d.tracks.length ? h('table', { style: 'margin-top:10px' }, h('tbody', null, d.tracks.map(function (t) {
          return h('tr', null, h('td', null, h('input', { value: t.title, onchange: function (e) { act(api('PUT', '/music/tracks/' + t.id, { title: e.target.value }), 'Renamed'); } })),
            h('td', null, chk('On', !!t.enabled, function (v) { act(api('PUT', '/music/tracks/' + t.id, { enabled: v }), v ? 'Added to rotation' : 'Removed from rotation'); })),
            h('td', null, h('button', { class: 'btn small bad', onclick: function () { ask('Delete "' + t.title + '"?', function () { act(api('DELETE', '/music/tracks/' + t.id), 'Deleted').then(route); }); } }, 'Delete')));
        }))) : h('p', { class: 'muted' }, 'No songs yet. Upload MP3 files from your phone or computer.')));
    });
  }

  // ---------- pricing ----------
  var KIND = { increase: ['Raise price (margin)', 'warn'], increase_test: ['Test a small increase', 'warn'], decrease: ['Consider lowering', 'accent'], quantity_pricing: ['Quantity pricing', 'pink'], promote: ['High margin — promote', 'good'], low_performer: ['Low performer', 'bad'] };
  function pricing() {
    api('GET', '/pricing').then(function (list) {
      var wa = S.status && S.status.writes.effective;
      view.appendChild(h('div', { class: 'note' + (wa ? ' warn' : '') }, wa ? 'Square writes are ENABLED. Approved price changes can be sent to Square — you will see exactly what changes and must confirm each one.' : 'Read-only mode: these are recommendations only. Prices in Square never change without your explicit approval (and writes are currently switched off).'));
      var card = h('div', { class: 'card' }, h('h2', null, 'Pricing recommendations'));
      if (!list.length) add(card, h('p', { class: 'muted' }, 'No recommendations right now.'));
      list.forEach(function (r) {
        var k = KIND[r.kind] || [r.kind, ''];
        var priceIn = r.suggested_cents ? h('input', { value: dollars(r.suggested_cents), style: 'max-width:100px', inputmode: 'decimal' }) : null;
        add(card, h('div', { class: 'item', style: 'grid-template-columns:1fr' }, h('div', null,
          h('div', { class: 'row' }, h('span', { class: 'tag ' + k[1] }, k[0]), h('b', null, (r.item_name || '') + (r.variation_name && r.variation_name !== 'Regular' ? ' — ' + r.variation_name : '')),
            r.current_cents ? h('span', null, money(r.current_cents) + (r.suggested_cents ? ' → ' + money(r.suggested_cents) : '')) : null,
            h('span', { class: 'tag ' + (r.status === 'approved' ? 'good' : r.status === 'rejected' ? 'bad' : r.status === 'applied' ? 'accent' : '') }, r.status)),
          h('div', { class: 'small', style: 'margin:6px 0' }, r.reason),
          r.status === 'pending' ? h('div', { class: 'row' },
            h('button', { class: 'btn good small', onclick: function () {
              if (!wa || !r.variation_id || !r.suggested_cents) return act(api('POST', '/pricing/' + r.id + '/approve'), wa ? 'Approved' : 'Approved — Square writes are off, so change it in Square yourself').then(route);
              api('POST', '/pricing/' + r.id + '/preview-apply', { price_cents: r.suggested_cents }).then(function (x) {
                ask('Approve and change the price in Square?\n\n' + r.item_name + (r.variation_name && r.variation_name !== 'Regular' ? ' ' + r.variation_name : '') + '\n' + money(x.preview.from) + ' → ' + money(x.preview.to) + '\nLotería only — J-Mart is not touched.', function () {
                api('POST', '/pricing/' + r.id + '/approve').then(function () { return api('POST', '/pricing/' + r.id + '/apply', { confirm: true, price_cents: r.suggested_cents }); })
                  .then(function () { toast('Price changed in Square'); route(); }).catch(function (e) { toast(e.message, true); route(); }); });
              }).catch(function (e) { toast(e.message, true); });
            } }, wa && r.suggested_cents ? 'Approve & apply' : 'Approve'),
            h('button', { class: 'btn bad small', onclick: function () { act(api('POST', '/pricing/' + r.id + '/reject'), 'Dismissed').then(route); } }, 'Dismiss')) : null,
          r.status === 'approved' && r.suggested_cents ? h('div', { class: 'row' }, priceIn,
            h('button', { class: 'btn primary small', disabled: !wa, title: wa ? '' : 'Writes are off — change the price in Square yourself, or enable writes in Settings', onclick: function () {
              var pc = cents(priceIn.value);
              api('POST', '/pricing/' + r.id + '/preview-apply', { price_cents: pc }).then(function (x) {
                ask('Change the price in Square?\n\n' + r.item_name + ' ' + (r.variation_name || '') + '\n' + money(x.preview.from) + ' → ' + money(x.preview.to) + '\nApplies to Lotería only (' + x.preview.mode.replace(/_/g, ' ') + ').', function () {
                  act(api('POST', '/pricing/' + r.id + '/apply', { confirm: true, price_cents: pc }), 'Price updated in Square').then(route);
                });
              }).catch(function (e) { toast(e.message, true); });
            } }, 'Apply in Square…'), wa ? null : h('span', { class: 'muted small' }, 'Approved — update it in Square when ready.')) : null)));
      });
      view.appendChild(card);
    });
  }

  // ---------- sales ----------
  var LABEL_NAMES = { most_popular: 'Most Popular', customer_favorite: 'Customer Favorite', trending_today: 'Trending Today', trending_week: 'Trending', top_drink: 'Most Popular Drink', top_side: 'Most Popular Side', perfect_pairing: 'Perfect Pairing', lunch_special: 'Lunch Favorite', dinner_favorite: 'Dinner Favorite', featured: "Chef's Pick" };
  function sales() {
    api('GET', '/analytics').then(function (a) {
      var an = a.analysis; if (!an) return view.appendChild(h('div', { class: 'card' }, 'No sales data yet.'));
      var fams = an.families.filter(function (f) { return f.inCatalog; });
      var max = Math.max.apply(null, fams.map(function (f) { return f.share; }));
      view.appendChild(h('div', { class: 'grid g4' }, stat('Orders analysed', an.orders), stat('Avg. lunch order', money(an.atv.byDaypart.lunch.meanCents)), stat('Avg. dinner order', money(an.atv.byDaypart.dinner.meanCents)), stat('Items per order', an.atv.itemsPerOrder)));
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Share of orders by item'), h('p', { class: 'muted small' }, 'Last ' + an.windowDays + ' days · hover a bar for details'),
        h('div', { class: 'bars' }, fams.map(function (f) {
          return h('div', { class: 'barrow', title: f.name + ': in ' + pct(f.share) + ' of orders (' + f.orders + '), revenue ' + money(f.revenueCents) },
            h('span', null, f.name), h('div', { class: 'track' }, h('div', { class: 'fill', style: 'width:' + (f.share / max * 100).toFixed(1) + '%' })), h('span', { class: 'right' }, pct(f.share)));
        }))));
      view.appendChild(h('div', { class: 'card tablewrap' }, h('h2', null, 'Item performance'), h('table', null,
        h('thead', null, h('tr', null, ['Item', 'Orders', 'Revenue', 'Trend (7d vs 28d)', 'Last 12 weeks', 'Lunch / dinner', 'Status'].map(function (x) { return h('th', null, x); }))),
        h('tbody', null, fams.map(function (f) {
          return h('tr', null, h('td', null, h('b', null, f.name), h('div', { class: 'small muted' }, f.role)), h('td', null, f.orders), h('td', null, money(f.revenueCents)),
            h('td', null, f.trendRatio ? (f.trendRatio >= 1 ? '▲ ' : '▼ ') + Math.round(Math.abs(f.trendRatio - 1) * 100) + '%' : '—'),
            h('td', null, spark(f.weeklyShare)), h('td', { class: 'small' }, f.lunchIndex + '× / ' + f.dinnerIndex + '×'),
            h('td', null, f.declining ? h('span', { class: 'tag bad' }, 'declining') : f.trendRatio >= 1.25 ? h('span', { class: 'tag accent' }, 'trending') : null));
        })))));
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Orders by day and hour'), heatmap(an)));
      view.appendChild(h('div', { class: 'card tablewrap' }, h('h2', null, 'Bought together'), h('table', null,
        h('thead', null, h('tr', null, ['Pair', 'Orders together', '% of 1st item\'s orders', 'Lift'].map(function (x) { return h('th', null, x); }))),
        h('tbody', null, an.pairs.slice(0, 20).map(function (p) { var n = function (k) { var f = an.families.filter(function (x) { return x.family === k; })[0]; return f ? f.name : k; };
          return h('tr', null, h('td', null, n(p.a) + ' + ' + n(p.b)), h('td', null, p.together), h('td', null, pct(p.confAB)), h('td', null, p.lift + '×')); })))));
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Why each TV badge was given'), a.labels.map(function (l) {
        var f = an.families.filter(function (x) { return x.family === l.target_id; })[0];
        return h('div', { style: 'padding:6px 0;border-bottom:1px solid var(--line)' }, h('span', { class: 'tag pink' }, LABEL_NAMES[l.label] || l.label), h('b', null, f ? f.name : l.target_id), h('div', { class: 'small muted' }, String(l.evidence || '').split('|')[0]));
      })));
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Average order by channel'), h('table', null, h('tbody', null, Object.keys(an.atv.bySource).map(function (k) { var v = an.atv.bySource[k]; return h('tr', null, h('td', null, k), h('td', null, v.orders + ' orders'), h('td', null, money(v.meanCents))); })))));
    });
  }
  function spark(vals) {
    var w = 110, hgt = 26, max = Math.max.apply(null, vals.concat([0.0001]));
    var pts = vals.map(function (v, i) { return (i * w / (vals.length - 1)).toFixed(1) + ',' + (hgt - 2 - v / max * (hgt - 4)).toFixed(1); }).join(' ');
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('width', w); svg.setAttribute('height', hgt); svg.setAttribute('class', 'spark');
    var pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline'); pl.setAttribute('points', pts); pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', '#C4006A'); pl.setAttribute('stroke-width', '2'); pl.setAttribute('stroke-linejoin', 'round');
    var t = document.createElementNS('http://www.w3.org/2000/svg', 'title'); t.textContent = 'Weekly share of orders: ' + vals.map(function (v) { return Math.round(v * 100) + '%'; }).join(', ');
    svg.appendChild(t); svg.appendChild(pl); return svg;
  }
  function heatmap(an) {
    var hours = []; for (var x = 10; x <= 23; x++) hours.push(x);
    var max = 1; an.heatmap.forEach(function (r) { r.forEach(function (v) { if (v > max) max = v; }); });
    var g = h('div', { class: 'heat' }, h('span'), hours.map(function (x) { return h('span', { class: 'h' }, (x % 12 || 12) + (x < 12 ? 'a' : 'p')); }));
    [2, 3, 4, 5, 6, 0, 1].forEach(function (d) {
      add(g, h('span', { class: 'h', style: 'text-align:left' }, an.dowNames[d]));
      hours.forEach(function (x) { var v = an.heatmap[d][x] || 0; var t = v / max;
        add(g, h('span', { class: 'c', title: an.dowNames[d] + ' ' + (x % 12 || 12) + (x < 12 ? 'am' : 'pm') + ': ' + v + ' orders', style: 'background:' + (v ? 'rgba(196,0,106,' + (0.08 + t * 0.92).toFixed(2) + ')' : '#F1ECE4') })); });
    });
    return h('div', null, g, h('p', { class: 'small muted' }, 'Darker = more orders. Totals over the analysis window.'));
  }

  // ---------- costs ----------
  function costs() {
    Promise.all([api('GET', '/menu'), api('GET', '/ingredients')]).then(function (r) {
      var m = r[0], ing = r[1];
      view.appendChild(h('div', { class: 'note' }, 'Optional: enter what each item costs you to make. Margins, combo prices and price recommendations then use your real numbers instead of an assumed ' + S.settings.combos.assumedFoodCostPct + '% food cost. Costs never leave this server.'));
      var card = h('div', { class: 'card tablewrap' }, h('h2', null, 'Cost per item'));
      var tb = h('tbody');
      m.items.forEach(function (it) { it.variations.forEach(function (v) {
        var c = v.cost; var inp = h('input', { value: c && c.source === 'entered' ? dollars(c.cents) : '', placeholder: c && c.source === 'recipe' ? dollars(c.cents) + ' (recipe)' : '0.00', inputmode: 'decimal', style: 'max-width:110px',
          onchange: function () { act(api('PUT', '/costs', { target_type: 'variation', target_id: v.id, cost_cents: inp.value === '' ? null : cents(inp.value) }), 'Cost saved').then(function () { costs2(); }); } });
        var margin = c && v.price_cents ? Math.round((v.price_cents - c.cents) / v.price_cents * 100) + '%' : '—';
        add(tb, h('tr', null, h('td', null, it.name + (v.name && v.name !== 'Regular' ? ' — ' + v.name : '')), h('td', null, money(v.price_cents)), h('td', null, inp), h('td', null, margin)));
      }); });
      add(card, h('table', null, h('thead', null, h('tr', null, ['Item', 'Price', 'Your cost ($)', 'Margin'].map(function (x) { return h('th', null, x); }))), tb));
      view.appendChild(card);
      view.appendChild(ingredientsCard(ing, m));
    });
  }
  function costs2() { route(); }
  function ingredientsCard(ing, m) {
    var card = h('div', { class: 'card' }, h('h2', null, 'Ingredients & recipes (optional)'), h('p', { class: 'muted small' }, 'Instead of typing a cost per item, list ingredient costs and how much each item uses — cost updates everywhere when an ingredient price changes.'));
    var name = h('input', { placeholder: 'e.g. Corn tortilla' }), unit = h('input', { placeholder: 'each / oz / lb' }), cost = h('input', { placeholder: 'cost per unit ($)', inputmode: 'decimal' });
    add(card, h('div', { class: 'grid g4' }, name, unit, cost, h('button', { class: 'btn primary', onclick: function () { act(api('POST', '/ingredients', { name: name.value, unit: unit.value, unit_cost_cents: parseFloat(cost.value) * 100 }), 'Ingredient added').then(route); } }, 'Add ingredient')));
    add(card, h('table', null, h('tbody', null, ing.ingredients.map(function (i) {
      return h('tr', null, h('td', null, i.name), h('td', null, i.unit), h('td', null, '$' + (i.unit_cost_cents / 100).toFixed(3) + ' / ' + (i.unit || 'unit')),
        h('td', null, h('button', { class: 'btn bad small', onclick: function () { act(api('DELETE', '/ingredients/' + i.id), 'Removed').then(route); } }, 'Remove')));
    }))));
    if (ing.ingredients.length) {
      var vsel = h('select', null, m.items.reduce(function (a, it) { return a.concat(it.variations.map(function (v) { return h('option', { value: v.id }, it.name + (v.name && v.name !== 'Regular' ? ' — ' + v.name : '')); })); }, []));
      var lines = h('div', { class: 'grid' });
      var draw = function () {
        lines.innerHTML = '';
        var cur = ing.recipes.filter(function (r) { return r.variation_id === vsel.value; });
        ing.ingredients.forEach(function (i) { var r = cur.filter(function (x) { return x.ingredient_id === i.id; })[0];
          add(lines, h('div', { class: 'row' }, h('span', { style: 'min-width:180px' }, i.name), h('input', { 'data-i': i.id, value: r ? r.qty : '', placeholder: 'qty (' + (i.unit || 'units') + ')', style: 'max-width:140px', inputmode: 'decimal' }))); });
      };
      vsel.onchange = draw; draw();
      add(card, h('h3', { style: 'margin-top:14px' }, 'Recipe'), field('Item', vsel), lines, h('button', { class: 'btn primary', style: 'margin-top:8px', onclick: function () {
        var body = Array.prototype.map.call(lines.querySelectorAll('input'), function (x) { return { ingredient_id: +x.getAttribute('data-i'), qty: parseFloat(x.value) || 0 }; });
        act(api('PUT', '/recipes/' + vsel.value, body), 'Recipe saved').then(route);
      } }, 'Save recipe'));
    }
    return card;
  }

  // ---------- screens ----------
  function screens() {
    Promise.all([api('GET', '/screens'), api('GET', '/menu')]).then(function (r) {
      var list = r[0], m = r[1];
      list.forEach(function (s) { view.appendChild(screenCard(s, m)); });
      view.appendChild(screenCard({ name: '', key: '', settings: {} }, m));
    });
  }
  function screenCard(s, m) {
    var st = s.settings || {}; var name = h('input', { value: s.name, placeholder: 'e.g. Drinks TV' }); var key = h('input', { value: s.key, placeholder: 'e.g. drinks' });
    var sel = function (opts, val) { return h('select', null, opts.map(function (o) { var op = h('option', { value: o[0] }, o[1]); op.selected = String(val || '') === o[0]; return op; })); };
    var lang = sel([['', 'Same as Settings'], ['both', 'English + Spanish'], ['en', 'English'], ['es', 'Español'], ['alternate', 'Alternate']], st.language);
    var sold = sel([['', 'Same as Settings'], ['badge', 'Show "Sold Out"'], ['hide', 'Hide']], st.soldOutMode);
    var types = ['menu', 'favorites', 'combos', 'promo', 'jmart']; var cur = st.slideTypes || types;
    var tboxes = types.map(function (t) { return h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: cur.indexOf(t) >= 0, 'data-t': t }), t); });
    var musicBox = h('input', { type: 'checkbox', checked: st.music !== false });
    var cats = h('select', { multiple: true, size: 6 }, m.categories.map(function (c) { var o = h('option', { value: c.id }, c.name); o.selected = (st.categoryIds || []).indexOf(c.id) >= 0; return o; }));
    var on = s.last_seen_at && (Date.now() - new Date(s.last_seen_at)) < 180000;
    var url = location.origin + '/display?screen=' + (s.key || 'KEY');
    return h('div', { class: 'card' },
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, s.id ? s.name : 'Add a TV screen'), s.id ? h('span', { class: 'tag ' + (on ? 'good' : 'bad') }, on ? 'online' : 'offline · last seen ' + ago(s.last_seen_at)) : null),
      s.id ? h('p', { class: 'small' }, 'TV address: ', h('a', { href: url, target: '_blank', rel: 'noopener' }, url)) : null,
      h('div', { class: 'grid g3' }, field('Name', name), field('Short key (used in the address)', key), field('Language', lang), field('Sold-out items', sold),
        field('Show only these categories (none = all)', cats), field('Slides on this TV', h('div', { class: 'grid' }, tboxes)), field('Music', h('label', { class: 'chk' }, musicBox, 'Play background music on this TV'))),
      h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: 'btn primary', onclick: function () {
        var settings = { language: lang.value || null, soldOutMode: sold.value || null, slideTypes: tboxes.map(function (l) { return l.firstChild; }).filter(function (x) { return x.checked; }).map(function (x) { return x.getAttribute('data-t'); }),
          categoryIds: Array.prototype.filter.call(cats.options, function (o) { return o.selected; }).map(function (o) { return o.value; }), music: musicBox.checked };
        act(api('POST', '/screens', { id: s.id, name: name.value, key: key.value, settings: settings }), 'Screen saved').then(route);
      } }, s.id ? 'Save' : 'Add screen'),
        s.id && s.key !== 'main' ? h('button', { class: 'btn bad', onclick: function () { ask('Remove this screen?', function () { act(api('DELETE', '/screens/' + s.id), 'Removed').then(route); }); } }, 'Remove') : null));
  }

  // ---------- settings ----------
  function settingsView() {
    api('GET', '/settings').then(function (all) {
      S.settings = all;
      var B = all.branding, D = all.display;
      var save = function (sec, patch, msg) { return act(api('PUT', '/settings/' + sec, patch), msg || 'Saved').then(function (x) { S.settings[sec] = x; refreshStatus(); }); };
      var txt = function (sec, k, label, obj) { return field(label, h('input', { value: (obj || all[sec])[k] || '', onchange: function (e) { var p = {}; p[k] = e.target.value; save(sec, p); } })); };
      var num = function (sec, k, label, step) { return field(label, h('input', { type: 'number', step: step || 1, value: all[sec][k], onchange: function (e) { var p = {}; p[k] = parseFloat(e.target.value); save(sec, p); } })); };
      var select = function (sec, k, label, opts) { return field(label, h('select', { onchange: function (e) { var p = {}; p[k] = e.target.value; save(sec, p); } }, opts.map(function (o) { var op = h('option', { value: o[0] }, o[1]); op.selected = all[sec][k] === o[0]; return op; }))); };
      var bool = function (sec, k, label) { return chk(label, all[sec][k], function (v) { var p = {}; p[k] = v; save(sec, p); }); };
      var colors = Object.keys(B.colors).map(function (k) { return field(k, h('input', { type: 'color', value: B.colors[k], onchange: function (e) { var c = {}; c[k] = e.target.value; save('branding', { colors: c }); } })); });
      var fontOpts = ['Alfa Slab One', 'Anton', 'Barlow Condensed', 'Barlow', 'Poppins'].map(function (f) { return [f, f]; });
      var font = function (k, label) { return field(label, h('select', { onchange: function (e) { var f = {}; f[k] = e.target.value; save('branding', { fonts: f }); } }, fontOpts.map(function (o) { var op = h('option', { value: o[0] }, o[1]); op.selected = B.fonts[k] === o[0]; return op; }))); };

      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'TV display'), h('div', { class: 'grid g3' },
        select('display', 'language', 'Language', [['both', 'English + Spanish'], ['en', 'English only'], ['es', 'Español solamente'], ['alternate', 'Alternate EN / ES each rotation']]),
        select('display', 'soldOutMode', 'Sold-out items', [['badge', 'Show with "Sold Out" stamp'], ['hide', 'Hide completely']]),
        select('display', 'screenMode', 'TV layout', [['single', 'One screen — whole menu, specials pop in'], ['rotate', 'Pages that take turns']]),
        num('display', 'popSeconds', 'One screen: seconds a special stays up'),
        num('display', 'popGapSeconds', 'One screen: seconds between specials'),
        num('display', 'slideSeconds', 'Seconds per slide'),
        select('display', 'transition', 'Transition', [['slide', 'Slide'], ['fade', 'Fade'], ['none', 'None (low-power devices)']]),
        select('display', 'density', 'Layout density', [['comfortable', 'Comfortable (auto-compacts when it saves a slide)'], ['compact', 'Always compact']]),
        select('display', 'priceStyle', 'Price style', [['dollars', '$13.99'], ['plain', '13.99']]),
        select('display', 'performance', 'Effects / speed', [['auto', 'Auto (lighter on TV boxes)'], ['lite', 'Lite — smoothest on onn / Fire TV'], ['full', 'Full effects (fast PC or tablet)']])),
        h('div', { class: 'grid g3', style: 'margin-top:12px' }, bool('display', 'showDescriptions', 'Show descriptions'), bool('display', 'showLabels', 'Show badges (Most Popular, Trending…)'),
          bool('display', 'showModifierChoices', 'Show meat choices'), bool('display', 'showFeaturedSlide', 'Customer Favorites slide'), bool('display', 'showDrinksSlide', 'Drinks slide ("add a drink")'), bool('display', 'showCombos', 'Combo slides'), bool('display', 'showJmartSlide', 'J-Mart slide'))));

      var logoNote = h('span', { class: 'muted small' }, B.logoFile ? 'custom logo' : 'using Square logo');
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Branding'), h('div', { class: 'grid g2' },
        txt('branding', 'restaurantName', 'Restaurant name'), h('div', { class: 'row' }, uploadPicker(function (f) { save('branding', { logoFile: f }, 'Logo updated'); logoNote.textContent = 'custom logo'; }, 'Upload logo'), logoNote,
          B.logoFile ? h('button', { class: 'btn small', onclick: function () { save('branding', { logoFile: '' }, 'Using Square logo'); } }, 'Use Square logo') : null),
        txt('branding', 'tagline_en', 'Tagline (English)'), txt('branding', 'tagline_es', 'Tagline (español)'),
        txt('branding', 'footer_en', 'Footer text (English)'), txt('branding', 'footer_es', 'Footer text (español)'), txt('branding', 'instagram', 'Instagram handle'),
        h('div', null, bool('branding', 'showPapelPicado', 'Papel picado banner'))),
        h('h3', { style: 'margin-top:14px' }, 'Colors'), h('div', { class: 'swatches' }, colors),
        h('h3', { style: 'margin-top:14px' }, 'Fonts'), h('div', { class: 'grid g3' }, font('display', 'Logo / big titles'), font('heading', 'Item names & prices'), font('body', 'Descriptions'))));

      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Lunch & dinner hours'), h('div', { class: 'grid g4' },
        txt('hours', 'lunchStart', 'Lunch starts'), txt('hours', 'lunchEnd', 'Lunch ends'), txt('hours', 'dinnerStart', 'Dinner starts'), txt('hours', 'dinnerEnd', 'Dinner ends'))));

      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'J-Mart slide'), h('div', { class: 'grid g2' },
        txt('jmart', 'title_en', 'Title (English)'), txt('jmart', 'title_es', 'Título (español)'), txt('jmart', 'body_en', 'Text (English)'), txt('jmart', 'body_es', 'Texto (español)'),
        num('jmart', 'everyNSlides', 'Show after every N slides'), h('div', { class: 'row' }, uploadPicker(function (f) { save('jmart', { imageFile: f }, 'Image set'); }, 'Upload J-Mart photo')))));

      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Recommendation rules'), h('div', { class: 'grid g4' },
        num('analytics', 'windowDays', 'Days of history to analyse'), num('analytics', 'trendingRecentDays', 'Trending: recent days'), num('analytics', 'trendingMinRatio', 'Trending: min. growth (1.25 = +25%)', 0.05),
        num('combos', 'maxDiscountPct', 'Max combo discount %'), num('combos', 'minMarginPct', 'Min combo margin %'), num('combos', 'assumedFoodCostPct', 'Assumed food cost % (no cost entered)'),
        num('combos', 'attachUpliftPts', 'Assumed combo uplift (pts)'), num('pricing', 'targetMarginPct', 'Target margin %'), num('pricing', 'maxIncreasePct', 'Max price increase %')),
        h('div', { style: 'margin-top:10px' }, chk('Ignore delivery-app orders (DoorDash) in popularity', (all.analytics.excludeSources || []).indexOf('DoorDash') >= 0, function (v) {
          save('analytics', { excludeSources: v ? ['DoorDash', 'DoorDash - Storefront'] : [] }); }))));

      var w = S.status ? S.status.writes : { envAllowed: false };
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Square write access'),
        h('p', { class: 'small' }, w.envAllowed ? 'Writes are allowed by SQUARE_ALLOW_WRITES=true in Railway. Approved combos are added to Square and approved price changes can be applied — each one asks you to confirm first. Untick below to pause all writes.' : 'Read-only: the app never changes Square. To let approved combos and price changes go to Square, add SQUARE_ALLOW_WRITES=true in Railway → Variables.'),
        h('div', { class: 'row' }, chk('Allow writes to Square', all.square.writesEnabled !== false, function (v) { save('square', { writesEnabled: v }); }),
          chk('Approving a combo adds it to Square', all.combos.autoCreateInSquare !== false, function (v) { save('combos', { autoCreateInSquare: v }); }),
          h('span', { class: 'tag ' + (w.envAllowed ? 'warn' : 'good') }, '.env: ' + (w.envAllowed ? 'writes permitted' : 'read-only')))));

      var cur = h('input', { type: 'password', placeholder: 'Current password' }), nx = h('input', { type: 'password', placeholder: 'New password (8+ characters)' });
      view.appendChild(h('div', { class: 'card' }, h('h2', null, 'Dashboard password'), h('div', { class: 'grid g3' }, cur, nx,
        h('button', { class: 'btn primary', onclick: function () { act(api('PUT', '/password', { current: cur.value, next: nx.value }), 'Password changed'); } }, 'Change password'))));
      view.insertBefore(themesCard(), view.firstChild);
      view.appendChild(aliasCard());
    });
  }
  function aliasCard() {
    var card = h('div', { class: 'card' }, h('h2', null, 'Old item names'), h('p', { class: 'muted small' }, 'Sales history keeps working after you rename items in Square. Items are grouped automatically (e.g. "Tacos — Orden de Tacos (4)" counts as 4 tacos). If an old name is grouped wrong, map it here.'));
    api('GET', '/aliases').then(function (a) {
      var fam = h('select', null, a.families.map(function (f) { return h('option', { value: f }, f); }));
      var pat = h('input', { placeholder: 'old item name|variation name  (or name|*)' }), pack = h('input', { placeholder: 'pack size', inputmode: 'numeric' });
      add(card, h('div', { class: 'grid g4' }, pat, fam, pack, h('button', { class: 'btn', onclick: function () { act(api('POST', '/aliases', { pattern: pat.value, family: fam.value, pack_count: pack.value }), 'Mapped').then(route); } }, 'Add mapping')));
      if (a.unmapped.length) add(card, h('p', { class: 'small', style: 'margin-top:10px' }, 'Names in your history that no longer match a current item: ', a.unmapped.map(function (u) { return h('span', { class: 'tag' }, (u.item_name || '') + (u.variation_name ? ' | ' + u.variation_name : '') + ' (' + u.n + ')'); })));
      a.aliases.forEach(function (x) { add(card, h('div', { class: 'row small' }, x.pattern + ' → ' + x.family + (x.pack_count ? ' ×' + x.pack_count : ''), h('button', { class: 'btn small bad', onclick: function () { act(api('DELETE', '/aliases', { pattern: x.pattern }), 'Removed').then(route); } }, 'Remove'))); });
    });
    return card;
  }


  // ---------- themes ----------
  function themesCard() {
    var card = h('div', { class: 'card' }, h('h2', null, 'Themes & seasons'));
    api('GET', '/themes').then(function (d) {
      var st = d.settings; var list = d.themes;
      var nameOf = function (id) { var t = list.filter(function (x) { return x.id === id; })[0]; return t ? t.name : id; };
      var opts = function (val) { return list.map(function (t) { var o = h('option', { value: t.id }, t.name); o.selected = t.id === val; return o; }); };
      var save = function (patch, msg) { return act(api('PUT', '/settings/themes', patch), msg || 'Saved').then(function () { route(); }); };
      add(card, h('p', null, 'Showing today: ', h('b', null, nameOf(d.todayTheme))));
      var mode = h('select', { onchange: function () { save({ mode: mode.value }); } }, h('option', { value: 'calendar' }, 'Switch automatically by the calendar below'), h('option', { value: 'fixed' }, 'Always use one theme'));
      mode.value = st.mode;
      var fixed = h('select', { onchange: function () { save({ fixed: fixed.value }); } }, opts(st.fixed));
      var fallback = h('select', { onchange: function () { save({ fallback: fallback.value }); } }, opts(st.fallback));
      add(card, h('div', { class: 'grid g3' }, field('How the theme is chosen', mode), st.mode === 'fixed' ? field('Theme', fixed) : field('Between seasons use', fallback)));
      // calendar editor
      var rows = JSON.parse(JSON.stringify(st.calendar || []));
      var box = h('div', { class: 'grid', style: 'margin-top:10px' });
      var draw = function () {
        box.innerHTML = '';
        rows.forEach(function (r, i) {
          var sel = h('select', { onchange: function () { r.theme = sel.value; } }, opts(r.theme));
          add(box, h('div', { class: 'row' }, h('span', { style: 'min-width:0;flex:2' }, sel),
            h('input', { value: r.from, style: 'max-width:120px', placeholder: 'MM-DD', onchange: function (e) { r.from = e.target.value.trim(); } }), 'to',
            h('input', { value: r.to, style: 'max-width:120px', placeholder: 'MM-DD', onchange: function (e) { r.to = e.target.value.trim(); } }),
            h('button', { class: 'btn small', onclick: function () { if (i > 0) { rows.splice(i - 1, 0, rows.splice(i, 1)[0]); draw(); } } }, '↑'),
            h('button', { class: 'btn small bad', onclick: function () { rows.splice(i, 1); draw(); } }, 'Remove')));
        });
      };
      draw();
      if (st.mode !== 'fixed') add(card, [h('h3', { style: 'margin-top:12px' }, 'Season calendar'),
        h('p', { class: 'small muted' }, 'Dates are month-day (12-01 = December 1). Ranges can cross New Year. For Easter use easter-14 / easter+1 (days from Easter Sunday; it moves every year). If dates overlap, the higher row wins.'),
        box, h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'btn small', onclick: function () { rows.push({ theme: 'classic', from: '01-01', to: '01-31' }); draw(); } }, '+ Add season'),
          h('button', { class: 'btn small primary', onclick: function () {
            var bad = rows.filter(function (r) { return !/^(\d\d-\d\d|easter[+-]?\d*)$/.test(r.from) || !/^(\d\d-\d\d|easter[+-]?\d*)$/.test(r.to); });
            if (bad.length) return toast('Use dates like 12-01, or easter-14', true);
            save({ calendar: rows }, 'Calendar saved');
          } }, 'Save calendar'))]);
      // theme list
      add(card, h('h3', { style: 'margin-top:14px' }, 'All themes'));
      add(card, h('table', null, h('tbody', null, list.map(function (t) {
        return h('tr', null, h('td', null, h('b', null, t.name), t.builtIn ? null : h('span', { class: 'tag accent', style: 'margin-left:6px' }, 'uploaded')),
          h('td', { class: 'right nowrap' },
            h('a', { class: 'btn small', href: '/display?theme=' + encodeURIComponent(t.id) + '&preview=1', target: '_blank', rel: 'noopener' }, 'Preview'), ' ',
            h('a', { class: 'btn small', href: '/api/admin/themes/' + encodeURIComponent(t.id) + '/export' }, 'Download pack'), ' ',
            t.builtIn ? null : h('button', { class: 'btn small bad', onclick: function () { ask('Delete theme "' + t.name + '"?', function () { act(api('DELETE', '/themes/' + t.id), 'Deleted').then(route); }); } }, 'Delete')));
      }))));
      // upload
      var inp = h('input', { type: 'file', accept: '.zip,application/zip', style: 'display:none', onchange: function () {
        var f = inp.files[0]; if (!f) return;
        fetch('/api/admin/themes/upload', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'loteria-admin', 'Content-Type': 'application/zip' }, body: f })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Upload failed'); return j; }); })
          .then(function (j) { toast('Theme "' + j.name + '" added — put it in the calendar to use it'); route(); }).catch(function (e) { toast(e.message, true); });
      } });
      add(card, h('div', { class: 'note', style: 'margin-top:12px' }, h('b', null, 'Make your own theme: '),
        'click "Download pack" on any theme, edit theme.json, add your own pictures or animated GIFs (like falling snow), zip it and upload it here. Packs hold only settings and images — no code. ',
        inp, h('button', { class: 'btn primary small', onclick: function () { inp.click(); } }, 'Upload theme pack (.zip)')));
    });
    return card;
  }

  // ---------- start ----------
  api('GET', '/session').then(boot).catch(showLogin);
})();
