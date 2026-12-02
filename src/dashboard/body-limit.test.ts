import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerType } from '@hono/node-server';

import { closeDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { createReceipt, markReceiptAccepted } from '../models/push_receipts.js';
import { listSubscriptions, upsertSubscription } from '../models/push_subscriptions.js';
import { createSessionCookie } from './session-cookie.js';
import { startDashboard } from './server.js';

// A tunnel or reverse proxy forwards a POST without a body as a chunked
// request with no Content-Length. On the body-limited routes that used to end
// in a 500: Sign out, the service worker's "notification shown" receipt, and
// any other form posted that way. These tests go through a real HTTP server,
// because the failure lives in how the Node adapter hands over the request:
// `app.fetch(new Request(...))` never showed it.

const TOKEN = 'body-limit-test-dashboard-token-0123456789';
let tmp: string;
let server: ServerType;
let port = 0;
let origin = '';

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-body-limit-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_AUTH_RATE_LIMIT = '1000';
  applyPendingMigrations();
  server = await startDashboard({ port: 0, host: '127.0.0.1', auth: { enabled: true, token: TOKEN }, mcp: true });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;
  origin = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_AUTH_RATE_LIMIT;
});

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * POST the way a proxy forwards it: `chunks` sent with chunked transfer and
 * no Content-Length (an empty list is the POST without a body), or with a
 * stated length when `contentLength` is given.
 */
function post(path: string, chunks: string[], headers: Record<string, string> = {}, contentLength?: number): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'POST', headers: { Origin: origin, ...headers, ...(contentLength === undefined ? { 'Transfer-Encoding': 'chunked' } : { 'Content-Length': String(contentLength) }) } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
const session = () => ({ Cookie: `shinobi_token=${createSessionCookie(TOKEN)}` });

describe('a POST without a stated length (as a tunnel forwards it)', () => {
  it('signs out', async () => {
    const res = await post('/auth/signout', [], session());
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/auth/signin');
    expect(String(res.headers['set-cookie'])).toMatch(/shinobi_token=;/);
  });

  it('signs out with a stated empty body too', async () => {
    expect((await post('/auth/signout', [], session(), 0)).status).toBe(303);
  });

  it('signs in with the form split over several chunks', async () => {
    const ok = await post('/auth/signin', ['token=', encodeURIComponent(TOKEN), '&next=%2Fpush'], FORM);
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe('/push');
    expect(String(ok.headers['set-cookie'])).toMatch(/shinobi_token=v1\./);
    expect((await post('/auth/signin', ['token=wrong&next=%2F'], FORM)).status).toBe(401);
  });

  it("takes the service worker's receipt for a notification it showed", async () => {
    const phone = upsertSubscription({ endpoint: 'https://push.example.com/send/phone', p256dh: 'k', auth: 'a' });
    const receipt = createReceipt(null, phone.id);
    markReceiptAccepted(receipt);
    // No cookie, no token, no body: exactly what the worker sends.
    expect((await post(`/api/push/shown/${receipt}`, [])).status).toBe(204);
    expect(listSubscriptions()[0]!.last_shown_at).not.toBeNull();
    expect((await post(`/api/push/shown/${receipt}`, [])).status).toBe(404);
  });

  it('reaches the OAuth and webhook handlers instead of failing before them', async () => {
    const token = await post('/oauth/token', ['grant_type=refresh_token&refresh_token=shinobi_rt_unknown&client_id=nobody'], FORM);
    expect([400, 401]).toContain(token.status); // the token endpoint's own answer for an unknown client
    expect(token.body).toContain('invalid_');
    const webhook = await post('/api/github/webhook', ['{"zen":"Keep it logically awesome."}'], { 'Content-Type': 'application/json', 'X-GitHub-Event': 'ping' });
    expect([401, 503]).toContain(webhook.status); // unsigned, or no webhook secret configured: refused by the handler itself
  });
});

describe('the limit itself', () => {
  const big = 'x'.repeat(8 * 1024);

  it('refuses a body that is too large, stated or not', async () => {
    const stated = await post('/auth/signin', [`token=${big}${big}${big}`], FORM, 6 + 3 * big.length);
    expect(stated.status).toBe(413);
    const chunked = await post('/auth/signin', ['token=', big, big, big], FORM);
    expect(chunked.status).toBe(413);
    expect(chunked.body).toContain('larger than 16384 bytes');
    expect((await post('/api/push/shown/some-token-0123456789abcdef', ['y'.repeat(2000)])).status).toBe(413);
  });

  it('lets a body within the limit through', async () => {
    expect((await post('/auth/signin', [`token=${'x'.repeat(4000)}&next=%2F`], FORM)).status).toBe(401);
  });
});

describe('the middleware that fails with this server is not used', () => {
  it("no source file imports Hono's body-limit", () => {
    // It rebuilds the request from `c.req.raw`, which the Node adapter (run
    // with overrideGlobalObjects: false) does not hand over as a native Request.
    const src = join(dirname(fileURLToPath(import.meta.url)), '..');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && /from 'hono\/body-limit'/.test(readFileSync(path, 'utf8'))) offenders.push(path);
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
  });
});
