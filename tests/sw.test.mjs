// The service worker's fetch strategy, run in a VM with stand-ins for the
// worker globals: network-first for game files, but a slow network must not
// hold back a cached copy, and the cache name follows the precache list.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://example.test';
const TIMEOUT = Number(source.match(/const NETWORK_TIMEOUT_MS = (\d+);/)[1]);

const response = (body, ok = true) => ({ ok, body, clone() { return response(body, ok); } });

function loadWorker({ fetch, cached = {}, code = source }) {
  const handlers = {};
  const store = new Map(Object.entries(cached));
  const key = (req) => (typeof req === 'string' ? req : req.url);
  const caches = {
    match: async (req, opts = {}) => store.get(opts.ignoreSearch ? key(req).split('?')[0] : key(req)),
    open: async () => ({ put: async (req, res) => { store.set(key(req), res); }, addAll: async () => {} }),
    keys: async () => [],
    delete: async () => true,
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting() {},
    clients: { claim() {} },
  };
  const context = vm.createContext({
    self, caches, fetch, URL, console,
    setTimeout: (...a) => setTimeout(...a),
    clearTimeout: (...a) => clearTimeout(...a),
  });
  vm.runInContext(code, context);
  const request = (path, mode = 'cors') => {
    const waits = [];
    let answer;
    handlers.fetch({
      request: { url: ORIGIN + path, method: 'GET', mode },
      respondWith: (p) => { answer = p; },
      waitUntil: (p) => waits.push(p),
    });
    return { answer, waits };
  };
  return { request, store, shell: vm.runInContext('SHELL', context) };
}

// a fetch that answers only when told to
function pendingFetch() {
  const calls = [];
  const fetch = (req) => new Promise((resolve, reject) => calls.push({ req, resolve, reject }));
  return { fetch, calls };
}

const PENDING = Symbol('pending');
const settle = async (p) => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  return Promise.race([p, new Promise((r) => setImmediate(() => r(PENDING)))]);
};

test('a slow network gives way to the cached copy after the timeout', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const net = pendingFetch();
  const w = loadWorker({ fetch: net.fetch, cached: { [`${ORIGIN}/src/main.js`]: response('old') } });
  const { answer, waits } = w.request('/src/main.js');
  assert.equal(await settle(answer), PENDING, 'waits for the network first');
  mock.timers.tick(TIMEOUT);
  assert.equal((await settle(answer)).body, 'old');
  // the late network answer still refreshes the cache for the next visit
  net.calls[0].resolve(response('new'));
  await Promise.all(waits);
  assert.equal(w.store.get(`${ORIGIN}/src/main.js`).body, 'new');
});

test('with nothing cached a slow network is still awaited', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const net = pendingFetch();
  const w = loadWorker({ fetch: net.fetch });
  const { answer } = w.request('/src/main.js');
  mock.timers.tick(TIMEOUT * 3);
  assert.equal(await settle(answer), PENDING);
  net.calls[0].resolve(response('fresh'));
  assert.equal((await settle(answer)).body, 'fresh');
});

test('a quick network answer wins over the cache and is stored', async () => {
  const w = loadWorker({ fetch: async () => response('fresh'), cached: { [`${ORIGIN}/src/main.js`]: response('old') } });
  const { answer, waits } = w.request('/src/main.js');
  assert.equal((await answer).body, 'fresh');
  await Promise.all(waits);
  assert.equal(w.store.get(`${ORIGIN}/src/main.js`).body, 'fresh');
});

test('offline: cached files, and the game for any page load', async () => {
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  const w = loadWorker({ fetch: offline, cached: { [`${ORIGIN}/src/main.js`]: response('cached'), './index.html': response('game') } });
  assert.equal((await w.request('/src/main.js').answer).body, 'cached');
  assert.equal((await w.request('/?lang=en', 'navigate').answer).body, 'game');
  await assert.rejects(w.request('/src/missing.js').answer, TypeError);
});

test('an error status from the network is passed on, not cached', async () => {
  const w = loadWorker({ fetch: async () => response('gone', false), cached: { [`${ORIGIN}/x.js`]: response('old') } });
  const { answer, waits } = w.request('/x.js');
  assert.equal((await answer).ok, false);
  await Promise.all(waits);
  assert.equal(w.store.get(`${ORIGIN}/x.js`).body, 'old');
});

test('changing the precache list changes the cache name even without a VERSION bump', () => {
  const a = loadWorker({ fetch: async () => response('') }).shell;
  const changed = source.replace('three@0.170.0/build/three.module.js', 'three@0.171.0/build/three.module.js');
  assert.notEqual(changed, source);
  const b = loadWorker({ fetch: async () => response(''), code: changed }).shell;
  assert.match(a, /^timberline-shell-/);
  assert.notEqual(a, b);
  assert.equal(loadWorker({ fetch: async () => response('') }).shell, a, 'stable for the same list');
});

test('vendored libraries are answered from the cache without touching the network', async () => {
  const lib = '/timberline-overland/vendor/three@0.170.0/build/three.module.js';
  let calls = 0;
  const w = loadWorker({ fetch: async () => { calls++; return response('fresh'); }, cached: { [ORIGIN + lib]: response('pinned') } });
  assert.equal((await w.request(lib).answer).body, 'pinned');
  assert.equal(calls, 0);
  // not cached yet: fetched once and kept
  const addon = '/timberline-overland/vendor/three@0.170.0/examples/jsm/utils/BufferGeometryUtils.js';
  assert.equal((await w.request(addon).answer).body, 'fresh');
  assert.equal(w.store.get(ORIGIN + addon).body, 'fresh');
  assert.equal((await w.request(addon).answer).body, 'fresh');
  assert.equal(calls, 1);
});
