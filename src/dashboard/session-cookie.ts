import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';

/**
 * The browser session cookie. It never holds the dashboard token itself: the
 * value is `v1.<issued>.<nonce>.<hmac>`, signed with the token, so a copied
 * cookie cannot be turned into the token (which also opens /mcp and every
 * API client). One cookie is valid on the server for 30 days after it was
 * issued, whatever the browser says; a device that keeps using the dashboard
 * gets a new one once a day (auth.ts), so only a device left unused for 30
 * days has to sign in again. Changing the token signs every device out.
 */

export const SESSION_COOKIE = 'shinobi_token';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
/** A valid cookie older than this is replaced by a new one on its next request. */
export const SESSION_RENEW_AFTER_SECONDS = 60 * 60 * 24;

function signature(token: string, issued: string, nonce: string): string {
  return createHmac('sha256', token).update(`shinobi-session\n${issued}\n${nonce}`).digest('base64url');
}

export function createSessionCookie(token: string, now = Date.now()): string {
  const issued = String(Math.floor(now / 1000));
  const nonce = randomBytes(12).toString('base64url');
  return `v1.${issued}.${nonce}.${signature(token, issued, nonce)}`;
}

/** Seconds since a valid cookie was issued, or null when it is not valid or has expired. */
export function sessionCookieAge(cookie: string | undefined, token: string, now = Date.now()): number | null {
  if (!cookie) return null;
  const parts = cookie.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  const [, issued, nonce, presented] = parts as [string, string, string, string];
  if (!/^\d{1,12}$/.test(issued) || nonce.length === 0) return null;
  const age = Math.floor(now / 1000) - Number(issued);
  if (age < -60 || age > SESSION_TTL_SECONDS) return null;
  const expected = Buffer.from(signature(token, issued, nonce), 'utf-8');
  const given = Buffer.from(presented, 'utf-8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return Math.max(0, age);
}

/** The age in seconds of this request's valid sign-in cookie, or null when it carries none. */
export function dashboardSessionAge(c: Context, token: string): number | null {
  return sessionCookieAge(getCookie(c, SESSION_COOKIE), token);
}

/** True when this request carries a valid dashboard sign-in cookie. */
export function hasDashboardSession(c: Context, token: string): boolean {
  return dashboardSessionAge(c, token) !== null;
}
