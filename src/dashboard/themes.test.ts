import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { createAgentToken } from '../models/agent_tokens.js';
import { loadDiscoveredPlugins } from '../services/plugins/registry.js';
import { buildApp } from './server.js';

// Themes over the dashboard routes, with the bundled Themes plugin loaded as on
// a server, and the Today tiles made from the plugins' brief sections.

const TOKEN = 'themes-test-dashboard-token-0123456789abcdef';
const BASE = 'https://shinobi.example.com';
const MIDNIGHT = {
  bg: '#03040a',
  panel: '#0a0d1a',
  'panel-2': '#101428',
  border: '#1d2340',
  'border-2': '#2c3560',
  text: '#eef0ff',
  'text-muted': '#a0a8d0',
  'text-subtle': '#a0a8d0',
  'text-dim': '#4a5280',
  accent: '#8ea2ff',
  'accent-2': '#c08cff',
  'accent-3': '#6fd6ff',
  success: '#5ee6a0',
  warning: '#ffb020',
  danger: '#ff4d6d',
  orange: '#ff9a5c',
};

let tmp: string;
let plugins: string;
let app: ReturnType<typeof buildApp>;

const plugin = (name: string, minutesAgo: number, body: string) => {
  const path = join(plugins, `${name}.mjs`);
  writeFileSync(path, `export default function register(registry) {\n${body}\n}\n`);
  const at = new Date(Date.now() - minutesAgo * 60_000);
  utimesSync(path, at, at);
};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-themes-routes-'));
  plugins = join(tmp, 'plugins');
  mkdirSync(plugins);
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_PLUGINS_DIR = plugins;
  applyPendingMigrations();
  plugin(
    'painter',
    60,
    `registry.registerThemes(() => [
      { id: 'midnight', name: 'Midnight', tokens: ${JSON.stringify(MIDNIGHT)} },
      { id: 'glare', name: 'Glare', tokens: { ...${JSON.stringify(MIDNIGHT)}, bg: '#ffffff' } },
    ]);`,
  );
  plugin('epsilon', 50, `registry.brief({ id: 'e', render: () => 'E says hi' });`);
  plugin(
    'alpha',
    40,
    `registry.registerPage({ id: 'alpha', title: 'Alpha', icon: 'music', render: () => [] });
    registry.brief({ id: 'one', render: () => ['A1'] });
    registry.brief({ id: 'two', render: () => 'A2\\nA3' });`,
  );
  plugin('beta', 30, `registry.brief({ id: 'b', render: () => { throw new Error('boom'); } });`);
  plugin('gamma', 20, `registry.brief({ id: 'g', render: () => new Promise((r) => setTimeout(() => r('too late'), 4000)) });`);
  plugin('delta', 10, `registry.brief({ id: 'd', render: () => null });`);
  plugin('zeta', 5, `registry.brief({ id: 'z', render: () => 'Z is off' });`);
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
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
  );
type Themes = { selected: string | null; themes: Array<{ id: string; name: string; plugin: string; description?: string; tokens: Record<string, string> }> };
const themes = async (): Promise<Themes> => (await (await req('/api/themes')).json()) as Themes;
const toggle = (id: string, enabled: boolean) => req('/api/modules/toggle', 'POST', { id, enabled });
const THEMES_PLUGIN = 'bundled/shinobi-plugin-themes';

describe('GET /api/themes and PUT /api/themes/selected', () => {
  it('lists the ready themes of the bundled plugin, then valid themes of others; shinobi is selected until the owner picks', async () => {
    const res = await req('/api/themes');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Themes;
    expect(body.selected).toBe('shinobi');
    expect(body.themes.map((t) => [t.id, t.plugin])).toEqual([
      ['shinobi', THEMES_PLUGIN],
      ['aurora', THEMES_PLUGIN],
      ['hologram', THEMES_PLUGIN],
      ['midnight', 'user/painter'],
    ]);
    expect(body.themes[3]).toEqual({ id: 'midnight', name: 'Midnight', plugin: 'user/painter', tokens: MIDNIGHT });
    expect(Object.keys(body.themes[0]!.tokens)).toHaveLength(16);
  });

  it('stores the choice, refuses an id nobody offers and a body without one', async () => {
    const put = await req('/api/themes/selected', 'PUT', { id: 'midnight' });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ ok: true, selected: 'midnight' });
    expect((await themes()).selected).toBe('midnight');

    const unknown = await req('/api/themes/selected', 'PUT', { id: 'glare' });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toMatch(/^no theme 'glare' is on offer \(the themes are: shinobi, aurora, hologram, midnight\)$/);
    expect((await req('/api/themes/selected', 'PUT', {})).status).toBe(400);
    expect((await req('/api/themes/selected', 'PUT', 'not json')).status).toBe(400);
    expect((await themes()).selected).toBe('midnight');
  });

  it('follows the modules: a switched-off plugin offers nothing, and the dashboard falls back to shinobi, then to none', async () => {
    await toggle('user/painter', false);
    expect(await themes()).toMatchObject({ selected: 'shinobi' });
    await toggle('user/painter', true);
    await toggle(THEMES_PLUGIN, false);
    expect((await themes()).themes.map((t) => t.id)).toEqual(['midnight']);
    expect((await themes()).selected).toBe('midnight');
    await toggle('user/painter', false);
    expect(await themes()).toEqual({ selected: null, themes: [] });
    await toggle('user/painter', true);
    await toggle(THEMES_PLUGIN, true);
  });

  it('a Use button on the Themes page selects the theme', async () => {
    const res = await req('/api/plugin-pages/themes/action', 'POST', { tool: 'plugin_themes_use', args: { id: 'aurora' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; page: { title: string; icon: string; blocks: Array<{ type: string; items?: Array<{ label: string; value: string }> }> } };
    expect(body.ok).toBe(true);
    expect(body.page).toMatchObject({ title: 'Themes', icon: 'palette' });
    expect(body.page).not.toHaveProperty('theme');
    expect(body.page.blocks[0]!.items![0]).toMatchObject({ label: 'Current theme', value: 'Aurora' });
    expect((await themes()).selected).toBe('aurora');
  });

  it('is the owner\'s: an agent token can neither read nor change the theme', async () => {
    const agent = createAgentToken('laptop').token;
    expect((await req('/api/themes', 'GET', undefined, agent)).status).toBe(403);
    expect((await req('/api/themes/selected', 'PUT', { id: 'hologram' }, agent)).status).toBe(403);
    expect((await req('/api/today/tiles', 'GET', undefined, agent)).status).toBe(403);
  });
});

describe('GET /api/today/tiles', () => {
  type Tile = { plugin: string; module: string; page: string | null; icon: string | null; lines: string[] };
  const tiles = async (): Promise<Tile[]> => ((await (await req('/api/today/tiles')).json()) as { tiles: Tile[] }).tiles;

  it('one tile per plugin with something to say, in module order; failing, slow, empty and switched-off sections left out', async () => {
    await toggle('user/zeta', false);
    await req('/api/plugin-pages/themes/action', 'POST', { tool: 'plugin_themes_wish', args: { text: 'a calm forest at night' } });
    const started = Date.now();
    const got = await tiles();
    expect(Date.now() - started).toBeLessThan(3_900); // gamma's 4 s section is not waited for
    expect(got).toEqual([
      { plugin: THEMES_PLUGIN, module: 'Themes', page: 'themes', icon: 'palette', lines: ['🎨 Theme wish for Claude: a calm forest at night'] },
      { plugin: 'user/epsilon', module: 'Epsilon', page: null, icon: null, lines: ['E says hi'] },
      { plugin: 'user/alpha', module: 'Alpha', page: 'alpha', icon: 'music', lines: ['A1', 'A2', 'A3'] },
    ]);
  }, 10_000);

  it('follows the owner\'s order of the modules', async () => {
    const order = await req('/api/modules/order', 'POST', {
      ids: ['user/alpha', 'bundled/shinobi-plugin-themes', 'user/painter', 'user/epsilon', 'user/beta', 'user/gamma', 'user/delta', 'user/zeta'],
    });
    expect(order.status).toBe(200);
    expect((await tiles()).map((t) => t.plugin)).toEqual(['user/alpha', THEMES_PLUGIN, 'user/epsilon']);
  }, 10_000);
});
