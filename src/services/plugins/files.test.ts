import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { closeDb, getDb } from '../../lib/db.js';
import { applyPendingMigrations } from '../../lib/migrations.js';
import { writePluginSettings } from '../../models/plugin_settings.js';

import {
  checkPluginUpdates,
  checkPluginUrl,
  fetchCatalog,
  fileNameFromUrl,
  installFromUrl,
  listPluginFiles,
  removePluginFile,
  resetCatalogCache,
  restartNeeded,
  updatePluginFile,
} from './files.js';

const DEMO = "export default function register(registry) { registry.registerTool({ name: 'plugin_demo_hi' }); }\n";
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

let dir: string;
let srv: http.Server;
let base: string;
/** Requests the test server answered, by path. */
let hits: Record<string, number> = {};
/** What the catalog says about the demo plugin; null fields are left out of the file. */
let offered: { version?: string; sha256?: string } = {};
let catalogStatus = 200;
const served: Record<string, string> = {};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shinobi-plugin-files-'));
  process.env.SHINOBI_PLUGINS_DIR = dir;
  // Removing a plugin deletes its settings: a database of this test's own, never the owner's.
  process.env.SHINOBI_DB_PATH = join(dir, 'test.db');
  applyPendingMigrations();
  srv = http.createServer((req, res) => {
    const path = req.url ?? '';
    hits[path] = (hits[path] ?? 0) + 1;
    if (path === '/catalog.json') {
      res.writeHead(catalogStatus, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          plugins: [
            { id: 'demo', name: 'Demo', description: 'A demo', url: `${base}/shinobi-plugin-demo.mjs`, ...offered },
            { id: 'bad', name: 'Bad', url: 'ftp://example.com/x.mjs' },
            'junk',
          ],
        }),
      );
      return;
    }
    if (path === '/moved.mjs') {
      res.writeHead(302, { Location: '/shinobi-plugin-demo.mjs' });
      res.end();
      return;
    }
    if (path === '/leaves-https.mjs') {
      res.writeHead(302, { Location: 'http://plugins.example.com/shinobi-plugin-demo.mjs' });
      res.end();
      return;
    }
    if (path === '/loop.mjs') {
      res.writeHead(302, { Location: '/loop.mjs' });
      res.end();
      return;
    }
    if (path === '/endless.mjs') {
      // No Content-Length: only reading the body shows how large it is.
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.write('export default 1;\n');
      const chunk = 'x'.repeat(256 * 1024);
      const more = (): void => {
        if (res.destroyed) return;
        res.write(chunk, () => setImmediate(more));
      };
      more();
      return;
    }
    const body = served[path];
    if (body === undefined) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    res.end(body);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  // Never the public catalog from a test run.
  process.env.SHINOBI_PLUGIN_CATALOG_URL = `${base}/catalog.json`;
});

afterAll(async () => {
  closeDb();
  srv.closeAllConnections();
  await new Promise<void>((r) => srv.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
  delete process.env.SHINOBI_PLUGINS_DIR;
  delete process.env.SHINOBI_PLUGIN_CATALOG_URL;
});

beforeEach(() => {
  for (const f of listPluginFiles()) removePluginFile(f.file);
  for (const key of Object.keys(served)) delete served[key];
  served['/shinobi-plugin-demo.mjs'] = DEMO;
  served['/not-a-plugin.mjs'] = 'console.log("hello")\n';
  served['/huge.mjs'] = 'export default 1;\n' + 'x'.repeat(2 * 1024 * 1024 + 10);
  offered = {};
  catalogStatus = 200;
  hits = {};
  resetCatalogCache();
});

describe('URL rules', () => {
  it('needs https (http only on loopback) and a single .mjs/.js file', () => {
    expect(() => checkPluginUrl('http://example.com/a.mjs')).toThrow(/https/);
    expect(checkPluginUrl('https://example.com/a.mjs').hostname).toBe('example.com');
    expect(checkPluginUrl('http://127.0.0.1:9/a.mjs').hostname).toBe('127.0.0.1');
    expect(() => fileNameFromUrl(new URL('https://example.com/'))).toThrow(/single .mjs or .js file/);
    expect(() => fileNameFromUrl(new URL('https://example.com/../../etc/passwd'))).toThrow();
    expect(fileNameFromUrl(new URL('https://example.com/x/shinobi-plugin-music.mjs?raw=1'))).toBe('shinobi-plugin-music.mjs');
  });
});

describe('install / update / remove', () => {
  it('installs from a URL, records the source, detects updates and removes', async () => {
    const f = await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    expect(f.file).toBe('shinobi-plugin-demo.mjs');
    expect(f.pending_restart).toBe(true);
    expect(f.version).toBeNull();
    expect(readFileSync(join(dir, 'shinobi-plugin-demo.mjs'), 'utf8')).toContain('plugin_demo_hi');
    expect(restartNeeded()).toBe(true);

    expect((await checkPluginUpdates())[0]).toMatchObject({ file: 'shinobi-plugin-demo.mjs', update_available: false });
    served['/shinobi-plugin-demo.mjs'] += '// v2\n';
    expect((await checkPluginUpdates())[0]?.update_available).toBe(true);
    await updatePluginFile('shinobi-plugin-demo.mjs');
    expect(readFileSync(join(dir, 'shinobi-plugin-demo.mjs'), 'utf8')).toContain('// v2');
    expect((await checkPluginUpdates())[0]?.update_available).toBe(false);

    expect(listPluginFiles().map((p) => p.file)).toEqual(['shinobi-plugin-demo.mjs']);
    writePluginSettings('user/shinobi-plugin-demo', [{ key: 'url', value: 'http://192.0.2.10', secret: false }]);
    writePluginSettings('user/other', [{ key: 'url', value: 'http://192.0.2.11', secret: false }]);
    expect(removePluginFile('shinobi-plugin-demo.mjs')).toBe(true);
    expect(getDb().prepare('SELECT plugin FROM plugin_settings').all()).toEqual([{ plugin: 'user/other' }]);
    expect(existsSync(join(dir, 'shinobi-plugin-demo.mjs'))).toBe(false);
    expect(listPluginFiles()).toEqual([]);
    expect(() => removePluginFile('../escape.mjs')).toThrow(/invalid plugin file name/);
  });

  it('refuses non-modules, oversized files and missing files', async () => {
    await expect(installFromUrl(`${base}/not-a-plugin.mjs`)).rejects.toThrow(/does not look like a plugin/);
    await expect(installFromUrl(`${base}/huge.mjs`)).rejects.toThrow(/larger than 2 MB/);
    await expect(installFromUrl(`${base}/missing.mjs`)).rejects.toThrow(/HTTP 404/);
    await expect(updatePluginFile('never-installed.mjs')).rejects.toThrow(/not installed from a URL/);
  });

  it('stops reading a file that hides its size once it passes the limit', async () => {
    await expect(installFromUrl(`${base}/endless.mjs`)).rejects.toThrow(/larger than 2 MB/);
    expect(existsSync(join(dir, 'endless.mjs'))).toBe(false);
  });

  it('follows a redirect only to an allowed URL, and not forever', async () => {
    const f = await installFromUrl(`${base}/moved.mjs`);
    expect(readFileSync(join(dir, f.file), 'utf8')).toBe(DEMO);
    await expect(installFromUrl(`${base}/leaves-https.mjs`)).rejects.toThrow(/must use https/);
    await expect(installFromUrl(`${base}/loop.mjs`)).rejects.toThrow(/redirects/);
  });
});

describe('catalog', () => {
  it('reads the catalog, skipping bad entries and marking installed ones', async () => {
    const before = await fetchCatalog();
    expect(before).toEqual([
      {
        id: 'demo',
        name: 'Demo',
        description: 'A demo',
        url: `${base}/shinobi-plugin-demo.mjs`,
        file: 'shinobi-plugin-demo.mjs',
        version: null,
        sha256: null,
        installed: false,
        installed_version: null,
        update_available: false,
      },
    ]);
    await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    expect((await fetchCatalog())[0]).toMatchObject({ installed: true, installed_version: null, update_available: false });
  });

  it('installs the file the catalog names and records its version', async () => {
    offered = { version: '1.2.0', sha256: sha(DEMO) };
    const f = await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    expect(f).toMatchObject({ version: '1.2.0', sha256: sha(DEMO) });
    expect((await fetchCatalog())[0]).toMatchObject({ version: '1.2.0', installed: true, installed_version: '1.2.0', update_available: false });
  });

  it('refuses a file that is not the one the catalog names, and writes nothing', async () => {
    offered = { version: '1.2.0', sha256: sha(DEMO) };
    served['/shinobi-plugin-demo.mjs'] = DEMO + 'export const extra = 1;\n';
    await expect(installFromUrl(`${base}/shinobi-plugin-demo.mjs`)).rejects.toThrow(/does not match the catalog/);
    expect(existsSync(join(dir, 'shinobi-plugin-demo.mjs'))).toBe(false);
    expect(listPluginFiles()).toEqual([]);
  });

  it('keeps the installed file when an update does not match the catalog', async () => {
    offered = { version: '1.2.0', sha256: sha(DEMO) };
    await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    served['/shinobi-plugin-demo.mjs'] = DEMO + '// tampered\n';
    await expect(updatePluginFile('shinobi-plugin-demo.mjs')).rejects.toThrow(/does not match the catalog/);
    expect(readFileSync(join(dir, 'shinobi-plugin-demo.mjs'), 'utf8')).toBe(DEMO);
    expect(listPluginFiles()[0]).toMatchObject({ version: '1.2.0', sha256: sha(DEMO) });
  });

  it('offers an update when the catalog names another file, without downloading it', async () => {
    offered = { version: '1.2.0', sha256: sha(DEMO) };
    await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    const next = DEMO + '// 1.3.0\n';
    served['/shinobi-plugin-demo.mjs'] = next;
    offered = { version: '1.3.0', sha256: sha(next) };
    hits = {};

    expect(await checkPluginUpdates()).toEqual([
      { file: 'shinobi-plugin-demo.mjs', url: `${base}/shinobi-plugin-demo.mjs`, update_available: true, installed_version: '1.2.0', available_version: '1.3.0', error: null },
    ]);
    expect(hits['/shinobi-plugin-demo.mjs']).toBeUndefined();
    expect((await fetchCatalog())[0]).toMatchObject({ version: '1.3.0', installed_version: '1.2.0', update_available: true });

    const updated = await updatePluginFile('shinobi-plugin-demo.mjs');
    expect(updated).toMatchObject({ version: '1.3.0', sha256: sha(next) });
    expect((await checkPluginUpdates())[0]).toMatchObject({ update_available: false, installed_version: '1.3.0', available_version: '1.3.0' });
  });

  it('reads the catalog once for several installs in a row', async () => {
    offered = { version: '1.2.0', sha256: sha(DEMO) };
    await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    await updatePluginFile('shinobi-plugin-demo.mjs');
    expect(hits['/catalog.json']).toBe(1);
  });

  it('ignores a version or hash that is not one', async () => {
    offered = { version: '<b>1</b>', sha256: 'not-a-hash' };
    expect((await fetchCatalog())[0]).toMatchObject({ version: null, sha256: null });
    expect((await installFromUrl(`${base}/shinobi-plugin-demo.mjs`)).version).toBeNull();
  });

  it('installs by URL alone while the catalog cannot be read', async () => {
    catalogStatus = 503;
    await expect(fetchCatalog()).rejects.toThrow(/catalog: HTTP 503/);
    expect((await installFromUrl(`${base}/shinobi-plugin-demo.mjs`)).version).toBeNull();
    expect((await checkPluginUpdates())[0]).toMatchObject({ update_available: false, available_version: null, error: null });
  });

  it('does not compare a file of the same name that came from another URL', async () => {
    served['/fork/shinobi-plugin-demo.mjs'] = DEMO + '// fork\n';
    await installFromUrl(`${base}/fork/shinobi-plugin-demo.mjs`);
    offered = { version: '1.2.0', sha256: sha(DEMO) };
    expect((await fetchCatalog())[0]).toMatchObject({ installed: true, installed_version: null, update_available: false });
  });

  it('survives a manifest written by an earlier version (no version field)', async () => {
    await installFromUrl(`${base}/shinobi-plugin-demo.mjs`);
    const manifest = JSON.parse(readFileSync(join(dir, '.sources.json'), 'utf8')) as Record<string, Record<string, unknown>>;
    delete manifest['shinobi-plugin-demo.mjs']!['version'];
    writeFileSync(join(dir, '.sources.json'), JSON.stringify(manifest));
    expect(listPluginFiles()[0]?.version).toBeNull();
    offered = { version: '1.2.0', sha256: sha(DEMO) };
    expect((await checkPluginUpdates())[0]).toMatchObject({ update_available: false, installed_version: null, available_version: '1.2.0' });
  });
});
