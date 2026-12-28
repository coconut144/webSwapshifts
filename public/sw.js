// แจ้งเตือน และหน้าสำรองตอนออฟไลน์ ไม่เก็บหน้าที่มีข้อมูลบุคคลไว้ในแคช
const CACHE = 'shell-v1';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/offline.html', '/icon.svg'])).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => { if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('/offline.html'))); });
self.addEventListener('push', (e) => {
  const d = e.data ? e.data.json() : {};
  e.waitUntil(self.registration.showNotification(d.title || 'แลกเวร', { body: d.body, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' }, requireInteraction: !!d.urgent }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data.url, self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((ws) => { const w = ws[0]; return w ? w.focus().then(() => w.navigate(url)) : self.clients.openWindow(url); }));
});
