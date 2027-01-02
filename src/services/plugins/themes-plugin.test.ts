import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { closeDb } from '../../lib/db.js';
import { applyPendingMigrations } from '../../lib/migrations.js';
import { createApi } from './api.js';
import { bundledPluginsDir } from './discovery.js';
import { createInProcessRegistry, type PluginRegistry } from './registry.js';
import { checkTheme, type ThemeDef } from './themes.js';

// The Themes plugin bundled with Shinobi (bundled-plugins/shinobi-plugin-themes.mjs),
// driven through its tools as Claude and the Themes page drive it.

const OCEAN: ThemeDef['tokens'] = {
  bg: '#020814',
  panel: '#071426',
  'panel-2': '#0b1c33',
  border: '#16324f',
  'border-2': '#22486f',
  text: '#e8f6ff',
  'text-muted': '#93b4cc',
  'text-subtle': '#93b4cc',
  'text-dim': '#466780',
  accent: '#ff7f6a',
  'accent-2': '#2fb6ff',
  'accent-3': '#5fe3d0',
  success: '#4fe39a',
  warning: '#ffb020',
  danger: '#ff4d6d',
  orange: '#ff9a5c',
};

let tmp: string;
let call: (name: string, args?: Record<string, unknown>) => Promise<unknown>;
let registry: PluginRegistry;
let render: () => Promise<{ blocks: Array<Record<string, unknown>>; refreshSeconds?: number }>;
let brief: () => Promise<unknown>;

type Listed = { selected: string; themes: Array<{ id: string; name: string; kind: string; selected: boolean; tokens: Record<string, string> }>; open_wishes: Array<{ id: number; text: string }> };
const list = async () => (await call('plugin_themes_list')) as Listed;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-themes-plugin-'));
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
  const api = createApi();
  const made = createInProcessRegistry('bundled/shinobi-plugin-themes', api);
  ({ call, registry } = made);
  const mod = (await import(pathToFileURL(join(bundledPluginsDir(), 'shinobi-plugin-themes.mjs')).href)) as { default: (r: PluginRegistry) => void };
  mod.default(registry);
  const page = made.pages.get('themes')!;
  render = async () => (await page.render()) as Awaited<ReturnType<typeof render>>;
  brief = async () => made.briefs.get('wishes')!.render(api);
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

describe('the Themes plugin', () => {
  it('offers the three ready themes, each passing the host check, shinobi in use by default', async () => {
    const { selected, themes, open_wishes } = await list();
    expect(selected).toBe('shinobi');
    expect(themes.map((t) => [t.id, t.name, t.kind, t.selected])).toEqual([
      ['shinobi', 'Shinobi', 'ready', true],
      ['aurora', 'Aurora', 'ready', false],
      ['hologram', 'Hologram', 'ready', false],
    ]);
    for (const t of themes) expect(() => checkTheme({ id: t.id, name: t.name, tokens: t.tokens })).not.toThrow();
    // The contract with the dashboard's built-in colours (dashboard-spa/src/index.css).
    expect(themes[0]!.tokens).toMatchObject({ bg: '#010603', text: '#e4ffef', accent: '#39ff88', 'accent-2': '#00d8a8', 'accent-3': '#14e6c0' });
    expect(open_wishes).toEqual([]);
  });

  it('save → list → use → delete: a custom theme, then back to shinobi', async () => {
    expect(await call('plugin_themes_save', { id: 'ocean-coral', name: 'Ocean Coral', description: 'Deep blue, coral accent', tokens: OCEAN })).toMatchObject({ saved: 'ocean-coral', replaced: false });
    expect((await list()).themes.find((t) => t.id === 'ocean-coral')).toMatchObject({ name: 'Ocean Coral', kind: 'custom', selected: false, tokens: OCEAN });

    // Saving under the same id changes it.
    expect(await call('plugin_themes_save', { id: 'ocean-coral', name: 'Ocean Coral 2', tokens: { ...OCEAN, accent: '#ff8a75' } })).toMatchObject({ replaced: true });
    expect((await list()).themes.filter((t) => t.kind === 'custom').map((t) => t.name)).toEqual(['Ocean Coral 2']);

    expect(await call('plugin_themes_use', { id: 'ocean-coral' })).toEqual({ selected: 'ocean-coral' });
    expect(registry.themes.selected()).toBe('ocean-coral');
    expect((await list()).selected).toBe('ocean-coral');

    expect(await call('plugin_themes_delete', { id: 'ocean-coral' })).toEqual({ deleted: 'ocean-coral', selected: 'shinobi' });
    expect((await list()).themes.map((t) => t.id)).toEqual(['shinobi', 'aurora', 'hologram']);
    expect(registry.themes.selected()).toBe('shinobi');
  });

  it('refuses a theme that fails the check with the text Claude needs to fix it, and never changes or deletes a ready one', async () => {
    await expect(call('plugin_themes_save', { id: 'murky', name: 'Murky', tokens: { ...OCEAN, text: '#6d7f8c' } })).rejects.toThrow(
      /theme 'murky': text #6d7f8c on bg #020814 has a contrast of [\d.]+:1, it needs at least 7:1 .*Nothing was saved: fix the colours it names and call plugin_themes_save again\./,
    );
    await expect(call('plugin_themes_save', { id: 'paper', name: 'Paper', tokens: { ...OCEAN, bg: '#ffffff', panel: '#f5f5f5', 'panel-2': '#eeeeee', text: '#111111' } })).rejects.toThrow(/only dark themes are supported/);
    // The schema asks for all 16 colours as #rrggbb.
    const { orange: _, ...fifteen } = OCEAN;
    await expect(call('plugin_themes_save', { id: 'short', name: 'Short', tokens: fifteen })).rejects.toThrow(/tokens\.orange' is required/);
    await expect(call('plugin_themes_save', { id: 'named', name: 'Named', tokens: { ...OCEAN, bg: 'navy' } })).rejects.toThrow(/tokens\.bg/);
    await expect(call('plugin_themes_save', { id: 'aurora', name: 'Mine', tokens: OCEAN })).rejects.toThrow("'aurora' is a ready theme and cannot be changed");
    await expect(call('plugin_themes_delete', { id: 'hologram' })).rejects.toThrow("'hologram' is a ready theme and cannot be deleted");
    await expect(call('plugin_themes_delete', { id: 'gone' })).rejects.toThrow("there is no custom theme 'gone'");
    await expect(call('plugin_themes_use', { id: 'gone' })).rejects.toThrow(/no theme 'gone' is on offer/);
    expect((await list()).themes.map((t) => t.id)).toEqual(['shinobi', 'aurora', 'hologram']);
  });

  it('wish → wishes → done, with the wish in the brief until it is done', async () => {
    expect(await brief()).toBeNull();
    expect(await call('plugin_themes_wish', { text: '  deep ocean blue\nwith coral   accents ' })).toEqual({
      wish: { id: 1, text: 'deep ocean blue with coral accents' },
      note: 'Claude makes it the next time you talk to it.',
    });
    await call('plugin_themes_wish', { text: 'sunset over the sea' });
    await expect(call('plugin_themes_wish', { text: '   ' })).rejects.toThrow('describe the theme in a few words');
    await expect(call('plugin_themes_wish', { text: 'x'.repeat(501) })).rejects.toThrow();

    const open = (await call('plugin_themes_wishes')) as { open: Array<{ id: number; text: string }>; how_to_make: string };
    expect(open.open.map((w) => [w.id, w.text])).toEqual([
      [1, 'deep ocean blue with coral accents'],
      [2, 'sunset over the sea'],
    ]);
    expect(open.how_to_make).toMatch(/text at least 7:1 on bg, panel and panel-2/);
    expect((await list()).open_wishes.map((w) => w.id)).toEqual([1, 2]);
    expect(await brief()).toEqual(['🎨 Theme wish for Claude: deep ocean blue with coral accents', '🎨 Theme wish for Claude: sunset over the sea']);

    const done = (await call('plugin_themes_wishes', { done: 1 })) as { done: { id: number }; open: Array<{ id: number }> };
    expect(done.done).toEqual({ id: 1, text: 'deep ocean blue with coral accents' });
    expect(done.open.map((w) => w.id)).toEqual([2]);
    await expect(call('plugin_themes_wishes', { done: 1 })).rejects.toThrow('theme wish 1 is already done');
    await expect(call('plugin_themes_wishes', { done: 99 })).rejects.toThrow('there is no theme wish 99');
    expect(await brief()).toEqual(['🎨 Theme wish for Claude: sunset over the sea']);
  });

  it('draws the Themes page: the current theme, every theme, a Use button for each other one, the wish box and open wishes', async () => {
    await call('plugin_themes_save', { id: 'ocean-coral', name: 'Ocean Coral', tokens: OCEAN });
    await call('plugin_themes_use', { id: 'aurora' });
    const { blocks, refreshSeconds } = await render();
    expect(refreshSeconds).toBe(30);
    expect(blocks[0]).toMatchObject({ type: 'stats', items: [{ label: 'Current theme', value: 'Aurora' }, { label: 'Themes', value: '4', hint: '3 ready · 1 made by Claude' }, { label: 'Open wishes', value: '1' }] });
    const themes = blocks.find((b) => b.type === 'list') as { items: Array<{ title: string; badge: string }> };
    expect(themes.items.map((i) => [i.title, i.badge])).toEqual([
      ['Shinobi', 'ready'],
      ['Aurora', 'in use'],
      ['Hologram', 'ready'],
      ['Ocean Coral', 'made by Claude'],
    ]);
    const actions = blocks.find((b) => b.type === 'actions') as { buttons: Array<{ label: string; tool: string; args: { id: string } }> };
    expect(actions.buttons.map((b) => [b.label, b.tool, b.args.id])).toEqual([
      ['Use Shinobi', 'plugin_themes_use', 'shinobi'],
      ['Use Hologram', 'plugin_themes_use', 'hologram'],
      ['Use Ocean Coral', 'plugin_themes_use', 'ocean-coral'],
    ]);
    expect(blocks.find((b) => b.type === 'input')).toMatchObject({ label: 'Describe a theme you want', tool: 'plugin_themes_wish', arg: 'text', maxLength: 500 });
    expect(blocks.some((b) => b.type === 'text' && String(b.text).startsWith('Claude makes it the next time you talk to it'))).toBe(true);
    expect((blocks.at(-1) as { items: Array<{ title: string }> }).items.map((i) => i.title)).toEqual(['sunset over the sea']);

    // Every button and the wish box pass their tool's schema, as the dashboard would send them.
    for (const b of actions.buttons) await expect(call(b.tool, b.args)).resolves.toBeTruthy();
    await expect(call('plugin_themes_wish', { text: 'a typed wish' })).resolves.toBeTruthy();
  });
});
