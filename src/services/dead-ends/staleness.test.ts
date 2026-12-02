import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../../lib/migrations.js';
import { closeDb } from '../../lib/db.js';
import { createProject } from '../../models/projects.js';
import { getDeadEnd, listStaleDeadEnds, logDeadEnd } from '../../models/dead_ends.js';
import { findDeadEnds, STALE_WEIGHT } from './find.js';
import { checkPushForStaleness } from './staleness.js';
import { reviewDeadEnd } from './suggest.js';
import type { ManifestFetcher } from './dependencies.js';

let tmp: string;
let projectId: number;

const manifests = (files: Record<string, unknown>): ManifestFetcher & { calls: string[] } => {
  const calls: string[] = [];
  const f = async (_repo: string, sha: string, path: string): Promise<string | null> => {
    calls.push(`${path}@${sha}`);
    return path in files ? JSON.stringify(files[path]) : null;
  };
  return Object.assign(f, { calls });
};

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-stale-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
  projectId = createProject({ title: 'Stale' }).id;
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

describe('staleness from a push', () => {
  it('flags a dead end when a recorded dependency changes version, and not when it stays', async () => {
    const node25 = logDeadEnd({
      project_id: projectId,
      attempted_approach: 'Bump the base image to node 25',
      failure_reason: 'no prebuilt binary',
      dependencies: [{ name: 'better-sqlite3', spec: '^11.0.0' }],
    });
    const other = logDeadEnd({ project_id: projectId, attempted_approach: 'x', failure_reason: 'y', dependencies: [{ name: 'hono', spec: '^4.6.0' }] });
    const fetcher = manifests({ 'package.json': { dependencies: { 'better-sqlite3': '^12.1.0', hono: '^4.6.0' } } });

    const r = await checkPushForStaleness({ repo: 'o/r', projectId, sha: 'abc1234def', commits: [{ modified: ['package.json', 'README.md'] }] }, fetcher);
    expect(fetcher.calls).toEqual(['package.json@abc1234def']);
    expect(r).toMatchObject({ stale: [node25.id], manifests: ['package.json'] });
    const flagged = getDeadEnd(node25.id)!;
    expect(flagged.stale_reason).toBe('Changed since this was recorded: better-sqlite3 ^11.0.0 → ^12.1.0 (abc1234).');
    expect(flagged.stale_changes).toEqual([{ name: 'better-sqlite3', from: '^11.0.0', to: ['^12.1.0'] }]);
    expect(getDeadEnd(other.id)!.stale_at).toBeNull();
    expect(listStaleDeadEnds({ projectId }).map((d) => d.id)).toEqual([node25.id]);

    // It still warns, a little below an equal dead end.
    const found = await findDeadEnds({ approach: 'base image node', projectId, provider: null });
    expect(found.matches.find((m) => m.id === node25.id)!.score).toBeCloseTo(0.3 * STALE_WEIGHT, 1);

    // Still applies: the flag goes, the recorded version moves to the new one.
    const kept = await reviewDeadEnd(node25.id, 'still_applies');
    expect(kept.dead).toMatchObject({ stale_at: null, stale_reason: null, dependencies: [{ name: 'better-sqlite3', spec: '^12.1.0' }] });
    await expect(reviewDeadEnd(node25.id, 'still_applies')).rejects.toThrow(/not flagged/);
  });

  it('takes a missing version from the first manifest, and skips manifests nobody depends on', async () => {
    const d = logDeadEnd({ project_id: projectId, attempted_approach: 'php thing', failure_reason: 'z', dependencies: [{ name: 'php', spec: null }] });
    const fetcher = manifests({ 'composer.json': { require: { php: '^8.3' } } });
    const r = await checkPushForStaleness({ repo: 'o/r', projectId, sha: 'sha1', commits: [{ modified: ['composer.json'] }] }, fetcher);
    expect(r.stale).not.toContain(d.id);
    expect(getDeadEnd(d.id)!.dependencies).toEqual([{ name: 'php', spec: '^8.3' }]);

    await checkPushForStaleness({ repo: 'o/r', projectId, sha: 'sha2', commits: [{ modified: ['composer.json'] }] }, manifests({ 'composer.json': { require: { php: '^8.4' } } }));
    expect(getDeadEnd(d.id)!.stale_reason).toMatch(/php \^8\.3 → \^8\.4/);
    await expect(reviewDeadEnd(d.id, 'obsolete')).rejects.toThrow(/reason is required/);
    const gone = await reviewDeadEnd(d.id, 'obsolete', { reason: 'fixed in php 8.4' });
    expect(gone.dead).toMatchObject({ obsolete_reason: 'fixed in php 8.4' });
    expect(listStaleDeadEnds({ projectId }).map((x) => x.id)).not.toContain(d.id);
  });

  it('counts edits to its files, and flags it when one of its files is deleted', async () => {
    const d = logDeadEnd({ project_id: projectId, attempted_approach: 'cache in redis', failure_reason: 'q', files_involved: ['src/cache.ts', 'src/redis.ts'] });
    const none = manifests({});
    await checkPushForStaleness({ repo: 'o/r', projectId, sha: 's1', commits: [{ modified: ['src/cache.ts'] }, { modified: ['src/redis.ts'] }] }, none);
    expect(getDeadEnd(d.id)).toMatchObject({ files_changed: 1, stale_at: null });
    expect(none.calls).toEqual([]); // no dead end with dependencies: manifests are not read

    // Removed and added back in the same push is not a deletion.
    await checkPushForStaleness({ repo: 'o/r', projectId, sha: 's2', commits: [{ removed: ['src/cache.ts'] }, { added: ['src/cache.ts'] }] }, none);
    expect(getDeadEnd(d.id)!.stale_at).toBeNull();
    await checkPushForStaleness({ repo: 'o/r', projectId, sha: 's3abcdef', commits: [{ removed: ['src/redis.ts'] }] }, none);
    expect(getDeadEnd(d.id)!.stale_reason).toBe('Changed since this was recorded: src/redis.ts was deleted (s3abcde).');
  });
});
