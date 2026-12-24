// GitHub Pages nu trimite antetele necesare pentru mai multe fire de execuție; le adăugăm aici.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (!r.status || r.type === 'opaqueredirect') return r;
    const headers = new Headers(r.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    const empty = [204, 205, 304].includes(r.status);
    return new Response(empty ? null : r.body, { status: r.status, statusText: r.statusText, headers });
  }));
});
