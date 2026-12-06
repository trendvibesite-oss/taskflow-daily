// Note: server.js prepends SW_BUILD_TAG and CACHE_NAME dynamically.
const FALLBACK_CACHE = typeof CACHE_NAME !== 'undefined' ? CACHE_NAME : 'taskflow-v1.0.0';

const CORE_ASSETS = [
  '/',
  '/index.html',
  '/styles.css',
  '/db.js',
  '/app.js',
  '/manifest.webmanifest',
  '/version.json',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

async function precacheFresh(cacheName, assets) {
  const cache = await caches.open(cacheName);
  await Promise.all(
    assets.map(async (assetUrl) => {
      const req = new Request(assetUrl, { cache: 'reload' });
      const res = await fetch(req);
      if (res && res.ok) {
        await cache.put(assetUrl, res);
      }
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheFresh(FALLBACK_CACHE, CORE_ASSETS)
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== FALLBACK_CACHE)
          .map((oldKey) => caches.delete(oldKey))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'FORCE_REFRESH_CACHE') {
    const assets = Array.isArray(data.assets) && data.assets.length > 0 ? data.assets : CORE_ASSETS;
    event.waitUntil(
      precacheFresh(FALLBACK_CACHE, assets)
        .then(() => {
          if (event.ports && event.ports[0]) {
            event.ports[0].postMessage({ ok: true, cache: FALLBACK_CACHE });
          }
        })
        .catch((err) => {
          if (event.ports && event.ports[0]) {
            event.ports[0].postMessage({ ok: false, error: err.message });
          }
        })
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache live API or the service worker script itself
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') {
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;

      return fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.ok) {
            const copy = networkRes.clone();
            caches.open(FALLBACK_CACHE).then((cache) => cache.put(req, copy));
          }
          return networkRes;
        })
        .catch(() => {
          if (req.mode === 'navigate') {
            return caches.match('/', { ignoreSearch: true }) || caches.match('/index.html', { ignoreSearch: true });
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        });
    })
  );
});
