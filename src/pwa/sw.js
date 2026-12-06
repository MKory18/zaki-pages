// Zaki pages admin: the service worker. It exists so the admin can be installed as an app, and to keep the app SHELL
// (the admin page and its hashed script/style/font files) on the phone. It stores nothing else, ever.
//
//  - Scope is /admin/ (the worker is served from /admin/sw.js): the landing pages under /lp, the visitor script /a, the
//    media /m, every /api and /admin-api call are outside it, and inside it the fetch handler below leaves them alone.
//  - Only two kinds of request are answered by the worker: the hashed files under /admin/assets/ (cache first: their name
//    changes with their content) and the admin page itself when navigating (network first, the saved copy only when offline).
//    Anything else, and any non-GET, reaches the network untouched: the handler does not call respondWith.
//  - A new deploy changes BUILD (the server stamps it from the built admin page), so the browser sees a new worker, which
//    takes over at once (skipWaiting + claim) and deletes the older caches.
const BUILD = '__BUILD__';
const CACHE = `zp-shell-${BUILD}`;
const SHELL = '/admin/';
const ASSETS = '/admin/assets/';

const isAsset = (url) => url.pathname.startsWith(ASSETS);
const isShellNavigation = (req, url) => req.mode === 'navigate' && url.pathname.startsWith(SHELL) && !isAsset(url);
const cacheable = (res) => res.ok && res.status === 200 && !res.redirected && !/text\/html/i.test(res.headers.get('content-type') || '');

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE);
      const res = await fetch(SHELL, { cache: 'reload' });
      if (res.ok) {
        const html = await res.clone().text();
        await cache.put(SHELL, res);
        // The files the page names: its script, its stylesheet and their preloads.
        const files = [...html.matchAll(/(?:src|href)="(\/admin\/assets\/[^"]+)"/g)].map((m) => m[1]);
        await Promise.all([...new Set(files)].map(async (f) => { const r = await fetch(f); if (cacheable(r)) await cache.put(f, r); }));
      }
    } catch { /* offline while installing: the worker still takes over, the shell is saved on the first online visit */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('zp-shell-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isAsset(url)) { event.respondWith(assetFirst(req)); return; }
  if (isShellNavigation(req, url)) { event.respondWith(shellFirstFromNetwork(req)); return; }
});

async function assetFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const res = await fetch(req);
  // A missing file is answered with the admin page (HTML) by the server: that must never be kept under a file's name.
  if (cacheable(res)) await cache.put(req.url, res.clone());
  return res;
}

async function shellFirstFromNetwork(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && !res.redirected && /text\/html/i.test(res.headers.get('content-type') || '')) await cache.put(SHELL, res.clone());
    return res;
  } catch (err) {
    const saved = await cache.match(SHELL);
    if (saved) return saved;
    throw err;
  }
}
