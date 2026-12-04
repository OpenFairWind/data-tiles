/* DataTiles Portal service worker.
 * - The application shell (styles, scripts, icons) is cached for offline start.
 * - Pages are network-first with an offline fallback.
 * - Data (/api, /maps), account, and administration requests are never cached here:
 *   scientific responses must come from the server, and private pages must not persist.
 */
const VERSION = 'datatiles-portal-v1';
const SHELL = ['/offline', '/static/bootstrap.min.css', '/static/bootstrap.bundle.min.js', '/static/app.css',
  '/static/pwa.js', '/static/browser.js', '/js/datatiles-client.js', '/static/icons/icon-192.png', '/static/icons/icon-512.png'];
const NEVER = ['/api', '/maps', '/admin', '/account', '/login', '/logout', '/register', '/forgot', '/sso', '/docs', '/openapi.json'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== VERSION).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (url.origin !== self.location.origin) {
    // Third-party map library assets are cached opportunistically for offline start.
    if (url.hostname === 'cdn.jsdelivr.net') {
      event.respondWith(caches.open(VERSION).then(cache => cache.match(request).then(hit => hit ||
        fetch(request).then(response => { if (response.ok) cache.put(request, response.clone()); return response; }))));
    }
    return;
  }
  if (NEVER.some(prefix => url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok && (url.pathname === '/' || url.pathname === '/api-guide' || url.pathname === '/about')) {
        const copy = response.clone();
        caches.open(VERSION).then(cache => cache.put(request, copy));
      }
      return response;
    }).catch(() => caches.match(request).then(hit => hit || caches.match('/offline'))));
    return;
  }
  if (url.pathname.startsWith('/static/') || url.pathname === '/js/datatiles-client.js' || url.pathname === '/manifest.webmanifest') {
    event.respondWith(caches.match(request).then(hit => {
      const network = fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(() => hit);
      return hit || network;
    }));
  }
});
