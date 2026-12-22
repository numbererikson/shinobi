import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const embedded: Array<{ table: string; id: number; text: string }> = [];
vi.mock('./embedding/store.js', async (original) => ({
  ...(await original<typeof import('./embedding/store.js')>()),
  updateRowEmbedding: async (table: string, id: number, text: string) => {
    embedded.push({ table, id, text });
    return { provider: 'fake:test', dimensions: 3 };
  },
}));

import { closeDb, getDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { listActivity } from '../models/activity.js';
import { countDraftsByStatus, createDraft, getDraft, listDrafts, purgeExpiredDrafts } from '../models/decision_drafts.js';
import { getDecision } from '../models/decisions.js';
import { getDeadEnd, suggestDeadEnd } from '../models/dead_ends.js';
import { archiveProject, createProject } from '../models/projects.js';
import { countLearned, expiresAt, forgetDecisionDraft, keepDecisionDraft, listLearned, scheduleLearnedPurge } from './learned.js';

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
  embedded.length = 0;
});

/** Make a row look `days` old. */
function age(table: 'decision_drafts' | 'dead_ends', id: number, days: number): void {
  getDb().prepare(`UPDATE ${table} SET created_at = datetime('now', ?) WHERE id = ?`).run(`-${days} days`, id);
}

describe('what waits for review', () => {
  it('lists drafts and suggested dead ends from every project, archived ones too, with the project title and when each goes away', () => {
    const web = createProject({ title: 'Web shop' });
    const old = createProject({ title: 'Old app' });
    const draft = createDraft({ project_id: web.id, summary: 'Prices in cents', rationale: 'no rounding errors', source: 'closeout' });
    suggestDeadEnd({ project_id: old.id, attempted_approach: 'Caching the whole page', failure_reason: 'stale prices', source: 'closeout' });
    archiveProject(old.id);

    const learned = listLearned();
    expect(learned.decisions.map((d) => [d.summary, d.project_title])).toContainEqual(['Prices in cents', 'Web shop']);
    expect(learned.dead_ends.map((d) => [d.attempted_approach, d.project_title])).toContainEqual(['Caching the whole page', 'Old app']);
    expect(learned.count).toBe(learned.decisions.length + learned.dead_ends.length);
    expect(countLearned()).toBe(learned.count);
    expect(learned.decisions.find((d) => d.id === draft.id)?.expires_at).toBe(expiresAt(draft.created_at, 30));
  });

  it('works out when an item goes away, in the database format', () => {
    expect(expiresAt('2026-12-01 10:00:00', 30)).toBe('2026-12-31 10:00:00');
    expect(expiresAt('2026-12-01T10:00:00Z', 1)).toBe('2026-12-02 10:00:00');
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
    expect(listActivity({ projectId: project.id }).find((a) => a.action_type === 'decision_draft_kept')).toMatchObject({
      session_id: null,
      action_details: 'SQLite over Postgres',
    });

    await expect(keepDecisionDraft(draft.id)).rejects.toThrow(/already approved/);
    expect(await keepDecisionDraft(999_999)).toBeNull();
  });

  it("a session keeps a draft with its reason; the decision stays the proposing session's", async () => {
    const project = createProject({ title: 'Reviewed keep' });
    const draft = createDraft({ project_id: project.id, session_id: 'proposer', summary: 'One worker per queue', rationale: 'jobs ran twice', source: 'closeout' });

    const kept = await keepDecisionDraft(draft.id, { summary: 'One worker for each queue' }, { sessionId: 'reviewer', reason: 'src/queue.ts starts one' });
    expect(getDecision(kept!.decisionId)).toMatchObject({ summary: 'One worker for each queue', claude_session_id: 'proposer' });
    expect(listActivity({ projectId: project.id }).find((a) => a.action_type === 'decision_draft_kept')).toMatchObject({
      session_id: 'reviewer',
      action_details: 'One worker for each queue · src/queue.ts starts one',
    });
  });

  it('forgetting a draft rejects it and takes it off the list, with the reason when a session gives one', () => {
    const project = createProject({ title: 'Forget' });
    const draft = createDraft({ project_id: project.id, summary: 'Tabs over spaces', rationale: 'taste', source: 'closeout' });

    expect(forgetDecisionDraft(draft.id, { sessionId: 'reviewer', reason: 'the formatter decides' })).toMatchObject({ status: 'rejected' });
    expect(listLearned().decisions.some((d) => d.id === draft.id)).toBe(false);
    expect(listActivity({ projectId: project.id }).find((a) => a.action_type === 'decision_draft_forgotten')).toMatchObject({
      session_id: 'reviewer',
      action_details: 'Tabs over spaces · the formatter decides',
    });
    expect(() => forgetDecisionDraft(draft.id)).toThrow(/already rejected/);
    expect(forgetDecisionDraft(999_999)).toBeNull();
  });
});

describe('what nobody reviews in 30 days', () => {
  it('stops showing and is purged; a reviewed draft stays however old it is', () => {
    const project = createProject({ title: 'Expiry' });
    const fresh = createDraft({ project_id: project.id, summary: 'Fresh', rationale: 'r', source: 'closeout' });
    const stale = createDraft({ project_id: project.id, summary: 'Stale', rationale: 'r', source: 'closeout' });
    const reviewed = createDraft({ project_id: project.id, summary: 'Reviewed long ago', rationale: 'r', source: 'closeout' });
    forgetDecisionDraft(reviewed.id);
    age('decision_drafts', stale.id, 31);
    age('decision_drafts', reviewed.id, 90);

    expect(listDrafts({ projectId: project.id }).map((d) => d.summary).sort()).toEqual(['Fresh', 'Reviewed long ago']);
    expect(countDraftsByStatus(project.id)).toEqual({ pending: 1, approved: 0, rejected: 1 });
    expect(listLearned().decisions.map((d) => d.id)).not.toContain(stale.id);

    expect(purgeExpiredDrafts()).toBeGreaterThanOrEqual(1);
    expect(getDraft(stale.id)).toBeNull();
    expect(getDraft(fresh.id)).not.toBeNull();
    expect(getDraft(reviewed.id)).toMatchObject({ status: 'rejected' });
  });

  it('the daily purge takes old drafts and old dead-end suggestions together', () => {
    const project = createProject({ title: 'Daily purge' });
    const draft = createDraft({ project_id: project.id, summary: 'Old idea', rationale: 'r', source: 'closeout' });
    const { dead } = suggestDeadEnd({ project_id: project.id, attempted_approach: 'Old attempt', failure_reason: 'r', source: 'closeout' });
    age('decision_drafts', draft.id, 31);
    age('dead_ends', dead.id, 31);

    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      scheduleLearnedPurge();
    } finally {
      stderr.mockRestore();
    }
    expect(getDraft(draft.id)).toBeNull();
    expect(getDeadEnd(dead.id)).toBeNull();
  });
});
