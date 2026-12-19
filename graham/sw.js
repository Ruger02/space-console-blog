// Da Graham's service worker: lets phones install the app and opens it
// instantly. Only the app's own files are cached; posts, photos and accounts
// always come fresh from the server.
const CACHE = 'da-graham-v2';
const SHELL = ['/graham/', '/graham/app.js?v=2', '/graham/icon-192.png', '/graham/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith('/graham/')) return;
  if (e.request.mode === 'navigate') {
    // The page itself: always try the network first so updates show up.
    e.respondWith(fetch(e.request).catch(() => caches.match('/graham/')));
    return;
  }
  // App files: answer from the cache, refresh it in the background.
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(e.request);
    const fresh = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || fresh;
  }));
});
