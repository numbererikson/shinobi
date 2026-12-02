import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb, getDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { AGENT_TOKEN_PREFIX, createAgentToken, listAgentTokens, MAX_AGENT_TOKENS, revokeAgentToken, verifyAgentToken } from '../models/agent_tokens.js';
import { buildApp } from './server.js';

const TOKEN = 'agent-token-test-dashboard-token-0123456789';
const BASE = 'https://shinobi.example.com';

let tmp: string;
let app: ReturnType<typeof buildApp>;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-agent-tokens-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_PUBLIC_URL = BASE;
  process.env.SHINOBI_AUTH_RATE_LIMIT = '1000';
  applyPendingMigrations();
  app = buildApp({ enabled: true, token: TOKEN }, { mcp: true });
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_PUBLIC_URL;
  delete process.env.SHINOBI_AUTH_RATE_LIMIT;
});

const req = (path: string, init?: RequestInit) => app.fetch(new Request(`${BASE}${path}`, init));
const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
const json = (token: string, method: string, body?: unknown): RequestInit => ({
  method,
  headers: { ...bearer(token), 'Content-Type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe('agent tokens (model)', () => {
  it('stores only a hash and shows the value once', () => {
    const { token, record } = createAgentToken('  build   server ');
    expect(token.startsWith(AGENT_TOKEN_PREFIX)).toBe(true);
    expect(token.length).toBeGreaterThan(AGENT_TOKEN_PREFIX.length + 40);
    expect(record.name).toBe('build server');
    const row = getDb().prepare('SELECT * FROM agent_tokens WHERE id = ?').get(record.id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(listAgentTokens())).not.toContain(token);

    expect(verifyAgentToken(token)?.id).toBe(record.id);
    expect(listAgentTokens().find((t) => t.id === record.id)?.last_used_at).not.toBeNull();
    expect(verifyAgentToken(`${token}x`)).toBeNull();
    expect(verifyAgentToken(TOKEN)).toBeNull();

    expect(revokeAgentToken(record.id)).toBe(true);
    expect(verifyAgentToken(token)).toBeNull();
    expect(revokeAgentToken(record.id)).toBe(false);
  });

  it('needs a name and keeps the list bounded', () => {
    expect(() => createAgentToken('   ')).toThrow(/name is required/);
    expect(() => createAgentToken('x'.repeat(81))).toThrow(/longer than 80/);
    const made: number[] = [];
    while (listAgentTokens().length < MAX_AGENT_TOKENS) made.push(createAgentToken(`filler ${made.length}`).record.id);
    expect(() => createAgentToken('one too many')).toThrow(/already 100 agent tokens/);
    for (const id of made) revokeAgentToken(id);
  });
});

describe('agent tokens (HTTP)', () => {
  it('is created and revoked with the dashboard token', async () => {
    const created = await req('/api/agent-tokens', json(TOKEN, 'POST', { name: 'laptop' }));
    expect(created.status).toBe(201);
    const { token, record } = (await created.json()) as { token: string; record: { id: number; name: string } };
    expect(record.name).toBe('laptop');

    const list = (await (await req('/api/agent-tokens', { headers: bearer(TOKEN) })).json()) as { tokens: Array<Record<string, unknown>> };
    expect(list.tokens.map((t) => t['id'])).toContain(record.id);
    expect(JSON.stringify(list)).not.toContain(token);

    expect((await req('/api/agent-tokens', json(TOKEN, 'POST', { name: '' }))).status).toBe(400);
    expect((await req('/api/agent-tokens', json(TOKEN, 'POST', {}))).status).toBe(400);
    expect((await req('/api/agent-tokens/abc', json(TOKEN, 'DELETE'))).status).toBe(400);

    expect((await req(`/api/agent-tokens/${record.id}`, json(TOKEN, 'DELETE'))).status).toBe(200);
    expect((await req(`/api/agent-tokens/${record.id}`, json(TOKEN, 'DELETE'))).status).toBe(404);
  });

  it('opens the MCP endpoints and the Claude Code hook, and nothing else', async () => {
    const { token, record } = createAgentToken('ci agent');

    // GET /mcp answers 405 to a caller that passed auth.
    expect((await req('/mcp', { headers: bearer(token) })).status).toBe(405);
    expect((await req('/mcp/home', { headers: bearer(token) })).status).toBe(405);
    expect((await req('/mcp', { headers: { 'X-Shinobi-Token': token } })).status).toBe(405);
    const hook = await req('/api/hooks/claude-code', json(token, 'POST', { hook_event_name: 'SessionStart', session_id: 's-1', cwd: '/home/user/project' }));
    expect([200, 204]).toContain(hook.status);

    for (const [method, path] of [
      ['GET', '/api/projects'],
      ['GET', '/api/settings'],
      ['POST', '/api/settings'],
      ['GET', '/api/agent-tokens'],
      ['POST', '/api/agent-tokens'],
      ['DELETE', `/api/agent-tokens/${record.id}`],
      ['POST', '/api/plugins/install-url'],
      ['POST', '/api/system/restart'],
      ['GET', '/api/oauth/clients'],
      ['GET', '/'],
    ] as const) {
      const res = await req(path, json(token, method, method === 'GET' ? undefined : { name: 'x', url: 'https://plugins.example.com/a.mjs' }));
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect(listAgentTokens().map((t) => t.name)).toEqual(['ci agent']);

    // It is not a way into the browser session either.
    const signin = await req('/auth/signin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: BASE },
      body: new URLSearchParams({ token, next: '/' }).toString(),
    });
    expect(signin.status).toBe(401);
    expect(signin.headers.get('set-cookie')).toBeNull();

    revokeAgentToken(record.id);
    expect((await req('/mcp', { headers: bearer(token) })).status).toBe(401);
  });

  it('counts a made-up agent token as a failed sign-in', async () => {
    process.env.SHINOBI_AUTH_RATE_LIMIT = '3';
    const strict = buildApp({ enabled: true, token: TOKEN }, { mcp: true });
    process.env.SHINOBI_AUTH_RATE_LIMIT = '1000';
    const headers = { ...bearer(`${AGENT_TOKEN_PREFIX}made-up-value`), 'X-Forwarded-For': '203.0.113.77' };
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await strict.fetch(new Request(`${BASE}/mcp`, { headers }))).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });
});
