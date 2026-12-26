// オフラインでも開けるように、アプリ本体のファイルだけをキャッシュします。
// 家計簿のデータ（IndexedDB）はここでは扱いません。
// ファイルを変えて公開し直すときは、CACHE_VERSION の数字を上げてください。
const CACHE_VERSION = 'kakeibo-v1.9.6';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './js/app.js',
  './js/db.js',
  './js/crypto.js',
  './js/logic.js',
  './js/categories.js',
  './js/hot.js',
  './js/preset.js',
  './js/config.js',
  './js/drive.js',
  './js/report.js',
  './js/recurring.js',
  './js/pdf.js',
  './js/receipt.js',
  './js/extras.js',
  './fonts/inter-latin-var.woff2',
  './fonts/zen-kaku-gothic-new-500.woff2',
  './fonts/zen-kaku-gothic-new-700.woff2',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  // ブラウザのキャッシュ（GitHub Pagesは最大10分）に残った古いファイルを入れないよう、必ずサーバーから取り直す
  event.waitUntil(caches.open(CACHE_VERSION).then((c) => c.addAll(ASSETS.map((u) => new self.Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('kakeibo-') && k !== CACHE_VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const hit = await cache.match(req, { ignoreSearch: true })
      || (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
    if (hit) return hit;
    try {
      return await fetch(req);
    } catch {
      return new Response('オフラインです', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
