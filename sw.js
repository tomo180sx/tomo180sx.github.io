// マイガレージ Service Worker
// アプリを更新して公開するときは、CACHE の番号を1つ上げてください。
const CACHE = 'my-garage-shell-5';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './privacy.html',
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
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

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

// ---- 車検のお知らせ（ホーム画面に追加したアプリで、閉じている間も定期的に確認） ----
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
async function checkInspectionReminders() {
  if (self.Notification?.permission !== 'granted') return;
  const db = await openStore();
  try {
    const state = await storeGet(db, 'state');
    if (!state || !Array.isArray(state.cars)) return;
    const limit = state.settings?.reminderDays ?? 60;
    const log = (await storeGet(db, 'reminders')) ?? {};
    const today = tokyoToday();
    let changed = false;
    for (const car of state.cars) {
      const expiry = car?.inspection?.expiry;
      if (typeof expiry !== 'string') continue;
      const days = Math.round((Date.parse(expiry) - Date.parse(today)) / 86400000);
      if (!(days <= limit)) continue;
      const mark = expiry + '|' + (days < 0 ? 'over' : 'soon') + '|' + limit;
      if (log[car.id] === mark) continue;
      const when = days < 0 ? '満了日を' + (-days) + '日過ぎています' : days === 0 ? '今日が車検満了日です' : '車検満了まであと' + days + '日';
      await self.registration.showNotification('車検のお知らせ', {
        body: car.name + '　' + when + '（' + prettyDate(expiry) + '）',
        tag: 'inspection-' + car.id,
        icon: 'icons/icon-192-v2.png',
        badge: 'icons/icon-192-v2.png'
      });
      log[car.id] = mark;
      changed = true;
    }
    if (changed) await storePut(db, 'reminders', log);
  } finally {
    db.close();
  }
}

self.addEventListener('periodicsync', event => {
  if (event.tag === 'inspection-reminder') event.waitUntil(checkInspectionReminders().catch(() => {}));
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
