// Serves the app from Cache Storage so it opens with no network, and adds the
// cross-origin isolation headers that let the model run on several threads.
const SHELL = 'satchel-shell-v1';
const FILES = [
  './', 'index.html', 'app.css', 'app.js', 'engine.js', 'worker.js', 'search-core.js',
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'proof.html',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('satchel-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const key = req.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : req.url;
    const hit = await caches.match(key, { ignoreSearch: true });
    if (hit) {
      if (FILES.some((f) => key.endsWith('/' + f) || key === new URL(f, self.registration.scope).href)) {
        e.waitUntil(fetch(req.mode === 'navigate' ? key : req).then((r) => r.ok && caches.open(SHELL).then((c) => c.put(key, r))).catch(() => {}));
      }
      return isolate(hit);
    }
    try {
      return isolate(await fetch(req));
    } catch (err) {
      return new Response('offline and not saved yet', { status: 503 });
    }
  })());
});
