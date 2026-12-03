const scope = new URL(self.registration.scope);
const cachePrefix = `vault-app:${scope.href}:`;
const cacheVersion = 'e97338311c2bf9f6';
const cacheName = `${cachePrefix}${cacheVersion}`;
const shell = new URL('index.html', scope).href;
const assets = [
  'index.html', 'styles.css', 'app.js', 'charts.js', 'icons.js',
  'manifest.json', 'icon-192.png', 'icon-512.png', 'icon-192.svg', 'icon-512.svg',
  'LICENSE-lucide.txt'
].map(path => new URL(path, scope).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(assets.map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== scope.origin) return;
  const navigation = event.request.mode === 'navigate';
  const appEntry = url.pathname === scope.pathname || url.pathname === new URL(shell).pathname;
  const key = navigation && appEntry ? shell : event.request.url;
  if (!assets.includes(key) || (navigation && !appEntry)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(key)) || fetch(event.request);
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === scope.origin && (url.pathname === scope.pathname || url.pathname === new URL(shell).pathname);
    });
    if (app) return app.focus();
    return self.clients.openWindow(scope.href);
  })());
});
