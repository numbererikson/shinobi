import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { discoverPlugins, userPluginsDir } from './discovery.js';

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
    const found = await discoverPlugins();
    expect(found.map((p) => p.name)).toEqual(['user/a', 'user/shinobi-plugin-b']);
    expect(found.every((p) => p.source === 'user' && p.module_path.startsWith('file://'))).toBe(true);
  });

  it('SHINOBI_PLUGINS_DIR overrides the default', async () => {
    const dev = join(tmp, 'my-plugin-dev');
    mkdirSync(dev);
    writeFileSync(join(dev, 'dev.mjs'), 'export default function register() {}\n');
    process.env.SHINOBI_PLUGINS_DIR = dev;
    expect((await discoverPlugins()).map((p) => p.name)).toEqual(['user/dev']);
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
    expect(await discoverPlugins()).toEqual([]);
  });
});
