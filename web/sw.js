// Offline cache for the app's own files. Music is read from the picked folder and never passes
// through here.
//
// Cache first, so a launch never waits on the network, which can take seconds after the phone
// has been idle. Each request also fetches a fresh copy in the background for next time, so a
// new version shows on the second launch after it is published. With nothing cached yet, the
// network answers.
const CACHE = 'attacca';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const fresh = fetch(e.request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(e.request, copy));
    }
    return response;
  });
  e.waitUntil(fresh.catch(() => {}));
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(cached => cached || fresh));
});
