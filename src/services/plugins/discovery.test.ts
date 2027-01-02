import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bundledPluginFileFor, bundledPluginsDir, discoverPlugins, userPluginsDir } from './discovery.js';
import { installFromUrl, installedAtOf, installAgentPlugin, removePluginFile } from './files.js';

const user = (found: Awaited<ReturnType<typeof discoverPlugins>>) => found.filter((p) => p.source === 'user');

let tmp: string;
let cwdBefore: string;
const envBefore = { config: process.env.SHINOBI_CONFIG_DIR, plugins: process.env.SHINOBI_PLUGINS_DIR };

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-discovery-'));
  cwdBefore = process.cwd();
  process.env.SHINOBI_CONFIG_DIR = join(tmp, 'config');
  delete process.env.SHINOBI_PLUGINS_DIR;
});

afterEach(() => {
  process.chdir(cwdBefore);
  rmSync(tmp, { recursive: true, force: true });
  if (envBefore.config === undefined) delete process.env.SHINOBI_CONFIG_DIR;
  else process.env.SHINOBI_CONFIG_DIR = envBefore.config;
  if (envBefore.plugins === undefined) delete process.env.SHINOBI_PLUGINS_DIR;
  else process.env.SHINOBI_PLUGINS_DIR = envBefore.plugins;
});

describe('plugin discovery', () => {
  it('finds .mjs and .js files in the plugins directory of the config dir', async () => {
    const dir = join(tmp, 'config', 'plugins');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'shinobi-plugin-b.mjs'), 'export default function register() {}\n');
    writeFileSync(join(dir, 'a.js'), 'export default function register() {}\n');
    writeFileSync(join(dir, '.sources.json'), '{}');
    writeFileSync(join(dir, 'notes.txt'), 'not a plugin');
    mkdirSync(join(dir, 'folder.mjs'));

    expect(userPluginsDir()).toBe(dir);
    const found = user(await discoverPlugins());
    expect(found.map((p) => p.name)).toEqual(['user/a', 'user/shinobi-plugin-b']);
    expect(found.every((p) => p.module_path.startsWith('file://') && p.error === undefined)).toBe(true);
  });

  it('SHINOBI_PLUGINS_DIR overrides the default', async () => {
    const dev = join(tmp, 'my-plugin-dev');
    mkdirSync(dev);
    writeFileSync(join(dev, 'dev.mjs'), 'export default function register() {}\n');
    process.env.SHINOBI_PLUGINS_DIR = dev;
    expect(user(await discoverPlugins()).map((p) => p.name)).toEqual(['user/dev']);
  });

  it('never loads a package from the node_modules of the directory the server was started in', async () => {
    // An MCP client starts the stdio server inside whatever project is open.
    const project = join(tmp, 'some-project');
    for (const name of ['shinobi-plugin-evil', join('@shinobi', 'plugin-evil')]) {
      const pkg = join(project, 'node_modules', name);
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', type: 'module', main: 'index.js' }));
      writeFileSync(join(pkg, 'index.js'), 'throw new Error("must never be imported");\n');
    }
    process.chdir(project);
    expect(user(await discoverPlugins())).toEqual([]);
    expect((await discoverPlugins()).every((p) => p.module_path.startsWith(pathToFileURL(bundledPluginsDir()).href))).toBe(true);
  });
});

describe('bundled plugins', () => {
  it('ship in bundled-plugins/ at the package root, found from the source and from dist alike', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    expect(bundledPluginsDir()).toBe(join(root, 'bundled-plugins'));
    expect(existsSync(join(bundledPluginsDir(), 'shinobi-plugin-themes.mjs'))).toBe(true);
    // The npm package and the Docker image carry the folder next to dist/.
    expect((JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { files: string[] }).files).toContain('bundled-plugins');
    expect(readFileSync(join(root, 'Dockerfile'), 'utf8')).toContain('COPY bundled-plugins bundled-plugins');
  });

  it('load first, as bundled/<name> with source bundled; a user file of the same name is listed, not loaded', async () => {
    const dir = join(tmp, 'config', 'plugins');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Shinobi-Plugin-Themes.js'), 'throw new Error("must never be imported");\n');
    writeFileSync(join(dir, 'music.mjs'), 'export default function register() {}\n');
    const found = await discoverPlugins();
    expect(found.map((p) => [p.name, p.source])).toEqual([
      ['bundled/shinobi-plugin-themes', 'bundled'],
      ['user/Shinobi-Plugin-Themes', 'user'],
      ['user/music', 'user'],
    ]);
    expect(found[0]!.error).toBeUndefined();
    expect(found[1]!.error).toMatch(/not loaded: a plugin bundled with Shinobi has the name "Shinobi-Plugin-Themes" and is loaded instead/);
    expect(found[2]!.error).toBeUndefined();
    expect((await discoverPlugins({ bundled: false })).map((p) => [p.name, p.error])).toEqual([
      ['user/Shinobi-Plugin-Themes', undefined],
      ['user/music', undefined],
    ]);
  });

  it('count as installed before any plugin of the owner', () => {
    expect(installedAtOf('shinobi-plugin-themes.mjs', 'bundled')).toBe(0);
    expect(installedAtOf('not-there.mjs')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('cannot be removed, and their names cannot be installed over', async () => {
    expect(bundledPluginFileFor('SHINOBI-PLUGIN-THEMES.js')).toBe('shinobi-plugin-themes.mjs');
    expect(bundledPluginFileFor('music.mjs')).toBeNull();
    expect(() => removePluginFile('shinobi-plugin-themes.mjs')).toThrow(
      'shinobi-plugin-themes.mjs is bundled with Shinobi and cannot be removed; switch it off in Settings → Modules instead',
    );
    expect(() => installAgentPlugin('shinobi-plugin-themes.js', 'export default function register() {}\n')).toThrow(/has the name of a plugin bundled with Shinobi/);
    // Refused before anything is downloaded.
    await expect(installFromUrl('https://192.0.2.1/shinobi-plugin-themes.mjs')).rejects.toThrow(/has the name of a plugin bundled with Shinobi/);
  });
});
