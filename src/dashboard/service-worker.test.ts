import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { followTappedNotifications, takeTappedPath } from '../../dashboard-spa/src/lib/tapped-notification.js';

// The dashboard's service worker shows every push notification. It also keeps
// an offline copy of the app, and that part can fail on a real device (storage
// full, cache storage unavailable, server unreachable during install). These
// tests run the worker's own file with a cache that works and one that fails
// on every call: notifications must work in both.

const SW_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dashboard-spa', 'public', 'sw.js');
const ORIGIN = 'https://shinobi.example.com';

type Handler = (event: Record<string, unknown>) => void;

interface Worker {
  /** Fire an event and wait for everything the handler asked to wait for. */
  dispatch: (type: string, event?: Record<string, unknown>) => Promise<{ response: unknown }>;
  shown: Array<{ title: string; options: Record<string, unknown> }>;
  fetched: string[];
  /** Every request the worker made, in order, with what was on screen at that moment. */
  requests: Array<{ path: string; method: string; body: unknown; shownBefore: number }>;
  /** The options of every pushManager.subscribe call. */
  subscribed: Array<Record<string, unknown>>;
  opened: string[];
  calls: string[];
  /** The worker's Cache Storage, which the dashboard shares. */
  caches: unknown;
}

/** An open dashboard window, as the worker sees it. */
interface Window {
  focus: () => Promise<Window>;
  navigate: (path: string) => Promise<Window>;
  postMessage: (message: unknown) => void;
}

const NEW_ENDPOINT = 'https://push.example.com/send/new';
/** "AQID" is base64url for the bytes 1, 2, 3. */
const SERVER_KEY = 'AQID';

function loadWorker(cacheWorks: boolean, fetchStatus: number | 'offline' = 200, windows: Window[] = []): Worker {
  const handlers = new Map<string, Handler>();
  const shown: Worker['shown'] = [];
  const fetched: string[] = [];
  const requests: Worker['requests'] = [];
  const subscribed: Worker['subscribed'] = [];
  const opened: string[] = [];
  const calls: string[] = [];
  const store = new Map<string, unknown>();
  const broken = (): Promise<never> => Promise.reject(new Error('Unexpected internal error.'));
  const cache = {
    addAll: async (urls: string[]) => void urls.forEach((u) => store.set(u, 'precached')),
    match: async (key: string | { url: string }) => store.get(typeof key === 'string' ? key : new URL(key.url).pathname),
    put: async (key: string | { url: string }, value: unknown) => void store.set(typeof key === 'string' ? key : new URL(key.url).pathname, value),
    keys: async () => [],
    delete: async (key: string) => store.delete(key),
  };
  const caches = cacheWorks
    ? { open: async () => cache, keys: async () => ['shinobi-v1'], delete: async () => true, match: cache.match }
    : { open: broken, keys: broken, delete: broken, match: broken };
  const self = {
    addEventListener: (type: string, handler: Handler) => void handlers.set(type, handler),
    skipWaiting: async () => void calls.push('skipWaiting'),
    location: { origin: ORIGIN },
    clients: {
      claim: async () => void calls.push('claim'),
      matchAll: async () => windows,
      openWindow: async (path: string) => void opened.push(path),
    },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }),
      pushManager: {
        subscribe: async (options: Record<string, unknown>) => {
          subscribed.push(options);
          return { endpoint: NEW_ENDPOINT, toJSON: () => ({ endpoint: NEW_ENDPOINT, keys: { p256dh: 'new-p256dh', auth: 'new-auth' } }) };
        },
      },
    },
  };
  const fetchStub = async (input: string | { url: string }, init?: { method?: string; body?: string }) => {
    const url = typeof input === 'string' ? input : input.url;
    const path = url.replace(ORIGIN, '');
    fetched.push(path);
    requests.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined, shownBefore: shown.length });
    if (fetchStatus === 'offline') throw new TypeError('Failed to fetch');
    return {
      ok: fetchStatus < 400,
      status: fetchStatus,
      type: 'basic',
      headers: { get: () => 'text/javascript' },
      clone: () => ({ text: async () => '' }),
      json: async () => ({ public_key: SERVER_KEY }),
    };
  };
  vm.runInNewContext(readFileSync(SW_PATH, 'utf8'), {
    self, caches, fetch: fetchStub, location: self.location, URL, Response, Promise, Set, Error, encodeURIComponent, JSON, String, Array, Uint8Array, atob,
  });

  const dispatch: Worker['dispatch'] = async (type, event = {}) => {
    const handler = handlers.get(type);
    if (!handler) throw new Error(`the service worker does not handle '${type}'`);
    const waits: Array<Promise<unknown>> = [];
    let response: unknown;
    handler({
      ...event,
      waitUntil: (p: Promise<unknown>) => void waits.push(p),
      respondWith: (p: Promise<unknown>) => void waits.push(Promise.resolve(p).then((r) => (response = r))),
    });
    await Promise.all(waits);
    return { response };
  };
  return { dispatch, shown, fetched, requests, subscribed, opened, calls, caches };
}

const pushEvent = (payload: unknown) => ({ data: { json: () => payload } });

describe.each([
  ['a working cache', true],
  ['a cache that fails on every call', false],
])('service worker with %s', (_label, cacheWorks) => {
  it('installs and takes over', async () => {
    const sw = loadWorker(cacheWorks);
    await sw.dispatch('install');
    await sw.dispatch('activate');
    expect(sw.calls).toEqual(['skipWaiting', 'claim']);
  });

  it('shows a push with its title, body and buttons', async () => {
    const sw = loadWorker(cacheWorks);
    await sw.dispatch('install');
    await sw.dispatch('push', pushEvent({ title: 'Morning brief', body: 'All good', tag: 'morning-brief', url: '/inbox#n7', actions: [{ action: 'plugin:tok', title: 'Done' }] }));
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0]).toMatchObject({ title: 'Morning brief', options: { body: 'All good', tag: 'morning-brief', actions: [{ action: 'plugin:tok', title: 'Done' }] } });
  });

  it('alerts again when a push replaces a notification with the same tag', async () => {
    // Today's brief replaces yesterday's if that one was never dismissed.
    // Replacing is silent unless the notification says otherwise.
    const sw = loadWorker(cacheWorks);
    await sw.dispatch('push', pushEvent({ title: 'Morning brief', body: 'Day 2', tag: 'morning-brief' }));
    expect(sw.shown[0]!.options).toMatchObject({ tag: 'morning-brief', renotify: true });
  });

  it('never asks to renotify without a tag (the browser refuses that combination)', async () => {
    const sw = loadWorker(cacheWorks);
    for (const tag of [undefined, null, '', 7]) await sw.dispatch('push', pushEvent({ title: 'Note', body: 'x', tag }));
    expect(sw.shown).toHaveLength(4);
    for (const n of sw.shown) {
      expect(n.options).not.toHaveProperty('renotify');
      expect(n.options).not.toHaveProperty('tag');
    }
  });

  it('confirms to the server that the notification is on screen, after showing it', async () => {
    // "Accepted by the push service" is all a server learns otherwise, also
    // for a subscription that reaches no device any more.
    const sw = loadWorker(cacheWorks);
    await sw.dispatch('push', pushEvent({ title: 'Morning brief', body: 'All good', receipt: 'tok_AbC-123' }));
    expect(sw.requests).toEqual([{ path: '/api/push/shown/tok_AbC-123', method: 'POST', body: undefined, shownBefore: 1 }]);
  });

  it('shows the notification also when the confirmation cannot be sent', async () => {
    for (const failure of ['offline', 500] as const) {
      const sw = loadWorker(cacheWorks, failure);
      await sw.dispatch('push', pushEvent({ title: 'Reminder', body: 'x', receipt: 'tok_AbC-123' }));
      expect(sw.shown.map((n) => n.title), String(failure)).toEqual(['Reminder']);
    }
  });

  it('sends no confirmation for a push that carries no receipt', async () => {
    const sw = loadWorker(cacheWorks);
    for (const receipt of [undefined, null, '', 7]) await sw.dispatch('push', pushEvent({ title: 'Old server', body: 'x', receipt }));
    expect(sw.shown).toHaveLength(4);
    expect(sw.requests).toEqual([]);
  });

  it('subscribes again when the browser dropped the subscription, and tells the server which one it replaces', async () => {
    const sw = loadWorker(cacheWorks);
    const oldKey = new Uint8Array([9, 9, 9]);
    await sw.dispatch('pushsubscriptionchange', { oldSubscription: { endpoint: 'https://push.example.com/send/old', options: { applicationServerKey: oldKey } }, newSubscription: null });
    expect(sw.subscribed).toEqual([{ userVisibleOnly: true, applicationServerKey: oldKey }]);
    expect(sw.requests).toEqual([
      {
        path: '/api/push/subscribe',
        method: 'POST',
        body: { endpoint: NEW_ENDPOINT, keys: { p256dh: 'new-p256dh', auth: 'new-auth' }, replaces: 'https://push.example.com/send/old' },
        shownBefore: 0,
      },
    ]);
  });

  it('reports a subscription the browser already renewed, without subscribing twice', async () => {
    const sw = loadWorker(cacheWorks);
    const renewed = { endpoint: 'https://push.example.com/send/renewed', toJSON: () => ({ endpoint: 'https://push.example.com/send/renewed', keys: { p256dh: 'p', auth: 'a' } }) };
    await sw.dispatch('pushsubscriptionchange', { oldSubscription: { endpoint: 'https://push.example.com/send/old' }, newSubscription: renewed });
    expect(sw.subscribed).toEqual([]);
    expect(sw.requests.map((r) => [r.path, (r.body as { endpoint: string; replaces: string }).endpoint, (r.body as { replaces: string }).replaces])).toEqual([
      ['/api/push/subscribe', 'https://push.example.com/send/renewed', 'https://push.example.com/send/old'],
    ]);
  });

  it('asks the server for the key when the browser does not hand over the old subscription', async () => {
    const sw = loadWorker(cacheWorks);
    await sw.dispatch('pushsubscriptionchange', { oldSubscription: null, newSubscription: null });
    expect(sw.requests.map((r) => r.path)).toEqual(['/api/push/vapid-key', '/api/push/subscribe']);
    expect(Array.from(sw.subscribed[0]!['applicationServerKey'] as Uint8Array)).toEqual([1, 2, 3]);
    expect(sw.requests[1]!.body).toEqual({ endpoint: NEW_ENDPOINT, keys: { p256dh: 'new-p256dh', auth: 'new-auth' } });
  });

  it('leaves the repair to the dashboard when the session has expired or the server is unreachable', async () => {
    for (const failure of [401, 'offline'] as const) {
      const sw = loadWorker(cacheWorks, failure);
      await sw.dispatch('pushsubscriptionchange', { oldSubscription: null, newSubscription: null });
      expect(sw.subscribed, String(failure)).toEqual([]);
    }
  });

  it('shows something even when the push carries no readable payload', async () => {
    const sw = loadWorker(cacheWorks);
    await sw.dispatch('push', { data: { json: () => { throw new Error('not JSON'); } } });
    await sw.dispatch('push', { data: null });
    expect(sw.shown.map((n) => n.title)).toEqual(['Shinobi', 'Shinobi']);
  });

  it('serves a bundle from the network when the cache has nothing or cannot be read', async () => {
    const sw = loadWorker(cacheWorks);
    const { response } = await sw.dispatch('fetch', { request: { method: 'GET', url: `${ORIGIN}/assets/index-abc.js`, mode: 'no-cors' } });
    expect(sw.fetched).toEqual(['/assets/index-abc.js']);
    expect(response).toMatchObject({ ok: true });
  });

  it('answers a navigation, with or without a stored shell', async () => {
    const sw = loadWorker(cacheWorks);
    const { response } = await sw.dispatch('fetch', { request: { method: 'GET', url: `${ORIGIN}/projects/1`, mode: 'navigate' } });
    expect(response).toMatchObject({ ok: true });
  });

  it('opens only a path inside the dashboard when a notification is tapped', async () => {
    const tap = async (url: unknown): Promise<string[]> => {
      const sw = loadWorker(cacheWorks);
      await sw.dispatch('notificationclick', { action: '', notification: { close: () => undefined, data: { url } } });
      return sw.opened;
    };
    expect(await tap('/inbox#n7')).toEqual(['/inbox#n7']);
    for (const outside of ['https://elsewhere.example.com/x', '//elsewhere.example.com/x', '/\\elsewhere.example.com', 'javascript:alert(1)', 42, undefined]) {
      expect(await tap(outside), String(outside)).toEqual(['/inbox']);
    }
  });

  it('says so when the answer of a notification button did not reach the server', async () => {
    const sw = loadWorker(cacheWorks, 401);
    await sw.dispatch('notificationclick', { action: 'plugin:tok123', notification: { close: () => undefined, data: {} } });
    expect(sw.fetched).toEqual(['/api/plugin-actions/tok123']);
    expect(sw.shown.map((n) => n.title)).toEqual(['Answer not sent — open Shinobi']);
  });
});

describe('a tapped notification', () => {
  const tap = (sw: Worker, url: string) => sw.dispatch('notificationclick', { action: '', notification: { close: () => undefined, data: { url } } });

  /** The browser as the dashboard sees it: its address, the worker's cache, and the events it listens to. */
  function dashboard(caches: unknown, at = '/') {
    const address = new URL(at, ORIGIN);
    const listeners = new Map<string, (event: { data?: unknown }) => void>();
    const listen = { addEventListener: (type: string, fn: (event: { data?: unknown }) => void) => void listeners.set(type, fn) };
    vi.stubGlobal('caches', caches);
    vi.stubGlobal('window', { location: address });
    vi.stubGlobal('document', { ...listen, visibilityState: 'visible' });
    vi.stubGlobal('navigator', { serviceWorker: listen });
    const went: string[] = [];
    const settle = () => new Promise((done) => setTimeout(done, 5));
    return { went, settle, fire: (type: string, data?: unknown) => listeners.get(type)!({ data }), start: () => followTappedNotifications((path) => void went.push(path)) };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('is found by a dashboard that came up on its start page instead (iPhone)', async () => {
    const sw = loadWorker(true);
    await tap(sw, '/inbox#n7');
    const app = dashboard(sw.caches);
    app.start();
    await app.settle();
    expect(app.went).toEqual(['/inbox#n7']);
    expect(await takeTappedPath(), 'followed once').toBeNull();
  });

  it('is found by a dashboard that returns to the front', async () => {
    const sw = loadWorker(true);
    const app = dashboard(sw.caches);
    app.start();
    await app.settle();
    expect(app.went).toEqual([]);
    await tap(sw, '/inbox#n8');
    app.fire('visibilitychange');
    await app.settle();
    expect(app.went).toEqual(['/inbox#n8']);
  });

  it('is left alone by a dashboard the browser already took there', async () => {
    const sw = loadWorker(true);
    await tap(sw, '/inbox#n7');
    const app = dashboard(sw.caches, '/inbox#n7');
    app.start();
    await app.settle();
    expect(app.went).toEqual([]);
    expect(await takeTappedPath()).toBeNull();
  });

  it('is not followed any more after five minutes', async () => {
    const sw = loadWorker(true);
    await tap(sw, '/inbox#n7');
    dashboard(sw.caches);
    vi.useFakeTimers({ now: Date.now() + 5 * 60 * 1000 + 1000, toFake: ['Date'] });
    expect(await takeTappedPath()).toBeNull();
  });

  it.each([['works', true], ['fails on every call', false]])('reaches an open window as a message when the cache %s', async (_label, cacheWorks) => {
    const messages: unknown[] = [];
    const win: Window = { focus: async () => win, navigate: async () => Promise.reject(new TypeError('uncontrolled')), postMessage: (m) => void messages.push(m) };
    const sw = loadWorker(cacheWorks, 200, [win]);
    await tap(sw, '/inbox#n9');
    expect(messages).toHaveLength(1);
    const app = dashboard(sw.caches);
    app.start();
    app.fire('message', messages[0]);
    await app.settle();
    expect(new Set(app.went)).toEqual(new Set(['/inbox#n9']));
  });

  it('is followed only inside the dashboard, and only from a message of that kind', async () => {
    const app = dashboard({ match: async () => undefined, keys: async () => [] });
    app.start();
    for (const data of [null, 'x', { path: '/inbox' }, { type: 'other', path: '/inbox' }, { type: 'shinobi:notification-tapped', path: 'https://elsewhere.example.com/x' }, { type: 'shinobi:notification-tapped', path: '//elsewhere.example.com' }]) {
      app.fire('message', data);
    }
    await app.settle();
    expect(app.went).toEqual([]);
  });

  it('takes an open window there and brings it to the front', async () => {
    const calls: string[] = [];
    const win: Window = {
      focus: async () => { calls.push('focus'); return win; },
      navigate: async (path) => { calls.push(`navigate ${path}`); return win; },
      postMessage: () => undefined,
    };
    const sw = loadWorker(true, 200, [win]);
    await tap(sw, '/inbox#n7');
    expect(calls).toEqual(['navigate /inbox#n7', 'focus']);
    expect(sw.opened).toEqual([]);
  });
});

describe('service worker and the API', () => {
  it('never answers /api/ or /health from a cache', () => {
    const source = readFileSync(SW_PATH, 'utf8');
    const apiBranch = source.slice(source.indexOf("url.pathname.startsWith('/api/')"), source.indexOf('// Cache-first for static assets'));
    expect(apiBranch).toContain('event.respondWith(fetch(req))');
    expect(apiBranch).not.toContain('caches.');
  });
});
