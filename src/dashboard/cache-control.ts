import type { MiddlewareHandler } from 'hono';

/**
 * Who may keep a copy of a response.
 *
 * A server that sends no Cache-Control leaves that to whatever stands in
 * front of it, and a CDN decides by file extension: Cloudflare keeps a `.js`
 * file for two hours and tells browsers to keep it for four. For Shinobi that
 * meant two things. After an upgrade a device went on running the previous
 * release's service worker (the one file that must never be stale: it shows
 * the notifications), and files that sit behind the sign-in were answered
 * from the CDN's copy to anybody.
 *
 * So every response says it:
 * - nothing is stored by default (`no-store`): API answers, the page shell,
 *   the service worker, the sign-in and OAuth pages, MCP;
 * - the bundle under /assets/ has a content hash in each file name, so the
 *   browser of the signed-in owner may keep it for good, and nobody else may
 *   (`private`): a shared cache never holds what the sign-in protects;
 * - the icons and the web app manifest are public files a browser fetches
 *   without the session, and may be kept for a day.
 * A route that sets its own Cache-Control keeps it.
 */

export const NO_STORE = 'no-store';
export const HASHED_ASSET = 'private, max-age=31536000, immutable';
export const PUBLIC_FILE = 'public, max-age=86400';

const PUBLIC_FILES = new Set(['/manifest.webmanifest', '/icon-192.png', '/icon-192.svg', '/icon-512.png', '/apple-touch-icon.png']);

export function cachePolicy(method: string, path: string, status: number): string {
  if ((method !== 'GET' && method !== 'HEAD') || status !== 200) return NO_STORE;
  if (path.startsWith('/assets/')) return HASHED_ASSET;
  if (PUBLIC_FILES.has(path)) return PUBLIC_FILE;
  return NO_STORE;
}

export function cacheControl(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (c.res.headers.has('Cache-Control')) return;
    c.res.headers.set('Cache-Control', cachePolicy(c.req.method, new URL(c.req.url).pathname, c.res.status));
  };
}
