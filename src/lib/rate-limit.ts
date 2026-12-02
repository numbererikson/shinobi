import type { Context, MiddlewareHandler } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

/**
 * In-memory sliding-window rate limiter for the public-facing routes.
 * Single-process by design — matches the single-container deployment. If the
 * server ever runs replicated, swap the store, not the call sites.
 */

interface WindowState {
  count: number;
  windowStartMs: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  /** Label used in the 429 body and log line. */
  name: string;
  now?: () => number;
}

export interface RateLimiter {
  /** Returns true when the key is within its budget (and consumes one unit). */
  consume(key: string): boolean;
  middleware: MiddlewareHandler;
}

const MAX_TRACKED_KEYS = 10_000;

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const now = options.now ?? Date.now;
  const windows = new Map<string, WindowState>();

  function consume(key: string): boolean {
    const ts = now();
    const state = windows.get(key);
    if (!state || ts - state.windowStartMs >= options.windowMs) {
      // Opportunistic GC so abandoned keys can't grow the map unbounded.
      if (windows.size >= MAX_TRACKED_KEYS) {
        for (const [k, v] of windows) {
          if (ts - v.windowStartMs >= options.windowMs) windows.delete(k);
        }
        // Still full of live keys (a flood of distinct clients): drop the
        // oldest rather than grow without bound.
        if (windows.size >= MAX_TRACKED_KEYS) {
          const oldest = windows.keys().next().value;
          if (oldest !== undefined) windows.delete(oldest);
        }
      }
      windows.set(key, { count: 1, windowStartMs: ts });
      return true;
    }
    if (state.count >= options.max) return false;
    state.count += 1;
    return true;
  }

  const middleware: MiddlewareHandler = async (c, next) => {
    if (!consume(clientKeyOf(c))) {
      const retryAfter = Math.ceil(options.windowMs / 1000);
      c.header('Retry-After', String(retryAfter));
      return c.json(
        { ok: false, error: `rate limit exceeded for ${options.name}; retry after ${retryAfter}s` },
        429,
      );
    }
    return next();
  };

  return { consume, middleware };
}

/** Loopback, RFC 1918, link-local, CGNAT and unique-local addresses: a proxy on this host or the Docker bridge. */
export function isLocalPeer(address: string): boolean {
  const a = address.toLowerCase().replace(/^::ffff:/, '');
  if (a === '::1' || a === 'localhost') return true;
  if (a.includes(':')) return a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80');
  const octets = a.split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return false;
  const [first, second] = octets as [number, number, number, number];
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127)
  );
}

/**
 * Who a request counts against.
 *
 * Behind a tunnel or reverse proxy every TCP connection comes from that proxy,
 * so the forwarding headers name the real client: Cloudflare's own header
 * first, else `X-Forwarded-For` read from the right, past private hops (our
 * own proxies), to the first public address. Each proxy appends the peer it
 * saw, so that entry was written by infrastructure; anything left of it is
 * whatever the client claimed. The headers are believed only when the
 * connection itself comes from this host or a private network. A client that
 * connects directly from a public address is counted by that address,
 * whatever headers it sends.
 */
export function clientKey(headers: Headers, peerAddress?: string): string {
  if (peerAddress && !isLocalPeer(peerAddress)) return peerAddress;
  const cf = headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const hops = xff.split(',').map((h) => h.trim()).filter(Boolean);
    for (let i = hops.length - 1; i >= 0; i--) {
      if (!isLocalPeer(hops[i]!)) return hops[i]!;
    }
    const last = hops[hops.length - 1];
    if (last) return last;
  }
  return peerAddress ?? 'local';
}

/** clientKey for a Hono request, with the socket address when the Node server provides one. */
export function clientKeyOf(c: Context): string {
  let peer: string | undefined;
  try {
    peer = getConnInfo(c).remote.address;
  } catch {
    peer = undefined; // no socket behind this request (tests, app.request)
  }
  return clientKey(c.req.raw.headers, peer);
}

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** /mcp tool calls: generous — agents burst, but a runaway loop gets cut. */
export function mcpRateLimiter(): RateLimiter {
  return createRateLimiter({
    name: '/mcp',
    windowMs: 60_000,
    max: envInt('SHINOBI_MCP_RATE_LIMIT', 240),
  });
}

/** Unauthenticated endpoints: strict — sign-in attempts and client registration. */
export function authRateLimiter(): RateLimiter {
  return createRateLimiter({
    name: 'auth',
    windowMs: 60_000,
    max: envInt('SHINOBI_AUTH_RATE_LIMIT', 10),
  });
}
