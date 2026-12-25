// Offline support: the app keeps working without internet once it has been opened.
// App code (html, css, js) is fetched fresh when online and kept as a fallback; the large files that never change
// (speech model, Quran data, fonts, runtime) are served from the cache. Raise the number of BIG when one of them does change.
const SHELL = 'ekraa-shell-v2', BIG = 'ekraa-files-v5';
const BIG_PATHS = /\/(models\/.+\.(onnx|json|txt)|data\/[^/]+\.json|fonts\/|vendor\/)/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('ekraa-') && k !== SHELL && k !== BIG) await caches.delete(k); // older versions
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const keep = (name, r) => { if (r.ok && r.status === 200) { const copy = r.clone(); e.waitUntil(caches.open(name).then(c => c.put(e.request, copy)).catch(() => {})); } return r; }; // the copy has to be made before the page reads the answer
  if (BIG_PATHS.test(url.pathname)) {
    e.respondWith(caches.open(BIG).then(async c => (await c.match(e.request)) || keep(BIG, await fetch(e.request))));
  } else {
    e.respondWith(fetch(e.request).then(r => keep(SHELL, r))
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || (e.request.mode === 'navigate' ? caches.match('./') : Response.error()))));
  }
});
