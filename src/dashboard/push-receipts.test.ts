import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb, getDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { createReceipt, markReceiptAccepted } from '../models/push_receipts.js';
import { listSubscriptions, upsertSubscription } from '../models/push_subscriptions.js';
import { buildApp } from './server.js';

// The service worker tells the server that a notification was shown. It may
// have no session any more, so the one-time token from the push is all it has.

const TOKEN = 'push-receipt-test-dashboard-token-0123456789';
const BASE = 'https://shinobi.example.com';
const PHONE = 'https://push.example.com/send/phone';

let tmp: string;
let app: ReturnType<typeof buildApp>;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-push-receipts-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_PUBLIC_URL = BASE;
  applyPendingMigrations();
  app = buildApp({ enabled: true, token: TOKEN }, { mcp: false });
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_PUBLIC_URL;
});

beforeEach(() => {
  getDb().exec('DELETE FROM push_subscriptions; DELETE FROM push_receipts;');
});

const req = (path: string, init?: RequestInit) => app.fetch(new Request(`${BASE}${path}`, init));
/** As the service worker sends it: same origin, no cookie, no token. */
const fromWorker = (path: string) => req(path, { method: 'POST', headers: { Origin: BASE, 'Sec-Fetch-Site': 'same-origin' } });
const owner = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe('POST /api/push/shown/:token', () => {
  it('takes the token from the push as the only credential, once', async () => {
    const phone = upsertSubscription({ endpoint: PHONE, p256dh: 'k', auth: 'a' });
    const receipt = createReceipt(null, phone.id);
    markReceiptAccepted(receipt);
    expect(listSubscriptions()[0]).toMatchObject({ unconfirmed_count: 1, last_shown_at: null });

    expect((await fromWorker(`/api/push/shown/${receipt}`)).status).toBe(204);
    expect(listSubscriptions()[0]).toMatchObject({ unconfirmed_count: 0 });
    expect(listSubscriptions()[0]!.last_shown_at).not.toBeNull();

    expect((await fromWorker(`/api/push/shown/${receipt}`)).status).toBe(404);
    expect((await fromWorker('/api/push/shown/never-issued-token-0123456789')).status).toBe(404);
  });

  it('opens nothing else to a visitor without a session', async () => {
    const phone = upsertSubscription({ endpoint: PHONE, p256dh: 'k', auth: 'a' });
    const receipt = createReceipt(null, phone.id);
    // Reading is not part of it, and neither is anything beside it.
    expect((await req(`/api/push/shown/${receipt}`)).status).toBe(401);
    expect((await fromWorker('/api/push/subscriptions')).status).toBe(401);
    expect((await fromWorker('/api/push/test')).status).toBe(401);
    expect((await fromWorker('/api/push/shownX')).status).toBe(401);
    // A page of another site cannot spend the token on the owner's behalf.
    const crossSite = await req(`/api/push/shown/${receipt}`, { method: 'POST', headers: { Origin: 'https://elsewhere.example.com', 'Sec-Fetch-Site': 'cross-site' } });
    expect(crossSite.status).toBe(403);
    expect((await fromWorker(`/api/push/shown/${receipt}`)).status).toBe(204);
  });

  it('is limited per client', async () => {
    const statuses = new Set<number>();
    for (let i = 0; i < 125; i++) {
      const res = await req(`/api/push/shown/unknown-token-000000000${i}`, { method: 'POST', headers: { Origin: BASE, 'X-Forwarded-For': '203.0.113.50' } });
      statuses.add(res.status);
    }
    expect([...statuses].sort()).toEqual([404, 429]);
  });
});

describe('POST /api/push/subscribe', () => {
  const keys = { p256dh: 'key', auth: 'secret' };

  it('stores a device and never echoes its keys', async () => {
    const res = await req('/api/push/subscribe', owner('POST', { endpoint: PHONE, keys, device_label: 'Phone', device_id: 'device-0001' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { subscription: Record<string, unknown> };
    expect(body.subscription).toMatchObject({ endpoint: PHONE, device_label: 'Phone', device_id: 'device-0001', unconfirmed_count: 0, last_shown_at: null });
    expect(body.subscription).not.toHaveProperty('p256dh');
    expect(body.subscription).not.toHaveProperty('auth');

    const listed = (await (await req('/api/push/subscriptions', owner('GET'))).json()) as Array<Record<string, unknown>>;
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty('auth');
  });

  it('replaces the earlier entry of the same browser', async () => {
    await req('/api/push/subscribe', owner('POST', { endpoint: PHONE, keys, device_label: 'Phone', device_id: 'device-0001' }));
    await req('/api/push/subscribe', owner('POST', { endpoint: `${PHONE}-renewed`, keys, device_id: 'device-0001' }));
    expect(listSubscriptions().map((s) => s.endpoint)).toEqual([`${PHONE}-renewed`]);

    // The service worker names what it replaces; the label moves with it.
    await req('/api/push/subscribe', owner('POST', { endpoint: `${PHONE}-other`, keys, device_label: 'Tablet' }));
    await req('/api/push/subscribe', owner('POST', { endpoint: `${PHONE}-other-2`, keys, replaces: `${PHONE}-other` }));
    expect(listSubscriptions().map((s) => [s.endpoint, s.device_label]).sort()).toEqual([
      [`${PHONE}-other-2`, 'Tablet'],
      [`${PHONE}-renewed`, null],
    ]);
  });

  it('remembers the address of a device that shows notifications by itself', async () => {
    const post = (body: object, origin: string | null = BASE) => {
      const init = owner('POST', { endpoint: PHONE, keys, ...body });
      return req('/api/push/subscribe', { ...init, headers: { ...init.headers, ...(origin === null ? {} : { Origin: origin }) } });
    };
    const stored = () => listSubscriptions()[0]!.declarative_origin;

    await post({ declarative: true });
    expect(stored()).toBe(BASE);
    await post({}); // the service worker does not say
    expect(stored()).toBe(BASE);
    await post({ declarative: false });
    expect(stored()).toBeNull();
    // Without an address to open it stays a classic push.
    for (const origin of [null, 'null', 'ftp://shinobi.example.com', `${BASE}/path`]) {
      await post({ declarative: true }, origin);
      expect(stored(), String(origin)).toBeNull();
    }
    await post({ declarative: 'yes' });
    expect(stored()).toBeNull();
  });

  it('refuses what cannot be a push subscription', async () => {
    for (const bad of [
      { keys },
      { endpoint: PHONE },
      { endpoint: PHONE, keys: { p256dh: 'key' } },
      { endpoint: 'http://push.example.com/send/x', keys },
      { endpoint: 'file:///etc/passwd', keys },
      { endpoint: `https://push.example.com/${'x'.repeat(3000)}`, keys },
      { endpoint: 42, keys },
    ]) {
      expect((await req('/api/push/subscribe', owner('POST', bad))).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    // A device id that is not one is ignored, not stored.
    await req('/api/push/subscribe', owner('POST', { endpoint: PHONE, keys, device_id: '<script>' }));
    expect(listSubscriptions()[0]).toMatchObject({ endpoint: PHONE, device_id: null });
  });
});
