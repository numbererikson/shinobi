import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb, getDb } from '../../lib/db.js';
import { applyPendingMigrations } from '../../lib/migrations.js';
import { ensureModulePositions, setModuleEnabled } from '../modules.js';
import { createInProcessRegistry } from './registry.js';
import {
  checkTheme,
  contrastRatio,
  hostThemes,
  registerThemeProvider,
  resetThemeProviders,
  THEME_TOKENS,
  type ThemeDef,
} from './themes.js';

// The Shinobi theme: the dashboard's built-in colours (dashboard-spa/src/index.css).
const SHINOBI: ThemeDef['tokens'] = {
  bg: '#010603',
  panel: '#06140d',
  'panel-2': '#0a1d13',
  border: '#143524',
  'border-2': '#1f5236',
  text: '#e4ffef',
  'text-muted': '#8fbfa2',
  'text-subtle': '#8fbfa2',
  'text-dim': '#3f6a52',
  accent: '#39ff88',
  'accent-2': '#00d8a8',
  'accent-3': '#14e6c0',
  success: '#b6ff3b',
  warning: '#ffb020',
  danger: '#ff4d6d',
  orange: '#ff9a5c',
};
const theme = (id: string, tokens: Partial<ThemeDef['tokens']> = {}, name = id): ThemeDef => ({ id, name, tokens: { ...SHINOBI, ...tokens } });

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-themes-'));
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

afterEach(() => {
  resetThemeProviders();
  getDb().prepare('DELETE FROM dashboard_theme').run();
  getDb().prepare('DELETE FROM modules').run();
});

describe('contrastRatio', () => {
  it('follows WCAG: black on white is 21:1, a colour on itself 1:1', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
  });
});

describe('checkTheme', () => {
  it('accepts a dark, readable theme and returns it cleaned up', () => {
    const checked = checkTheme({ id: 'shinobi', name: ' Shinobi ', description: '  Green  ', tokens: { ...SHINOBI, accent: '#39FF88', unknown: '#123456' } });
    expect(checked).toEqual({ id: 'shinobi', name: 'Shinobi', description: 'Green', tokens: { ...SHINOBI, accent: '#39ff88' } });
    expect(Object.keys(checked.tokens)).toEqual([...THEME_TOKENS]);
    expect(checkTheme({ id: 'no-description', name: 'X', description: '   ', tokens: SHINOBI })).not.toHaveProperty('description');
  });

  it('refuses a wrong shape with a message that says what to fix', () => {
    expect(() => checkTheme(null)).toThrow('a theme must be an object with id, name and tokens');
    expect(() => checkTheme({ ...theme('Ocean'), id: 'Ocean' })).toThrow(/theme id 'Ocean' must match/);
    expect(() => checkTheme({ ...theme('x'), id: 'x'.repeat(41) })).toThrow(/must match/);
    expect(() => checkTheme(theme('ocean', {}, ' '))).toThrow("theme 'ocean': name must be 1 to 40 characters");
    expect(() => checkTheme(theme('ocean', {}, 'n'.repeat(41)))).toThrow(/name must be 1 to 40/);
    expect(() => checkTheme({ ...theme('ocean'), description: 'd'.repeat(201) })).toThrow(/description must be text of at most 200/);
    expect(() => checkTheme({ id: 'ocean', name: 'Ocean' })).toThrow(/tokens must be an object with all 16 colours: bg, panel, panel-2/);
    const { 'panel-2': _, ...missing } = SHINOBI;
    expect(() => checkTheme({ id: 'ocean', name: 'Ocean', tokens: missing })).toThrow("theme 'ocean': token 'panel-2' is missing (a theme needs all 16: bg, panel, panel-2");
    expect(() => checkTheme(theme('ocean', { accent: 'red' }))).toThrow(`theme 'ocean': token 'accent' must be a colour written #rrggbb (got "red")`);
    expect(() => checkTheme(theme('ocean', { accent: '#39ff8' }))).toThrow(/token 'accent' must be a colour/);
  });

  it('refuses a light theme', () => {
    expect(() => checkTheme(theme('paper', { bg: '#ffffff', panel: '#f4f4f4', 'panel-2': '#eeeeee', text: '#111111' }))).toThrow(
      "theme 'paper': bg #ffffff is lighter than text #111111; only dark themes are supported: a dark bg with light text",
    );
  });

  it('names the colour, the background and the ratio for each contrast rule', () => {
    // text needs 7:1 on bg, panel and panel-2.
    expect(() => checkTheme(theme('dim', { text: '#8c8c8c' }))).toThrow(
      "theme 'dim': text #8c8c8c on bg #010603 has a contrast of 6.07:1, it needs at least 7:1 (make text lighter or bg darker)",
    );
    expect(() => checkTheme(theme('p2', { 'panel-2': '#4d6e5c' }))).toThrow("text #e4ffef on panel-2 #4d6e5c has a contrast of 5.36:1, it needs at least 7:1");
    // text-muted and text-subtle need 4.5:1.
    expect(() => checkTheme(theme('muted', { 'text-muted': '#3f6a52' }))).toThrow(/text-muted #3f6a52 on bg #010603 .* at least 4\.5:1/);
    expect(() => checkTheme(theme('subtle', { 'text-subtle': '#3f6a52' }))).toThrow(/text-subtle #3f6a52 on bg/);
    // accent, success, warning and danger need 3:1 on bg and panel; panel-2 is not checked for them.
    for (const token of ['accent', 'success', 'warning', 'danger'] as const) {
      expect(() => checkTheme(theme('flat', { [token]: '#1f5236' }))).toThrow(new RegExp(`${token} #1f5236 on bg #010603 .* at least 3:1`));
    }
    // text-dim, the borders, accent-2/3 and orange are free.
    expect(checkTheme(theme('free', { 'text-dim': '#020202', border: '#010101', 'accent-2': '#020202', 'accent-3': '#020202', orange: '#020202' })).id).toBe('free');
  });

  it('rounds the shown ratio down, so a ratio that fails never reads as enough', () => {
    // 4.4951:1 would print as 4.50 when rounded to the nearest.
    expect(contrastRatio('#168916', '#010603')).toBeGreaterThan(4.495);
    expect(() => checkTheme(theme('edge', { 'text-muted': '#168916' }))).toThrow('text-muted #168916 on bg #010603 has a contrast of 4.49:1, it needs at least 4.5:1');
  });
});

describe('the host collects themes from plugins', () => {
  it('lists valid themes in module order, drops invalid ones, skips failing and slow providers, keeps the first of a duplicate id', async () => {
    registerThemeProvider('user/b', () => [theme('blue'), theme('Bad Id'), { id: 'light', name: 'Light', tokens: { ...SHINOBI, bg: '#ffffff' } }]);
    registerThemeProvider('user/a', async () => [theme('shinobi', {}, 'Shinobi'), theme('blue', {}, 'Other blue')]);
    registerThemeProvider('user/broken', () => {
      throw new Error('disk on fire');
    });
    registerThemeProvider('user/junk', () => 'not a list' as never);
    registerThemeProvider('user/slow', () => new Promise<ThemeDef[]>((resolve) => setTimeout(() => resolve([theme('late')]), 5_000)));
    ensureModulePositions(['user/a', 'user/b']);

    const started = Date.now();
    const { selected, themes } = await hostThemes.list();
    expect(Date.now() - started).toBeLessThan(4_500);
    expect(themes.map((t) => [t.plugin, t.id, t.name])).toEqual([
      ['user/a', 'shinobi', 'Shinobi'],
      ['user/a', 'blue', 'Other blue'],
    ]);
    expect(themes[0]!.tokens).toEqual(SHINOBI);
    expect(selected).toBe('shinobi');
  }, 10_000);

  it('leaves out the themes of a switched-off module', async () => {
    registerThemeProvider('user/a', () => [theme('shinobi')]);
    registerThemeProvider('user/b', () => [theme('blue')]);
    setModuleEnabled('user/a', false);
    expect(await hostThemes.list()).toEqual({ selected: null, themes: [expect.objectContaining({ id: 'blue', plugin: 'user/b' })] });
    await expect(hostThemes.select('shinobi')).rejects.toThrow("no theme 'shinobi' is on offer (the themes are: blue)");
  });

  it('takes one provider per plugin', () => {
    registerThemeProvider('user/a', () => []);
    expect(() => registerThemeProvider('user/a', () => [])).toThrow("plugin 'user/a': registerThemes may be called once");
    expect(() => registerThemeProvider('user/c', 'themes' as never)).toThrow(/registerThemes takes a function/);
  });
});

describe('the selected theme', () => {
  it('is stored in the database, offered or not; the list falls back to shinobi, then to none', async () => {
    registerThemeProvider('user/a', () => [theme('shinobi'), theme('blue')]);
    expect(hostThemes.selected()).toBeNull();
    expect((await hostThemes.list()).selected).toBe('shinobi');

    await hostThemes.select('blue');
    expect(hostThemes.selected()).toBe('blue');
    expect(getDb().prepare('SELECT theme_id FROM dashboard_theme').all()).toEqual([{ theme_id: 'blue' }]);
    expect((await hostThemes.list()).selected).toBe('blue');

    await expect(hostThemes.select('green')).rejects.toThrow("no theme 'green' is on offer (the themes are: shinobi, blue)");
    expect(hostThemes.selected()).toBe('blue');

    // The plugin that offered it is gone: the choice stays, the dashboard shows shinobi.
    resetThemeProviders();
    registerThemeProvider('user/other', () => [theme('shinobi')]);
    expect(hostThemes.selected()).toBe('blue');
    expect((await hostThemes.list()).selected).toBe('shinobi');
    resetThemeProviders();
    expect(await hostThemes.list()).toEqual({ selected: null, themes: [] });
    await expect(hostThemes.select('blue')).rejects.toThrow(/no plugin offers themes/);
  });
});

describe('registry.registerThemes and registry.themes', () => {
  it('give a plugin its own provider, the check, and the shared choice', async () => {
    const { registry } = createInProcessRegistry('user/paint');
    registry.registerThemes(() => [theme('shinobi'), theme('coral', { accent: '#ff7f6a' }, 'Coral')]);
    expect(() => registry.registerThemes(() => [])).toThrow("plugin 'user/paint': registerThemes may be called once");
    expect(registry.themes.check(theme('ok')).id).toBe('ok');
    expect(() => registry.themes.check(theme('bad', { text: '#333333' }))).toThrow(/text #333333 on bg/);

    expect((await registry.themes.list()).themes.map((t) => t.id)).toEqual(['shinobi', 'coral']);
    await registry.themes.select('coral');
    expect(registry.themes.selected()).toBe('coral');
    expect(hostThemes.selected()).toBe('coral');
    await expect(registry.themes.select('nope')).rejects.toThrow(/no theme 'nope' is on offer/);
  });
});
