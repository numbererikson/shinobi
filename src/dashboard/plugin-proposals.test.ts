import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pushed: Array<{ title: string; body: string; url?: string }> = [];
vi.mock('../services/push/web-push.js', async (original) => ({
  ...(await original<typeof import('../services/push/web-push.js')>()),
  sendPushSafe: async (n: { title: string; body: string; url?: string }) => {
    pushed.push(n);
    return { total: 0, succeeded: 0, failed: 0, pruned_endpoints: [], error: null };
  },
}));

import { closeDb, getDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { callChecked } from '../lib/validate-args.js';
import { createAgentToken } from '../models/agent_tokens.js';
import { listPluginWishes } from '../models/plugin_wishes.js';
import { listProposals } from '../services/plugins/proposals.js';
import { pluginTools } from '../server/tools/plugins.js';
import { buildApp } from './server.js';

// From the agent's proposal to the owner's click, over the real routes.

const TOKEN = 'plugin-proposal-test-dashboard-token-01234567';
const BASE = 'https://shinobi.example.com';
let tmp: string;
let app: ReturnType<typeof buildApp>;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-proposal-routes-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_PLUGINS_DIR = join(tmp, 'plugins');
  applyPendingMigrations();
  app = buildApp({ enabled: true, token: TOKEN }, { mcp: false });
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_PLUGINS_DIR;
});

beforeEach(() => {
  getDb().exec('DELETE FROM plugin_proposals; DELETE FROM plugin_wishes; DELETE FROM activity');
  pushed.length = 0;
});

const tool = pluginTools.find((t) => t.name === 'propose_plugin')!;
const asAgent = async <T>(args: Record<string, unknown>): Promise<T> => (await callChecked(tool, args)) as T;
const CODE = "export default function register(registry) {\n  registry.schedule({ id: 'x', cron: '0 8 * * *', run: () => fetch('https://api.example.com') });\n}\n";
const proposal = { name: 'price-watch', title: 'Price watch', description: 'Tells you when a price drops.', code: CODE };
const req = (path: string, method = 'GET', body?: unknown, token: string | null = TOKEN) =>
  app.fetch(
    new Request(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
const installed = () => existsSync(join(tmp, 'plugins', 'shinobi-plugin-price-watch.mjs'));
type Listed = { proposals: Array<{ id: number; sha256: string; code: string; title: string; notes: Array<{ text: string }> }> };
const list = async () => ((await (await req('/api/plugins/proposals')).json()) as Listed).proposals;

describe('propose_plugin', () => {
  it('without code hands over the steps and the guide, and nothing is proposed', async () => {
    const r = await asAgent<{ steps: string[]; guide: string; current_code?: string | null }>({});
    expect(r.steps.join(' ')).toContain('plugin check');
    for (const part of ['registry.registerTool', 'registry.registerPage', 'registry.schedule', 'registry.notify', 'registry.brief', 'registry.state']) expect(r.guide).toContain(part);
    expect(r.guide).toContain('## Failure modes');
    expect(r.guide).not.toContain('Publishing your own catalog');
    expect(r.guide).not.toContain('sha256sum');
    expect(r).not.toHaveProperty('current_code');
    expect(await asAgent({ name: 'price-watch' })).toMatchObject({ current_code: null });
    expect(listProposals()).toEqual([]);
  });

  it('is in the Docker image too, where the guide is a file of its own', () => {
    const root = new URL('../../', import.meta.url);
    expect(readFileSync(new URL('Dockerfile', root), 'utf8')).toContain('COPY docs/plugin-development.md docs/');
    expect(readFileSync(new URL('.dockerignore', root), 'utf8')).toContain('!docs/plugin-development.md');
  });

  it('tells the owner once, however often the agent corrects it', async () => {
    const r = await asAgent<{ touches: string[]; next_action: string }>(proposal);
    expect(r.touches).toEqual(['Goes online: api.example.com.', 'Runs by itself on a schedule.']);
    await asAgent({ ...proposal, code: `${CODE}// better\n` });
    expect(pushed).toEqual([expect.objectContaining({ title: 'A plugin to look at', body: 'Price watch: Tells you when a price drops.', url: '/plugins' })]);
    expect(await asAgent({ name: 'price-watch' })).toMatchObject({ current_code: `${CODE}// better\n` });
  });

  it('asks for what is missing', async () => {
    expect(await asAgent({})).not.toHaveProperty('wishes');
    for (const missing of ['name', 'title', 'description']) {
      await expect(asAgent({ ...proposal, [missing]: undefined })).rejects.toThrow(/required next to code/);
    }
  });
});

describe('the Plugins page', () => {
  it('shows a proposal and installs the code it showed', async () => {
    await asAgent(proposal);
    const [p] = await list();
    expect(p).toMatchObject({ title: 'Price watch', code: CODE });
    const res = await req(`/api/plugins/proposals/${p!.id}/install`, 'POST', { sha256: p!.sha256 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, restart_needed: true, file: { by_agent: true } });
    expect(installed()).toBe(true);
    expect(await list()).toEqual([]);
    rmSync(join(tmp, 'plugins'), { recursive: true });
  });

  it('refuses code that was not the one shown', async () => {
    await asAgent(proposal);
    const [shown] = await list();
    await asAgent({ ...proposal, code: `${CODE}// swapped\n` });
    const [now] = await list();
    for (const [id, body] of [[shown!.id, { sha256: shown!.sha256 }], [now!.id, { sha256: shown!.sha256 }]] as const) {
      expect((await req(`/api/plugins/proposals/${id}/install`, 'POST', body)).status).toBe(409);
    }
    expect((await req(`/api/plugins/proposals/${now!.id}/install`, 'POST', {})).status).toBe(400);
    expect((await req('/api/plugins/proposals/x/install', 'POST', { sha256: 'x' })).status).toBe(409);
    expect(installed()).toBe(false);
  });

  it('dismisses one for good', async () => {
    await asAgent(proposal);
    const [p] = await list();
    expect((await req(`/api/plugins/proposals/${p!.id}`, 'DELETE')).status).toBe(200);
    expect(await list()).toEqual([]);
    expect(installed()).toBe(false);
  });

  it('is the owner’s alone: an agent token and a visitor can do none of it', async () => {
    await asAgent(proposal);
    const [p] = await list();
    const agent = createAgentToken('test').token;
    for (const token of [agent, null]) {
      for (const [path, method, body] of [
        ['/api/plugins/proposals', 'GET', undefined],
        [`/api/plugins/proposals/${p!.id}/install`, 'POST', { sha256: p!.sha256 }],
        [`/api/plugins/proposals/${p!.id}`, 'DELETE', undefined],
        ['/api/plugins/wishes', 'POST', { wish: 'Count my glasses of water' }],
        ['/api/plugins/wishes/1', 'DELETE', undefined],
      ] as const) {
        expect([401, 403], `${method} ${path}`).toContain((await req(path, method, body, token)).status);
      }
    }
    expect(await list()).toHaveLength(1);
    expect(listPluginWishes()).toEqual([]);
    expect(installed()).toBe(false);
  });
});

describe('a wish', () => {
  const wishes = async () => ((await (await req('/api/plugins/proposals')).json()) as { wishes: Array<{ id: number; wish: string }> }).wishes;
  const wish = async (text: unknown) => req('/api/plugins/wishes', 'POST', { wish: text });

  it('waits on the page and for the agent, until a plugin for it is proposed', async () => {
    expect((await wish('  Tell me when a price drops  ')).status).toBe(200);
    await wish('Count my glasses of water');
    const [first, second] = await wishes();
    expect(first).toMatchObject({ wish: 'Tell me when a price drops' });
    expect(await asAgent({})).toMatchObject({ wishes: [{ id: first!.id, wish: 'Tell me when a price drops' }, { id: second!.id }] });

    // Not yet: the agent's code was refused.
    await expect(asAgent({ ...proposal, code: 'export default function register( {', wish_id: first!.id })).rejects.toThrow(/does not parse/);
    expect(await wishes()).toHaveLength(2);
    await asAgent({ ...proposal, wish_id: first!.id });
    expect((await wishes()).map((w) => w.id)).toEqual([second!.id]);
    // The same again, for a corrected proposal, is no error.
    await asAgent({ ...proposal, wish_id: first!.id });
    expect(await list()).toHaveLength(1);
  });

  it('stays when the agent proposes something else', async () => {
    await wish('Count my glasses of water');
    await asAgent(proposal);
    expect(await wishes()).toHaveLength(1);
  });

  it('can be removed', async () => {
    await wish('Count my glasses of water');
    const [w] = await wishes();
    expect((await req(`/api/plugins/wishes/${w!.id}`, 'DELETE')).status).toBe(200);
    expect(await wishes()).toEqual([]);
  });

  it('is refused when it is empty, too long or not text', async () => {
    for (const bad of ['', '   ', 'x'.repeat(1001), 7, undefined]) expect((await wish(bad)).status, String(bad).slice(0, 10)).toBe(400);
    expect(await wishes()).toEqual([]);
  });
});
