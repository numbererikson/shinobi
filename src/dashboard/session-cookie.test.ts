import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';

import { createAuthMiddleware } from './auth.js';
import { createSessionCookie, SESSION_RENEW_AFTER_SECONDS, SESSION_TTL_SECONDS, sessionCookieAge } from './session-cookie.js';

// Every device that signed in on the same day used to be signed out on the
// same day, 30 days later, however often it was used. A device in use now
// gets a new cookie once a day; only one left alone for 30 days signs in again.

const TOKEN = 'session-cookie-test-dashboard-token-0123456789';
const DAY_MS = 24 * 60 * 60 * 1000;
const issuedDaysAgo = (days: number) => createSessionCookie(TOKEN, Date.now() - days * DAY_MS);

function appWithAuth(): Hono {
  const app = new Hono();
  app.use('*', createAuthMiddleware({ enabled: true, token: TOKEN }));
  app.get('/api/projects', (c) => c.json({ projects: [] }));
  // serveStatic answers with a Response of its own, not through the context.
  app.get('/assets/index-abc123.js', () => new Response('console.log(1)', { headers: { 'Content-Type': 'text/javascript' } }));
  return app;
}

const request = (path: string, headers: Record<string, string>) => appWithAuth().fetch(new Request(`http://shinobi.example.com${path}`, { headers }));
const withCookie = (cookie: string, extra: Record<string, string> = {}) => ({ Cookie: `shinobi_token=${cookie}`, ...extra });
const sessionOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('shinobi_token='));
const valueOf = (setCookie: string) => setCookie.split(';')[0]!.slice('shinobi_token='.length);

describe('sessionCookieAge', () => {
  it('gives the age of a cookie signed with the token', () => {
    expect(sessionCookieAge(createSessionCookie(TOKEN), TOKEN)).toBe(0);
    const age = sessionCookieAge(issuedDaysAgo(29), TOKEN);
    expect(age).toBeGreaterThanOrEqual(29 * 24 * 60 * 60);
    expect(age).toBeLessThanOrEqual(SESSION_TTL_SECONDS);
  });

  it('refuses a cookie past 30 days, one signed with another token, a forged one and the token itself', () => {
    expect(sessionCookieAge(issuedDaysAgo(31), TOKEN)).toBeNull();
    expect(sessionCookieAge(createSessionCookie('another-dashboard-token-0123456789'), TOKEN)).toBeNull();
    const [v, issued, nonce] = createSessionCookie(TOKEN).split('.');
    expect(sessionCookieAge(`${v}.${issued}.${nonce}.forged`, TOKEN)).toBeNull();
    expect(sessionCookieAge(TOKEN, TOKEN)).toBeNull();
    expect(sessionCookieAge(undefined, TOKEN)).toBeNull();
  });
});

describe('a signed-in device stays signed in while it is used', () => {
  it('keeps a cookie younger than a day as it is', async () => {
    const res = await request('/api/projects', withCookie(createSessionCookie(TOKEN, Date.now() - (SESSION_RENEW_AFTER_SECONDS - 60) * 1000)));
    expect(res.status).toBe(200);
    expect(sessionOf(res)).toBeUndefined();
  });

  it('replaces an older cookie with one that lasts another 30 days', async () => {
    const res = await request('/api/projects', withCookie(issuedDaysAgo(2)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ projects: [] });
    const renewed = sessionOf(res);
    expect(renewed).toBeDefined();
    expect(renewed).toMatch(new RegExp(`Max-Age=${SESSION_TTL_SECONDS}`));
    expect(renewed).toMatch(/HttpOnly/);
    expect(renewed).toMatch(/SameSite=Lax/);
    expect(renewed).toMatch(/Path=\//);
    expect(renewed).not.toContain(TOKEN);
    expect(sessionCookieAge(valueOf(renewed!), TOKEN)).toBe(0);
  });

  it('on the last day too, and the new cookie outlives the old one', async () => {
    const res = await request('/api/projects', withCookie(createSessionCookie(TOKEN, Date.now() - (SESSION_TTL_SECONDS - 60) * 1000)));
    expect(res.status).toBe(200);
    const renewed = valueOf(sessionOf(res)!);
    expect(sessionCookieAge(renewed, TOKEN, Date.now() + 29 * DAY_MS)).not.toBeNull();
  });

  it('on a response a route builds itself, such as a static file', async () => {
    const res = await request('/assets/index-abc123.js', withCookie(issuedDaysAgo(3)));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('console.log(1)');
    expect(sessionOf(res)).toMatch(/^shinobi_token=v1\./);
  });

  it('marks the new cookie Secure behind an https tunnel', async () => {
    const res = await request('/api/projects', withCookie(issuedDaysAgo(2), { 'X-Forwarded-Proto': 'https' }));
    expect(sessionOf(res)).toMatch(/Secure/);
  });

  it('signs in again after 30 days without a visit', async () => {
    const res = await request('/api/projects', withCookie(issuedDaysAgo(31)));
    expect(res.status).toBe(401);
    expect(sessionOf(res)).toBeUndefined();
  });

  it('gives no cookie to a client that sends the token in a header', async () => {
    const res = await request('/api/projects', { Authorization: `Bearer ${TOKEN}` });
    expect(res.status).toBe(200);
    expect(sessionOf(res)).toBeUndefined();
  });
});
