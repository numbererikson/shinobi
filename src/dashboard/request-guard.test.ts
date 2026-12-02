import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { listProjects } from '../models/projects.js';
import { buildApp } from './server.js';

const TOKEN = 'test-token-0123456789abcdef-0123456789abcdef';
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-guard-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  applyPendingMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

const post = (app: ReturnType<typeof buildApp>, url: string, headers: Record<string, string>, body = '{"title":"guard probe"}') =>
  app.fetch(new Request(url, { method: 'POST', headers, body }));

describe('a server without authentication answers only this machine', () => {
  const app = buildApp({ enabled: false, token: null }, { mcp: false });

  it('serves a request made to a loopback name', async () => {
    for (const host of ['127.0.0.1:8765', 'localhost:8765', '[::1]:8765']) {
      const res = await app.fetch(new Request(`http://${host}/api/projects`));
      expect(res.status, host).toBe(200);
    }
  });

  it('refuses a request whose Host is another name (DNS rebinding)', async () => {
    const res = await app.fetch(new Request('http://127.0.0.1:8765/api/projects', { headers: { Host: 'evil.example:8765' } }));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/only on localhost/);
    expect((await app.fetch(new Request('http://evil.example:8765/health'))).status).toBe(403);
  });

  it('refuses a request that came through a tunnel or proxy', async () => {
    for (const header of ['CF-Connecting-IP', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Real-IP', 'Forwarded']) {
      const res = await app.fetch(new Request('http://127.0.0.1:8765/api/projects', { headers: { [header]: '203.0.113.9' } }));
      expect(res.status, header).toBe(403);
    }
  });

  it('refuses a state-changing request from a page on another origin, whatever its content type', async () => {
    const before = listProjects({ includeArchived: true }).length;
    for (const contentType of ['text/plain', 'application/json', 'application/x-www-form-urlencoded']) {
      const res = await post(app, 'http://127.0.0.1:8765/api/projects', { Origin: 'https://evil.example', 'Content-Type': contentType });
      expect(res.status, contentType).toBe(403);
    }
    expect((await post(app, 'http://127.0.0.1:8765/api/projects', { Origin: 'null', 'Content-Type': 'text/plain' })).status).toBe(403);
    expect((await post(app, 'http://127.0.0.1:8765/api/projects', { 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'text/plain' })).status).toBe(403);
    expect((await post(app, 'http://127.0.0.1:8765/api/plugins/install-url', { Origin: 'https://evil.example', 'Content-Type': 'text/plain' }, '{"url":"https://evil.example/x.mjs"}')).status).toBe(403);
    // An Authorization header proves nothing when there is no authentication.
    expect((await post(app, 'http://127.0.0.1:8765/api/projects', { Origin: 'https://evil.example', Authorization: 'Bearer anything', 'Content-Type': 'application/json' })).status).toBe(403);
    expect(listProjects({ includeArchived: true })).toHaveLength(before);
  });

  it('accepts the dashboard itself and command-line clients', async () => {
    const sameOrigin = await post(app, 'http://127.0.0.1:8765/api/projects', { Origin: 'http://127.0.0.1:8765', 'Content-Type': 'application/json' });
    expect(sameOrigin.status).toBe(201);
    const curl = await post(app, 'http://localhost:8765/api/projects', { 'Content-Type': 'application/json' });
    expect(curl.status).toBe(201);
  });
});

describe('a server with authentication', () => {
  const app = buildApp({ enabled: true, token: TOKEN }, { mcp: false });

  it('is reachable under any host name and through a proxy', async () => {
    const res = await app.fetch(
      new Request('http://127.0.0.1:8765/api/projects', { headers: { Host: 'shinobi.example.com', 'CF-Connecting-IP': '203.0.113.9', Authorization: `Bearer ${TOKEN}` } }),
    );
    expect(res.status).toBe(200);
  });

  it('lets an API client with its own credential post from anywhere', async () => {
    const res = await post(app, 'http://shinobi.example.com/api/projects', { Origin: 'https://tool.example', Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' });
    expect(res.status).toBe(201);
  });

  it('refuses a cross-origin state change that relies on the cookie, from a sibling subdomain too', async () => {
    const signin = await app.fetch(
      new Request('http://shinobi.example.com/auth/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://shinobi.example.com' },
        body: new URLSearchParams({ token: TOKEN, next: '/' }).toString(),
      }),
    );
    expect(signin.status).toBe(303);
    const cookie = (signin.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie).toMatch(/^shinobi_token=v1\./);
    expect(cookie).not.toContain(TOKEN);

    for (const origin of ['https://evil.example', 'https://www.example.com', 'https://other.shinobi.example.com']) {
      const res = await post(app, 'http://shinobi.example.com/api/projects', { Origin: origin, Cookie: cookie, 'Content-Type': 'text/plain' });
      expect(res.status, origin).toBe(403);
    }
    const own = await post(app, 'http://shinobi.example.com/api/projects', { Origin: 'https://shinobi.example.com', Cookie: cookie, 'Content-Type': 'application/json' });
    expect(own.status).toBe(201);
    // Behind a tunnel the public name arrives in X-Forwarded-Host.
    const tunnelled = await post(app, 'http://127.0.0.1:8765/api/projects', {
      Origin: 'https://shinobi.example.com',
      'X-Forwarded-Host': 'shinobi.example.com',
      Cookie: cookie,
      'Content-Type': 'application/json',
    });
    expect(tunnelled.status).toBe(201);
  });

  it('counts wrong credentials on every path and then answers 429', async () => {
    const guessApp = buildApp({ enabled: true, token: TOKEN }, { mcp: false });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await guessApp.fetch(new Request('http://shinobi.example.com/api/projects', { headers: { Authorization: `Bearer guess-${i}`, 'CF-Connecting-IP': '198.51.100.20' } }));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    // Another client, and the right token from the same client, are not affected.
    expect((await guessApp.fetch(new Request('http://shinobi.example.com/api/projects', { headers: { Authorization: 'Bearer nope', 'CF-Connecting-IP': '198.51.100.21' } }))).status).toBe(401);
    expect((await guessApp.fetch(new Request('http://shinobi.example.com/api/projects', { headers: { Authorization: `Bearer ${TOKEN}`, 'CF-Connecting-IP': '198.51.100.20' } }))).status).toBe(200);
  });
});

describe('an operator who switched authentication off behind another auth layer', () => {
  const app = buildApp({ enabled: false, token: null }, { mcp: false, localOnly: false });

  it('still gets requests through the proxy, but not cross-origin state changes', async () => {
    const through = await app.fetch(new Request('http://127.0.0.1:8765/api/projects', { headers: { Host: 'shinobi.example.com', 'CF-Connecting-IP': '203.0.113.9' } }));
    expect(through.status).toBe(200);
    expect((await post(app, 'http://shinobi.example.com/api/projects', { Origin: 'https://evil.example', 'Content-Type': 'text/plain' })).status).toBe(403);
    expect((await post(app, 'http://shinobi.example.com/api/projects', { Origin: 'https://shinobi.example.com', 'Content-Type': 'application/json' })).status).toBe(201);
  });
});

describe('every state-changing route sits behind the guard', () => {
  it('the guard is registered before any route in buildApp', () => {
    // The guard only protects routes registered after it: this fails when a
    // route or middleware is added above it.
    const source = readFileSync(fileURLToPath(new URL('./server.ts', import.meta.url)), 'utf8');
    const body = source.slice(source.indexOf('function buildApp('));
    const guardAt = body.indexOf('createRequestGuard(');
    expect(guardAt).toBeGreaterThan(-1);
    const firstRoute = body.search(/app\.(get|post|put|patch|delete|on|all)\(/);
    expect(firstRoute).toBeGreaterThan(guardAt);
    const before = body.slice(0, guardAt);
    // compress(), the security headers, the cache policy, and the guard's own app.use(
    expect(before.match(/app\.use\(/g) ?? []).toHaveLength(4);
  });
});
