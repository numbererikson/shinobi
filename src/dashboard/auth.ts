import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { env, stderr } from 'node:process';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { configDir } from '../lib/config.js';
import { isLocalPath } from '../lib/local-path.js';
import { clientKeyOf, createRateLimiter, envInt } from '../lib/rate-limit.js';
import { verifyAgentToken } from '../models/agent_tokens.js';
import { verifyAccessToken } from '../models/oauth.js';
import { isOAuthOpenPath, resourceMetadataUrl } from './oauth.js';
import { iconUrl } from './spa-files.js';
import { createSessionCookie, dashboardSessionAge, SESSION_COOKIE, SESSION_RENEW_AFTER_SECONDS, SESSION_TTL_SECONDS } from './session-cookie.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
/** Shorter tokens are accepted but warned about at start-up. */
export const MIN_TOKEN_LENGTH = 16;
// The GitHub webhook authenticates itself: GitHub cannot send the dashboard
// token, it signs each delivery with the shared secret (X-Hub-Signature-256),
// and the handler refuses anything unsigned (or everything, 503, while no
// secret is configured). The web app manifest and its icons are public files
// that browsers fetch without the cookie when the dashboard is installed as
// an app.
const OPEN_PATHS = new Set([
  '/health',
  '/api/github/webhook',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-192.svg',
  '/icon-512.png',
  '/apple-touch-icon.png',
]);
const SIGNIN_PATH = '/auth/signin';
const SIGNOUT_PATH = '/auth/signout';
export const CLAUDE_CODE_HOOK_PATH = '/api/hooks/claude-code';
// The service worker confirms a notification it showed with the one-time token
// that came inside the push. The token is the credential (only that device
// could decrypt it), and a worker whose session has expired must still be
// able to say "this arrived".
const PUSH_RECEIPT_PREFIX = '/api/push/shown/';

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

export function dashboardTokenPath(): string {
  return join(configDir(), 'dashboard-token');
}

export type TokenSource = 'env' | 'file' | 'generated';

export interface ResolveTokenResult {
  token: string;
  source: TokenSource;
  path: string;
}

export function resolveDashboardToken(): ResolveTokenResult {
  const path = dashboardTokenPath();
  const fromEnv = env['SHINOBI_DASHBOARD_TOKEN'];
  if (fromEnv && fromEnv.length > 0) {
    if (fromEnv.length < MIN_TOKEN_LENGTH) {
      stderr.write(
        `shinobi dashboard: WARNING: SHINOBI_DASHBOARD_TOKEN is only ${fromEnv.length} characters long. Use a random value of at least ${MIN_TOKEN_LENGTH} (for example: openssl rand -hex 24).\n`,
      );
    }
    return { token: fromEnv, source: 'env', path };
  }
  if (existsSync(path)) {
    const stored = readFileSync(path, 'utf-8').trim();
    if (stored.length > 0) {
      return { token: stored, source: 'file', path };
    }
  }
  const token = randomBytes(24).toString('hex');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, token + '\n', 'utf-8');
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows filesystems often reject chmod; the file is still inside the
    // user-scoped config dir, so this is best-effort hardening.
  }
  return { token, source: 'generated', path };
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf-8');
  const bb = Buffer.from(b, 'utf-8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** A credential sent in a header, as API clients and MCP clients do. */
function headerCredential(c: Context): string | null {
  const auth = c.req.header('authorization');
  if (auth && /^bearer\s+/i.test(auth)) {
    const value = auth.replace(/^bearer\s+/i, '').trim();
    if (value.length > 0) return value;
  }
  const headerToken = c.req.header('x-shinobi-token');
  if (headerToken && headerToken.length > 0) return headerToken;
  // No ?token= query: a token in a URL ends up in browser history, proxy and
  // tunnel logs. Browsers sign in through the POST form and get a cookie.
  return null;
}

function escHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface AuthMiddlewareOptions {
  enabled: boolean;
  token: string | null;
  /** Accept OAuth access tokens on /mcp and leave the OAuth endpoints open. */
  oauth?: boolean;
}

/** Only same-site paths: never redirect a sign-in to another origin. */
function safeNext(next: unknown): string {
  return isLocalPath(next) ? next : '/';
}

function isHttps(c: Context): boolean {
  return new URL(c.req.url).protocol === 'https:' || (c.req.header('x-forwarded-proto') ?? '').split(',')[0]!.trim() === 'https';
}

/** Signs this browser in for the next SESSION_TTL_SECONDS. */
function issueSession(c: Context, token: string): void {
  setCookie(c, SESSION_COOKIE, createSessionCookie(token), { path: '/', httpOnly: true, secure: isHttps(c), sameSite: 'Lax', maxAge: SESSION_TTL_SECONDS });
}

function signinPage(next: string, error?: string): string {
  // The form matters for an installed PWA (iOS home screen): it has no address
  // bar and does not share Safari's cookies. POST keeps the token out of URLs.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><link rel="icon" href="${iconUrl()}" type="image/svg+xml"><title>Shinobi — sign in</title></head>
<body style="font-family:-apple-system,Segoe UI,sans-serif;background:#010603;color:#e4ffef;display:flex;justify-content:center;padding:24px">
<main style="max-width:440px;width:100%;background:#06140d;border:1px solid #1f5236;border-radius:8px;padding:24px">
<h2 style="margin-top:0;color:#e4ffef"><img src="${iconUrl()}" alt="" width="36" height="36" style="vertical-align:middle;margin-right:10px;border-radius:9px">Sign in to Shinobi</h2>
${error ? `<p style="color:#ff4d6d">${escHtml(error)}</p>` : ''}
<form method="post" action="${SIGNIN_PATH}">
<input type="hidden" name="next" value="${escHtml(next)}">
<label for="token" style="display:block;margin:12px 0 4px">Dashboard token</label>
<input id="token" type="password" name="token" autocomplete="current-password" required autofocus style="width:100%;box-sizing:border-box;padding:10px;font-size:16px;border-radius:4px;border:1px solid #1f5236;background:#010603;color:#e4ffef">
<button type="submit" style="margin-top:16px;padding:10px 16px;font-size:16px;font-weight:600;border-radius:4px;border:1px solid #39ff88;background:#39ff88;color:#010603;cursor:pointer">Sign in</button>
</form>
<p style="font-size:13px;color:#8fbfa2">This device stays signed in while you use it, and asks again after 30 days without a visit. The token is the <code>SHINOBI_DASHBOARD_TOKEN</code> this server was started with, or the <code>dashboard-token</code> file in its config directory.</p>
<p style="font-size:13px;color:#8fbfa2">API clients send <code>Authorization: Bearer YOUR_TOKEN</code>.</p>
</main></body></html>`;
}

export function createAuthMiddleware(opts: AuthMiddlewareOptions): MiddlewareHandler {
  // Wrong credentials are counted per client on every path, so a short token
  // cannot be guessed through /api or /mcp any faster than through the form.
  const failures = createRateLimiter({ name: 'failed sign-in', windowMs: 60_000, max: envInt('SHINOBI_AUTH_RATE_LIMIT', 10) });

  return async (c, next) => {
    if (!opts.enabled || !opts.token) {
      return next();
    }
    const token = opts.token;
    const path = new URL(c.req.url).pathname;
    const tooMany = (): Response => {
      c.header('Retry-After', '60');
      return c.json({ ok: false, error: 'too many failed sign-in attempts; retry after 60s' }, 429);
    };

    if (path === SIGNIN_PATH) {
      if (c.req.method !== 'POST') return c.html(signinPage(safeNext(c.req.query('next'))));
      const form = (await c.req.parseBody()) as Record<string, unknown>;
      const typed = typeof form['token'] === 'string' ? form['token'].trim() : '';
      const target = safeNext(form['next']);
      if (!typed || !safeEqual(typed, token)) {
        if (!failures.consume(clientKeyOf(c))) return tooMany();
        return c.html(signinPage(target, 'That is not the dashboard token.'), 401);
      }
      issueSession(c, token);
      return c.redirect(target, 303);
    }
    if (path === SIGNOUT_PATH) {
      if (c.req.method !== 'POST') return c.redirect(SIGNIN_PATH, 303);
      deleteCookie(c, SESSION_COOKIE, { path: '/', secure: isHttps(c) });
      return c.redirect(SIGNIN_PATH, 303);
    }
    if (OPEN_PATHS.has(path) || (c.req.method === 'POST' && path.startsWith(PUSH_RECEIPT_PREFIX)) || (opts.oauth && isOAuthOpenPath(path))) {
      return next();
    }

    const sessionAge = dashboardSessionAge(c, token);
    if (sessionAge !== null) {
      await next();
      // A device in use stays signed in: a cookie older than a day is replaced
      // by one that lasts another 30 days, so only a device nobody opened the
      // dashboard on for 30 days asks for the token again.
      if (sessionAge > SESSION_RENEW_AFTER_SECONDS) issueSession(c, token);
      return;
    }

    const presented = headerCredential(c);
    const isMcp = path === '/mcp' || path.startsWith('/mcp/');
    if (presented !== null) {
      if (safeEqual(presented, token)) return next();
      // OAuth access tokens (claude.ai connector "Connect" flow) are valid for the MCP endpoints only.
      if (opts.oauth && isMcp && verifyAccessToken(presented)) return next();
      // An agent token is what an agent needs and nothing more: the MCP
      // endpoints and the hook. It never opens the dashboard API.
      if (verifyAgentToken(presented)) {
        if (isMcp || path === CLAUDE_CODE_HOOK_PATH) return next();
        return c.json({ error: 'forbidden', message: 'An agent token works on /mcp and the Claude Code hook only. The dashboard and its API need the dashboard token.' }, 403);
      }
      if (!failures.consume(clientKeyOf(c))) return tooMany();
    }

    if (opts.oauth && isMcp) {
      // Tells MCP clients where to start the OAuth flow (MCP authorization spec).
      c.header('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(c, path)}"`);
    }
    const accept = c.req.header('accept') ?? '';
    if (accept.includes('text/html')) {
      return c.html(signinPage(safeNext(path + new URL(c.req.url).search)), 401);
    }
    return c.json({ error: 'unauthorized' }, 401);
  };
}
