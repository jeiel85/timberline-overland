// Service worker: makes the game installable and playable offline after the
// first visit. Game files are fetched network-first, so an update arrives as
// soon as you are online and the cache only answers when the network cannot —
// or is too slow: after NETWORK_TIMEOUT_MS a cached copy is served and the
// network answer still refreshes the cache for the next visit. The
// version-pinned libraries in vendor/ never change and are served cache-first.

const VERSION = 'v0.2.0';
const NETWORK_TIMEOUT_MS = 4000;
const FONTS = 'timberline-fonts';

// Everything the game needs to boot. tests/pwa.test.mjs keeps this list in
// step with src/ and with the import map in index.html.
const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./src/audio.js",
  "./src/camera.js",
  "./src/carmodel.js",
  "./src/drivetrain.js",
  "./src/engine-worklet.js",
  "./src/flora.js",
  "./src/fx.js",
  "./src/hud.js",
  "./src/i18n.js",
  "./src/input.js",
  "./src/journal.js",
  "./src/layout.js",
  "./src/main.js",
  "./src/noise.js",
  "./src/physics.js",
  "./src/props.js",
  "./src/save.js",
  "./src/scatter.js",
  "./src/terrain.js",
  "./src/vehicle.js",
  "./src/world.js",
  "./vendor/three@0.170.0/build/three.module.js",
  "./vendor/three@0.170.0/examples/jsm/geometries/RoundedBoxGeometry.js",
  "./vendor/three@0.170.0/examples/jsm/utils/BufferGeometryUtils.js",
  "./vendor/@dimforge/rapier3d-compat@0.21.0/dist/rapier.mjs"
];

// The cache name also carries a fingerprint of PRECACHE, so changing the list
// (a new library version, a new module) starts a fresh cache and drops the old one
// even if VERSION was not bumped.
function fingerprint(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
const SHELL = `timberline-shell-${VERSION}-${fingerprint(PRECACHE.join('\n'))}`;

// vendor/<package>@<version>/ on this origin: the path changes with the version.
const PINNED = /\/vendor\/(@[^/]+\/)?[^/@]+@\d[^/]*\//;
const FONT_HOSTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('timberline-shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && PINNED.test(url.pathname)) event.respondWith(cacheFirst(req));
  else if (FONT_HOSTS.test(req.url)) event.respondWith(staleWhileRevalidate(req));
  else if (url.origin === self.location.origin) event.respondWith(networkFirst(req, event));
});

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(SHELL)).put(req, res.clone());
  return res;
}

async function networkFirst(req, event) {
  const navigate = req.mode === 'navigate';
  // Offline or slow: the cached copy, and for a page load (any query string) the game itself.
  const cached = async () => (await caches.match(req, { ignoreSearch: navigate })) || (navigate && (await caches.match('./index.html'))) || null;
  const network = fetch(req);
  const stored = network.then(async (res) => {
    if (!res.ok) return;
    const copy = res.clone(); // before the page starts reading the body
    await (await caches.open(SHELL)).put(req, copy);
  });
  // also when the cache answers first: keep the worker alive until the fresh copy is stored
  const done = stored.catch(() => {});
  if (event) event.waitUntil(done);
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(resolve, NETWORK_TIMEOUT_MS); }).then(cached);
  try {
    // A slow network only loses to the timer when there is a cached copy to show.
    return await Promise.race([network, slow.then((hit) => hit || network)]);
  } catch (err) {
    const hit = await cached();
    if (hit) return hit;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(FONTS);
  const hit = await cache.match(req);
  const fresh = fetch(req)
    .then((res) => {
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
      return res;
    })
    .catch(() => hit || Response.error());
  return hit || fresh;
}
