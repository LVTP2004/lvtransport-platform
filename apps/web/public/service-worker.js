const scope = new URL(self.registration.scope);
const offlinePage = `<!doctype html>
<html lang="nl">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Offline · LV Transport</title>
<body style="margin:2rem;background:#101010;color:#fff;font:1rem system-ui">
<main>
<h1>Geen verbinding</h1>
<p>Maak opnieuw verbinding met internet om uw rit aan te vragen of de status te controleren.</p>
<p>Wacht op een bevestiging van LVTransport voordat u ervan uitgaat dat uw rit is aangevraagd.</p>
</main>
</body>
</html>`;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    if (scope.pathname === '/') await caches.delete('lvtransport-v3');
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (scope.pathname === '/' && /^\/aceptacion-lv(?:\/|$)/.test(url.pathname)) return;

  event.respondWith(fetch(request, { cache: 'no-cache' }).catch(() =>
    new Response(offlinePage, {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })));
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});
