const CACHE_NAME = 'schedulix-pwa-v2';
const OFFLINE_URL = '/offline.html';

const PRECACHE_ASSETS = [
  '/',
  '/offline.html',
  '/manifest.json',
  '/favicon.ico',
  '/logicbox-logo.png',
  '/apple-touch-icon.png',
  '/icons/icon-72x72.png',
  '/icons/icon-96x96.png',
  '/icons/icon-128x128.png',
  '/icons/icon-144x144.png',
  '/icons/icon-152x152.png',
  '/icons/icon-192x192.png',
  '/icons/icon-384x384.png',
  '/icons/icon-512x512.png',
  '/icons/icon-192x192-maskable.png',
  '/icons/icon-512x512-maskable.png',
  '/icons/apple-touch-icon.png'
];

const isLocalDevHost = () => {
  const h = self.location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h.startsWith('192.168.') ||
    h.startsWith('10.') ||
    h.endsWith('.local')
  );
};

// Install: precache core app shell and offline page (skip cache poisoning in local dev)
self.addEventListener('install', (event) => {
  if (isLocalDevHost()) {
    event.waitUntil(self.skipWaiting());
    return;
  }
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS).catch((err) => {
        console.warn('[PWA Service Worker] Pre-cache partial warning:', err);
      });
    }).then(() => self.skipWaiting())
  );
});

// Activate: clean up older cache versions and claim clients
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      const localDev = isLocalDevHost();
      return Promise.all(
        keys.map((key) => {
          if (localDev || key !== CACHE_NAME) {
            console.log('[PWA Service Worker] Purging cache:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch: Strategy dispatcher
self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Ignore non-GET requests
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);

  // Skip browser extensions or cross-origin analytics/schemes
  if (!url.protocol.startsWith('http')) {
    return;
  }

  // Bypass localhost, private dev IPs, HMR, and webpack hot-updates entirely
  if (
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname.startsWith('192.168.') ||
    url.hostname.startsWith('10.') ||
    url.pathname.includes('/_next/webpack-hmr') ||
    url.pathname.includes('/_next/static/webpack/') ||
    url.pathname.includes('.hot-update.')
  ) {
    return;
  }

  // Next.js chunks (_next/static/chunks/): NEVER intercept with stale SW cache
  // Next.js chunks already have content hashes; bypassing SW prevents Webpack undefined module .call crashes
  if (url.pathname.startsWith('/_next/static/chunks/')) {
    return;
  }

  // API calls & Socket.io: Network only (do not cache mutations or real-time endpoints)
  if (url.pathname.startsWith('/api') || url.pathname.includes('/socket.io') || url.hostname.includes('onrender.com')) {
    return;
  }

  // 1. Navigation (HTML pages): Network-first with cache fallback and offline.html backup
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(async () => {
          const cachedResponse = await caches.match(request);
          if (cachedResponse) {
            return cachedResponse;
          }
          const offlinePage = await caches.match(OFFLINE_URL);
          return offlinePage || new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
        })
    );
    return;
  }

  // 2. Next.js static assets (_next/static, fonts, icons, images): Cache-first with background revalidation
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.jpg') ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.ico') ||
    url.pathname.endsWith('.woff2')
  ) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        const fetchPromise = fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              const responseClone = networkResponse.clone();
              caches.open(CACHE_NAME).then((cache) => {
                cache.put(request, responseClone);
              });
            }
            return networkResponse;
          })
          .catch(() => cachedResponse);

        return cachedResponse || fetchPromise;
      })
    );
    return;
  }

  // 3. Default: Network first, fall back to cache
  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseClone);
          });
        }
        return networkResponse;
      })
      .catch(() => caches.match(request))
  );
});

// Support skipWaiting messages from client
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Web Push listener: delivers demo reminder notifications even when the PWA window is closed
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Upcoming Demo Session in 1 Hour',
    body: 'You have an upcoming demo session in one hour. Please be ready.',
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-72x72.png',
    tag: 'logicbox-demo-reminder',
    requireInteraction: true,
    data: {
      url: '/dashboard/demo-sessions',
    },
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        ...payload,
        ...parsed,
        data: {
          ...(payload.data || {}),
          ...(parsed.data || {}),
        },
      };
    } catch {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: payload.icon || '/icons/icon-192x192.png',
      badge: payload.badge || '/icons/icon-72x72.png',
      tag: payload.tag || 'logicbox-demo-reminder',
      renotify: false,
      requireInteraction: payload.requireInteraction !== false,
      data: payload.data || { url: '/dashboard/demo-sessions' },
    })
  );
});

// Notification click: focuses open PWA window or launches directly to demo details
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const relativeUrl = notifData.url || '/dashboard/demo-sessions';
  const targetUrl = new URL(relativeUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if (!client.url || !client.url.startsWith(self.location.origin)) continue;
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.pathname === '/dashboard/demo-sessions' && notifData.demoId) {
            client.postMessage({
              type: 'OPEN_DEMO_DETAILS',
              demoId: notifData.demoId,
              url: relativeUrl,
            });
            return client.focus();
          }
          if ('navigate' in client) {
            await client.navigate(targetUrl);
          }
          return client.focus();
        } catch {
          // Fall through to openWindow
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
