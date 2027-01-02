// Plugins written by an agent, waiting for the owner.
//
// An agent may hold a token that only opens the MCP endpoint, and what it
// writes may have been put into its head by something it read. So a proposal
// is text and nothing more: the code is checked for syntax, kept, and shown.
// It runs only after the owner installed it on the Plugins page, and what is
// installed is exactly what the owner was shown (its SHA-256 comes back with
// the click).

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDb } from '../../lib/db.js';
import { removePluginWish } from '../../models/plugin_wishes.js';
import { agentPluginCode, fileNameTaken, installAgentPlugin, type PluginFile } from './files.js';

export const MAX_PROPOSAL_BYTES = 200 * 1024;
const MAX_TITLE = 60;
const MAX_DESCRIPTION = 600;
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_NAME = 40;

export interface ProposalRow {
  id: number;
  file: string;
  title: string;
  description: string;
  code: string;
  sha256: string;
  created_at: string;
}

export interface PluginTouches {
  /** Tools it registers. */
  tools: string[];
  /** What else the code does, in plain words; `careful` marks what deserves a second look. */
  notes: Array<{ text: string; careful: boolean }>;
}

export interface PluginProposal extends ProposalRow, PluginTouches {
  /** An earlier version of it is installed: installing this one replaces it. */
  replaces: boolean;
}

/** `price-watch` → `shinobi-plugin-price-watch.mjs`. */
export function proposalFileName(name: string): string {
  if (!NAME.test(name) || name.length > MAX_NAME) {
    throw new Error(`name must be at most ${MAX_NAME} lowercase letters, digits and single dashes, starting with a letter (for example "price-watch")`);
  }
  return `shinobi-plugin-${name}.mjs`;
}

/** The modules a file imports by a literal name. */
export function importedModules(code: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /^[ \t]*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm,
    /^[ \t]*import\s*['"]([^'"]+)['"]/gm,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) for (const m of code.matchAll(pattern)) found.add(m[1]!);
  return [...found];
}

/** Why Node cannot parse the code as a module, or null. Parsing is all that happens: `--check` does not run it. */
async function syntaxError(code: string): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), 'shinobi-proposal-'));
  const file = join(dir, 'plugin.mjs');
  try {
    writeFileSync(file, code, 'utf8');
    return await new Promise<string | null>((resolve) => {
      execFile(process.execPath, ['--check', file], { timeout: 10_000, env: { ...process.env, NODE_OPTIONS: '' } }, (err, _stdout, stderr) => {
        if (!err) return resolve(null);
        const text = String(stderr).split(file).join('plugin.mjs').split('\n');
        const where = /plugin\.mjs:(\d+)/.exec(text.join('\n'))?.[1];
        const what = text.find((line) => /^\w*Error\b/.test(line)) ?? 'the file cannot be parsed';
        resolve(where ? `line ${where}: ${what}` : what);
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function problemWith(code: string): Promise<string | null> {
  if (Buffer.byteLength(code, 'utf8') > MAX_PROPOSAL_BYTES) return `the code is larger than ${MAX_PROPOSAL_BYTES / 1024} kB`;
  if (!/\bexport\s+default\b|\bexport\s+(?:async\s+)?function\s+register\b|\bexport\s*\{[^}]*\b(?:default|register)\b/.test(code)) {
    return 'the code has no "export default function register(registry, api)"';
  }
  const syntax = await syntaxError(code);
  if (syntax) return `the code does not parse: ${syntax}`;
  const foreign = importedModules(code).filter((m) => !isBuiltin(m));
  if (foreign.length > 0) {
    return `the code imports ${foreign.map((m) => `"${m}"`).join(', ')}: a plugin is one file, so it can use Node's own modules and fetch, nothing else`;
  }
  return null;
}

/**
 * What the code appears to do, for the owner to see at a glance. Read from
 * the text, so it is a hint: code that means to hide something can.
 */
export function whatItTouches(code: string): PluginTouches {
  const modules = new Set(importedModules(code).map((m) => m.replace(/^node:/, '')));
  const uses = (...names: string[]): boolean => names.some((n) => modules.has(n));
  const notes: PluginTouches['notes'] = [];
  const note = (careful: boolean, text: string): void => void notes.push({ text, careful });

  if (uses('child_process', 'cluster', 'worker_threads') || /\brequire\s*\(/.test(code)) note(true, 'Can start other programs on the server.');
  if (/\beval\s*\(|\bnew\s+Function\b|\bimport\(\s*[^'"\s)]/.test(code) || uses('vm')) note(true, 'Builds code and runs it.');
  if (uses('fs', 'fs/promises')) note(true, 'Reads or writes files on the server.');
  if (uses('sqlite')) note(true, 'Opens a database file.');
  if (/\bprocess\s*(?:\.|\[\s*['"])env\b/.test(code)) note(true, "Reads Shinobi's own settings (the server's environment), which can hold passwords and keys.");
  const hosts = [...new Set([...code.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]!.toLowerCase()))].filter((h) => h !== 'www.w3.org');
  if (/\bfetch\s*\(|\bWebSocket\b/.test(code) || uses('http', 'https', 'net', 'tls', 'dgram', 'http2')) {
    note(false, hosts.length > 0 ? `Goes online: ${hosts.slice(0, 6).join(', ')}${hosts.length > 6 ? ' and others' : ''}.` : 'Goes online, to an address that is not written in the code.');
  }
  if (/\.schedule\s*\(/.test(code)) note(false, 'Runs by itself on a schedule.');
  if (/\.notify\s*\(/.test(code)) note(false, 'Sends notifications to your devices.');
  if (/\.brief\s*\(/.test(code)) note(false, 'Adds lines to the morning brief.');
  if (/\.registerPage\s*\(/.test(code)) note(false, 'Adds a page to the dashboard.');
  if (/\.registerSettings\s*\(/.test(code)) note(false, 'Asks you for settings of its own on the Plugins page.');
  const tools = [...new Set([...code.matchAll(/\bname\s*:\s*['"`](plugin_[a-z][a-z0-9_]*)['"`]/g)].map((m) => m[1]!))];
  return { tools, notes };
}

function decorate(row: ProposalRow): PluginProposal {
  return { ...row, ...whatItTouches(row.code), replaces: agentPluginCode(row.file) !== null };
}

function byId(id: number): ProposalRow | undefined {
  return getDb().prepare<[number], ProposalRow>('SELECT * FROM plugin_proposals WHERE id = ?').get(id);
}

/**
 * Keep a plugin for the owner to look at. `updated`: it took the place of one
 * that was still waiting. `wishId`: the owner's wish it fulfils, which then
 * waits no longer.
 */
export async function proposePlugin(input: { name: string; title: string; description: string; code: string; wishId?: number }): Promise<{ proposal: PluginProposal; updated: boolean }> {
  const file = proposalFileName(input.name);
  const title = input.title.trim();
  const description = input.description.trim();
  if (!title || title.length > MAX_TITLE) throw new Error(`title must be 1 to ${MAX_TITLE} characters`);
  if (!description || description.length > MAX_DESCRIPTION) throw new Error(`description must be 1 to ${MAX_DESCRIPTION} characters`);
  if (fileNameTaken(file)) throw new Error(`a plugin named "${input.name}" is installed and was not written this way: choose another name`);
  const code = input.code.replace(/\r\n/g, '\n');
  const problem = await problemWith(code);
  if (problem) throw new Error(problem);
  const sha256 = createHash('sha256').update(code, 'utf8').digest('hex');
  const db = getDb();
  return db.transaction(() => {
    // A new row, so a page that still shows the earlier one cannot install this one by its id.
    const updated = db.prepare('DELETE FROM plugin_proposals WHERE file = ?').run(file).changes > 0;
    const { lastInsertRowid } = db
      .prepare('INSERT INTO plugin_proposals (file, title, description, code, sha256) VALUES (?, ?, ?, ?, ?)')
      .run(file, title, description, code, sha256);
    if (input.wishId !== undefined) removePluginWish(input.wishId);
    return { proposal: decorate(byId(Number(lastInsertRowid))!), updated };
  })();
}

export function listProposals(): PluginProposal[] {
  return getDb().prepare<[], ProposalRow>('SELECT * FROM plugin_proposals ORDER BY id DESC').all().map(decorate);
}

/** Install what the owner looked at: `sha256` is the hash of the code the page showed. */
export function installProposal(id: number, sha256: string): PluginFile {
  const row = byId(id);
  if (!row) throw new Error('this proposal is gone: it was changed, installed or dismissed. Look at the list again.');
  if (row.sha256 !== sha256) throw new Error('the code is not the one you were shown. Look at it again.');
  const installed = installAgentPlugin(row.file, row.code);
  getDb().prepare('DELETE FROM plugin_proposals WHERE id = ?').run(id);
  return installed;
}

export function dismissProposal(id: number): ProposalRow | null {
  const row = byId(id);
  if (!row) return null;
  getDb().prepare('DELETE FROM plugin_proposals WHERE id = ?').run(id);
  return row;
}

/** The code an agent wrote under this name: the proposal that waits, else the installed file. */
export function writtenCode(name: string): string | null {
  const file = proposalFileName(name);
  const waiting = getDb().prepare<[string], { code: string }>('SELECT code FROM plugin_proposals WHERE file = ?').get(file);
  return waiting?.code ?? agentPluginCode(file);
}
