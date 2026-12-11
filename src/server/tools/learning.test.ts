import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb } from '../../lib/db.js';
import { applyPendingMigrations } from '../../lib/migrations.js';
import { callChecked } from '../../lib/validate-args.js';
import { getDeadEnd, listSuggestedDeadEnds, suggestDeadEnd } from '../../models/dead_ends.js';
import { createProject } from '../../models/projects.js';
import { deadEndTools } from './dead_ends.js';
import { learningTools } from './learning.js';
import { workflowTools } from './workflow.js';

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-learning-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

const tools = [...learningTools, ...workflowTools, ...deadEndTools];
async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  return (await callChecked(tools.find((t) => t.name === name)!, args)) as T;
}
type Learned = { suggested: Array<{ id: number }>; already_known: Array<{ id: number; commit: string }>; next_action: string };
const learn = (project_id: number, findings: unknown) => call<Learned>('learn_from_history', { project_id, findings });
const hint = async (project_id: number): Promise<boolean> => /learn_from_history/.test((await call<{ next_action: string }>('agent_bootstrap', { project_id })).next_action);

const SHA = '0123456789abcdef0123456789abcdef01234567';
const finding = (commit = SHA) => ({ commit, approach: 'Read the public feed without a key', reason: 'The host blocks anonymous addresses' });

describe('learn_from_history', () => {
  it('first gives the steps, and records nothing', async () => {
    const p = createProject({ title: 'Steps' });
    const guide = await call<{ commands: string[]; steps: string[] }>('learn_from_history', { project_id: p.id });
    expect(guide.commands[0]).toMatch(/^git log /);
    // It has to run as it is in bash, PowerShell and cmd: only double quotes, no $ and no backtick or single quote.
    expect(guide.commands[0]).not.toMatch(/[$`']/);
    expect(guide.steps.join(' ')).toContain('review_dead_end');
    expect(listSuggestedDeadEnds({ projectId: p.id })).toEqual([]);
    expect(await hint(p.id)).toBe(true);
  });

  it('records what the agent found as suggestions with the commit as evidence', async () => {
    const p = createProject({ title: 'Found' });
    const r = await learn(p.id, [{ ...finding(), evidence: 'revert: the host blocks anonymous addresses', files_involved: ['src/feed.ts'] }]);
    expect(r.suggested).toHaveLength(1);
    expect(getDeadEnd(r.suggested[0]!.id)).toMatchObject({
      project_id: p.id,
      status: 'suggested',
      source: 'git_history',
      attempted_approach: 'Read the public feed without a key',
      failure_reason: 'The host blocks anonymous addresses',
      files_involved: ['src/feed.ts'],
      evidence: `Commit ${SHA}:\nrevert: the host blocks anonymous addresses`,
    });
    expect(await hint(p.id)).toBe(false);
    const confirmed = await call<{ dead: { status: string } }>('review_dead_end', { action: 'confirm', id: r.suggested[0]!.id });
    expect(confirmed.dead.status).toBe('confirmed');
  });

  it('never suggests the same commit twice, also when it is named by a shorter hash or came from the webhook', async () => {
    const p = createProject({ title: 'Twice' });
    const first = await learn(p.id, [finding()]);
    for (const again of [SHA, SHA.slice(0, 7), SHA.slice(0, 12).toUpperCase()]) {
      expect(await learn(p.id, [finding(again)]), again).toMatchObject({ suggested: [], already_known: [{ id: first.suggested[0]!.id }] });
    }
    // Same first seven characters, another commit.
    expect((await learn(p.id, [finding(`${SHA.slice(0, 7)}ffff`)])).suggested).toHaveLength(1);

    const pushed = 'feedfacefeedfacefeedfacefeedfacefeedface';
    const { dead } = suggestDeadEnd({ project_id: p.id, attempted_approach: 'x', failure_reason: 'y', source: 'git_revert', source_ref: `git_revert:acme/app@${pushed}` });
    expect(await learn(p.id, [finding(pushed.slice(0, 9))])).toMatchObject({ suggested: [], already_known: [{ id: dead.id }] });

    // Another project has its own history.
    const other = createProject({ title: 'Other' });
    expect((await learn(other.id, [finding()])).suggested).toHaveLength(1);
  });

  it('an empty list is an answer: the agent is not asked again', async () => {
    const p = createProject({ title: 'Nothing' });
    expect(await hint(p.id)).toBe(true);
    expect(await learn(p.id, [])).toMatchObject({ suggested: [] });
    expect(await hint(p.id)).toBe(false);
  });

  it('is not offered for a project that already has dead ends', async () => {
    const p = createProject({ title: 'Has some' });
    await call('log_dead_end', { project_id: p.id, attempted_approach: 'a', failure_reason: 'b' });
    expect(await hint(p.id)).toBe(false);
  });

  it('takes all findings or none', async () => {
    const p = createProject({ title: 'Invalid' });
    for (const [bad, message] of [
      [[finding(), { ...finding('abcdef1'), reason: '  ' }], /findings\[1\]\.reason/],
      [[finding('not-a-hash')], /findings\[0\]\.commit/],
      [[finding('abc')], /findings\[0\]\.commit/],
      [Array.from({ length: 16 }, (_, i) => finding(`${i}`.padStart(8, 'a'))), /at most 15/],
    ] as const) {
      await expect(learn(p.id, bad)).rejects.toThrow(message);
    }
    expect(listSuggestedDeadEnds({ projectId: p.id })).toEqual([]);
    await expect(learn(999999, [])).rejects.toThrow(/project not found/);
  });
});
