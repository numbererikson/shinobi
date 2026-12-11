// Service worker for the dashboard.
// It keeps the app's shell (index.html and the hashed bundles it loads) so the
// app can open without a network, and it shows and handles push notifications.
// Everything under /api/ always goes to the server and is never cached, so
// offline the shell opens but shows no data.

// Bump when cached static files change in place (icons keep their names):
// activate deletes every other cache, so clients drop the old copies.
const CACHE_NAME = 'shinobi-v2';
// The shell is stored once, under this address, whichever page was opened.
const SHELL = '/';
const PRECACHE = [SHELL];

/** The /assets/ files an index.html loads: its script and its stylesheet. */
function referencedAssets(html) {
  const found = new Set();
  const pattern = /["'](\/assets\/[^"'\s>]+)["']/g;
  let match;
  while ((match = pattern.exec(html)) !== null) found.add(match[1]);
  return found;
}

/**
 * Deletes cached /assets/ files that `html` (the current shell) does not load.
 * Every release renames its bundles, so without this the old ones would stay
 * in the cache for good. When the shell names no assets, nothing is deleted.
 */
async function pruneAssets(cache, html) {
  const keep = referencedAssets(html);
  if (keep.size === 0) return;
  const requests = await cache.keys();
  await Promise.all(
    requests.map((request) => {
      const path = new URL(request.url).pathname;
      return path.startsWith('/assets/') && !keep.has(path) ? cache.delete(request) : undefined;
    }),
  );
}

/** Prune against the shell that is in the cache now. Housekeeping: a failure changes nothing. */
async function pruneFromCachedShell() {
  try {
    const cache = await caches.open(CACHE_NAME);
    const shell = await cache.match(SHELL);
    if (shell) await pruneAssets(cache, await shell.text());
  } catch (_e) {
    // tried again at the next activation or navigation
  }
}

/**
 * A fresh copy of the shell arrived from the server: keep it as the offline
 * copy and drop the bundles it no longer loads. Other HTML (the sign-in page)
 * loads nothing from /assets/ and is never stored.
 */
async function rememberShell(response) {
  try {
    const html = await response.clone().text();
    if (referencedAssets(html).size === 0) return;
    const cache = await caches.open(CACHE_NAME);
    await cache.put(SHELL, response);
    await pruneAssets(cache, html);
  } catch (_e) {
    // the next navigation tries again
  }
}

// The stored shell is a convenience. Notifications are not: they must work
// when the cache cannot be used at all (storage full or unavailable, the
// shell not reachable at that moment). So no cache failure may stop this
// worker from installing, taking over, or answering a request.
const ignore = () => undefined;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)).catch(ignore).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => pruneFromCachedShell())
      .catch(ignore)
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('push', (event) => {
  let payload = { title: 'Shinobi', body: 'New notification' };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch (_e) {
    // ignore
  }
  const actions = Array.isArray(payload.actions) ? payload.actions : [];
  // A notification with a tag replaces the one still on screen with the same
  // tag (yesterday's brief, the previous reminder). Without `renotify` that
  // replacement is silent: no sound, no vibration, no banner, and the owner
  // reads it as "nothing arrived". `renotify` is only valid with a tag.
  const tag = typeof payload.tag === 'string' && payload.tag !== '' ? payload.tag : undefined;
  event.waitUntil(
    self.registration
      .showNotification(payload.title, {
        body: payload.body,
        ...(tag ? { tag, renotify: true } : {}),
        data: payload,
        actions,
        icon: '/icon-192.svg',
        badge: '/icon-192.svg',
      })
      .then(() => confirmShown(payload.receipt)),
  );
});

/**
 * Tell the server that this notification is on screen. A push service only
 * ever tells it "accepted", also for a subscription no browser holds any more,
 * so this is the one way it learns that a device really receives. The token
 * came inside the push and is the whole credential: no session is needed.
 * A failure changes nothing here; the server just does not count this one.
 */
function confirmShown(receipt) {
  if (typeof receipt !== 'string' || receipt === '') return undefined;
  return fetch('/api/push/shown/' + encodeURIComponent(receipt), { method: 'POST', keepalive: true }).catch(ignore);
}

/** A VAPID key as the browser wants it. */
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const raw = atob((base64String + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * The browser replaced or dropped this device's subscription on its own
 * (it does that from time to time). Subscribe again and hand the server the
 * new address together with the one it replaces; otherwise the server keeps
 * pushing to the old one, which goes nowhere. Needs the signed-in session;
 * when that has expired, the dashboard repairs it the next time it is opened.
 */
async function renewSubscription(oldSubscription, newSubscription) {
  let subscription = newSubscription || null;
  if (!subscription) {
    let key = oldSubscription && oldSubscription.options ? oldSubscription.options.applicationServerKey : null;
    if (!key) {
      const res = await fetch('/api/push/vapid-key');
      if (!res.ok) return;
      key = urlBase64ToUint8Array((await res.json()).public_key);
    }
    subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  const json = subscription.toJSON();
  await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, replaces: oldSubscription ? oldSubscription.endpoint : undefined }),
  });
}

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(renewSubscription(event.oldSubscription, event.newSubscription).catch(ignore));
});

/**
 * A notification's URL as a path inside this dashboard, else `fallback`.
 * The URL comes from whoever sent the notification, so anything that leads to
 * another site ("https://…", "//host", "/\host", or a path that normalises to
 * one of those) is never opened.
 */
function sameOriginPath(url, fallback) {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return fallback;
  try {
    const parsed = new URL(url, self.location.origin);
    if (parsed.origin !== self.location.origin) return fallback;
    const path = parsed.pathname + parsed.search + parsed.hash;
    return path.startsWith('//') ? fallback : path;
  } catch (_e) {
    return fallback;
  }
}

// Where the last tapped notification leads, kept for the dashboard to pick up
// (dashboard-spa/src/lib/tapped-notification.ts uses the same two names).
const TAPPED_KEY = '/.shinobi/tapped-notification';
const TAPPED_MESSAGE = 'shinobi:notification-tapped';

async function rememberTapped(path) {
  const cache = await caches.open(CACHE_NAME);
  await cache.put(TAPPED_KEY, new Response(JSON.stringify({ path, at: Date.now() }), { headers: { 'Content-Type': 'application/json' } }));
}

/**
 * A notification was tapped: show `path` in the dashboard. Reuses an open
 * window and brings it to the front, else opens one.
 *
 * Asking the browser is not enough: an iPhone's home-screen app may come up on
 * its start page, whatever address was asked for (WebKit bug 263687). So the
 * path is also left where the dashboard finds it when it starts or returns to
 * the front, and sent to the window as a message. It is stored before the
 * windows are looked up: one that is missing from that list starts later, and
 * then finds it.
 */
async function openDashboard(path) {
  await rememberTapped(path).catch(ignore);
  const message = { type: TAPPED_MESSAGE, path };
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const win = wins.find((w) => 'focus' in w);
  if (win) {
    win.postMessage(message);
    try {
      const moved = 'navigate' in win ? await win.navigate(path) : null;
      return await (moved || win).focus();
    } catch (_e) {
      /* navigate refused (e.g. uncontrolled window): open a new one */
    }
  }
  const opened = await self.clients.openWindow(path);
  if (opened) opened.postMessage(message);
  return opened;
}

/**
 * A button on a notification was pressed and its request did not go through
 * (signed out, offline, already answered). The pressed notification is gone,
 * so say so with a new one that opens the page where the answer can be given.
 */
function answerNotSent(openPath) {
  return self.registration.showNotification('Answer not sent — open Shinobi', {
    body: 'Shinobi did not receive your answer. Tap to open the dashboard and answer there.',
    tag: 'shinobi-answer-not-sent',
    data: { url: openPath },
    icon: '/icon-192.svg',
    badge: '/icon-192.svg',
  });
}

/** POST for a notification button; anything but a 2xx answer counts as not sent. */
function sendAnswer(url, init, openPathOnFailure) {
  return fetch(url, init)
    .then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
    })
    .catch(() => answerNotSent(openPathOnFailure));
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const approvalId = data.approval_id;
  const action = event.action;

  if (approvalId && action && action.startsWith('respond:')) {
    const value = action.slice('respond:'.length);
    event.waitUntil(
      sendAnswer(
        '/api/approvals/' + encodeURIComponent(String(approvalId)) + '/respond',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ value, responded_by: 'push-notification' }),
        },
        '/approvals',
      ),
    );
    return;
  }

  // Plugin notification button: send back only its one-time token.
  if (action && action.startsWith('plugin:')) {
    const token = action.slice('plugin:'.length);
    event.waitUntil(
      sendAnswer('/api/plugin-actions/' + encodeURIComponent(token), { method: 'POST' }, '/inbox'),
    );
    return;
  }

  // Usually the notification's own inbox entry (/inbox#n<id>).
  event.waitUntil(openDashboard(sameOriginPath(data.url, '/inbox')));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Skip cross-origin requests.
  if (url.origin !== location.origin) return;

  // /api/* and /health always go to the server and are never stored.
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
    event.respondWith(fetch(req));
    return;
  }

  // Cache-first for static assets.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icon-')) {
    event.respondWith(
      caches.match(req).catch(ignore).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(ignore);
          }
          return res;
        });
      }),
    );
    return;
  }

  // Navigation: the server's page when it answers, the stored shell when it
  // cannot be reached. A fresh shell replaces the stored one, so the offline
  // copy follows each release and the bundles of older releases are dropped.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const type = res.headers.get('content-type') || '';
          if (res.ok && res.type === 'basic' && type.includes('text/html')) {
            const copy = res.clone();
            try {
              event.waitUntil(rememberShell(copy));
            } catch (_e) {
              void rememberShell(copy);
            }
          }
          return res;
        })
        .catch(() => caches.match(SHELL).catch(ignore).then((m) => m ?? new Response('offline', { status: 503 }))),
    );
    return;
  }
});
