const CACHE = 'gjsuragan-v134-admin-vendor';
const PRECACHE = [
  './customer.html',
  './admin.html',
  './monthly-delivery.html',
  './assets/css/monthly-delivery.css?v=20261125-no-address',
  './assets/js/monthly-delivery-board.js?v=20261019-weekend-pickup',
  './assets/js/monthly-delivery-driver.js?v=20261125-no-address',
  './attendance.html',
  './staff-admin.html',
  './staff-admin-manifest.json',
  './assets/css/staff-admin.css?v=20261121-board',
  './assets/js/staff-admin.js?v=20261223-vendor',
  './assets/vendor/firebase/9.22.0/firebase-app-compat.js',
  './assets/vendor/firebase/9.22.0/firebase-auth-compat.js',
  './assets/js/staff-manual.js?v=20261223-vendor',
  './assets/js/reservation-board-admin.js?v=20261210-ovauto',
  './reservations.html',
  './assets/css/reservation-board.css?v=20261209-hangul',
  './assets/js/reservation-quick-entry.js?v=20261123-menuword',
  './assets/js/reservation-board-i18n.js?v=20261210-ovedit',
  './assets/js/reservation-guide.js?v=20261127-vi',
  './assets/js/reservation-board-ledger.js?v=20261209-ime',
  './assets/js/reservation-board.js?v=20261210-ovedit',
  './assets/js/staff-admin-redirect.js?v=20260910-stores',
  './assets/css/attendance.css?v=20261002-daily-once',
  './assets/js/attendance-ui.js?v=20260910-calendar',
  './assets/js/attendance-admin.js?v=20261027-perdiem-twice',
  './assets/js/attendance-kiosk.js?v=20261029-identity',
  './assets/js/attendance-bookings.js?v=20260910',
  './assets/js/attendance-booking-form.js?v=20260910',
  './assets/js/attendance-bookings-admin.js?v=20260910-calendar',
  './event-order.html',
  './links.html',
  './map/index.html',
  './assets/js/catering-catalog.js',
  './assets/js/gemini-proxy.js?v=20261202-gemini',
  './assets/js/notice-memos.js',
  './assets/img/event-lunch-banner.jpg',
  './assets/img/event-menu-202610.webp',
  './icons/icon.svg',
  './manifest.json',
  './admin-manifest.json'
];

try {
  importScripts('https://www.gstatic.com/firebasejs/9.22.0/firebase-app-compat.js');
  importScripts('https://www.gstatic.com/firebasejs/9.22.0/firebase-messaging-compat.js');

  firebase.initializeApp({
    apiKey: 'AIzaSyCWXHJfMLW2Cf7pjI2u6X5QVKeGW6oC_3A',
    authDomain: 'gjsuragan-60505.firebaseapp.com',
    projectId: 'gjsuragan-60505',
    storageBucket: 'gjsuragan-60505.firebasestorage.app',
    messagingSenderId: '1009198450175',
    appId: '1:1009198450175:web:4a55da7c2092dba42613ca'
  });

  const messaging = firebase.messaging();
  messaging.onBackgroundMessage((payload) => {
    const notification = payload.notification || {};
    const data = payload.data || {};
    const title = notification.title || '궁중수라간 알림';
    const body = notification.body || '새 알림이 있습니다.';

    self.registration.showNotification(title, {
      body,
      icon: './icons/icon.svg',
      badge: './icons/icon.svg',
      tag: data.requestId || data.type || 'gjsuragan-notification',
      renotify: true,
      data: {
        url: data.url || './admin.html#changeRequests',
        requestId: data.requestId || '',
        type: data.type || '',
        customerName: data.customerName || '',
        orderDate: data.orderDate || ''
      }
    });
  });
} catch (error) {
  console.warn('Firebase messaging service worker setup failed:', error);
}

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || './admin.html#changeRequests', self.location.origin).href;
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if ('focus' in client && client.url.includes('admin.html')) {
          client.navigate(url);
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(url);
      return null;
    })
  );
});
