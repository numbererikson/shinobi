import { getDb } from '../lib/db.js';
import { escapeFtsQuery } from '../lib/fts.js';
import { stringifyOrNull } from '../lib/json.js';
import { normalizeFilesTouched } from '../lib/paths.js';
import { hydrate } from './notes-helpers.js';

export interface NoteRow {
  id: number;
  project_id: number | null;
  body: string;
  tags: string | null;
  files_touched: string | null;
  audio_path: string | null;
  claude_session_id: string | null;
  created_at: string;
  embedding: Buffer | null;
  embedding_provider: string | null;
  embedding_dims: number | null;
}

export interface Note extends Omit<NoteRow, 'tags' | 'files_touched' | 'embedding'> {
  tags: string[] | null;
  files_touched: string[] | null;
}


export interface AddNoteInput {
  project_id?: number | null;
  body: string;
  tags?: string[] | null;
  files_touched?: string[] | null;
  audio_path?: string | null;
  claude_session_id?: string | null;
}

export function addNote(input: AddNoteInput): Note {
  const result = getDb()
    .prepare(
      `INSERT INTO notes
        (project_id, body, tags, files_touched, audio_path, claude_session_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.project_id ?? null,
      input.body,
      stringifyOrNull(input.tags),
      stringifyOrNull(normalizeFilesTouched(input.files_touched)),
      input.audio_path ?? null,
      input.claude_session_id ?? null,
    );
  const created = getNote(Number(result.lastInsertRowid));
  if (!created) throw new Error('addNote: lookup after insert returned null');
  return created;
}

export interface UpdateNoteInput {
  /** The project the note belongs to from now on. */
  project_id?: number;
  /** Replaces the tags. */
  tags?: string[];
}

/**
 * Give a note a project (an unfiled one, or a note filed in the wrong place)
 * or new tags. The body stays as it is, and with it the note's search entry
 * and embedding. Null when there is no such note.
 */
export function updateNote(id: number, patch: UpdateNoteInput): Note | null {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.project_id !== undefined) {
    sets.push('project_id = ?');
    params.push(patch.project_id);
  }
  if (patch.tags !== undefined) {
    sets.push('tags = ?');
    params.push(stringifyOrNull(patch.tags));
  }
  if (sets.length > 0) {
    getDb().prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  }
  return getNote(id);
}

/** Permanently delete a note. The FTS index row goes with it (trigger). */
export function deleteNote(id: number): boolean {
  const r = getDb().prepare('DELETE FROM notes WHERE id = ?').run(id);
  return r.changes > 0;
}

export function getNote(id: number): Note | null {
  const row = getDb()
    .prepare<[number], NoteRow>('SELECT * FROM notes WHERE id = ?')
    .get(id);
  return row ? hydrate(row) : null;
}

export interface ListNotesOptions {
  /** A project's notes; `null` for the notes that belong to no project. */
  projectId?: number | null;
  sessionId?: string;
  limit?: number;
}

export function listNotes(options: ListNotesOptions = {}): Note[] {
  const params: unknown[] = [];
  const filters: string[] = [];
  if (options.projectId === null) {
    filters.push('project_id IS NULL');
  } else if (options.projectId !== undefined) {
    filters.push('project_id = ?');
    params.push(options.projectId);
  }
  if (options.sessionId) {
    filters.push('claude_session_id = ?');
    params.push(options.sessionId);
  }
  const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
  params.push(options.limit ?? 50);
  const rows = getDb()
    .prepare<unknown[], NoteRow>(
      `SELECT * FROM notes ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(...params);
  return rows.map(hydrate);
}

export function searchNotes(query: string, projectId?: number, limit = 20): Note[] {
  const ftsQ = escapeFtsQuery(query);
  if (!ftsQ) return [];
  const params: unknown[] = [ftsQ];
  let projectFilter = '';
  if (projectId !== undefined) {
    projectFilter = 'AND n.project_id = ?';
    params.push(projectId);
  }
  params.push(limit);
  const rows = getDb()
    .prepare<unknown[], NoteRow>(
      `SELECT n.* FROM notes n
       JOIN notes_fts f ON n.id = f.rowid
       WHERE notes_fts MATCH ? ${projectFilter}
       ORDER BY rank
       LIMIT ?`,
    )
    .all(...params);
  return rows.map(hydrate);
}
