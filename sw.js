// Task Meter service worker: works offline, always takes the newest version when online, shows push notifications.
const C = 'tasks-v8';
const SHELL = ['./', 'index.html', 'manifest.json', 'icon-192.png', 'icon-512.png', 'icon-180.png', 'badge-96.png',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(C).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => clients.claim())));

const put = (req, res) => { if (res && (res.ok || res.type === 'opaque')) { const c = res.clone(); caches.open(C).then(x => x.put(req, c)); } return res; };

self.addEventListener('fetch', e => {
  const req = e.request, u = new URL(req.url);
  if (req.method !== 'GET') return;
  // Live data and realtime always go to the network (the page keeps its own saved copy for offline use).
  if (u.hostname.endsWith('supabase.co') && !u.pathname.startsWith('/storage/v1/object/public/')) return;
  if (u.origin === location.origin) {
    // App files: newest from the network, saved copy when offline or slow.
    e.respondWith(new Promise(resolve => {
      let settled = false;
      const fromCache = () => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'));
      const t = setTimeout(() => fromCache().then(r => { if (r && !settled) { settled = true; resolve(r); } }), 4000);
      fetch(req, { cache: 'no-store' }).then(r => { put(req, r); clearTimeout(t); if (!settled) { settled = true; resolve(r); } })
        .catch(() => { clearTimeout(t); fromCache().then(r => { if (!settled) { settled = true; resolve(r || Response.error()); } }); });
    }));
    return;
  }
  // Libraries, fonts and task photos: saved copy first, refreshed in the background.
  e.respondWith(caches.match(req).then(hit => {
    const net = fetch(req).then(r => put(req, r)).catch(() => hit);
    return hit || net;
  }));
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch (_) { d = { title: 'Task Meter', body: e.data ? e.data.text() : 'New task' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Task Meter', {
    body: d.body || '', icon: 'icon-192.png', badge: 'badge-96.png', tag: 'task-' + Date.now(), data: { url: d.url || './' },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const u = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if (w.url.startsWith(self.registration.scope) && 'focus' in w) return w.focus();
    return clients.openWindow(u);
  }));
});
