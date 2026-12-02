import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../../lib/migrations.js';
import { closeDb, getDb } from '../../lib/db.js';
import { createProject } from '../../models/projects.js';
import { getDeadEnd, logDeadEnd } from '../../models/dead_ends.js';
import { addNote } from '../../models/notes.js';
import { backfillLockPath, runEmbeddingMaintenance } from './background.js';
import { resetEmbeddingProviderCache, resolveEmbeddingProvider } from './factory.js';
import { LocalEmbeddingProvider } from './local.js';
import { backfillEmbeddings, embedText, embeddingCoverage, updateRowEmbedding } from './store.js';
import type { EmbeddingProvider } from './types.js';

/** Deterministic 4-dim vectors from word counts; `fail` makes some texts throw. */
function fakeProvider(model: string, fail: (text: string) => boolean = () => false): EmbeddingProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: 'fake',
    model,
    id: `fake:${model}`,
    dimensions: 4,
    calls,
    async embed(text: string) {
      calls.push(text);
      if (fail(text)) throw new Error('boom');
      const v = Float32Array.from([text.length, (text.match(/a/g) ?? []).length, 1, 0]);
      const n = Math.hypot(...v);
      return v.map((x) => x / n);
    },
  };
}

let tmp: string;
let projectId: number;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-embed-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  applyPendingMigrations();
  projectId = createProject({ title: 'Embeddings' }).id;
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

describe('embedText', () => {
  it('builds the same text every write path and the backfill use', () => {
    expect(embedText.decisions({ summary: 'Use X', rationale: 'because', alternatives_considered: null })).toBe('Use X\nbecause');
    expect(embedText.dead_ends({ attempted_approach: 'a' })).toBe('a');
    expect(embedText.subtasks({ title: 't', description: '' })).toBe('t');
    expect(embedText.notes({ body: 'n' })).toBe('n');
  });
});

describe('backfill', () => {
  it('embeds rows the current model has not seen, newest first, and counts coverage', async () => {
    const old = fakeProvider('v1');
    const a = logDeadEnd({ project_id: projectId, attempted_approach: 'alpha approach', failure_reason: 'failed' });
    const b = logDeadEnd({ project_id: projectId, attempted_approach: 'beta approach', failure_reason: 'failed too' });
    await updateRowEmbedding('dead_ends', a.id, embedText.dead_ends(a), old);
    addNote({ project_id: projectId, body: 'a note about caching' });

    const current = fakeProvider('v2');
    const before = embeddingCoverage(current).find((c) => c.table === 'dead_ends')!;
    expect(before).toMatchObject({ total: 2, current: 0, missing: 2 });

    const result = await backfillEmbeddings({ provider: current });
    expect(result).toMatchObject({ provider: 'fake:v2', failed: 0 });
    expect(result!.tables.dead_ends.embedded).toBe(2);
    expect(result!.tables.notes.embedded).toBe(1);
    // Newest first within a table.
    expect(current.calls.indexOf(embedText.dead_ends(b))).toBeLessThan(current.calls.indexOf(embedText.dead_ends(a)));
    expect(embeddingCoverage(current).every((c) => c.missing === 0)).toBe(true);
    const row = getDb().prepare<[number], { embedding_provider: string; embedding_dims: number }>('SELECT embedding_provider, embedding_dims FROM dead_ends WHERE id = ?').get(a.id)!;
    // Dead ends carry their recipe version, so a recipe change re-embeds them.
    expect(row).toEqual({ embedding_provider: 'fake:v2#v2', embedding_dims: 4 });

    // A vector made with the right model but the old recipe counts as missing.
    getDb().prepare("UPDATE dead_ends SET embedding_provider = 'fake:v2' WHERE id = ?").run(a.id);
    expect(embeddingCoverage(current).find((c) => c.table === 'dead_ends')!.missing).toBe(1);
    expect((await backfillEmbeddings({ provider: current, tables: ['dead_ends'] }))!.embedded).toBe(1);

    // Nothing left: a second run embeds nothing.
    expect((await backfillEmbeddings({ provider: current }))!.embedded).toBe(0);
  });

  it('counts a failing row and moves on; it stays missing for the next run', async () => {
    const bad = logDeadEnd({ project_id: projectId, attempted_approach: 'POISON row', failure_reason: 'x' });
    const p = fakeProvider('v3', (t) => t.includes('POISON'));
    const result = await backfillEmbeddings({ provider: p, tables: ['dead_ends'] });
    expect(result!.failed).toBe(1);
    expect(result!.tables.dead_ends.embedded).toBe(2);
    expect(embeddingCoverage(p).find((c) => c.table === 'dead_ends')!.missing).toBe(1);
    expect(p.calls.filter((t) => t.includes('POISON'))).toHaveLength(1);
    expect(getDeadEnd(bad.id)).not.toHaveProperty('embedding');
  });

  it('stops after failures in a row: the provider is down, every row would fail the same way', async () => {
    for (let i = 0; i < 8; i++) logDeadEnd({ project_id: projectId, attempted_approach: `down ${i}`, failure_reason: 'x' });
    const down = fakeProvider('down', () => true);
    const result = await backfillEmbeddings({ provider: down });
    expect(result!.failed).toBe(5);
    expect(result!.stopped).toMatch(/fake:down failed 5 rows in a row/);
    expect(down.calls).toHaveLength(5);
  });

  it('does nothing without a provider', async () => {
    expect(await backfillEmbeddings({ provider: null })).toBeNull();
  });
});

describe('maintenance on start-up', () => {
  it('skips when another process holds a fresh lock, and runs once it is released', async () => {
    process.env.SHINOBI_EMBED_PROVIDER = 'local';
    process.env.SHINOBI_EMBED_MODEL = 'test/never-downloaded';
    resetEmbeddingProviderCache();
    const provider = await resolveEmbeddingProvider();
    expect(provider).toBeInstanceOf(LocalEmbeddingProvider);
    // Stand in for the model so nothing is downloaded.
    const fake = fakeProvider('maint');
    Object.assign(provider!, { embed: fake.embed, id: fake.id, dimensions: 4 });

    writeFileSync(backfillLockPath(), '1 2026-01-01');
    expect(await runEmbeddingMaintenance()).toEqual({ result: null, retry: false });
    expect(existsSync(backfillLockPath())).toBe(true);

    rmSync(backfillLockPath());
    const { result, retry } = await runEmbeddingMaintenance();
    expect(retry).toBe(false);
    expect(result!.provider).toBe('fake:maint');
    expect(result!.embedded).toBeGreaterThan(0);
    expect(existsSync(backfillLockPath())).toBe(false);

    // A model that cannot load (a download that broke off): try again later.
    getDb().prepare('UPDATE notes SET embedding = NULL').run();
    Object.assign(provider!, { embed: async () => { throw new Error('download stalled'); } });
    expect(await runEmbeddingMaintenance({ warm: true })).toMatchObject({ retry: true });
    expect(existsSync(backfillLockPath())).toBe(false);

    process.env.SHINOBI_EMBED_PROVIDER = 'none';
    delete process.env.SHINOBI_EMBED_MODEL;
    resetEmbeddingProviderCache();
  });
});
