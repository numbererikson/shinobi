// What a dead end depends on (`better-sqlite3@^11.0.0`, `node@22`, `php@^8.3`)
// and reading those versions from a repository's manifests. Supported:
// npm (package.json) and Composer (composer.json). Another ecosystem is one
// more entry in MANIFESTS.

import { basename } from 'node:path';
import { readEnvFile } from '../../dashboard/settings-store.js';
import type { DeadEndDependency } from '../../models/dead_ends.js';

/** Version or range as written (`^11.0.0`, `22`); spec null = not known yet, taken from the next manifest. */
export type Dependency = DeadEndDependency;

/** `name@spec` → Dependency. Scoped npm names keep their leading `@` (`@scope/pkg@^1`). */
export function parseDependency(raw: string): Dependency {
  const s = raw.trim();
  if (!s) throw new Error('empty dependency');
  const at = s.indexOf('@', 1);
  const name = (at === -1 ? s : s.slice(0, at)).trim().toLowerCase();
  const spec = at === -1 ? null : s.slice(at + 1).trim() || null;
  if (!/^@?[a-z0-9][a-z0-9._\-/]*$/i.test(name)) throw new Error(`not a dependency name: ${raw}`);
  return { name, spec };
}

export const formatDependency = (d: Dependency): string => (d.spec ? `${d.name}@${d.spec}` : d.name);

type Parser = (json: Record<string, unknown>) => Map<string, string>;

const section = (json: Record<string, unknown>, key: string): [string, string][] => {
  const v = json[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  return Object.entries(v as Record<string, unknown>).flatMap(([k, spec]) => (typeof spec === 'string' ? [[k.toLowerCase(), spec.trim()] as [string, string]] : []));
};

const MANIFESTS: Record<string, Parser> = {
  // npm: every dependency kind, plus the Node version from engines as `node`.
  'package.json': (json) =>
    new Map([
      ...section(json, 'dependencies'),
      ...section(json, 'devDependencies'),
      ...section(json, 'peerDependencies'),
      ...section(json, 'optionalDependencies'),
      ...section(json, 'engines').filter(([k]) => k === 'node'),
    ]),
  // Composer: require (which also holds `php` and `ext-*`) and require-dev.
  'composer.json': (json) => new Map([...section(json, 'require'), ...section(json, 'require-dev')]),
};

/** A manifest Shinobi reads, outside vendored dependency folders. */
export function isManifestPath(path: string): boolean {
  return basename(path) in MANIFESTS && !/(^|\/)(node_modules|vendor)\//.test(path);
}

/** Name → declared version of every dependency in a manifest; empty when it cannot be parsed. */
export function manifestDependencies(path: string, content: string): Map<string, string> {
  const parse = MANIFESTS[basename(path)];
  if (!parse) return new Map();
  try {
    const json = JSON.parse(content) as unknown;
    return json && typeof json === 'object' && !Array.isArray(json) ? parse(json as Record<string, unknown>) : new Map();
  } catch {
    return new Map();
  }
}

export type ManifestFetcher = (repo: string, sha: string, path: string) => Promise<string | null>;

const FETCH_TIMEOUT_MS = 10_000;

/**
 * A manifest's content at a commit. With SHINOBI_GITHUB_TOKEN set it goes
 * through the API (private repositories too); without it, raw.githubusercontent
 * (public repositories). Null when it cannot be read.
 */
export const fetchManifest: ManifestFetcher = async (repo, sha, path) => {
  const token = readEnvFile().values['SHINOBI_GITHUB_TOKEN'] ?? process.env['SHINOBI_GITHUB_TOKEN'];
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const url = token
    ? `https://api.github.com/repos/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(sha)}`
    : `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(sha)}/${encodedPath}`;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw+json' } : {};
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) {
      process.stderr.write(`shinobi: could not read ${repo}/${path}@${sha.slice(0, 7)}: HTTP ${res.status}\n`);
      return null;
    }
    return await res.text();
  } catch (err) {
    process.stderr.write(`shinobi: could not read ${repo}/${path}@${sha.slice(0, 7)}: ${err instanceof Error ? err.message : String(err)}\n`);
    return null;
  }
};
