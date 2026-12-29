// Offline copy of the app's own files. Music is read from the picked folder and never passes
// through here.
//
// Each version is saved as one complete set. Installing a version downloads every file in FILES
// into a cache of its own, and fails if any download fails, so the version in use carries on
// untouched and Safari tries again at a later launch. A complete new set waits until the page says
// it has finished loading (js/main.js), then takes over. So old and new files never mix.
//
// Launches are served from the saved set, so they never wait on the network, which can take
// seconds after the phone has been idle.
//
// Any change to the app's files needs a new VERSION here and in js/version.js, or phones keep the
// old files. tests/sw.test.mjs checks that the two match and that FILES is complete.
const VERSION = '4.0.3';
const FILES = [
  './',
  'style.css',
  'manifest.webmanifest',
  'js/main.js',
  'js/library.js',
  'js/player.js',
  'js/store.js',
  'js/ui.js',
  'js/version.js',
  'js/view.js',
  'icons/icon-32.png',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];
const CACHE = `attacca-${VERSION}`;

// The version in the address, and 'reload', keep an older copy from coming out of a cache on the way.
self.addEventListener('install', e => {
  const requests = FILES.map(file => new Request(`${file}?v=${VERSION}`, { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then(cache => cache.addAll(requests)));
});

self.addEventListener('message', e => { if (e.data === 'takeOver') self.skipWaiting(); });

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(e.request, { ignoreSearch: true }) || fetch(e.request);
  })());
});
