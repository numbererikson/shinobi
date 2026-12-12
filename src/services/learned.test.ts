import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pushed: Array<{ title: string; body: string; tag?: string; url?: string }> = [];
vi.mock('./push/web-push.js', async (original) => ({
  ...(await original<typeof import('./push/web-push.js')>()),
  sendPushSafe: async (n: { title: string; body: string; tag?: string; url?: string }) => {
    pushed.push(n);
    return { total: 1, succeeded: 1, failed: 0, pruned_endpoints: [], error: null };
  },
}));
const embedded: Array<{ table: string; id: number; text: string }> = [];
vi.mock('./embedding/store.js', async (original) => ({
  ...(await original<typeof import('./embedding/store.js')>()),
  updateRowEmbedding: async (table: string, id: number, text: string) => {
    embedded.push({ table, id, text });
    return { provider: 'fake:test', dimensions: 3 };
  },
}));

import { closeDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { listActivity } from '../models/activity.js';
import { createDraft, getDraft } from '../models/decision_drafts.js';
import { getDecision } from '../models/decisions.js';
import { suggestDeadEnd } from '../models/dead_ends.js';
import { archiveProject, createProject } from '../models/projects.js';
import { countLearned, forgetDecisionDraft, keepDecisionDraft, listLearned, notifyLearned } from './learned.js';

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-learned-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  applyPendingMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  pushed.length = 0;
  embedded.length = 0;
});

describe('what waits to be kept or forgotten', () => {
  it('lists drafts and suggested dead ends from every project, archived ones too, with the project title', () => {
    const web = createProject({ title: 'Web shop' });
    const old = createProject({ title: 'Old app' });
    createDraft({ project_id: web.id, summary: 'Prices in cents', rationale: 'no rounding errors', source: 'closeout' });
    suggestDeadEnd({ project_id: old.id, attempted_approach: 'Caching the whole page', failure_reason: 'stale prices', source: 'closeout' });
    archiveProject(old.id);

    const learned = listLearned();
    expect(learned.decisions.map((d) => [d.summary, d.project_title])).toContainEqual(['Prices in cents', 'Web shop']);
    expect(learned.dead_ends.map((d) => [d.attempted_approach, d.project_title])).toContainEqual(['Caching the whole page', 'Old app']);
    expect(learned.count).toBe(learned.decisions.length + learned.dead_ends.length);
    expect(countLearned()).toBe(learned.count);
  });

  it('keeping a draft makes it a decision that is embedded at once; it cannot be kept twice', async () => {
    const project = createProject({ title: 'Keep' });
    const draft = createDraft({ project_id: project.id, kind: 'tradeoff', summary: 'SQLite over Postgres', rationale: 'one file to back up', source: 'closeout' });
    const before = countLearned();

    const kept = await keepDecisionDraft(draft.id);
    const decision = getDecision(kept!.decisionId)!;
    expect(decision).toMatchObject({ project_id: project.id, kind: 'tradeoff', summary: 'SQLite over Postgres', rationale: 'one file to back up' });
    expect(embedded).toEqual([{ table: 'decisions', id: decision.id, text: expect.stringContaining('SQLite over Postgres') }]);
    expect(getDraft(draft.id)).toMatchObject({ status: 'approved', approved_decision_id: decision.id });
    expect(countLearned()).toBe(before - 1);
    expect(listActivity({ projectId: project.id }).map((a) => a.action_type)).toContain('decision_draft_kept');

    await expect(keepDecisionDraft(draft.id)).rejects.toThrow(/already approved/);
    expect(await keepDecisionDraft(999_999)).toBeNull();
  });

  it('forgetting a draft rejects it and takes it off the list', () => {
    const project = createProject({ title: 'Forget' });
    const draft = createDraft({ project_id: project.id, summary: 'Tabs over spaces', rationale: 'taste', source: 'closeout' });

    expect(forgetDecisionDraft(draft.id)).toMatchObject({ status: 'rejected' });
    expect(listLearned().decisions.some((d) => d.id === draft.id)).toBe(false);
    expect(listActivity({ projectId: project.id }).map((a) => a.action_type)).toContain('decision_draft_forgotten');
    expect(() => forgetDecisionDraft(draft.id)).toThrow(/already rejected/);
    expect(forgetDecisionDraft(999_999)).toBeNull();
  });
});

describe('the notification', () => {
  it('is one for everything a session left, and opens the Learned page', async () => {
    await notifyLearned({ id: 7, title: 'Web shop' }, ['Prices in cents', 'Caching the\nwhole page']);
    expect(pushed).toEqual([{ title: '2 things to keep or forget', body: 'Web shop: Prices in cents · Caching the whole page', tag: 'learned-7', url: '/learned' }]);

    await notifyLearned({ id: 7, title: 'Web shop' }, ['x'.repeat(400)]);
    expect(pushed[1]!.title).toBe('1 thing to keep or forget');
    expect(pushed[1]!.body).toHaveLength(300);
    expect(pushed[1]!.body.endsWith('…')).toBe(true);
  });

  it('is not sent when nothing waits', async () => {
    expect(await notifyLearned({ id: 7, title: 'Web shop' }, [])).toBeNull();
    expect(pushed).toEqual([]);
  });
});
