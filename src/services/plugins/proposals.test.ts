import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb, getDb } from '../../lib/db.js';
import { applyPendingMigrations } from '../../lib/migrations.js';
import { listPluginFiles, updatePluginFile } from './files.js';
import { dismissProposal, importedModules, installProposal, listProposals, proposalFileName, proposePlugin, whatItTouches, writtenCode } from './proposals.js';

let dir: string;
let plugins: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'shinobi-proposals-'));
  plugins = join(dir, 'plugins');
  process.env.SHINOBI_DB_PATH = join(dir, 'test.db');
  process.env.SHINOBI_PLUGINS_DIR = plugins;
  applyPendingMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.SHINOBI_PLUGINS_DIR;
});

beforeEach(() => {
  getDb().exec('DELETE FROM plugin_proposals');
  rmSync(plugins, { recursive: true, force: true });
  mkdirSync(plugins);
});

const code = (body = '') => `export default function register(registry) {\n${body}\n}\n`;
const propose = (over: Partial<Parameters<typeof proposePlugin>[0]> = {}) =>
  proposePlugin({ name: 'price-watch', title: 'Price watch', description: 'Tells you when a price drops.', code: code(), ...over });
const FILE = 'shinobi-plugin-price-watch.mjs';
const onDisk = (file = FILE) => existsSync(join(plugins, file));

describe('a plugin an agent wrote', () => {
  it('waits for the owner: nothing is written to the plugins directory', async () => {
    const { proposal, updated } = await propose();
    expect(updated).toBe(false);
    expect(proposal).toMatchObject({ file: FILE, title: 'Price watch', replaces: false });
    expect(listProposals()).toHaveLength(1);
    expect(onDisk()).toBe(false);
  });

  it('is never run while it waits, not even to check it', async () => {
    const trap = join(dir, 'ran');
    await propose({ code: `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(trap)}, 'x');\n${code()}` });
    expect(listProposals()).toHaveLength(1);
    expect(existsSync(trap)).toBe(false);
  });

  it('is installed as it was shown, and then it is gone from the list', async () => {
    const { proposal } = await propose({ code: code('  // one') });
    const file = installProposal(proposal.id, proposal.sha256);
    expect(file).toMatchObject({ file: FILE, by_agent: true, url: null });
    expect(readFileSync(join(plugins, FILE), 'utf8')).toBe(code('  // one'));
    expect(listProposals()).toEqual([]);
    expect(() => installProposal(proposal.id, proposal.sha256)).toThrow(/gone/);
  });

  it('cannot be swapped between the look and the click', async () => {
    const shown = (await propose({ code: code('  // harmless') })).proposal;
    const swapped = (await propose({ code: code('  // not harmless') })).proposal;
    expect(() => installProposal(shown.id, shown.sha256)).toThrow(/gone/);
    expect(() => installProposal(swapped.id, shown.sha256)).toThrow(/not the one you were shown/);
    expect(onDisk()).toBe(false);
  });

  it('can be corrected while it waits and replaced once installed', async () => {
    await propose({ code: code('  // one') });
    expect((await propose({ code: code('  // two') })).updated).toBe(true);
    expect(listProposals()).toHaveLength(1);
    expect(writtenCode('price-watch')).toBe(code('  // two'));
    const [two] = listProposals();
    installProposal(two!.id, two!.sha256);
    expect(writtenCode('price-watch')).toBe(code('  // two'));

    const three = (await propose({ code: code('  // three') })).proposal;
    expect(three.replaces).toBe(true);
    expect(readFileSync(join(plugins, FILE), 'utf8')).toBe(code('  // two'));
    installProposal(three.id, three.sha256);
    expect(readFileSync(join(plugins, FILE), 'utf8')).toBe(code('  // three'));
  });

  it('never replaces a plugin that came from elsewhere', async () => {
    for (const file of [FILE, 'shinobi-plugin-price-watch.js', 'Shinobi-Plugin-Price-Watch.mjs']) {
      writeFileSync(join(plugins, file), code('  // by hand'));
      await expect(propose(), file).rejects.toThrow(/choose another name/);
      expect(writtenCode('price-watch'), file).toBeNull();
      rmSync(join(plugins, file));
    }
    // Installed by hand after the agent proposed its own.
    const { proposal } = await propose();
    writeFileSync(join(plugins, FILE), code('  // by hand'));
    expect(() => installProposal(proposal.id, proposal.sha256)).toThrow(/not written by an agent/);
    expect(readFileSync(join(plugins, FILE), 'utf8')).toBe(code('  // by hand'));
  });

  it('can be dismissed', async () => {
    const { proposal } = await propose();
    expect(dismissProposal(proposal.id)).toMatchObject({ file: FILE });
    expect(dismissProposal(proposal.id)).toBeNull();
    expect(listProposals()).toEqual([]);
  });

  it('has no address to be updated from', async () => {
    const { proposal } = await propose();
    installProposal(proposal.id, proposal.sha256);
    expect(listPluginFiles()[0]).toMatchObject({ file: FILE, url: null, by_agent: true });
    await expect(updatePluginFile(FILE)).rejects.toThrow(/not installed from a URL/);
  });

  it('is refused when it cannot work, with the reason', async () => {
    for (const [over, message] of [
      [{ code: 'const x = 1;' }, /no "export default/],
      [{ code: code('  registry.registerTool({ ;') }, /does not parse: line 2: SyntaxError/],
      [{ code: `import axios from 'axios';\n${code()}` }, /imports "axios"/],
      [{ code: `import './helper.mjs';\n${code()}` }, /imports ".\/helper.mjs"/],
      [{ code: code(`  const x = await import('left-pad');`).replace('function', 'async function') }, /imports "left-pad"/],
      [{ code: code(`  // ${'x'.repeat(210 * 1024)}`) }, /larger than 200 kB/],
      [{ title: ' ' }, /title/],
      [{ title: 'x'.repeat(61) }, /title/],
      [{ description: '' }, /description/],
      ...['', 'Price', 'price_watch', '../evil', '-x', 'x-', 'a--b', '1st', 'x'.repeat(41)].map((name) => [{ name }, /^name must be/] as const),
    ] as Array<[Parameters<typeof propose>[0], RegExp]>) {
      await expect(propose(over), JSON.stringify(over).slice(0, 60)).rejects.toThrow(message);
    }
    expect(listProposals()).toEqual([]);
    expect(proposalFileName('a-b2')).toBe('shinobi-plugin-a-b2.mjs');
  });

  it('may use Node itself, and Windows line endings', async () => {
    const { proposal } = await propose({ code: `import fs from 'fs';\r\nimport { join } from 'node:path';\r\n${code()}` });
    expect(proposal.code).not.toContain('\r');
  });
});

describe('what the owner is told about the code', () => {
  const notes = (text: string) => whatItTouches(text).notes;
  const said = (text: string) => notes(text).map((n) => n.text).join(' ');

  it('names what deserves a second look', () => {
    expect(notes("import { exec } from 'node:child_process'")).toEqual([{ text: 'Can start other programs on the server.', careful: true }]);
    expect(notes("import fs from 'fs'")).toEqual([{ text: 'Reads or writes files on the server.', careful: true }]);
    for (const text of ['process.env.KEY', "process['env']", 'const { env } = process.env']) expect(notes(text)[0], text).toMatchObject({ careful: true });
    for (const text of ['eval(x)', 'new Function(x)', 'import(name)']) expect(said(text), text).toContain('Builds code');
  });

  it('says where it goes online and what it adds', () => {
    expect(said("fetch('https://api.example.com/v1'); fetch(`https://example.org/${x}`)")).toBe('Goes online: api.example.com, example.org.');
    expect(said('fetch(url)')).toContain('not written in the code');
    expect(said('const s = `<svg xmlns="http://www.w3.org/2000/svg">`')).toBe('');
    const all = whatItTouches("registry.registerTool({ name: 'plugin_x_do' }); registry.registerPage({}); registry.schedule({}); registry.notify({}); registry.brief({}); registry.registerSettings([])");
    expect(all.tools).toEqual(['plugin_x_do']);
    expect(all.notes).toHaveLength(5);
    expect(all.notes.map((n) => n.text)).toContain('Asks you for settings of its own on the Plugins page.');
    expect(all.notes.every((n) => !n.careful)).toBe(true);
    expect(whatItTouches(code())).toEqual({ tools: [], notes: [] });
  });

  it('finds imports however they are written', () => {
    const text = "import a from 'a';\nimport {\n  b,\n} from \"b\";\nimport 'c';\nexport { d } from 'd';\nconst e = await import('e');\nconst s = 'import x from y';";
    expect(importedModules(text).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
