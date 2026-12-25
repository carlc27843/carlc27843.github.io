// A service worker: it stands between the page and the host, and adds the headers that seal.js is about.
addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('fetch', e => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const answer = await fetch(e.request, { cache: 'no-cache' }); // ask whether each file is still the latest, so that an update arrives whole
    if (!answer.status || answer.redirected || answer.type === 'opaqueredirect') return answer;
    const headers = new Headers(answer.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    const empty = [204, 205, 304].includes(answer.status);
    return new Response(empty ? null : answer.body, { status: answer.status, statusText: answer.statusText, headers });
  })());
});
