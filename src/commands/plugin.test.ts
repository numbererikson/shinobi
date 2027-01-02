import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resetBriefSections } from '../services/brief/brief.js';
import { resetPluginPages } from '../services/plugins/pages.js';
import { resetPluginSchedules } from '../services/plugins/schedules.js';
import { resetPluginSettings } from '../services/plugins/settings.js';
import { resetPluginState } from '../services/plugins/state.js';
import { bundledPluginsDir } from '../services/plugins/discovery.js';
import { resetThemeProviders } from '../services/plugins/themes.js';
import { resetPluginTiles } from '../services/plugins/tiles.js';
import { parsePluginCheck, pluginCheck, type CheckStep } from './plugin.js';

let dir: string;
let environment: NodeJS.ProcessEnv;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'shinobi-check-test-'));
  environment = { ...process.env };
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  // One process checks one plugin; here several follow each other.
  resetPluginState();
  resetPluginPages();
  resetPluginSchedules();
  resetPluginSettings();
  resetBriefSections();
  resetThemeProviders();
  resetPluginTiles();
});

async function check(name: string, code: string, steps: CheckStep[] = []): Promise<{ ok: boolean; text: string }> {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, code);
  const lines: string[] = [];
  const ok = await pluginCheck(file, steps, (text) => void lines.push(text));
  return { ok, text: lines.join('\n') };
}

const tool = (name: string, handler = '() => 1', properties = '{}') =>
  `registry.registerTool({ name: '${name}', description: 'Does it', inputSchema: { type: 'object', properties: ${properties}, additionalProperties: false }, handler: ${handler} });`;
const plugin = (body: string) => `export default function register(registry) {\n${body}\n}\n`;

describe('plugin check', () => {
  it('shows what a plugin adds, runs it, and says when all is well', async () => {
    const { ok, text } = await check(
      'good',
      plugin(`
        ${tool('plugin_good_add', "(a) => registry.state.update('n', (n) => (n ?? 0) + a.by)", "{ by: { type: 'integer' } }")}
        registry.registerPage({ id: 'good', title: 'Good', render: () => [{ type: 'text', text: 'count ' + (registry.state.get('n') ?? 0) }] });
        registry.schedule({ id: 'tell', cron: '0 8 * * *', run: () => registry.notify({ title: 'Good', body: 'it is ' + registry.state.get('n') }) });
        registry.brief({ id: 'good', render: () => 'A good day' });
        registry.tile({ render: () => ({ value: String(registry.state.get('n') ?? 0), unit: 'added' }) });`),
      [{ call: 'plugin_good_add', args: { by: '2' } }, { call: 'plugin_good_add', args: { by: '3' } }, { run: 'tell' }],
    );
    expect(text).toContain('plugin_good_add: Does it');
    expect(text).toContain('arguments: by (integer)');
    expect(text).toContain('tell: 0 8 * * *');
    expect(text).toContain('"count 5"'); // the page, after the calls
    expect(text).toContain('Good: it is 5'); // the notification
    expect(text).toContain('A good day');
    expect(text).toContain('Today tile');
    expect(text).toContain('"value": "5"'); // the tile, after the calls
    expect(text).toContain('No problems found.');
    expect(ok).toBe(true);
  });

  it('reports everything that is wrong at once', async () => {
    const { ok, text } = await check(
      'bad',
      plugin(`
        registry.registerTool({ name: 'plugin_bad_loose', description: '', inputSchema: { type: 'object' }, handler: () => 1 });
        ${tool('plugin_bad_throws', "() => { throw new Error('no such thing') }")}
        registry.registerPage({ id: 'empty', title: 'Empty', render: () => [{ type: 'text', text: registry.state.get('list').length }] });
        registry.registerPage({ id: 'odd', title: 'Odd', render: () => [{ type: 'carousel' }, { type: 'text', text: 'fine' }] });
        registry.brief({ id: 'bad', render: () => { throw new Error('overslept') } });
        registry.tile({ render: () => { throw new Error('no figure') } });`),
      [{ call: 'plugin_bad_throws', args: {} }, { call: 'plugin_bad_loose', args: {} }, { call: 'list_projects', args: {} }, { run: 'never' }],
    );
    expect(ok).toBe(false);
    for (const problem of [
      'plugin_bad_loose has no description',
      'plugin_bad_loose: set additionalProperties: false',
      'page /apps/empty, with no data yet: Cannot read properties of null',
      'page /apps/odd: 1 block(s) left out',
      'plugin_bad_throws {}: no such thing',
      '--call list_projects: the plugin has no such tool',
      'schedule never: the plugin has no such schedule',
      "morning brief 'bad': overslept",
      'Today tile: no figure',
    ]) {
      expect(text).toContain(problem);
    }
    expect(text.match(/Cannot read properties/g)).toHaveLength(1);
  });

  it('says why a plugin does not load', async () => {
    expect(await check('syntax', 'export default function (')).toMatchObject({ ok: false, text: expect.stringContaining('syntax.mjs does not load: import failed') });
    expect(await check('nothing', 'export const x = 1;')).toMatchObject({ ok: false, text: expect.stringContaining('no default/register export') });
    expect(await check('naming', plugin(tool('add')))).toMatchObject({ ok: false, text: expect.stringContaining("tool name 'add' must match") });
    expect(await pluginCheck(join(dir, 'missing.mjs'), [], () => undefined)).toBe(false);
    expect(await pluginCheck(dir, [], () => undefined)).toBe(false);
  });

  it("keeps away from the owner's Shinobi", async () => {
    process.env.SHINOBI_DASHBOARD_TOKEN = 'the-owners-token';
    const seen = join(dir, 'seen.json');
    await check('nosy', `import { writeFileSync } from 'node:fs';\n${plugin(`writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ token: process.env.SHINOBI_DASHBOARD_TOKEN ?? null, db: process.env.SHINOBI_DB_PATH }));`)}`);
    const { token, db } = JSON.parse(readFileSync(seen, 'utf8')) as { token: string | null; db: string };
    expect(token).toBeNull();
    expect(db).toContain('shinobi-plugin-check-');
    expect(existsSync(db)).toBe(false); // nothing is left behind
  });
});

describe('plugin check with themes', () => {
  const tokens = JSON.stringify({
    bg: '#010603', panel: '#06140d', 'panel-2': '#0a1d13', border: '#143524', 'border-2': '#1f5236', text: '#e4ffef',
    'text-muted': '#8fbfa2', 'text-subtle': '#8fbfa2', 'text-dim': '#3f6a52', accent: '#39ff88', 'accent-2': '#00d8a8',
    'accent-3': '#14e6c0', success: '#b6ff3b', warning: '#ffb020', danger: '#ff4d6d', orange: '#ff9a5c',
  });

  it('lists the themes a plugin offers and names what the host would leave out', async () => {
    const { ok, text } = await check(
      'paint',
      plugin(`registry.registerThemes(() => [
        { id: 'forest', name: 'Forest', description: 'Deep green', tokens: ${tokens} },
        { id: 'paper', name: 'Paper', tokens: { ...${tokens}, bg: '#ffffff' } },
        { id: 'forest', name: 'Forest again', tokens: ${tokens} },
      ]);`),
    );
    expect(text).toContain('Themes (3)');
    expect(text).toContain('forest: Forest (Deep green)');
    expect(text).toContain("theme 2: theme 'paper': bg #ffffff is lighter than text #e4ffef");
    expect(text).toContain("theme 3: theme 'forest' is offered twice");
    expect(ok).toBe(false);
  });

  it('checks only the file it is given, the bundled Themes plugin included when that is the file', async () => {
    const good = await check('quiet', plugin(tool('plugin_quiet_x')));
    expect(good.text).not.toContain('plugin_themes_');
    expect(good.text).not.toContain('/apps/themes');
    const file = join(dir, 'shinobi-plugin-themes.mjs');
    copyFileSync(join(bundledPluginsDir(), 'shinobi-plugin-themes.mjs'), file);
    const lines: string[] = [];
    const ok = await pluginCheck(file, [{ call: 'plugin_themes_use', args: { id: 'aurora' } }], (t) => void lines.push(t));
    const text = lines.join('\n');
    expect(text).toContain('shinobi-plugin-themes.mjs loads.');
    expect(text).toContain('Themes (3)');
    expect(text).toContain('aurora: Aurora (Cyan and violet on deep night blue)');
    expect(text).toContain('/apps/themes "Themes"');
    expect(text).toContain('No problems found.');
    expect(ok).toBe(true);
  });
});

describe('plugin check with settings', () => {
  it('lists the settings, enters them as the owner would, and keeps a secret out of the output', async () => {
    const { ok, text } = await check(
      'gate',
      plugin(`
        registry.registerSettings([
          { key: 'url', label: 'Address', kind: 'url', required: true },
          { key: 'password', label: 'Password', secret: true, required: true },
          { key: 'port', label: 'Port', kind: 'number', default: 80 },
        ]);
        ${tool('plugin_gate_where', "() => registry.settings.require('url') + ':' + registry.settings.get('port') + ' ' + registry.settings.require('password').length")}`),
      [{ call: 'plugin_gate_where', args: {} }, { set: 'url', value: 'http://192.0.2.10' }, { set: 'password', value: 'gate-pass-example' }, { call: 'plugin_gate_where', args: {} }],
    );
    expect(text).toContain('Settings (3), entered on the Plugins page');
    expect(text).toContain('url: Address (url, required)');
    expect(text).toContain('password: Password (text, secret, required)');
    expect(text).toContain('port: Port (number, default 80)');
    expect(text).toContain('Set url = "http://192.0.2.10"');
    expect(text).toContain('Set password = (secret)');
    expect(text).toContain('http://192.0.2.10:80 17');
    expect(text).not.toContain('gate-pass-example');
    // The first call, before the settings were entered, is the one problem.
    expect(ok).toBe(false);
    expect(text).toContain('needs "Address": enter it on the Plugins page');
  });

  it('says when a setting is wrong or the plugin declares none', async () => {
    const declared = await check('typed', plugin(`registry.registerSettings([{ key: 'port', label: 'Port', kind: 'number' }]);`), [{ set: 'port', value: 'ten' }, { set: 'colour', value: 'red' }]);
    expect(declared.text).toContain('--set port: Port: must be a number');
    expect(declared.text).toContain("--set colour: typed has no setting 'colour'");
    const none = await check('plain', plugin(tool('plugin_plain_x')), [{ set: 'url', value: 'http://192.0.2.10' }]);
    expect(none.text).toContain('--set url: the plugin declares no settings');
  });
});

describe('the command line', () => {
  it('reads the steps in order', () => {
    expect(parsePluginCheck(['a.mjs', '--set', 'url=http://192.0.2.10/?a=b', '--call', 'plugin_a_b', 'text=Buy milk', 'when=a=b', '--run', 'tick', '--call', 'plugin_a_c'])).toEqual({
      ok: true,
      file: 'a.mjs',
      steps: [{ set: 'url', value: 'http://192.0.2.10/?a=b' }, { call: 'plugin_a_b', args: { text: 'Buy milk', when: 'a=b' } }, { run: 'tick' }, { call: 'plugin_a_c', args: {} }],
    });
    for (const bad of [[], ['--call', 'x'], ['a.mjs', '--call'], ['a.mjs', '--other', 'x'], ['a.mjs', 'x=1'], ['a.mjs', '--call', 't', 'novalue'], ['a.mjs', '--call', 't', '=x'], ['a.mjs', '--set'], ['a.mjs', '--set', 'novalue'], ['a.mjs', '--set', '=x']]) {
      expect(parsePluginCheck(bad).ok, bad.join(' ')).toBe(false);
    }
  });
});
