import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';

/**
 * The browser session cookie. It never holds the dashboard token itself: the
 * value is `v1.<issued>.<nonce>.<hmac>`, signed with the token, so a copied
 * cookie cannot be turned into the token (which also opens /mcp and every
 * API client), it expires on the server after 30 days whatever the browser
 * says, and changing the token signs every device out.
 */

export const SESSION_COOKIE = 'shinobi_token';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

function signature(token: string, issued: string, nonce: string): string {
  return createHmac('sha256', token).update(`shinobi-session\n${issued}\n${nonce}`).digest('base64url');
}

export function createSessionCookie(token: string, now = Date.now()): string {
  const issued = String(Math.floor(now / 1000));
  const nonce = randomBytes(12).toString('base64url');
  return `v1.${issued}.${nonce}.${signature(token, issued, nonce)}`;
}

export function isSessionCookieValid(cookie: string | undefined, token: string, now = Date.now()): boolean {
  if (!cookie) return false;
  const parts = cookie.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return false;
  const [, issued, nonce, presented] = parts as [string, string, string, string];
  if (!/^\d{1,12}$/.test(issued) || nonce.length === 0) return false;
  const age = Math.floor(now / 1000) - Number(issued);
  if (age < -60 || age > SESSION_TTL_SECONDS) return false;
  const expected = Buffer.from(signature(token, issued, nonce), 'utf-8');
  const given = Buffer.from(presented, 'utf-8');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** True when this request carries a valid dashboard sign-in cookie. */
export function hasDashboardSession(c: Context, token: string): boolean {
  return isSessionCookieValid(getCookie(c, SESSION_COOKIE), token);
}
