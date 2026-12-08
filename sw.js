const CACHE_NAME = 'recall-shell-v1-5-2026-12-08';
const APP_FILES = ['./','./index.html','./styles.css','./app.js','./manifest.webmanifest','./icons/icon-192.png','./icons/icon-512.png','./data/cards.json','./data/cards-new-v1.3.json'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('recall-shell-') && k!==CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(caches.match(req).then(cached => cached || fetch(req).then(response => {
    if(response.ok){const copy = response.clone();caches.open(CACHE_NAME).then(c=>c.put(req,copy));}
    return response;
  }).catch(() => req.mode === 'navigate' ? caches.match('./index.html') : Response.error())));
});
