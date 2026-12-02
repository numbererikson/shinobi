import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../lib/migrations.js';
import { closeDb } from '../lib/db.js';
import { addNote } from '../models/notes.js';
import { createProject } from '../models/projects.js';
import { createSubtask } from '../models/subtasks.js';
import { dashboardRecall } from './recall.js';

let tmp: string;
let projectId: number;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-recall-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
  projectId = createProject({ title: 'Recall test' }).id;
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

describe('dashboardRecall', () => {
  it('finds a task by its id, which appears in no text', () => {
    const task = createSubtask({ project_id: projectId, title: 'Rename the invoice column' });
    for (const q of [String(task.id), `#${task.id}`, ` ${task.id} `]) {
      expect(dashboardRecall(q, 6).subtasks[0]?.id).toBe(task.id);
    }
  });

  it('puts the id hit first and lists it once, next to text matches of the number', () => {
    const task = createSubtask({ project_id: projectId, title: 'Some task' });
    const mention = addNote({ project_id: projectId, body: `Follow-up for task ${task.id} tomorrow` });
    const res = dashboardRecall(`#${task.id}`, 6);
    expect(res.subtasks.filter((s) => s.id === task.id)).toHaveLength(1);
    expect(res.notes.map((n) => n.id)).toContain(mention.id);
  });

  it('searches a single digit as an id but not a single letter', () => {
    expect(dashboardRecall(String(projectId), 6).projects[0]?.id).toBe(projectId);
    expect(dashboardRecall('x', 6).subtasks).toEqual([]);
  });

  it('returns nothing extra for an id that does not exist', () => {
    expect(dashboardRecall('987654', 6).subtasks).toEqual([]);
  });
});
