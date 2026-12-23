const CACHE_NAME = 'ikamet-cache-v12';

const PRECACHE_ASSETS = [
  '/manifest.json',
  '/favicon-96x96.png'
];

const IMMUTABLE_ASSET_PREFIXES = [
  '/assets/',
  '/pdfjs-support/',
  '/mediapipe-support/'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS);
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const isStaffRoute = url.pathname === '/yetkili' || url.pathname.startsWith('/yetkili/');
  const isStudentApplicationRoute = ['/basvuru', '/basvurum'].some((route) => {
    return url.pathname === route || url.pathname.startsWith(`${route}/`);
  });

  // Keep route documents, APIs, and student workflows on the network.
  if (url.origin !== self.location.origin
    || url.pathname === '/'
    || url.pathname.endsWith('.html')
    || url.pathname.startsWith('/api/')
    || isStaffRoute
    || isStudentApplicationRoute
    || event.request.method !== 'GET') {
    return;
  }

  // Eklenti paketleri sürüm güncellendiğinde eski ZIP'in tekrar indirilmemesi
  // gerekir. Bu dosyaları her zaman ağdan al; yalnızca çevrimdışıyken son
  // başarılı indirmeyi geri ver.
  if (url.pathname.startsWith('/downloads/')) {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(event.request))
    );
    return;
  }

  // /src/ modülleri ve uygulama kodları için: Ağ Öncelikli (Network First) Stratejisi
  // Böylece kod güncellemeleri anında kullanıcının ekranına yansır, internet kesilirse önbelleğe döner.
  // /documents/ formları adları değişmeden yenilenir; personel eski formu görmemeli ve yazdırmamalı.
  if (url.pathname.startsWith('/src/') || url.pathname.startsWith('/documents/')) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache));
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // İçerik özetli/sürümlü değişmez varlıklar için: Önbellek Öncelikli (Cache-First) Stratejisi
  // Önbellekte varsa arka planda gereksiz ağ doğrulaması yapmadan doğrudan yanıt ver.
  if (IMMUTABLE_ASSET_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    event.respondWith(
      caches.match(event.request).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        return fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const responseToCache = networkResponse.clone();
            return caches.open(CACHE_NAME)
              .then((cache) => cache.put(event.request, responseToCache))
              .catch(() => {})
              .then(() => networkResponse);
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // Statik varlıklar için: Stale-While-Revalidate Stratejisi
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      const fetchPromise = fetch(event.request).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return networkResponse;
      }).catch(() => {
        // İnternet yoksa sessiz kal, cachedResponse dönecektir.
      });

      return cachedResponse || fetchPromise;
    })
  );
});
