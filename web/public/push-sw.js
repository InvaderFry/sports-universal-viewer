// Closed-app notifications. Imported into the generated service worker
// (vite.config.ts → workbox.importScripts). The payload is decrypted by the
// browser; it carries only what the device chose to show.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* show the generic text */ }
  const title = typeof data.title === 'string' ? data.title : 'Fantasy Hub';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body : 'New game-day updates.',
    tag: typeof data.tag === 'string' ? data.tag : 'hub-update',
    icon: '/icon-192.png',
    data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
    return open ? open.focus().then((w) => w.navigate(url)) : self.clients.openWindow(url);
  }));
});
