/* Service worker voor Brandweer NBL — push-meldingen + installeerbaarheid.
   Bewust GEEN offline-cache: het portaal laadt altijd de nieuwste versie, zodat een update
   meteen zichtbaar is. De service worker is er puur voor push en "app op het beginscherm". */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Een inkomend pushbericht tonen.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'Brandweer NBL', body: (event.data && event.data.text()) || '' }; }
  const titel = data.title || 'Brandweer NBL';
  const opties = {
    body: data.body || '',
    icon: 'img/icon-192.png',
    badge: 'img/icon-192.png',
    tag: data.tag || undefined,       // zelfde tag = vervangt i.p.v. stapelt
    renotify: !!data.tag,
    data: { url: data.url || './index.html' },
  };
  event.waitUntil(self.registration.showNotification(titel, opties));
});

// Tik op de melding → open (of focus) het portaal op de juiste plek.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const doel = (event.notification.data && event.notification.data.url) || './index.html';
  event.waitUntil((async () => {
    const lijst = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of lijst) {
      if ('focus' in c) { try { await c.navigate(doel); } catch (e) {} return c.focus(); }
    }
    if (self.clients.openWindow) return self.clients.openWindow(doel);
  })());
});
