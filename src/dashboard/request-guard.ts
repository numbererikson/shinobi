import type { MiddlewareHandler } from 'hono';

/**
 * Refuses requests a browser was tricked into sending.
 *
 * Two attacks reach an HTTP server on a developer machine or behind a cookie:
 *
 * - DNS rebinding: a web page's own host name is re-pointed at 127.0.0.1, so
 *   the browser treats this server as that page's origin. The request arrives
 *   with the attacker's host in `Host`. A server that runs without
 *   authentication therefore answers only when `Host` is a loopback name, and
 *   never to a request that came through a proxy or tunnel.
 * - Cross-site request forgery: a page on another origin submits a form or a
 *   `fetch` to this server. Browsers attach `Origin` (and `Sec-Fetch-Site`) to
 *   such requests, so a state-changing request whose `Origin` is not this
 *   server is refused, unless it carries its own credential in a header, which
 *   a foreign page cannot add without a CORS preflight this server never
 *   grants.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
/** Headers a reverse proxy or tunnel adds; a direct local client never sends them. */
const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded'];
/**
 * Called across origins by design (MCP clients registering and exchanging
 * codes), unauthenticated, and protected by their own checks: no ambient
 * credential is involved, so there is nothing to forge.
 */
const CROSS_ORIGIN_PATHS = new Set(['/oauth/register', '/oauth/token']);

export interface RequestGuardOptions {
  /**
   * The server runs without authentication because it is bound to loopback:
   * only this machine may talk to it. False when authentication is on, or
   * when the operator switched it off on purpose behind another auth layer.
   */
  localOnly: boolean;
  /** Authentication is on: a request may prove itself with a header credential. */
  authEnabled: boolean;
}

function hostnameOf(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  const colon = h.lastIndexOf(':');
  return colon > -1 ? h.slice(0, colon) : h;
}

/** Hosts this request may legitimately name as its own origin. */
function ownHosts(requestUrl: string, header: (name: string) => string | undefined): Set<string> {
  const hosts = new Set<string>();
  const add = (value: string | undefined): void => {
    const first = value?.split(',')[0]?.trim().toLowerCase();
    if (first) hosts.add(first);
  };
  add(header('host'));
  add(header('x-forwarded-host'));
  try {
    add(new URL(requestUrl).host);
  } catch {
    /* a malformed URL adds nothing */
  }
  const publicUrl = (process.env['SHINOBI_PUBLIC_URL'] ?? '').trim();
  if (publicUrl) {
    try {
      add(new URL(publicUrl).host);
    } catch {
      /* an invalid SHINOBI_PUBLIC_URL adds nothing */
    }
  }
  return hosts;
}

export function createRequestGuard(options: RequestGuardOptions): MiddlewareHandler {
  return async (c, next) => {
    const header = (name: string): string | undefined => c.req.header(name);
    const url = c.req.url;

    if (options.localOnly) {
      const host = header('host') ?? new URL(url).host;
      if (!LOOPBACK_HOSTS.has(hostnameOf(host))) {
        return c.json(
          { ok: false, error: 'forbidden: this Shinobi runs without authentication and answers only on localhost. To reach it from elsewhere set SHINOBI_DASHBOARD_TOKEN.' },
          403,
        );
      }
      if (PROXY_HEADERS.some((h) => header(h) !== undefined)) {
        return c.json(
          { ok: false, error: 'forbidden: this request came through a proxy or tunnel, but this Shinobi runs without authentication. Set SHINOBI_DASHBOARD_TOKEN before exposing it.' },
          403,
        );
      }
    }

    if (!SAFE_METHODS.has(c.req.method)) {
      const path = new URL(url).pathname;
      if (!CROSS_ORIGIN_PATHS.has(path)) {
        const hasHeaderCredential = options.authEnabled && (header('authorization') !== undefined || header('x-shinobi-token') !== undefined);
        if (!hasHeaderCredential) {
          const origin = header('origin');
          const fetchSite = (header('sec-fetch-site') ?? '').toLowerCase();
          let foreign = fetchSite === 'cross-site';
          if (origin !== undefined) {
            let originHost = '';
            try {
              originHost = new URL(origin).host.toLowerCase();
            } catch {
              originHost = ''; // "null" and anything unparsable is not this server
            }
            if (!originHost || !ownHosts(url, header).has(originHost)) foreign = true;
          }
          if (foreign) {
            // A reverse proxy that replaces the Host header makes the dashboard's
            // own requests look foreign: say what to set.
            const hint = origin
              ? ` (the request names ${origin} as its origin; this server was addressed as ${[...ownHosts(url, header)].join(', ')}). Behind a reverse proxy, forward the Host header or set SHINOBI_PUBLIC_URL to the public address.`
              : '';
            return c.json({ ok: false, error: `forbidden: cross-origin request refused${hint}` }, 403);
          }
        }
      }
    }

    return next();
  };
}
