const CACHE_NAME = "dr-samah-store-offline-v5";
const APP_SHELL = "./";
const STATIC_CACHE = CACHE_NAME + "-static";
const IMAGE_CACHE = CACHE_NAME + "-images";
const MAX_CACHED_IMAGES = 120;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll([APP_SHELL, "./manifest.json", "./chat-auth.js"]))
      .catch(() => caches.open(STATIC_CACHE).then((cache) => cache.add(APP_SHELL)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("dr-samah-store-") && !key.startsWith(CACHE_NAME)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function cacheImageResponse(request, response) {
  if (!response || (!response.ok && response.type !== "opaque")) return;
  const cache = await caches.open(IMAGE_CACHE);
  await cache.put(request, response.clone());
  const keys = await cache.keys();
  if (keys.length > MAX_CACHED_IMAGES) {
    await cache.delete(keys[0]);
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;
  const isFirebaseNetwork = /(^|\.)firebaseio\.com$|(^|\.)firestore\.googleapis\.com$|(^|\.)identitytoolkit\.googleapis\.com$|(^|\.)securetoken\.googleapis\.com$/.test(url.hostname);

  // Never cache live database, authentication, or Firebase API traffic.
  if (isFirebaseNetwork) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(APP_SHELL, copy));
          }
          return response;
        })
        .catch(async () => (await caches.match(APP_SHELL)) || Response.error())
    );
    return;
  }

  // Do not intercept external image hosts such as Google Drive: their opaque redirects
  // can be cached even when the final image is blocked, leaving a broken cached slide.
  if (request.destination === "image" && !sameOrigin) return;

  // Cache only same-origin images for offline viewing.
  if (request.destination === "image" && sameOrigin) {
    event.respondWith((async () => {
      const cache = await caches.open(IMAGE_CACHE);
      const cached = await cache.match(request);
      if (cached) {
        fetch(request).then((response) => cacheImageResponse(request, response)).catch(() => {});
        return cached;
      }
      try {
        const response = await fetch(request);
        await cacheImageResponse(request, response);
        return response;
      } catch (_) {
        return Response.error();
      }
    })());
    return;
  }

  // Cache local app files and the fixed Firebase SDK/font files, never Firebase data endpoints.
  const isFirebaseSdk = url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/");
  const isGoogleFont = (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com");
  const isLocalAsset = sameOrigin && (request.destination === "script" || request.destination === "style" || request.destination === "font" || url.pathname.endsWith(".json"));
  if (isLocalAsset || isFirebaseSdk || isGoogleFont) {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cached = await cache.match(request);
      const network = fetch(request).then((response) => {
        if (response && response.ok) cache.put(request, response.clone());
        return response;
      });
      if (cached) {
        network.catch(() => {});
        return cached;
      }
      try {
        return await network;
      } catch (_) {
        return Response.error();
      }
    })());
  }
});
