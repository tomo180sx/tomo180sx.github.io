// マイガレージ Service Worker
// アプリを更新して公開するときは、CACHE の番号を1つ上げてください。
const CACHE = 'my-garage-shell-13';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './privacy.html',
  './terms.html',
  './icons/icon-192-v2.png',
  './icons/icon-512-v2.png',
  './icons/icon-maskable-512-v2.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // オンライン確認用の通信はキャッシュを使わない
  if (url.searchParams.has('online-check')) return;

  // ページ本体：ネット優先（更新をすぐ反映）、オフライン時は保存済みのものを表示
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, copy)));
          }
          return response;
        })
        .catch(() => caches.match(request, {ignoreSearch: true})
          .then(cached => cached || caches.match('./index.html')))
    );
    return;
  }

  // アイコンなど：保存済みを先に使い、裏で更新
  event.respondWith(
    caches.match(request, {ignoreSearch: true}).then(cached => {
      const network = fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, copy)));
        }
        return response;
      });
      if (cached) {
        event.waitUntil(network.catch(() => {}));
        return cached;
      }
      return network;
    })
  );
});

// ---- お知らせ（ホーム画面に追加したアプリで、閉じている間も定期的に確認） ----
// アプリ側が保存した「お知らせの予定（schedule）」を見て、期日を迎えたものを通知する。
const tokyoToday = () => new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Tokyo'}).format();
const prettyDate = date => new Intl.DateTimeFormat('ja-JP', {dateStyle: 'long', timeZone: 'UTC'}).format(new Date(date));

function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('my-garage', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('data');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function storeGet(db, key) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('data', 'readonly').objectStore('data').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function storePut(db, key, value) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('data', 'readwrite');
    transaction.objectStore('data').put(value, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}
function relation(label, date, today) {
  const days = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
  if (days < 0) return label + 'を' + (-days) + '日過ぎています（' + prettyDate(date) + '）';
  if (days === 0) return '今日が' + label + 'です';
  return label + 'まであと' + days + '日（' + prettyDate(date) + '）';
}
async function checkScheduledReminders() {
  if (self.Notification?.permission !== 'granted') return;
  const db = await openStore();
  try {
    const schedule = await storeGet(db, 'schedule');
    if (!Array.isArray(schedule)) return;
    const stored = await storeGet(db, 'reminders');
    const log = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    const today = tokyoToday();
    let changed = false;
    for (const entry of schedule) {
      if (!entry || typeof entry.key !== 'string' || log[entry.key]) continue;
      if (!(entry.from <= today) || (entry.until && today > entry.until)) continue;
      const body = entry.text || relation(entry.label, entry.target, today);
      await self.registration.showNotification(entry.title || 'マイガレージ', {
        body,
        tag: entry.key.split('|').slice(0, 3).join('|'),
        icon: 'icons/icon-192-v2.png',
        badge: 'icons/icon-192-v2.png'
      });
      log[entry.key] = today;
      changed = true;
    }
    if (changed) await storePut(db, 'reminders', log);
  } finally {
    db.close();
  }
}

self.addEventListener('periodicsync', event => {
  if (event.tag === 'inspection-reminder') event.waitUntil(checkScheduledReminders().catch(() => {}));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(list => {
      const open = list.find(client => client.url.startsWith(self.registration.scope));
      return open ? open.focus() : self.clients.openWindow('./');
    })
  );
});
