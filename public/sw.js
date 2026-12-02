/* Sky service worker: makes the app installable and lets the interface open offline.
 * Strategy: network first (always fresh when online), cache as fallback. /api/* is never cached. */
const CACHE = 'sky-shell-v1.3.1';
const SHELL = [
  '/', '/index.html', '/manifest.webmanifest', '/css/style.css',
  '/js/app.js', '/js/markdown.js', '/js/i18n.js', '/js/icons.js', '/js/store.js', '/js/dom.js', '/js/attachments.js', '/js/steps.js',
  '/assets/sky.png', '/assets/favicon.png', '/assets/apple-touch-icon.png', '/assets/icon-192.png', '/assets/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/preview/')) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(req)) || (req.mode === 'navigate' ? caches.match('/index.html') : Response.error())),
  );
});
