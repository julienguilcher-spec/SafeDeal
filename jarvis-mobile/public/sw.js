/* Service worker : il ne sert qu'aux notifications. Rien n'est mis en cache,
   pour qu'une correction poussée sur le serveur arrive sans délai. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = { titre: 'Jarvis', corps: '', url: '/', tag: 'jarvis' };
  try { if (e.data) d = { ...d, ...e.data.json() }; } catch (_) { if (e.data) d.corps = e.data.text(); }
  e.waitUntil(self.registration.showNotification(d.titre, {
    body: d.corps,
    tag: d.tag,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: d.url || '/' },
  }));
});

/* Un appui sur la notification ramène l'application déjà ouverte au premier
   plan plutôt que d'en ouvrir une seconde. */
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const cible = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil((async () => {
    const fenetres = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const f of fenetres) if ('focus' in f) { try { await f.navigate(cible); } catch (_) {} return f.focus(); }
    return self.clients.openWindow(cible);
  })());
});
