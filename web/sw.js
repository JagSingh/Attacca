// Saves the app on the phone, so it opens at once and without a network. Music is read from the
// picked folder and never passes through here.
//
// Each version is saved as a complete set, in a cache of its own. If any file fails to download, the
// set is dropped, the old version carries on, and Safari tries again at a later launch. A complete
// set waits until app.js says the page has loaded, and then takes over, so versions never mix.
//
// Phones only look for new files when this file changes, so every change to the app needs a new
// VERSION, here and in app.js. The tests check that the two match and that FILES is complete.
const VERSION = '4.0.4';
const FILES = [
  './', 'style.css', 'app.js', 'library.js', 'player.js', 'ui.js',
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-512.png',
];
const CACHE = `attacca-${VERSION}`;

addEventListener('install', e => {
  // The version in the address, and 'reload', keep an old copy from coming out of a cache on the way.
  const requests = FILES.map(file => new Request(`${file}?v=${VERSION}`, { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then(cache => cache.addAll(requests)));
});

addEventListener('message', ({ data }) => { if (data === 'takeOver') skipWaiting(); });

addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(names => Promise.all(names.filter(name => name !== CACHE).map(name => caches.delete(name))))
  .then(() => clients.claim())));

addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE)
    .then(cache => cache.match(e.request, { ignoreSearch: true }))
    .then(copy => copy ?? fetch(e.request)));
});
