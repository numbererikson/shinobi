import { getDb } from '../lib/db.js';
import { countDeadEnds } from './dead_ends.js';

/**
 * Totals the dashboard cannot take from a list: every list it receives is cut
 * at a few hundred rows, so counting the list would show the cap.
 */

export interface ProjectRowCounts {
  subtasks: number;
  decisions: number;
  dead_ends: number;
  notes: number;
  activity: number;
  sessions: number;
  /** Decisions per status (`open`, `fixed`, ...); a status with none is absent. */
  decisions_by_status: Record<string, number>;
  activity_last_24h: number;
}

export function projectRowCounts(projectId: number): ProjectRowCounts {
  const db = getDb();
  const totals = db
    .prepare<[{ id: number }], Omit<ProjectRowCounts, 'dead_ends' | 'decisions_by_status'>>(
      `SELECT
         (SELECT COUNT(*) FROM subtasks  WHERE project_id = @id) AS subtasks,
         (SELECT COUNT(*) FROM decisions WHERE project_id = @id) AS decisions,
         (SELECT COUNT(*) FROM notes     WHERE project_id = @id) AS notes,
         (SELECT COUNT(*) FROM activity  WHERE project_id = @id) AS activity,
         (SELECT COUNT(*) FROM sessions  WHERE project_id = @id) AS sessions,
         (SELECT COUNT(*) FROM activity  WHERE project_id = @id AND created_at >= datetime('now', '-1 day')) AS activity_last_24h`,
    )
    .get({ id: projectId })!;
  const byStatus = db
    .prepare<[number], { status: string; n: number }>('SELECT status, COUNT(*) AS n FROM decisions WHERE project_id = ? GROUP BY status')
    .all(projectId);
  return {
    ...totals,
    dead_ends: countDeadEnds(projectId),
    decisions_by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
  };
}

export interface UnfiledCounts {
  notes: number;
  subtasks: number;
}

/** Notes and tasks that belong to no project. */
export function unfiledCounts(): UnfiledCounts {
  return getDb()
    .prepare<[], UnfiledCounts>(
      `SELECT
         (SELECT COUNT(*) FROM notes    WHERE project_id IS NULL) AS notes,
         (SELECT COUNT(*) FROM subtasks WHERE project_id IS NULL) AS subtasks`,
    )
    .get()!;
}

export function countSessions(): number {
  return getDb().prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM sessions').get()!.n;
}
