import { checkDeadEnds, getDeadEnd, type DeadEnd } from '../models/dead_ends.js';
import { getDecision, searchDecisions, type Decision } from '../models/decisions.js';
import { getNote, searchNotes, type Note } from '../models/notes.js';
import { getProject, listProjects, type Project } from '../models/projects.js';
import { getSubtask, searchSubtasks, type Subtask } from '../models/subtasks.js';

export interface DashboardRecall {
  query: string;
  projects: Project[];
  subtasks: Subtask[];
  decisions: Decision[];
  dead_ends: DeadEnd[];
  notes: Note[];
}

/** "1097" or "#1097": a number the user copied from a task, note or decision. */
const ID_QUERY = /^#?(\d+)$/;

/** The record with that id goes first, ahead of the text matches, and appears once. */
function withExact<T extends { id: number }>(exact: T | null, matches: T[], limit: number): T[] {
  if (!exact) return matches;
  return [exact, ...matches.filter((m) => m.id !== exact.id)].slice(0, limit);
}

/**
 * The dashboard's search box (command palette). Full-text search covers titles
 * and bodies; ids live in no text column, so a numeric query also looks every
 * kind up by id.
 */
export function dashboardRecall(rawQuery: string, limit: number): DashboardRecall {
  const query = rawQuery.trim();
  const idMatch = ID_QUERY.exec(query);
  if (query.length < 2 && !idMatch) {
    return { query, projects: [], subtasks: [], decisions: [], dead_ends: [], notes: [] };
  }
  const id = idMatch ? Number(idMatch[1]) : null;
  const text = idMatch ? idMatch[1] : query;
  const needle = text.toLowerCase();
  const projects = listProjects({ includeArchived: true })
    .filter((p) => p.title.toLowerCase().includes(needle) || (p.description ?? '').toLowerCase().includes(needle))
    .slice(0, limit);
  return {
    query,
    projects: withExact(id === null ? null : getProject(id), projects, limit),
    subtasks: withExact(id === null ? null : getSubtask(id), searchSubtasks(text, undefined, limit), limit),
    decisions: withExact(id === null ? null : getDecision(id), searchDecisions(text, undefined, limit), limit),
    dead_ends: withExact(id === null ? null : getDeadEnd(id), checkDeadEnds({ approach: text, limit }), limit),
    notes: withExact(id === null ? null : getNote(id), searchNotes(text, undefined, limit), limit),
  };
}
