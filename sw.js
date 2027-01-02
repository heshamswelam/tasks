// Task Meter service worker: works offline, always takes the newest version when online, shows push notifications.
const C = 'tasks-v11';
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
  if (u.hostname.endsWith('firebaseio.com')) return;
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
    body: d.body || '', icon: 'icon-192.png', badge: 'badge-96.png', tag: 'task-' + Date.now(), renotify: false, requireInteraction: false, data: { url: d.url || './' },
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

// Background upload of changes made offline (Android: runs even after the app is closed, once the internet is back).
const SB_URL = 'https://wsitgtpeyrexhxkbmmjv.supabase.co', SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndzaXRndHBleXJleGh4a2JtbWp2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg3Nzk5MTAsImV4cCI6MjExNDM1NTkxMH0.8BLjKvMU0rR70Tw65oXlQJZrSiOB2_AAE5iGjjFTzTI';
const H = { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY };
function idbOpen() { return new Promise((res, rej) => { const r = indexedDB.open('taskmeter', 1); r.onupgradeneeded = () => r.result.createObjectStore('outbox', { keyPath: 'k', autoIncrement: true }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbDo(mode, fn) { const db = await idbOpen(); return new Promise((res, rej) => { const t = db.transaction('outbox', mode), q = fn(t.objectStore('outbox')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); }
async function runOp(op) {
  if (op.type === 'insert') {
    const d = Object.assign({}, op.data, { photos: [] });
    for (let i = 0; i < (op.files || []).length; i++) {
      const path = d.id + '-' + i + '.jpg';
      const r = await fetch(SB_URL + '/storage/v1/object/photos/' + path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'image/jpeg', 'x-upsert': 'true' }, H), body: op.files[i] });
      if (!r.ok) throw new Error('photo upload ' + r.status);
      d.photos.push(path);
    }
    const r = await fetch(SB_URL + '/rest/v1/tickets', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }, H), body: JSON.stringify(d) });
    if (!r.ok && r.status !== 409) throw new Error('insert ' + r.status);
  } else {
    const r = await fetch(SB_URL + '/rest/v1/tickets?id=eq.' + encodeURIComponent(op.id), { method: 'PATCH', headers: Object.assign({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }, H), body: JSON.stringify(op.patch) });
    if (!r.ok) throw new Error('update ' + r.status);
  }
}
async function flushOutbox() {
  const ops = await idbDo('readonly', s => s.getAll());
  let done = 0;
  for (const op of ops || []) {
    try { await runOp(op); await idbDo('readwrite', s => s.delete(op.k)); done++; }
    catch (e) { if (e instanceof TypeError) throw e; await idbDo('readwrite', s => s.delete(op.k)); }
  }
  if (done) { const ws = await clients.matchAll({ type: 'window' }); ws.forEach(w => w.postMessage({ type: 'synced', done })); }
}
self.addEventListener('sync', e => { if (e.tag === 'outbox') e.waitUntil(flushOutbox()); });
self.addEventListener('message', e => { if (e.data === 'flush') e.waitUntil(flushOutbox().catch(() => {})); });
