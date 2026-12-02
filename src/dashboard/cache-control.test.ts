import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { cachePolicy, HASHED_ASSET, NO_STORE, PUBLIC_FILE } from './cache-control.js';
import { createSessionCookie } from './session-cookie.js';
import { buildApp } from './server.js';

// A CDN in front of Shinobi keeps what it is not told to leave alone. The
// service worker of the previous release, served from such a copy, is why a
// phone went on without the new one after an upgrade.

const TOKEN = 'cache-control-test-dashboard-token-0123456789';
const BASE = 'https://shinobi.example.com';
const SPA = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'dashboard-spa');

let tmp: string;
let app: ReturnType<typeof buildApp>;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-cache-control-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_PUBLIC_URL = BASE;
  applyPendingMigrations();
  app = buildApp({ enabled: true, token: TOKEN }, { mcp: true });
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_PUBLIC_URL;
});

const signedIn = { Cookie: `shinobi_token=${createSessionCookie(TOKEN)}` };
const get = (path: string, headers: Record<string, string> = signedIn) => app.fetch(new Request(`${BASE}${path}`, { headers }));
const policyOf = async (path: string, headers?: Record<string, string>) => {
  const res = await get(path, headers);
  return { status: res.status, cache: res.headers.get('cache-control') };
};

describe('cachePolicy', () => {
  it('stores nothing unless the file is one that may be kept', () => {
    expect(cachePolicy('GET', '/api/projects', 200)).toBe(NO_STORE);
    expect(cachePolicy('GET', '/', 200)).toBe(NO_STORE);
    expect(cachePolicy('GET', '/sw.js', 200)).toBe(NO_STORE);
    expect(cachePolicy('GET', '/assets/index-abc123.js', 200)).toBe(HASHED_ASSET);
    expect(cachePolicy('GET', '/icon-192.png', 200)).toBe(PUBLIC_FILE);
    expect(cachePolicy('GET', '/manifest.webmanifest', 200)).toBe(PUBLIC_FILE);
  });

  it('never lets an error or a write be kept', () => {
    expect(cachePolicy('GET', '/assets/index-abc123.js', 404)).toBe(NO_STORE);
    expect(cachePolicy('GET', '/assets/index-abc123.js', 401)).toBe(NO_STORE);
    expect(cachePolicy('POST', '/assets/index-abc123.js', 200)).toBe(NO_STORE);
    expect(cachePolicy('GET', '/icon-192.png', 500)).toBe(NO_STORE);
  });

  it('keeps the bundle out of shared caches', () => {
    // It sits behind the sign-in: the owner's browser may keep it, a CDN may not.
    expect(HASHED_ASSET).toMatch(/^private,/);
    expect(HASHED_ASSET).not.toMatch(/public/);
  });
});

describe('every response says who may keep it', () => {
  it('the service worker, the page and the API are never stored', async () => {
    expect(existsSync(join(SPA, 'sw.js')), 'the dashboard must be built before this test (npm run build)').toBe(true);
    expect(await policyOf('/sw.js')).toEqual({ status: 200, cache: NO_STORE });
    expect(await policyOf('/')).toEqual({ status: 200, cache: NO_STORE });
    expect(await policyOf('/projects/1/decisions')).toEqual({ status: 200, cache: NO_STORE });
    expect(await policyOf('/api/projects')).toEqual({ status: 200, cache: NO_STORE });
    expect(await policyOf('/api/session')).toEqual({ status: 200, cache: NO_STORE });
    expect(await policyOf('/health', {})).toEqual({ status: 200, cache: NO_STORE });
  });

  it('the hashed bundle may stay in the browser of the signed-in owner only', async () => {
    const asset = readdirSync(join(SPA, 'assets')).find((f) => f.endsWith('.js'));
    expect(asset, 'the built dashboard has a script under assets/').toBeTruthy();
    expect(await policyOf(`/assets/${asset}`)).toEqual({ status: 200, cache: HASHED_ASSET });
    expect((await policyOf('/assets/no-such-file.js')).cache).toBe(NO_STORE);
  });

  it('icons and the manifest are public files', async () => {
    expect(await policyOf('/icon-192.png', {})).toEqual({ status: 200, cache: PUBLIC_FILE });
    expect(await policyOf('/manifest.webmanifest', {})).toEqual({ status: 200, cache: PUBLIC_FILE });
  });

  it('a refusal is never stored either', async () => {
    // What a CDN stored for one visitor it would hand to the next.
    expect(await policyOf('/sw.js', {})).toEqual({ status: 401, cache: NO_STORE });
    expect(await policyOf('/api/projects', {})).toEqual({ status: 401, cache: NO_STORE });
    const asset = readdirSync(join(SPA, 'assets')).find((f) => f.endsWith('.js'));
    expect(await policyOf(`/assets/${asset}`, {})).toEqual({ status: 401, cache: NO_STORE });
    expect((await policyOf('/auth/signin', { Accept: 'text/html' })).cache).toBe(NO_STORE);
    expect((await policyOf('/mcp', { Authorization: `Bearer ${TOKEN}` })).cache).toBe(NO_STORE);
  });

  it('answers of writes are not stored', async () => {
    const res = await app.fetch(
      new Request(`${BASE}/api/projects`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Cache probe' }) }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
  });
});
