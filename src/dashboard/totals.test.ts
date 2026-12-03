import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeDb, getDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { recordActivity } from '../models/activity.js';
import { logDeadEnd } from '../models/dead_ends.js';
import { logDecision, updateDecisionStatus } from '../models/decisions.js';
import { addNote } from '../models/notes.js';
import { archiveProject, createProject } from '../models/projects.js';
import { listSubscriptions, recordSendResult, upsertSubscription } from '../models/push_subscriptions.js';
import { openSession } from '../models/sessions.js';
import { createSubtask } from '../models/subtasks.js';
import { buildApp } from './server.js';

// The dashboard receives lists cut at a few hundred rows. These are the
// numbers it shows instead of counting a cut list.

let tmp: string;
let app: ReturnType<typeof buildApp>;
let projectId: number;
let otherId: number;

const get = async <T>(path: string): Promise<T> => {
  const res = await app.fetch(new Request(`http://127.0.0.1:8765${path}`));
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
};

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-totals-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_EMBED_PROVIDER = 'none';
  applyPendingMigrations();
  app = buildApp({ enabled: false, token: null }, { mcp: false });

  projectId = createProject({ title: 'Counted' }).id;
  otherId = createProject({ title: 'Other' }).id;
  for (let i = 0; i < 3; i++) createSubtask({ project_id: projectId, title: `task ${i}` });
  createSubtask({ project_id: otherId, title: 'elsewhere' });
  const decisions = [0, 1, 2, 3].map((i) => logDecision({ project_id: projectId, summary: `decision ${i}`, rationale: 'because' }));
  updateDecisionStatus(decisions[0]!.id, 'fixed');
  updateDecisionStatus(decisions[1]!.id, 'wontfix');
  logDeadEnd({ project_id: projectId, attempted_approach: 'tried it', failure_reason: 'did not work' });
  addNote({ project_id: projectId, body: 'filed note' });
  recordActivity({ project_id: projectId, action_type: 'probe', action_details: 'now' });
  recordActivity({ project_id: projectId, action_type: 'probe', action_details: 'now too' });
  const old = recordActivity({ project_id: projectId, action_type: 'probe', action_details: 'last week' });
  getDb().prepare("UPDATE activity SET created_at = datetime('now', '-7 days') WHERE id = ?").run(old.id);
  openSession({ session_id: 's-counted', project_id: projectId });
  openSession({ session_id: 's-other', project_id: otherId });

  for (let i = 0; i < 3; i++) addNote({ body: `loose note ${i}` });
  createSubtask({ title: 'loose task' });
  getDb().prepare("UPDATE notes SET created_at = datetime('now', '-1 hour') WHERE body = 'loose note 0'").run();
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
  delete process.env.SHINOBI_EMBED_PROVIDER;
});

describe('project snapshot', () => {
  it('carries the real totals of the project, not of every project', async () => {
    const snapshot = await get<{ counts: Record<string, unknown>; decisions: unknown[] }>(`/api/projects/${projectId}/snapshot`);
    expect(snapshot.counts).toMatchObject({ subtasks: 3, decisions: 4, dead_ends: 1, notes: 1, sessions: 1 });
    expect(snapshot.counts['decisions_by_status']).toEqual({ open: 2, fixed: 1, wontfix: 1 });
    expect(snapshot.decisions).toHaveLength(4);
    // create_* helpers above record no activity; the three rows are the probes, one of them a week old.
    const activity = snapshot.counts['activity'] as number;
    expect(activity).toBeGreaterThanOrEqual(3);
    expect(snapshot.counts['activity_last_24h']).toBe(activity - 1);
  });

  it('counts what the lists would show without their cap', async () => {
    const add = getDb().prepare('INSERT INTO notes (project_id, body) VALUES (?, ?)');
    getDb().transaction(() => {
      for (let i = 0; i < 520; i++) add.run(otherId, `bulk ${i}`);
    })();
    const snapshot = await get<{ counts: { notes: number }; notes: unknown[] }>(`/api/projects/${otherId}/snapshot`);
    expect(snapshot.notes).toHaveLength(500);
    expect(snapshot.counts.notes).toBe(520);
  });
});

describe('unfiled notes and tasks', () => {
  it('lists what belongs to no project, newest first, with totals', async () => {
    const unfiled = await get<{ notes: Array<{ body: string; project_id: number | null }>; subtasks: Array<{ title: string }>; counts: { notes: number; subtasks: number } }>('/api/unfiled');
    expect(unfiled.counts).toEqual({ notes: 3, subtasks: 1 });
    expect(unfiled.notes.every((n) => n.project_id === null)).toBe(true);
    expect(unfiled.notes.at(-1)?.body).toBe('loose note 0');
    expect(unfiled.subtasks.map((t) => t.title)).toEqual(['loose task']);
    expect(await get('/api/unfiled/count')).toEqual({ notes: 3, subtasks: 1 });
  });

  it('cuts each list at 200 and still reports how many there are', async () => {
    const add = getDb().prepare('INSERT INTO subtasks (title) VALUES (?)');
    getDb().transaction(() => {
      for (let i = 0; i < 230; i++) add.run(`bulk loose ${i}`);
    })();
    const unfiled = await get<{ subtasks: unknown[]; counts: { subtasks: number } }>('/api/unfiled');
    expect(unfiled.subtasks).toHaveLength(200);
    expect(unfiled.counts.subtasks).toBe(231);
  });
});

describe('sessions', () => {
  it('reports the total, and "count" is not taken for a session id', async () => {
    expect(await get('/api/sessions/count')).toEqual({ total: 2 });
    expect((await app.fetch(new Request('http://127.0.0.1:8765/api/sessions/s-counted'))).status).toBe(200);
  });
});

describe('push devices', () => {
  it('remembers when a push last went through, apart from the latest try', async () => {
    const device = upsertSubscription({ endpoint: 'https://push.example.com/send/abc', p256dh: 'key', auth: 'secret', device_label: 'Phone' });
    expect(device.last_success_at).toBeNull();

    recordSendResult(device.id, null);
    const accepted = listSubscriptions()[0]!;
    expect(accepted.last_success_at).not.toBeNull();
    expect(accepted.last_error).toBeNull();

    getDb().prepare("UPDATE push_subscriptions SET last_success_at = '2030-01-01 08:00:00', last_sent_at = '2030-01-01 08:00:00' WHERE id = ?").run(device.id);
    recordSendResult(device.id, '403 BadJwtToken');
    const failed = listSubscriptions()[0]!;
    expect(failed.last_error).toBe('403 BadJwtToken');
    expect(failed.last_success_at).toBe('2030-01-01 08:00:00');
    expect(failed.last_sent_at).not.toBe('2030-01-01 08:00:00');

    const listed = await get<Array<Record<string, unknown>>>('/api/push/subscriptions');
    expect(listed[0]).toMatchObject({ device_label: 'Phone', last_success_at: '2030-01-01 08:00:00', last_error: '403 BadJwtToken' });
    expect(listed[0]).not.toHaveProperty('p256dh');
    expect(listed[0]).not.toHaveProperty('auth');
  });
});

describe('giving an unfiled note or task a project', () => {
  const patch = (path: string, body: unknown) =>
    app.fetch(
      new Request(`http://127.0.0.1:8765${path}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );

  it('moves a note and a task out of Unfiled, into an archived project too', async () => {
    const finished = createProject({ title: 'Finished' });
    archiveProject(finished.id);
    const note = addNote({ body: 'loose note to file' });
    const task = createSubtask({ title: 'loose task to file' });
    const before = await get<{ notes: number; subtasks: number }>('/api/unfiled/count');

    const movedNote = await patch(`/api/notes/${note.id}`, { project_id: finished.id });
    expect(movedNote.status).toBe(200);
    expect(((await movedNote.json()) as { note: { project_id: number } }).note.project_id).toBe(finished.id);
    const movedTask = await patch(`/api/subtasks/${task.id}`, { project_id: projectId });
    expect(((await movedTask.json()) as { ok: boolean; subtask: { project_id: number; status: string } }).subtask).toMatchObject({
      project_id: projectId,
      status: 'todo',
    });

    expect(await get('/api/unfiled/count')).toEqual({ notes: before.notes - 1, subtasks: before.subtasks - 1 });
    const unfiled = await get<{ notes: { id: number }[]; subtasks: { id: number }[] }>('/api/unfiled');
    expect(unfiled.notes.some((n) => n.id === note.id) || unfiled.subtasks.some((s) => s.id === task.id)).toBe(false);
  });

  it('refuses an unknown project, a missing note and a request that changes nothing', async () => {
    const note = addNote({ body: 'stays loose' });
    expect((await patch(`/api/notes/${note.id}`, { project_id: 999999 })).status).toBe(400);
    expect((await patch(`/api/notes/${note.id}`, { project_id: 'one' })).status).toBe(400);
    expect((await patch('/api/notes/999999', { project_id: projectId })).status).toBe(404);
    expect((await patch(`/api/notes/${note.id}`, {})).status).toBe(400);
    expect((await patch('/api/subtasks/1', { project_id: 999999 })).status).toBe(400);
    expect((await patch('/api/subtasks/1', {})).status).toBe(400);
    // The board's own change, the status, still works.
    expect(((await (await patch('/api/subtasks/1', { status: 'in_progress' })).json()) as { ok: boolean }).ok).toBe(true);
  });
});
