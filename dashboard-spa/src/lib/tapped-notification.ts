// The notification that was just tapped, handed over by the service worker.
//
// The worker asks the browser to open the notification's inbox entry. An
// iPhone's home-screen app may come up on its start page instead, whatever
// address was asked for (WebKit bug 263687). So the worker also leaves the
// entry's path in the cache and sends it to the window, and the dashboard goes
// there by itself: when it starts, when it returns to the front, and when the
// message arrives.

import { sameOriginPath } from './format';

/** The same two names are in public/sw.js. */
const TAPPED_KEY = '/.shinobi/tapped-notification';
const TAPPED_MESSAGE = 'shinobi:notification-tapped';

/** A tap older than this is not followed any more: the owner has moved on. Long enough to sign in first. */
const KEEP_MS = 5 * 60 * 1000;

/** The path the worker left, once: reading it removes it. Null when there is none, or it is too old. */
export async function takeTappedPath(): Promise<string | null> {
  try {
    const stored = await caches.match(TAPPED_KEY);
    if (!stored) return null;
    for (const name of await caches.keys()) await (await caches.open(name)).delete(TAPPED_KEY);
    const { path, at } = (await stored.json()) as { path?: unknown; at?: unknown };
    if (typeof path !== 'string' || typeof at !== 'number' || Date.now() - at > KEEP_MS) return null;
    return sameOriginPath(path);
  } catch {
    // No cache in this browser (or it cannot be read): the message still arrives.
    return null;
  }
}

/** Open the inbox entry of a tapped notification, now and whenever another one is tapped. */
export function followTappedNotifications(go: (path: string) => void): void {
  const follow = async (sent?: unknown): Promise<void> => {
    const path = (await takeTappedPath()) ?? sameOriginPath(typeof sent === 'string' ? sent : null);
    const here = window.location.pathname + window.location.search + window.location.hash;
    if (path && path !== here) go(path);
  };
  void follow();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void follow();
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event: MessageEvent<unknown>) => {
      const message = event.data as { type?: unknown; path?: unknown } | null;
      if (message && message.type === TAPPED_MESSAGE) void follow(message.path);
    });
  }
}
