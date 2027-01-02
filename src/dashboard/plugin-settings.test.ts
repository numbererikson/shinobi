import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb, getDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { secretKeyPath } from '../lib/secret-box.js';
import { callChecked } from '../lib/validate-args.js';
import { createAgentToken } from '../models/agent_tokens.js';
import { getTool } from '../server/tools/index.js';
import { loadDiscoveredPlugins } from '../services/plugins/registry.js';
import { buildApp } from './server.js';

// A plugin declares its settings, the owner enters them on the Plugins page,
// the plugin's tool reads them on its next call, and they go with the plugin.

const TOKEN = 'plugin-settings-test-dashboard-token-0123456';
const BASE = 'https://shinobi.example.com';
const FILE = 'shinobi-plugin-gate.mjs';
const PLUGIN = `export default function register(registry) {
  registry.registerSettings([
    { key: 'url', label: 'Address', kind: 'url', required: true, placeholder: 'http://192.0.2.10:3000' },
    { key: 'user', label: 'User', default: 'admin' },
    { key: 'password', label: 'Password', secret: true, required: true },
  ]);
  registry.registerTool({
    name: 'plugin_gate_where',
    description: 'Where the gate is',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => ({ url: registry.settings.require('url'), user: registry.settings.get('user'), password: registry.settings.require('password') }),
  });
}
`;

let tmp: string;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-plugin-settings-routes-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_PLUGINS_DIR = join(tmp, 'plugins');
  mkdirSync(join(tmp, 'plugins'));
  writeFileSync(join(tmp, 'plugins', FILE), PLUGIN);
  applyPendingMigrations();
  await loadDiscoveredPlugins();
  app = buildApp({ enabled: true, token: TOKEN }, { mcp: false });
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_PLUGINS_DIR;
});

const req = (path: string, method = 'GET', body?: unknown, token = TOKEN) =>
  app.fetch(
    new Request(`${BASE}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
const settingsPath = `/api/plugins/files/${FILE}/settings`;
type View = { key: string; set: boolean; value: unknown; unreadable: boolean };
const settings = async (): Promise<View[]> => ((await (await req(settingsPath)).json()) as { settings: View[] }).settings;
const where = async () => callChecked(getTool('plugin_gate_where')!, {});
const fileInfo = async () =>
  ((await (await req('/api/plugins/files')).json()) as { files: Array<{ file: string; settings_declared: number; settings_missing: string[] }> }).files.find((f) => f.file === FILE)!;

describe('plugin settings over the dashboard routes', () => {
  it('lists what is missing, and the tool says where to enter it', async () => {
    expect(await fileInfo()).toMatchObject({ settings_declared: 3, settings_missing: ['Address', 'Password'] });
    await expect(where()).rejects.toThrow('The shinobi-plugin-gate plugin needs "Address": enter it on the Plugins page');
    expect((await settings()).map((s) => [s.key, s.set])).toEqual([['url', false], ['user', false], ['password', false]]);
  });

  it('refuses a wrong value without saving the rest, and an undeclared key', async () => {
    const bad = await req(settingsPath, 'PUT', { values: { url: 'ftp://192.0.2.10', password: 'x-example' } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe('Address: must start with http:// or https://');
    expect((await settings()).find((s) => s.key === 'password')!.set).toBe(false);
    expect((await req(settingsPath, 'PUT', { values: { colour: 'red' } })).status).toBe(400);
    expect((await req(settingsPath, 'PUT', { values: 'url=x' })).status).toBe(400);
    expect((await req('/api/plugins/files/not-loaded.mjs/settings')).status).toBe(404);
  });

  it('saves, never sends a secret back, and the next tool call reads it without a restart', async () => {
    const saved = await req(settingsPath, 'PUT', { values: { url: 'http://192.0.2.10:3000', password: 'gate-pass-example' } });
    expect(saved.status).toBe(200);
    const body = JSON.stringify(await saved.json());
    expect(body).not.toContain('gate-pass-example');
    expect((await settings()).find((s) => s.key === 'password')).toMatchObject({ set: true, value: null, unreadable: false });
    expect(await where()).toEqual({ url: 'http://192.0.2.10:3000', user: 'admin', password: 'gate-pass-example' });
    expect((await fileInfo()).settings_missing).toEqual([]);
    const raw = getDb().prepare("SELECT value FROM plugin_settings WHERE key = 'password'").get() as { value: string };
    expect(raw.value).not.toContain('gate-pass-example');
  });

  it('is the owner\'s: an agent token can neither read nor change settings', async () => {
    const agent = createAgentToken('laptop').token;
    expect((await req(settingsPath, 'GET', undefined, agent)).status).toBe(403);
    expect((await req(settingsPath, 'PUT', { values: { url: 'http://198.51.100.7' } }, agent)).status).toBe(403);
    expect(((await where()) as { url: string }).url).toBe('http://192.0.2.10:3000');
  });

  it('asks for a secret again when the database comes back without its key', async () => {
    writeFileSync(secretKeyPath(), `${randomBytes(32).toString('base64')}\n`);
    expect((await settings()).find((s) => s.key === 'password')).toMatchObject({ set: false, unreadable: true });
    await expect(where()).rejects.toThrow(/needs "Password"/);
    await req(settingsPath, 'PUT', { values: { password: 'new-pass-example' } });
    expect(((await where()) as { password: string }).password).toBe('new-pass-example');
  });

  it('deletes the settings with the plugin', async () => {
    expect((getDb().prepare('SELECT COUNT(*) n FROM plugin_settings').get() as { n: number }).n).toBe(2);
    expect((await req(`/api/plugins/files/${FILE}`, 'DELETE')).status).toBe(200);
    expect((getDb().prepare('SELECT COUNT(*) n FROM plugin_settings').get() as { n: number }).n).toBe(0);
  });
});
