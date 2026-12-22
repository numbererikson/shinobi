import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// session_closeout sends no push: one would be recorded here, never sent.
const pushed: Array<{ title: string; body: string; tag?: string; url?: string }> = [];
vi.mock('../../services/push/web-push.js', async (original) => ({
  ...(await original<typeof import('../../services/push/web-push.js')>()),
  sendPushSafe: async (n: { title: string; body: string; tag?: string; url?: string }) => {
    pushed.push(n);
    return { total: 1, succeeded: 1, failed: 0, pruned_endpoints: [], error: null };
  },
}));

import { applyPendingMigrations } from '../../lib/migrations.js';
import { listLearned } from '../../services/learned.js';
import { listActivity } from '../../models/activity.js';
import { closeDb } from '../../lib/db.js';
import { getBoolean, getNumber, getNumberArray, getObject, getString, getStringArray, requireNumber, requireString } from './args.js';
import { getTool, registerBuiltins } from './index.js';
import { deadEndWarnings, getDeadEnd, markDeadEndStale } from '../../models/dead_ends.js';

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-tools-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  // Keep recall/embedding on the local fulltext path: no provider probing.
  process.env.SHINOBI_EMBED_PROVIDER = 'none';
  applyPendingMigrations();
  registerBuiltins();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_EMBED_PROVIDER;
});

async function call<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const tool = getTool(name);
  if (!tool) throw new Error(`no tool ${name}`);
  return (await tool.handler(args)) as T;
}

describe('argument helpers', () => {
  it('validate types and required values', () => {
    expect(getString({ a: 'x' }, 'a')).toBe('x');
    expect(getString({ a: null }, 'a')).toBeUndefined();
    expect(() => getString({ a: 1 }, 'a')).toThrow(/must be a string/);
    expect(() => requireString({ a: '' }, 'a')).toThrow(/Missing required argument: a/);

    expect(getNumber({ n: 5 }, 'n')).toBe(5);
    expect(getNumber({ n: '7' }, 'n')).toBe(7);
    expect(() => getNumber({ n: 'seven' }, 'n')).toThrow(/must be a number/);
    expect(() => getNumber({ n: Number.NaN }, 'n')).toThrow(/must be a number/);
    expect(() => requireNumber({}, 'n')).toThrow(/Missing required argument: n/);

    expect(getBoolean({ b: true }, 'b')).toBe(true);
    expect(getBoolean({ b: 'false' }, 'b')).toBe(false);
    expect(() => getBoolean({ b: 'yes' }, 'b')).toThrow(/must be a boolean/);

    expect(getStringArray({ s: ['a', 'b'] }, 's')).toEqual(['a', 'b']);
    expect(() => getStringArray({ s: 'a' }, 's')).toThrow(/array of strings/);
    expect(() => getStringArray({ s: ['a', 1] }, 's')).toThrow(/strings only/);
    expect(getNumberArray({ n: [1, 2] }, 'n')).toEqual([1, 2]);
    expect(() => getNumberArray({ n: [1, '2'] }, 'n')).toThrow(/numbers only/);

    expect(getObject({ o: { k: 1 } }, 'o')).toEqual({ k: 1 });
    expect(() => getObject({ o: [] }, 'o')).toThrow(/must be an object/);
  });
});

describe('project tools', () => {
  it('create → update → archive → unarchive → delete, with validation errors', async () => {
    await expect(call('create_project', {})).rejects.toThrow(/Missing required argument: title/);
    const p = await call<{ id: number; status: string }>('create_project', { title: 'Tools test', priority: 'high' });
    expect(p.status).toBe('todo');

    const updated = await call<{ status: string }>('update_project', { project_id: p.id, status: 'in_progress' });
    expect(updated.status).toBe('in_progress');

    await call('archive_project', { project_id: p.id });
    const visible = await call<{ id: number }[]>('list_projects', {});
    expect(visible.some((x) => x.id === p.id)).toBe(false);
    const all = await call<{ id: number }[]>('list_projects', { include_archived: true });
    expect(all.some((x) => x.id === p.id)).toBe(true);
    await call('unarchive_project', { project_id: p.id });
    expect((await call<{ id: number }[]>('list_projects', {})).some((x) => x.id === p.id)).toBe(true);

    await call('delete_project', { project_id: p.id });
    expect(await call('get_project', { project_id: p.id })).toBeNull();
  });
});

describe('agent_bootstrap / session_closeout', () => {
  it('selects and claims the next task, flags a stale summary, and closeout refreshes it', async () => {
    const p = await call<{ id: number }>('create_project', { title: 'Workflow test' });
    const t1 = await call<{ id: number }>('create_task', { project_id: p.id, title: 'First task', priority: 'urgent' });
    await call('create_task', { project_id: p.id, title: 'Second task', priority: 'low' });

    const boot = await call<{ task: { id: number } | null; summary_stale: boolean; recent_summary: unknown }>('agent_bootstrap', { project_id: p.id });
    expect(boot.task?.id).toBe(t1.id);
    expect(boot.summary_stale).toBe(true);
    expect(boot.recent_summary).toBeNull();

    await expect(call('agent_bootstrap', { project_id: p.id, claim: true })).rejects.toThrow(/session_id is required/);
    const claimed = await call<{ task: { id: number; status: string } }>('agent_bootstrap', { project_id: p.id, claim: true, session_id: 'sess-1' });
    expect(claimed.task.status).toBe('in_progress');

    const other = await call<{ id: number }>('create_project', { title: 'Other project' });
    await expect(call('agent_bootstrap', { project_id: other.id, task_id: t1.id })).rejects.toThrow(/does not belong to project/);
    await expect(call('agent_bootstrap', { project_id: 999999 })).rejects.toThrow(/project not found/);

    const close = await call<{ summary_fallback_persisted: boolean; completed_tasks: { id: number; status: string }[]; next_tasks: { title: string }[] }>(
      'session_closeout',
      {
        project_id: p.id,
        session_id: 'sess-1',
        summary: 'Did the first task; second is next.',
        completed_task_ids: [t1.id],
        dead_ends: [{ attempted_approach: 'Polling the API every second', failure_reason: 'Rate limited after a minute' }],
        next_tasks: [{ title: 'Follow-up task' }],
      },
    );
    expect(close.summary_fallback_persisted).toBe(true);
    expect(close.completed_tasks.map((t) => t.status)).toEqual(['done']);
    expect(close.next_tasks.map((t) => t.title)).toEqual(['Follow-up task']);

    const after = await call<{ summary_stale: boolean; recent_summary: { md: string; provider: string } | null; task: { title: string } | null }>('agent_bootstrap', {
      project_id: p.id,
      query: 'poll the API every second',
    });
    expect(after.summary_stale).toBe(false);
    expect(after.recent_summary?.md).toBe('Did the first task; second is next.');
    expect(after.recent_summary?.provider).toBe('agent:closeout');
  });

  it('file_context returns annotations and refuses an empty file list', async () => {
    const p = await call<{ id: number }>('create_project', { title: 'File context test' });
    await call('update_context', { project_id: p.id, file_annotations: { 'src/lib/db.ts': 'singleton; never open a second connection' } });
    await expect(call('file_context', { project_id: p.id, files: [] })).rejects.toThrow(/at least one path/);
    const ctx = await call<{ file_context: { file: string; annotation: string | null }[] }>('file_context', { project_id: p.id, files: ['src/lib/db.ts', 'README.md'] });
    expect(ctx.file_context).toEqual([
      expect.objectContaining({ file: 'src/lib/db.ts', annotation: 'singleton; never open a second connection' }),
      expect.objectContaining({ file: 'README.md', annotation: null }),
    ]);
  });
});

describe('update_dead_end', () => {
  it('takes the verdict on a warning without touching the dead end', async () => {
    const p = await call<{ id: number }>('create_project', { title: 'Verdicts' });
    const d = await call<{ id: number }>('log_dead_end', { project_id: p.id, attempted_approach: 'Otter over carrier pigeon', failure_reason: 'Too slow' });
    await call('update_dead_end', { id: d.id, helped: true });
    await call('update_dead_end', { id: d.id, helped: false });
    await call('update_dead_end', { id: d.id, helped: true });
    expect(deadEndWarnings(p.id)).toEqual({ given: 0, helped: 2, unhelpful: 1 });
    expect(getDeadEnd(d.id)!.obsolete_at).toBeNull();

    // Both at once; a verdict alone never makes an obsolete one active again.
    await call('update_dead_end', { id: d.id, helped: false, obsolete: true, reason: 'pigeons got faster' });
    await call('update_dead_end', { id: d.id, helped: false });
    expect(getDeadEnd(d.id)!.obsolete_at).not.toBeNull();
    await call('update_dead_end', { id: d.id, obsolete: false });
    expect(getDeadEnd(d.id)!.obsolete_at).toBeNull();

    await expect(call('update_dead_end', { id: d.id })).rejects.toThrow(/obsolete .*helped/);
    await expect(call('update_dead_end', { id: d.id, obsolete: true })).rejects.toThrow(/reason is required/);
    await expect(call('update_dead_end', { id: 999999, helped: true })).rejects.toThrow(/not found/);
  });
});

describe('recall', () => {
  it('fulltext mode finds decisions, dead ends and notes across a project', async () => {
    const p = await call<{ id: number }>('create_project', { title: 'Recall test' });
    await call('log_decision', { project_id: p.id, summary: 'Use the walrus cache', rationale: 'Walrus is fast enough' });
    await call('log_dead_end', { project_id: p.id, attempted_approach: 'Walrus over UDP', failure_reason: 'Packets dropped' });
    await call('add_note', { project_id: p.id, body: 'The walrus cache needs warming on boot' });
    const r = await call<{ decisions: unknown[]; dead_ends: unknown[]; notes: unknown[] }>('recall', { query: 'walrus', project_id: p.id, mode: 'fulltext' });
    expect(r.decisions.length).toBe(1);
    expect(r.dead_ends.length).toBe(1);
    expect(r.notes.length).toBe(1);
    await expect(call('recall', {})).rejects.toThrow(/Missing required argument: query/);
  });
});

describe('suggested dead ends', () => {
  it('closeout turns abandoned approaches into suggestions; bootstrap lists them; review confirms or dismisses', async () => {
    const project = await call<{ id: number }>('create_project', { title: 'Suggestions' });
    const closed = await call<{ suggested_dead_ends: { id: number; status: string; source: string; failure_reason: string }[] }>('session_closeout', {
      project_id: project.id,
      summary: 'tried two things',
      abandoned: [{ approach: 'Polling the queue every second', reason: 'hammered the database' }, { approach: 'A websocket bridge' }],
    });
    expect(closed.suggested_dead_ends).toHaveLength(2);
    expect(closed.suggested_dead_ends[0]).toMatchObject({ status: 'suggested', source: 'closeout', failure_reason: 'hammered the database' });
    const [polling, bridge] = closed.suggested_dead_ends;

    const boot = await call<{ suggested_dead_ends: { id: number }[]; next_action: string }>('agent_bootstrap', { project_id: project.id });
    expect(boot.suggested_dead_ends.map((d) => d.id).sort()).toEqual([polling!.id, bridge!.id].sort());
    expect(boot.next_action).toMatch(/2 thing\(s\) earlier sessions or GitHub proposed wait for your review/);

    const found = await call<{ matches: { id: number; status: string }[] }>('check_dead_ends', { approach: 'polling the queue', project_id: project.id });
    expect(found.matches.find((m) => m.id === polling!.id)?.status).toBe('suggested');

    const confirmed = await call<{ dead: { status: string; failure_reason: string } }>('review_dead_end', {
      action: 'confirm',
      id: polling!.id,
      failure_reason: 'one query per second per worker overloaded SQLite',
    });
    expect(confirmed.dead).toMatchObject({ status: 'confirmed', failure_reason: 'one query per second per worker overloaded SQLite' });
    expect((await call<{ action: string }>('review_dead_end', { action: 'dismiss', id: bridge!.id, reason: 'replaced by the queue' })).action).toBe('dismiss');
    expect(listActivity({ projectId: project.id }).find((a) => a.action_type === 'dead_end_dismissed')?.action_details).toBe('A websocket bridge · replaced by the queue');
    await expect(call('review_dead_end', { action: 'dismiss', id: polling!.id })).rejects.toThrow(/obsolete/);
    expect((await call<{ count: number }>('review_dead_end', { action: 'list', project_id: project.id })).count).toBe(0);
  });

  it('closeout ties a dead end to the files given for it, never to the files the session changed', async () => {
    const project = await call<{ id: number }>('create_project', { title: 'Closeout files' });
    const closed = await call<{
      decisions: { files_touched: string[] | null }[];
      dead_ends: { files_involved: string[] | null }[];
      suggested_dead_ends: { files_involved: string[] | null }[];
    }>('session_closeout', {
      project_id: project.id,
      summary: 'replaced polling with a queue',
      changed_files: ['src/queue.ts'],
      decisions: [{ summary: 'A queue instead of polling', rationale: 'fewer queries' }],
      dead_ends: [
        { attempted_approach: 'Polling every second', failure_reason: 'too many queries', files_involved: ['src/poller.ts'] },
        { attempted_approach: 'Long polling', failure_reason: 'proxies cut the connection' },
      ],
      abandoned: [{ approach: 'A websocket bridge' }],
    });
    // A decision explains the work the session did, so it keeps the changed files.
    expect(closed.decisions[0]?.files_touched).toEqual(['src/queue.ts']);
    expect(closed.dead_ends[0]?.files_involved).toEqual(['src/poller.ts']);
    expect(closed.dead_ends[1]?.files_involved ?? []).toEqual([]);
    expect(closed.suggested_dead_ends[0]?.files_involved ?? []).toEqual([]);
  });

  it('closeout keeps proposed decisions as drafts for the next session and sends no notification', async () => {
    pushed.length = 0;
    const project = await call<{ id: number }>('create_project', { title: 'Learning' });
    const closed = await call<{
      decisions: unknown[];
      proposed_decisions: { id: number; status: string; source: string; kind: string; files_touched: string[] | null }[];
      suggested_dead_ends: unknown[];
      next_action?: string;
    }>('session_closeout', {
      project_id: project.id,
      summary: 'moved the jobs to a queue',
      changed_files: ['src/queue.ts'],
      proposed_decisions: [
        { summary: 'One worker per queue', rationale: 'two workers took the same job', kind: 'architecture' },
        { summary: 'Retry three times', rationale: 'the API drops one request in a hundred', files_touched: ['src/retry.ts'] },
      ],
      abandoned: [{ approach: 'Locking rows with SELECT FOR UPDATE', reason: 'SQLite has no row locks' }],
    });
    expect(closed.decisions).toEqual([]);
    expect(closed.suggested_dead_ends).toHaveLength(1);
    expect(closed.proposed_decisions).toHaveLength(2);
    // Like a decision, a proposal explains the work the session did: it keeps the changed files.
    expect(closed.proposed_decisions[0]).toMatchObject({ status: 'pending', source: 'closeout', kind: 'architecture', files_touched: ['src/queue.ts'] });
    expect(closed.proposed_decisions[1]).toMatchObject({ kind: 'other', files_touched: ['src/retry.ts'] });

    expect(pushed).toEqual([]);
    expect(closed.next_action).toBeUndefined();

    const learned = listLearned();
    expect(learned.decisions.filter((d) => d.project_id === project.id).map((d) => d.summary).sort()).toEqual(['One worker per queue', 'Retry three times']);
    expect(learned.dead_ends.filter((d) => d.project_id === project.id).map((d) => d.project_title)).toEqual(['Learning']);

    await expect(
      call('session_closeout', { project_id: project.id, summary: 'x', proposed_decisions: [{ summary: 'a', rationale: 'b', kind: 'whim' }] }),
    ).rejects.toThrow(/invalid decision kind: whim/);
  });

  it('the next session gets what earlier sessions proposed and keeps or forgets each with its reason', async () => {
    const project = await call<{ id: number }>('create_project', { title: 'Review' });
    await call('session_closeout', {
      project_id: project.id,
      summary: 'queue work',
      changed_files: ['src/queue.ts'],
      proposed_decisions: [
        { summary: 'One worker per queue', rationale: 'two workers took the same job', kind: 'architecture' },
        { summary: 'Use tabs', rationale: 'taste' },
      ],
      abandoned: [{ approach: 'Row locks', reason: 'SQLite has none' }],
    });

    const boot = await call<{ proposed_decisions: { id: number; summary: string }[]; suggested_dead_ends: unknown[]; next_action: string }>('agent_bootstrap', {
      project_id: project.id,
    });
    expect(boot.proposed_decisions.map((d) => d.summary).sort()).toEqual(['One worker per queue', 'Use tabs']);
    expect(boot.suggested_dead_ends).toHaveLength(1);
    expect(boot.next_action).toMatch(/3 thing\(s\) earlier sessions or GitHub proposed wait for your review: review each during this session/);
    expect(boot.next_action).toMatch(/review_proposed_decision keep/);
    expect(boot.next_action).toMatch(/gone after 30 days/);
    const worker = boot.proposed_decisions.find((d) => d.summary === 'One worker per queue')!;
    const tabs = boot.proposed_decisions.find((d) => d.summary === 'Use tabs')!;

    await expect(call('review_proposed_decision', { action: 'keep', id: worker.id })).rejects.toThrow(/reason is required/);
    const kept = await call<{ decision: { summary: string; kind: string; project_id: number } }>('review_proposed_decision', {
      action: 'keep',
      id: worker.id,
      reason: 'src/queue.ts starts one worker per queue',
      session_id: 'next-session',
    });
    expect(kept.decision).toMatchObject({ summary: 'One worker per queue', kind: 'architecture', project_id: project.id });
    const forgot = await call<{ draft: { status: string } }>('review_proposed_decision', { action: 'forget', id: tabs.id, reason: 'taste, not a choice of this project' });
    expect(forgot.draft.status).toBe('rejected');
    await expect(call('review_proposed_decision', { action: 'forget', id: tabs.id, reason: 'again' })).rejects.toThrow(/already rejected/);
    await expect(call('review_proposed_decision', { action: 'keep', id: 999_999, reason: 'x' })).rejects.toThrow(/#999999 not found/);

    const activity = listActivity({ projectId: project.id });
    expect(activity.find((a) => a.action_type === 'decision_draft_kept')).toMatchObject({
      session_id: 'next-session',
      action_details: 'One worker per queue · src/queue.ts starts one worker per queue',
    });
    expect(activity.find((a) => a.action_type === 'decision_draft_forgotten')?.action_details).toBe('Use tabs · taste, not a choice of this project');

    expect(await call('review_proposed_decision', { action: 'list', project_id: project.id })).toEqual({ proposed: [], count: 0 });
    const again = await call<{ proposed_decisions: unknown[]; next_action: string }>('agent_bootstrap', { project_id: project.id });
    expect(again.proposed_decisions).toEqual([]);
    expect(again.next_action).toMatch(/1 thing\(s\) earlier sessions/);
  });

  it('update_project maps GitHub repositories; get_project shows them', async () => {
    const project = await call<{ id: number }>('create_project', { title: 'Repos' });
    const updated = await call<{ repos: string[] }>('update_project', { project_id: project.id, repos: ['https://github.com/Acme/Web.git'] });
    expect(updated.repos).toEqual(['acme/web']);
    expect((await call<{ repos: string[] }>('get_project', { project_id: project.id })).repos).toEqual(['acme/web']);
    await expect(call('update_project', { project_id: project.id, repos: ['nope'] })).rejects.toThrow(/owner\/name/);
  });
});

describe('dead ends that may no longer apply', () => {
  it('log_dead_end records dependencies; review_dead_end lists flagged ones and clears them', async () => {
    const project = await call<{ id: number }>('create_project', { title: 'Deps' });
    const dead = await call<{ id: number; dependencies: unknown }>('log_dead_end', {
      project_id: project.id,
      attempted_approach: 'Use the old driver',
      failure_reason: 'crashes',
      dependencies: ['@scope/driver@^2.0.0', 'node'],
    });
    expect(dead.dependencies).toEqual([{ name: '@scope/driver', spec: '^2.0.0' }, { name: 'node', spec: null }]);
    markDeadEndStale(dead.id, 'Changed since this was recorded: @scope/driver ^2.0.0 → ^3.0.0 (abc).', [{ name: '@scope/driver', from: '^2.0.0', to: ['^3.0.0'] }]);

    const listed = await call<{ stale: { id: number }[]; suggestions: unknown[] }>('review_dead_end', { action: 'list', project_id: project.id });
    expect(listed.stale.map((d) => d.id)).toEqual([dead.id]);
    const boot = await call<{ stale_dead_ends: { id: number }[]; next_action: string }>('agent_bootstrap', { project_id: project.id });
    expect(boot.stale_dead_ends.map((d) => d.id)).toEqual([dead.id]);
    expect(boot.next_action).toMatch(/1 dead end\(s\) may no longer apply/);

    const kept = await call<{ dead: { stale_at: string | null; dependencies: unknown } }>('review_dead_end', { action: 'still_applies', id: dead.id });
    expect(kept.dead).toMatchObject({ stale_at: null, dependencies: [{ name: '@scope/driver', spec: '^3.0.0' }, { name: 'node', spec: null }] });
    await expect(call('log_dead_end', { project_id: project.id, attempted_approach: 'a', failure_reason: 'b', dependencies: ['bad name@1'] })).rejects.toThrow(/not a dependency name/);
  });
});

describe('notes and tasks without a project', () => {
  it('list_notes and list_tasks list only them with unfiled; update_note and update_subtask file them', async () => {
    const project = await call<{ id: number }>('create_project', { title: 'Filing' });
    const note = await call<{ id: number }>('add_note', { body: 'a loose note to file' });
    const task = await call<{ id: number }>('create_task', { title: 'a loose task to file' });

    const notes = await call<{ id: number; project_id: number | null }[]>('list_notes', { unfiled: true });
    expect(notes.map((n) => n.id)).toContain(note.id);
    expect(notes.every((n) => n.project_id === null)).toBe(true);
    const tasks = await call<{ id: number; project_id: number | null }[]>('list_tasks', { unfiled: true });
    expect(tasks.map((t) => t.id)).toContain(task.id);
    expect(tasks.every((t) => t.project_id === null)).toBe(true);

    expect(await call('update_note', { note_id: note.id, project_id: project.id })).toMatchObject({
      project_id: project.id,
      body: 'a loose note to file',
    });
    await call('update_subtask', { subtask_id: task.id, project_id: project.id });
    expect((await call<{ id: number }[]>('list_notes', { unfiled: true })).map((n) => n.id)).not.toContain(note.id);
    expect((await call<{ id: number }[]>('list_tasks', { unfiled: true })).map((t) => t.id)).not.toContain(task.id);
    expect((await call<{ id: number }[]>('list_notes', { project_id: project.id })).map((n) => n.id)).toEqual([note.id]);

    expect(await call('update_note', { note_id: note.id, tags: ['filed'] })).toMatchObject({ project_id: project.id, tags: ['filed'] });
    await expect(call('update_note', { note_id: note.id, project_id: 999999 })).rejects.toThrow(/project 999999 not found/);
    await expect(call('update_note', { note_id: 999999, project_id: project.id })).rejects.toThrow(/note 999999 not found/);
    await expect(call('update_note', { note_id: note.id })).rejects.toThrow(/nothing to change/);
  });
});

describe('global conventions', () => {
  it('are stored once, returned by agent_bootstrap for every project, and cleared by an empty text', async () => {
    expect((await call<{ conventions: string | null }>('get_conventions')).conventions).toBeNull();
    const saved = await call<{ conventions: string; updated_at: string }>('update_conventions', { conventions: '- Ask before git push.\n- Keep answers short.' });
    expect(saved.conventions).toContain('git push');
    expect(saved.updated_at).toBeTruthy();

    const a = await call<{ id: number }>('create_project', { title: 'Conventions A' });
    const b = await call<{ id: number }>('create_project', { title: 'Conventions B' });
    for (const p of [a, b]) {
      const boot = await call<{ global_conventions: string | null }>('agent_bootstrap', { project_id: p.id });
      expect(boot.global_conventions).toBe('- Ask before git push.\n- Keep answers short.');
    }

    const replaced = await call<{ conventions: string }>('update_conventions', { conventions: '- One rule.' });
    expect(replaced.conventions).toBe('- One rule.');
    expect((await call<{ conventions: string | null }>('update_conventions', { conventions: '  ' })).conventions).toBeNull();
    expect((await call<{ global_conventions: string | null }>('agent_bootstrap', { project_id: a.id })).global_conventions).toBeNull();
  });
});
