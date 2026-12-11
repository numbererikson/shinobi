import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../../lib/migrations.js';
import { closeDb, getDb } from '../../lib/db.js';
import { createProject } from '../../models/projects.js';
import { logDeadEnd, setDeadEndObsolete, suggestDeadEnd } from '../../models/dead_ends.js';
import { backfillEmbeddings } from '../embedding/store.js';
import type { EmbeddingProvider } from '../embedding/types.js';
import { deadEndsToWarnOf, findDeadEnds, SUGGESTED_WEIGHT, WEIGHTS } from './find.js';

// Words map to topics, so "iframe" and "embed video" mean the same thing even
// without a shared word, the way a real model relates them (also across languages).
const TOPICS: Record<string, number> = { youtube: 0, iframe: 0, video: 0, embed: 0, videa: 0, node: 1, docker: 1, slika: 1, image: 1, push: 2, safari: 2 };
const provider: EmbeddingProvider = {
  name: 'topics',
  model: 't1',
  id: 'topics:t1',
  dimensions: 4,
  scores: { match: 0.5, recall: 0.4, warn: 0.9 },
  async embed(text: string) {
    // Only topic words count; a text without any lands on its own axis.
    const v = new Float32Array(4);
    for (const w of text.toLowerCase().split(/[^\p{L}]+/u)) if (TOPICS[w] !== undefined) v[TOPICS[w]!] += 1;
    if (!v.some((x) => x > 0)) v[3] = 1;
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  },
};

let tmp: string;
let projectId: number;
const ids: Record<string, number> = {};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-find-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
  projectId = createProject({ title: 'Find' }).id;
  ids.iframe = logDeadEnd({ project_id: projectId, attempted_approach: 'iframe youtube player', failure_reason: 'blocked by csp', files_involved: ['src/page.tsx'] }).id;
  ids.docker = logDeadEnd({ project_id: projectId, attempted_approach: 'docker node image bump', failure_reason: 'no prebuild' }).id;
  ids.push = logDeadEnd({ project_id: projectId, attempted_approach: 'push on safari', failure_reason: 'no permission prompt' }).id;
  ids.old = logDeadEnd({ project_id: projectId, attempted_approach: 'embed video in an old way', failure_reason: 'superseded' }).id;
  setDeadEndObsolete(ids.old, true, 'fixed upstream');
  // Mostly about docker, a little about video: just above the cut-off for a video query.
  ids.mixed = logDeadEnd({ project_id: projectId, attempted_approach: 'video video docker docker docker', failure_reason: '' }).id;
  await backfillEmbeddings({ provider });
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

describe('findDeadEnds', () => {
  it('finds a failure by meaning when no word is shared (here: Croatian vs English)', async () => {
    const r = await findDeadEnds({ approach: 'ugradi videa', projectId, provider });
    expect(r.mode).toBe('hybrid');
    expect(r.provider).toBe('topics:t1');
    expect(r.matches.map((m) => m.id)).toEqual([ids.iframe]);
    expect(r.matches[0]!.signals.semantic).toBeGreaterThan(0);
    expect(r.matches[0]!.signals.fulltext).toBeUndefined();
    expect(r.matches[0]).not.toHaveProperty('embedding');
  });

  it('ranks a failure found by meaning, words and files above one found by fewer signals', async () => {
    const r = await findDeadEnds({ approach: 'youtube iframe', files: ['src/page.tsx'], projectId, provider });
    const top = r.matches[0]!;
    expect(top.id).toBe(ids.iframe);
    expect(top.signals).toMatchObject({ files: 1 });
    expect(top.signals.semantic).toBeGreaterThan(0);
    expect(top.signals.fulltext).toBe(1);
    expect(top.score).toBeGreaterThan(0.9);
  });

  it('keeps obsolete failures out unless asked, and respects the cut-off', async () => {
    expect((await findDeadEnds({ approach: 'embed video', projectId, provider })).matches.map((m) => m.id)).not.toContain(ids.old);
    expect((await findDeadEnds({ approach: 'embed video', projectId, provider, includeObsolete: true })).matches.map((m) => m.id)).toContain(ids.old);
    expect((await findDeadEnds({ approach: 'ugradi videa', projectId, provider, scoreThreshold: 1.01 })).matches).toEqual([]);
  });

  it('without a provider searches words and files, ranked the same way', async () => {
    const r = await findDeadEnds({ approach: 'docker image', files: ['src/page.tsx'], projectId, provider: null });
    expect(r.mode).toBe('fulltext');
    expect(r.provider).toBeNull();
    expect(new Set(r.matches.map((m) => m.id))).toEqual(new Set([ids.docker, ids.iframe]));
    expect(r.matches.every((m) => m.signals.semantic === undefined)).toBe(true);
  });

  it('drops weak matches next to a strong one', async () => {
    const [q, mixed] = await Promise.all([provider.embed('ugradi videa'), provider.embed('video video docker docker docker')]);
    const cosine = q.reduce((s, x, i) => s + x * mixed[i]!, 0);
    expect(cosine).toBeGreaterThan(provider.scores!.match);
    const r = await findDeadEnds({ approach: 'ugradi videa', projectId, provider });
    expect(r.matches.map((m) => m.id)).toEqual([ids.iframe]);
    // On its own the same entry is a match.
    const alone = await findDeadEnds({ approach: 'video docker', projectId, provider });
    expect(alone.matches.map((m) => m.id)).toContain(ids.mixed);
  });

  it('weighs newer failures a little more', async () => {
    getDb().prepare("UPDATE dead_ends SET created_at = datetime('now', '-3 years') WHERE id = ?").run(ids.push);
    const r = await findDeadEnds({ approach: 'push safari', projectId, provider: null });
    expect(r.matches[0]!.signals.recency).toBeLessThan(0.1);
  });
});

describe('warning unasked', () => {
  const warned = async (text: string, p: EmbeddingProvider | null = provider) => (await deadEndsToWarnOf(text, { provider: p })).map((d) => d.id);

  it('goes by meaning, for a close match only', async () => {
    expect(await warned('ugradi videa')).toEqual([ids.iframe]); // no shared word; the obsolete one stays out
    // About three things at once: near enough to answer a question, not to interrupt.
    const asked = await findDeadEnds({ approach: 'video docker push', projectId, provider });
    expect(asked.matches.length).toBeGreaterThan(0);
    expect(await warned('video docker push')).toEqual([]);
    expect(await warned('sounds good, go on')).toEqual([]);
  });

  it('leaves out a suggestion nobody confirmed', async () => {
    const { dead } = suggestDeadEnd({ project_id: projectId, attempted_approach: 'iframe video', failure_reason: 'x', source: 'closeout' });
    await backfillEmbeddings({ provider });
    expect(await warned('ugradi videa')).toEqual([ids.iframe]);
    getDb().prepare('DELETE FROM dead_ends WHERE id = ?').run(dead.id);
  });

  it('goes by words when there is no model, and is silent when the model fails', async () => {
    expect(await warned('docker image bump', null)).toEqual([ids.docker]);
    expect(await warned('ugradi videa', null)).toEqual([]);
    const broken: EmbeddingProvider = { ...provider, embed: async () => Promise.reject(new Error('model unavailable')) };
    expect(await warned('docker node image bump', broken)).toEqual([]);
  });
});

describe('suggested dead ends in the ranking', () => {
  it('count half next to an equal confirmed one, and expired ones drop out', async () => {
    const confirmed = logDeadEnd({ project_id: projectId, attempted_approach: 'safari push permission', failure_reason: 'x' });
    const { dead: suggested } = suggestDeadEnd({ project_id: projectId, attempted_approach: 'safari push permission', failure_reason: 'y', source: 'closeout' });
    await backfillEmbeddings({ provider });
    const r = await findDeadEnds({ approach: 'safari push', projectId, provider });
    const c = r.matches.find((m) => m.id === confirmed.id)!;
    const s = r.matches.find((m) => m.id === suggested.id)!;
    expect(s.status).toBe('suggested');
    const sum = (m: typeof s) => Object.entries(m.signals).reduce((t, [k, v]) => t + WEIGHTS[k as keyof typeof WEIGHTS] * (v ?? 0), 0);
    expect(s.score).toBeCloseTo(sum(s) * SUGGESTED_WEIGHT, 2);
    expect(c.score).toBeCloseTo(sum(c), 2);
    expect(s.score).toBeLessThan(c.score);
    expect((await findDeadEnds({ approach: 'safari push', projectId, provider, confirmedOnly: true })).matches.map((m) => m.id)).not.toContain(suggested.id);

    getDb().prepare("UPDATE dead_ends SET created_at = datetime('now', '-40 days') WHERE id = ?").run(suggested.id);
    expect((await findDeadEnds({ approach: 'safari push', projectId, provider })).matches.map((m) => m.id)).not.toContain(suggested.id);
  });
});
