// Service worker: lưu sẵn toàn bộ app để dùng được khi không có mạng.
// Khi sửa code, tăng số phiên bản bên dưới để điện thoại tải bản mới.
const CACHE = 'ielts-vocab-v1';
const FILES = [
  './', './index.html', './manifest.webmanifest', './css/style.css',
  './js/vocab-data.js', './js/vocab-extra-1.js', './js/vocab-extra-2.js',
  './js/vocab-extra-3.js', './js/vocab-extra-4.js', './js/app.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Có mạng: lấy bản mới nhất và cập nhật cache. Mất mạng: dùng bản trong cache.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
  );
});
