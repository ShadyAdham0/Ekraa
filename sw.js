// Offline support: the app keeps working without internet once it has been opened.
// App code (html, css, js) is fetched fresh when online and kept as a fallback; the large files that never change
// (speech model, Quran data, fonts, runtime) are served from the cache. The judge model is kept by js/judge-worker.js.
const SHELL = 'ekraa-shell-v1', BIG = 'ekraa-files-v1';
const BIG_PATHS = /\/(models\/quran-asr-small\.int8\.onnx|models\/tokens\.txt|data\/[^/]+\.json|fonts\/|vendor\/)/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/models/judge/')) return;
  if (BIG_PATHS.test(url.pathname)) {
    e.respondWith(caches.open(BIG).then(async c => (await c.match(e.request)) || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; })));
  } else {
    e.respondWith(fetch(e.request).then(r => { if (r.ok) caches.open(SHELL).then(c => c.put(e.request, r.clone())); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./'))));
  }
});
