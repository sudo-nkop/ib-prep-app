// IB Prep App Service Worker
//
// All URLs are resolved against the service worker's own location, so the app
// works at any base path: /ib-prep-app/ on GitHub Pages, / on a home server.
//
// Strategies:
//   page navigations     network-first, fall back to cached index.html
//   question data (.json) network-first, fall back to cache (new questions arrive
//                         on the next online load; offline still works)
//   app shell (js/css…)  stale-while-revalidate (instant load, update in background)
//   KaTeX from CDN       cache-first (URLs are version-pinned, never change)
//
// Bump CACHE_VERSION when you change this file's caching logic. Content and
// shell updates do not need a bump: the strategies above refresh them.

const CACHE_VERSION = 'v2';
const CACHE_NAME = `ib-prep-${CACHE_VERSION}`;

const BASE = new URL('./', self.location).href;
const url = (path) => new URL(path, BASE).href;

const SHELL_FILES = [
  './',
  'index.html',
  'app.js',
  'styles.css',
  'manifest.json',
  'icons/icon-192.png',
  'icons/icon-512.png',
].map(url);

const QUESTION_INDEX = url('data/questions/index.json');

const KATEX_FILES = [
  'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css',
  'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js',
  'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js',
];
const CDN_ORIGIN = 'https://cdn.jsdelivr.net';

// ── Install ────────────────────────────────────────────────────
// The shell must cache or install fails. Question files and KaTeX are
// best-effort, so one bad file can't stop offline mode from working.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL_FILES);

    let dataFiles = [QUESTION_INDEX];
    try {
      const res = await fetch(QUESTION_INDEX, { cache: 'no-cache' });
      if (res.ok) {
        await cache.put(QUESTION_INDEX, res.clone());
        const index = await res.json();
        dataFiles = Object.values(index).map(f => url(`data/questions/${f}`));
      }
    } catch (e) { /* offline during install: data caches at runtime */ }

    await Promise.all([...dataFiles, ...KATEX_FILES].map(async u => {
      try {
        const res = await fetch(u, { cache: 'no-cache' });
        if (res.ok) await cache.put(u, res);
      } catch (e) { /* skip */ }
    }));

    await self.skipWaiting();
  })());
});

// ── Activate: drop caches from older versions ───────────────────
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(k => k.startsWith('ib-prep-') && k !== CACHE_NAME).map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

// ── Fetch ──────────────────────────────────────────────────────
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const reqUrl = new URL(req.url);
  const sameOrigin = reqUrl.origin === self.location.origin;

  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, url('index.html')));
    return;
  }
  if (sameOrigin && reqUrl.pathname.endsWith('.json')) {
    event.respondWith(networkFirst(req));
    return;
  }
  if (sameOrigin) {
    event.respondWith(staleWhileRevalidate(event, req));
    return;
  }
  if (reqUrl.origin === CDN_ORIGIN) {
    event.respondWith(cacheFirst(req));
    return;
  }
  // Anything else: let the browser handle it normally.
});

function cacheable(res) {
  return res && res.ok && res.status === 200 && res.type !== 'opaque';
}

async function networkFirst(req, fallbackUrl) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    if (cacheable(res)) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const cached = await cache.match(req, { ignoreSearch: true })
      || (fallbackUrl && await cache.match(fallbackUrl));
    if (cached) return cached;
    throw e;
  }
}

async function staleWhileRevalidate(event, req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req, { ignoreSearch: true });
  const refresh = fetch(req, { cache: 'no-cache' }).then(res => {
    if (cacheable(res)) cache.put(req, res.clone());
    return res;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }
  return refresh;
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (cacheable(res)) cache.put(req, res.clone());
  return res;
}
