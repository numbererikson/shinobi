import { recordActivity } from '../../models/activity.js';
import { addNote, deleteNote, getNote, listNotes, updateNote, type UpdateNoteInput } from '../../models/notes.js';
import { getProject } from '../../models/projects.js';
import { embedText, updateRowEmbedding } from '../../services/embedding/store.js';
import {
  getBoolean,
  getNumber,
  getString,
  getStringArray,
  requireNumber,
  requireString,
} from './args.js';
import type { ShinobiTool } from './types.js';

export const noteTools: ShinobiTool[] = [
  {
    name: 'add_note',
    description: 'Add a free-form note. Used for things that do not fit decision/dead_end/task. Body is fulltext-searched by recall(), and embedded for semantic recall when SHINOBI_EMBED_PROVIDER is configured.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'integer' },
        body: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        files_touched: { type: 'array', items: { type: 'string' } },
        audio_path: { type: 'string' },
        session_id: { type: 'string' },
      },
      required: ['body'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const note = addNote({
        project_id: getNumber(args, 'project_id') ?? null,
        body: requireString(args, 'body'),
        tags: getStringArray(args, 'tags'),
        files_touched: getStringArray(args, 'files_touched'),
        audio_path: getString(args, 'audio_path'),
        claude_session_id: getString(args, 'session_id'),
      });
      const embedded = await updateRowEmbedding('notes', note.id, embedText.notes(note));
      recordActivity({
        project_id: note.project_id,
        session_id: note.claude_session_id,
        action_type: 'add_note',
        action_details: note.body.slice(0, 200),
        entity_type: 'note',
        entity_id: note.id,
      });
      return { ...note, embedded: embedded !== null, embedding_provider: embedded?.provider ?? null };
    },
  },
  {
    name: 'list_notes',
    description:
      'List notes ordered newest-first, optionally scoped to a project; unfiled: true lists only the notes that belong to no project (give one a project with update_note).',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'integer' },
        unfiled: { type: 'boolean', description: 'Only the notes that belong to no project.' },
        limit: { type: 'integer', default: 50 },
      },
      additionalProperties: false,
    },
    handler: (args) =>
      listNotes({
        projectId: getBoolean(args, 'unfiled') === true ? null : getNumber(args, 'project_id'),
        limit: getNumber(args, 'limit') ?? 50,
      }),
  },
  {
    name: 'update_note',
    description:
      'Give a note a project (one saved without a project, or filed in the wrong place; archived projects too) or replace its tags. The body is not changed, so its search entry and embedding stay.',
    inputSchema: {
      type: 'object',
      properties: {
        note_id: { type: 'integer' },
        project_id: { type: 'integer', description: 'The project the note belongs to from now on.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Replaces the tags.' },
        session_id: { type: 'string' },
      },
      required: ['note_id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const id = requireNumber(args, 'note_id');
      const patch: UpdateNoteInput = {};
      const projectId = getNumber(args, 'project_id');
      const tags = getStringArray(args, 'tags');
      if (projectId !== undefined) patch.project_id = projectId;
      if (tags !== undefined) patch.tags = tags;
      if (projectId === undefined && tags === undefined) throw new Error('nothing to change: pass project_id or tags');
      if (projectId !== undefined && !getProject(projectId)) throw new Error(`project ${projectId} not found`);
      const before = getNote(id);
      if (!before) throw new Error(`note ${id} not found`);
      const note = updateNote(id, patch)!;
      const moved = projectId !== undefined && before.project_id !== projectId;
      recordActivity({
        project_id: note.project_id,
        session_id: getString(args, 'session_id'),
        action_type: 'update_note',
        action_details: moved ? `moved from ${before.project_id === null ? 'no project' : `project ${before.project_id}`}` : 'tags replaced',
        entity_type: 'note',
        entity_id: id,
      });
      return note;
    },
  },
  {
    name: 'delete_note',
    description: 'Permanently delete a note (e.g. a test note or one recorded by mistake). Returns the deleted note so it can be re-added if needed.',
    inputSchema: {
      type: 'object',
      properties: { note_id: { type: 'integer' }, session_id: { type: 'string' } },
      required: ['note_id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const id = requireNumber(args, 'note_id');
      const existing = getNote(id);
      const deleted = deleteNote(id);
      if (deleted && existing) {
        recordActivity({
          project_id: existing.project_id,
          session_id: getString(args, 'session_id'),
          action_type: 'delete_note',
          action_details: existing.body.slice(0, 200),
          entity_type: 'note',
          entity_id: id,
        });
      }
      return { deleted, note: existing ? { id: existing.id, project_id: existing.project_id, body: existing.body, tags: existing.tags } : null };
    },
  },
];
