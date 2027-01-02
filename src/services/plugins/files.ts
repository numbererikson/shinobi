import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deletePluginSettings } from '../../models/plugin_settings.js';
import { bundledPluginFileFor, pluginNameOf, userPluginsDir, type PluginSource } from './discovery.js';
import { declaredSettings, missingSettings } from './settings.js';
import { forgetModule } from '../modules.js';
import { listLoadedPlugins } from './state.js';

/**
 * Single-file plugins managed from the dashboard: install from a URL, the
 * catalog or an agent's proposal (proposals.ts), check for updates, remove.
 * The source, content hash and version of each file are kept in `<plugins dir>/.sources.json` (ignored by
 * discovery). Installing runs third-party code on the next start, so it is
 * reserved for the dashboard owner (behind dashboard auth) and https URLs.
 *
 * The catalog names a version and a SHA-256 for each file. A file installed
 * from a catalog URL must have exactly that hash, and "update available" is
 * the catalog offering a different one, so what runs is what the catalog
 * published and not whatever the URL serves at that moment.
 */

export const MAX_PLUGIN_BYTES = 2 * 1024 * 1024;
const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 15_000;
/** Installing several plugins in a row reads the catalog once. */
const CATALOG_REUSE_MS = 60_000;
const FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,80}\.m?js$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/;
const DEFAULT_CATALOG_URL = 'https://raw.githubusercontent.com/numbererikson/shinobi-plugin-example/main/catalog.json';
const STARTED_AT = Date.now();
let removedSinceStart = false;

export interface SourceEntry {
  /** Null for a plugin an agent wrote: it came from no address. */
  url: string | null;
  /** Written by an agent and installed by the owner (proposals.ts). */
  by_agent?: boolean;
  sha256: string;
  installed_at: string;
  /** The version the catalog named for this content; absent for a URL outside the catalog. */
  version?: string | null;
}

export interface PluginFile {
  file: string;
  url: string | null;
  sha256: string | null;
  version: string | null;
  by_agent: boolean;
  installed_at: string | null;
  loaded: boolean;
  error: string | null;
  /** The file changed after this server started: a restart loads it. */
  pending_restart: boolean;
  /** How many settings the loaded plugin declares (its Settings form on the Plugins page). */
  settings_declared: number;
  /** Labels of its required settings that have no value yet. */
  settings_missing: string[];
}

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  url: string;
  /** The file name the plugin is installed under. */
  file: string;
  /** What the catalog offers: null when it names no version or hash. */
  version: string | null;
  sha256: string | null;
  installed: boolean;
  installed_version: string | null;
  /** The installed file is not the one the catalog offers now. */
  update_available: boolean;
}

/** One entry as the catalog file states it, before it is compared with what is installed. */
interface CatalogRecord {
  id: string;
  name: string;
  description: string;
  url: string;
  file: string;
  version: string | null;
  sha256: string | null;
}

function manifestPath(): string {
  return join(userPluginsDir(), '.sources.json');
}

function readManifest(): Record<string, SourceEntry> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath(), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, SourceEntry>) : {};
  } catch {
    return {};
  }
}

/**
 * When a plugin file was installed (ms): the time the dashboard recorded, else
 * the file's own. A bundled plugin counts as installed before any of the
 * owner's, so on a new server it comes first among the apps.
 */
export function installedAtOf(file: string, source: PluginSource = 'user'): number {
  if (source === 'bundled') return 0;
  const recorded = Date.parse(readManifest()[file]?.installed_at ?? '');
  if (Number.isFinite(recorded)) return recorded;
  try {
    return statSync(join(userPluginsDir(), file)).mtimeMs;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function writeManifest(m: Record<string, SourceEntry>): void {
  mkdirSync(userPluginsDir(), { recursive: true });
  const tmp = manifestPath() + '.tmp';
  writeFileSync(tmp, JSON.stringify(m, null, 2) + '\n', 'utf8');
  renameSync(tmp, manifestPath());
}

/** https anywhere; plain http only to this machine (local development). */
export function checkPluginUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('not a valid URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error('plugin URLs must use https');
  return u;
}

export function fileNameFromUrl(u: URL): string {
  const base = decodeURIComponent(u.pathname.slice(u.pathname.lastIndexOf('/') + 1));
  if (!FILE_NAME.test(base)) throw new Error(`the URL must point at a single .mjs or .js file (got "${base || '/'}")`);
  return base;
}

function checkFileName(file: string): string {
  if (!FILE_NAME.test(file)) throw new Error(`invalid plugin file name "${file}"`);
  return file;
}

const megabytes = (bytes: number): string => `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;

/**
 * GET with the two limits every download here needs: each redirect hop must
 * itself be an allowed URL (https cannot hand over to plain http), and the
 * body is read only up to `maxBytes`, whatever Content-Length claims.
 */
async function fetchBounded(start: URL, maxBytes: number, what: string): Promise<Buffer> {
  let current = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(current, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel();
      if (!location) throw new Error(`HTTP ${res.status} without a Location header`);
      current = checkPluginUrl(new URL(location, current).toString());
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const tooLarge = new Error(`${what} is larger than ${megabytes(maxBytes)}`);
    if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
      await res.body?.cancel();
      throw tooLarge;
    }
    const reader = res.body?.getReader();
    if (!reader) return Buffer.alloc(0);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw tooLarge;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects`);
}

async function download(u: URL): Promise<{ code: string; sha256: string }> {
  let buf: Buffer;
  try {
    buf = await fetchBounded(u, MAX_PLUGIN_BYTES, 'plugin file');
  } catch (err) {
    throw new Error(`download failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (buf.length === 0) throw new Error('downloaded file is empty');
  const code = buf.toString('utf8');
  if (!/\bexport\s+(default|function|async\s+function|\{)/.test(code)) {
    throw new Error('this does not look like a plugin module (no export found)');
  }
  return { code, sha256: createHash('sha256').update(buf).digest('hex') };
}

// ---- catalog ----

function catalogUrl(): string {
  return process.env['SHINOBI_PLUGIN_CATALOG_URL'] || DEFAULT_CATALOG_URL;
}

let cachedCatalog: { url: string; at: number; records: CatalogRecord[] } | null = null;

/** Forget the catalog read last (tests; a changed SHINOBI_PLUGIN_CATALOG_URL reads its own). */
export function resetCatalogCache(): void {
  cachedCatalog = null;
}

async function loadCatalog(url: string, maxAgeMs: number): Promise<CatalogRecord[]> {
  if (cachedCatalog && cachedCatalog.url === url && Date.now() - cachedCatalog.at < maxAgeMs) return cachedCatalog.records;
  let data: { plugins?: unknown };
  try {
    const parsed: unknown = JSON.parse((await fetchBounded(checkPluginUrl(url), MAX_CATALOG_BYTES, 'catalog')).toString('utf8'));
    data = parsed && typeof parsed === 'object' ? (parsed as { plugins?: unknown }) : {};
  } catch (err) {
    throw new Error(`catalog: ${err instanceof Error ? err.message : String(err)}`);
  }
  const list = Array.isArray(data.plugins) ? data.plugins : [];
  const records = list.flatMap((raw): CatalogRecord[] => {
    if (!raw || typeof raw !== 'object') return [];
    const p = raw as Record<string, unknown>;
    if (typeof p['url'] !== 'string' || typeof p['name'] !== 'string') return [];
    let file = '';
    let pluginUrl = '';
    try {
      const u = checkPluginUrl(p['url']);
      file = fileNameFromUrl(u);
      pluginUrl = u.toString(); // the same spelling installFromUrl records
    } catch {
      return [];
    }
    const sha256 = typeof p['sha256'] === 'string' ? p['sha256'].toLowerCase() : '';
    return [
      {
        id: typeof p['id'] === 'string' ? p['id'] : file,
        name: p['name'],
        description: typeof p['description'] === 'string' ? p['description'] : '',
        url: pluginUrl,
        file,
        version: typeof p['version'] === 'string' && VERSION.test(p['version']) ? p['version'] : null,
        sha256: SHA256.test(sha256) ? sha256 : null,
      },
    ];
  });
  cachedCatalog = { url, at: Date.now(), records };
  return records;
}

/**
 * What the catalog says about `url`, or null when the URL is not a catalog
 * plugin. A catalog that cannot be read pins nothing: the file is then
 * installed as any other URL, recorded without a version.
 */
async function catalogRecordFor(url: string): Promise<CatalogRecord | null> {
  try {
    return (await loadCatalog(catalogUrl(), CATALOG_REUSE_MS)).find((r) => r.url === url) ?? null;
  } catch {
    return null;
  }
}

export async function fetchCatalog(url = catalogUrl()): Promise<CatalogEntry[]> {
  const records = await loadCatalog(url, 0);
  const manifest = readManifest();
  const files = new Set(listPluginFiles().map((f) => f.file));
  return records.map((record) => {
    // Only a file installed from this very URL is compared: one of the same
    // name from elsewhere (a fork, a hand-copied file) is installed, nothing more.
    const source = Object.values(manifest).find((e) => e.url === record.url);
    return {
      ...record,
      installed: Boolean(source) || files.has(record.file),
      installed_version: source?.version ?? null,
      update_available: Boolean(source && record.sha256 && source.sha256 !== record.sha256),
    };
  });
}

// ---- install, update, remove ----

export async function installFromUrl(rawUrl: string): Promise<PluginFile> {
  const u = checkPluginUrl(rawUrl);
  const file = fileNameFromUrl(u);
  refuseBundledName(file);
  const offered = await catalogRecordFor(u.toString());
  const { code, sha256 } = await download(u);
  if (offered?.sha256 && offered.sha256 !== sha256) {
    throw new Error(
      `${file} does not match the catalog (expected sha256 ${offered.sha256.slice(0, 12)}…, the URL served ${sha256.slice(0, 12)}…). ` +
        'Nothing was installed. Right after a release the two can differ for a few minutes; if it stays this way, do not install the file.',
    );
  }
  return writePlugin(file, code, { url: u.toString(), sha256, installed_at: new Date().toISOString(), version: offered?.version ?? null });
}

/** A plugin bundled with Shinobi has this name: a file of the owner's under it would never load. */
function refuseBundledName(file: string): void {
  const bundled = bundledPluginFileFor(file);
  if (bundled) throw new Error(`${file} has the name of a plugin bundled with Shinobi (${bundled}): it would not be loaded. Nothing was installed.`);
}

function writePlugin(file: string, code: string, source: SourceEntry): PluginFile {
  refuseBundledName(file);
  const dir = userPluginsDir();
  mkdirSync(dir, { recursive: true });
  const target = join(dir, file);
  writeFileSync(target + '.tmp', code, 'utf8');
  renameSync(target + '.tmp', target);
  const m = readManifest();
  m[file] = source;
  writeManifest(m);
  return listPluginFiles().find((f) => f.file === file)!;
}

/** The code of an installed plugin that an agent wrote; null when there is none of that name. */
export function agentPluginCode(file: string): string | null {
  if (!readManifest()[checkFileName(file)]?.by_agent) return null;
  try {
    return readFileSync(join(userPluginsDir(), file), 'utf8');
  } catch {
    return null;
  }
}

/** Is a plugin of that name installed that an agent did not write? One name, whichever of .js and .mjs the file ends in. */
export function fileNameTaken(file: string): boolean {
  const stem = (f: string): string => f.replace(/\.m?js$/i, '').toLowerCase();
  return listPluginFiles().some((f) => stem(f.file) === stem(file) && agentPluginCode(f.file) === null);
}

/** Install a plugin an agent wrote. Only for code the owner has looked at and accepted. */
export function installAgentPlugin(file: string, code: string): PluginFile {
  checkFileName(file);
  if (fileNameTaken(file)) throw new Error(`${file} is installed and was not written by an agent: it is not replaced`);
  return writePlugin(file, code, { url: null, by_agent: true, sha256: createHash('sha256').update(code, 'utf8').digest('hex'), installed_at: new Date().toISOString() });
}

export async function updatePluginFile(file: string): Promise<PluginFile> {
  const entry = readManifest()[checkFileName(file)];
  if (!entry?.url) throw new Error(`${file} was not installed from a URL, so it cannot be updated here`);
  return installFromUrl(entry.url);
}

/**
 * Remove a file from the plugins directory. A plugin bundled with Shinobi is
 * part of Shinobi and is not removed (switch it off in Settings → Modules); a
 * file of the owner's with the same name, which is never loaded, can be.
 */
export function removePluginFile(file: string): boolean {
  checkFileName(file);
  const target = join(userPluginsDir(), file);
  const existed = existsSync(target);
  if (!existed && bundledPluginFileFor(file)) {
    throw new Error(`${file} is bundled with Shinobi and cannot be removed; switch it off in Settings → Modules instead`);
  }
  rmSync(target, { force: true });
  const m = readManifest();
  if (m[file]) {
    delete m[file];
    writeManifest(m);
  }
  // Its settings (an address, a password) are the plugin's: they go with it,
  // and so does its place among the apps: installed again, it comes last.
  deletePluginSettings(pluginNameOf(file));
  forgetModule(pluginNameOf(file));
  if (existed) removedSinceStart = true;
  return existed;
}

export function listPluginFiles(): PluginFile[] {
  const dir = userPluginsDir();
  if (!existsSync(dir)) return [];
  const m = readManifest();
  const loaded = listLoadedPlugins();
  return readdirSync(dir)
    .filter((f) => FILE_NAME.test(f))
    .sort()
    .map((file) => {
      const name = pluginNameOf(file);
      const info = loaded.find((p) => p.name === name);
      const settings = declaredSettings(name) ?? [];
      let mtime = 0;
      try {
        mtime = statSync(join(dir, file)).mtimeMs;
      } catch {
        mtime = 0;
      }
      const src = m[file];
      return {
        file,
        url: src?.url ?? null,
        sha256: src?.sha256 ?? null,
        version: src?.version ?? null,
        by_agent: src?.by_agent === true,
        installed_at: src?.installed_at ?? null,
        loaded: Boolean(info && !info.error),
        error: info?.error ?? null,
        pending_restart: mtime > STARTED_AT || !info,
        settings_declared: settings.length,
        settings_missing: missingSettings(name, settings),
      };
    });
}

export function restartNeeded(): boolean {
  return removedSinceStart || listPluginFiles().some((f) => f.pending_restart);
}

export interface UpdateCheck {
  file: string;
  url: string;
  update_available: boolean;
  installed_version: string | null;
  available_version: string | null;
  error: string | null;
}

/**
 * Is there a newer file for each URL-installed plugin? A catalog plugin is
 * compared with the hash the catalog offers (nothing is downloaded); any
 * other URL is downloaded and compared with what was installed from it.
 */
export async function checkPluginUpdates(): Promise<UpdateCheck[]> {
  const m = readManifest();
  let catalog: CatalogRecord[] = [];
  try {
    catalog = await loadCatalog(catalogUrl(), 0);
  } catch {
    catalog = []; // every file is then compared by download, as a URL outside the catalog
  }
  return Promise.all(
    Object.entries(m).flatMap(([file, { url, ...entry }]) => (url ? [{ file, entry: { ...entry, url } }] : [])).map(async ({ file, entry }): Promise<UpdateCheck> => {
      const installed_version = entry.version ?? null;
      const offered = catalog.find((r) => r.url === entry.url);
      if (offered?.sha256) {
        return { file, url: entry.url, update_available: offered.sha256 !== entry.sha256, installed_version, available_version: offered.version, error: null };
      }
      try {
        const { sha256 } = await download(checkPluginUrl(entry.url));
        return { file, url: entry.url, update_available: sha256 !== entry.sha256, installed_version, available_version: null, error: null };
      } catch (err) {
        return { file, url: entry.url, update_available: false, installed_version, available_version: null, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}

/** True when a supervisor (Docker restart policy) brings the process back after exit. */
export function canSelfRestart(): boolean {
  return existsSync('/.dockerenv') || process.env['SHINOBI_SUPERVISED'] === '1';
}
