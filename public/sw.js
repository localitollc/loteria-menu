/* Service worker: lets the TV keep showing the last menu (with photos) during internet or server outages. */
const CACHE = 'loteria-display-v3';
const SHELL = ['/display', '/static/display.css', '/static/display.js', '/static/fonts.css', '/static/img/logo-placeholder.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.pathname.endsWith('/events')) return; // never cache the live update stream
  if (url.pathname.startsWith('/media/music/')) return; // audio uses range requests; let the browser handle it
  const isMedia = url.pathname.startsWith('/media/') || url.pathname.startsWith('/fonts/') || /squarecdn\.com|amazonaws\.com/.test(url.host);
  if (isMedia) {
    // cache-first for photos and fonts
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      try { const res = await fetch(e.request); if (res.ok || res.type === 'opaque') c.put(e.request, res.clone()); return res; } catch (err) { return hit || Response.error(); }
    }));
    return;
  }
  if (url.origin === location.origin && (url.pathname === '/display' || url.pathname.startsWith('/static/') || url.pathname.startsWith('/api/display/'))) {
    // network-first, fall back to the cached copy
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: url.pathname === '/display' })));
  }
});
