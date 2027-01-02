import { afterEach, describe, expect, it } from 'vitest';
import { createApi } from './api.js';
import { createInProcessRegistry } from './registry.js';
import { cleanTile, registerPluginTile, renderPluginTiles, resetPluginTiles } from './tiles.js';

describe('cleanTile', () => {
  it('keeps a well-formed tile as it is', () => {
    const tile = { value: '1,284', unit: 'blocked', caption: 'last 24 h', lines: ['7% of 18,402 requests'], bars: [0, 3, 5], progress: { value: 2, max: 5 }, tone: 'warn' as const };
    expect(cleanTile(tile)).toEqual(tile);
  });

  it('cuts fields to size and drops what the dashboard cannot draw', () => {
    const tile = cleanTile({
      value: 'x'.repeat(40),
      unit: '  two\n words  ',
      lines: ['a', '', 7, null, 'b'.repeat(200), 'c', 'd'],
      bars: [1, -1, Number.NaN, 'x', ...Array.from({ length: 60 }, (_, i) => i)],
      progress: { value: 9, max: 5 },
      tone: 'purple',
      extra: 'ignored',
    });
    expect(tile?.value).toHaveLength(24);
    expect(tile?.value?.endsWith('…')).toBe(true);
    expect(tile?.unit).toBe('two words');
    expect(tile?.lines).toEqual(['a', '7', `${'b'.repeat(119)}…`, 'c']);
    expect(tile?.bars).toHaveLength(48);
    expect(tile?.bars?.at(-1)).toBe(59);
    expect(tile?.progress).toEqual({ value: 5, max: 5 });
    expect(tile).not.toHaveProperty('tone');
    expect(tile).not.toHaveProperty('extra');
  });

  it('is null when nothing drawable is left', () => {
    for (const value of [null, undefined, 'text', 3, [], {}, { lines: [] }, { progress: { value: 1, max: 0 } }, { tone: 'ok' as const }]) {
      expect(cleanTile(value), JSON.stringify(value)).toBeNull();
    }
  });
});

describe('renderPluginTiles', () => {
  afterEach(() => resetPluginTiles());
  const api = createApi();

  it('renders every tile at once: one that throws or runs late has an error and no tile', async () => {
    registerPluginTile('user/ok', { render: () => ({ value: '2', unit: 'online' }) }, api);
    registerPluginTile('user/boom', { render: () => { throw new Error('boom'); } }, api);
    registerPluginTile('user/slow', { render: () => new Promise((r) => setTimeout(() => r({ value: 'late' }), 500)) }, api);
    registerPluginTile('user/none', { render: () => null }, api);
    const started = Date.now();
    const got = await renderPluginTiles(100);
    expect(Date.now() - started).toBeLessThan(450);
    const byPlugin = Object.fromEntries(got.map((t) => [t.plugin, t]));
    expect(byPlugin['user/ok']).toEqual({ plugin: 'user/ok', tile: { value: '2', unit: 'online' }, error: null });
    expect(byPlugin['user/boom']).toMatchObject({ tile: null, error: 'boom' });
    expect(byPlugin['user/slow']?.tile).toBeNull();
    expect(byPlugin['user/slow']?.error).toMatch(/tile of user\/slow/);
    expect(byPlugin['user/none']).toEqual({ plugin: 'user/none', tile: null, error: null });
  });

  it('takes one tile per plugin', () => {
    registerPluginTile('user/twice', { render: () => null }, api);
    expect(() => registerPluginTile('user/twice', { render: () => null }, api)).toThrow(/tile may be registered once/);
    expect(() => registerPluginTile('user/bad', {} as never, api)).toThrow(/needs a render function/);
  });
});

describe('registry.tile in the in-process registry', () => {
  it('registers once and renders the tile as the Today screen would', async () => {
    const { registry, renderTile } = createInProcessRegistry('user/check');
    expect(await renderTile()).toBeNull();
    registry.tile({ render: () => ({ value: '3/5', unit: 'exercises today', progress: { value: 3, max: 5 }, lines: ['Recovery'] }) });
    expect(() => registry.tile({ render: () => null })).toThrow(/once/);
    expect(await renderTile()).toEqual({ value: '3/5', unit: 'exercises today', progress: { value: 3, max: 5 }, lines: ['Recovery'] });
  });
});
