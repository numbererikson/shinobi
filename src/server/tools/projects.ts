import { recordActivity } from '../../models/activity.js';
import {
  archiveProject,
  createProject,
  deleteProject,
  getProject,
  listProjects,
  unarchiveProject,
  updateProject,
  type Priority,
  type Status,
} from '../../models/projects.js';
import { reposForProject, setProjectRepos } from '../../models/project_repos.js';
import { getBoolean, getString, getStringArray, requireNumber, requireString } from './args.js';
import type { ShinobiTool } from './types.js';

const STATUS_ENUM = ['todo', 'in_progress', 'done'] as const;
const PRIORITY_ENUM = ['low', 'medium', 'high', 'urgent'] as const;
/** update_project clears these with an empty string (null means "not given"). */
const CLEARABLE = new Set(['description', 'project_type', 'target_path', 'workspace', 'due_date']);

export const projectTools: ShinobiTool[] = [
  {
    name: 'list_projects',
    description: 'List Shinobi projects with progress. Filter by status, workspace, or include archived. Pass brief=true for a token-light listing (truncated descriptions, no summary blobs) and use get_project for full detail.',
    inputSchema: {
      type: 'object',
      properties: {
        include_archived: { type: 'boolean', default: false },
        status: { type: 'string', enum: [...STATUS_ENUM] },
        workspace: { type: 'string', description: 'Filter to one codebase (e.g. api / web / mobile)' },
        brief: {
          type: 'boolean',
          default: false,
          description: 'Truncate description to 280 chars and omit recent_summary_md. Saves tokens when scanning many projects.',
        },
      },
      additionalProperties: false,
    },
    handler: (args) => {
      const opts: Parameters<typeof listProjects>[0] = {};
      const includeArchived = getBoolean(args, 'include_archived');
      if (includeArchived !== undefined) opts.includeArchived = includeArchived;
      const status = getString(args, 'status');
      if (status) opts.status = status as Status;
      const workspace = getString(args, 'workspace');
      if (workspace) opts.workspace = workspace;
      const projects = listProjects(opts);
      if (getBoolean(args, 'brief') !== true) return projects;
      return projects.map((p) => ({
        ...p,
        description:
          p.description && p.description.length > 280
            ? `${p.description.slice(0, 280)}… [truncated — get_project ${p.id} for full text]`
            : p.description,
        recent_summary_md: null,
      }));
    },
  },
  {
    name: 'get_project',
    description: 'Get a single project by id, including its summary fields and the GitHub repositories mapped to it.',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'integer' } },
      required: ['project_id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const project = getProject(requireNumber(args, 'project_id'));
      return project ? { ...project, repos: reposForProject(project.id) } : null;
    },
  },
  {
    name: 'create_project',
    description: 'Create a new project. Tag with workspace (e.g. api / web / mobile) so cross-codebase work stays organised.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        status: { type: 'string', enum: [...STATUS_ENUM] },
        priority: { type: 'string', enum: [...PRIORITY_ENUM] },
        project_type: { type: 'string' },
        target_path: { type: 'string', description: 'Path relative to the workspace root (e.g. app/baseKRIZAN/Security/)' },
        workspace: { type: 'string', description: 'Codebase name (free-form): api / web / mobile / ...' },
        due_date: { type: 'string' },
        session_id: { type: 'string' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    handler: (args) => {
      const project = createProject({
        title: requireString(args, 'title'),
        description: getString(args, 'description'),
        status: getString(args, 'status') as Status | undefined,
        priority: getString(args, 'priority') as Priority | undefined,
        project_type: getString(args, 'project_type'),
        target_path: getString(args, 'target_path'),
        workspace: getString(args, 'workspace'),
        due_date: getString(args, 'due_date'),
      });
      recordActivity({
        project_id: project.id,
        session_id: getString(args, 'session_id'),
        action_type: 'create_project',
        action_details: project.title,
        entity_type: 'project',
        entity_id: project.id,
      });
      return project;
    },
  },
  {
    name: 'update_project',
    description:
      'Patch a project. Only fields present in the patch are modified; an empty string clears description, project_type, target_path, workspace or due_date. ' +
      'repos sets the GitHub repositories (owner/name) of the project: ' +
      'their PRs closed without merging and reverts become suggested dead ends here (a repository belongs to one project).',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'integer' },
        title: { type: 'string' },
        description: { type: 'string' },
        status: { type: 'string', enum: [...STATUS_ENUM] },
        priority: { type: 'string', enum: [...PRIORITY_ENUM] },
        project_type: { type: 'string' },
        target_path: { type: 'string' },
        workspace: { type: 'string' },
        due_date: { type: 'string' },
        repos: { type: 'array', items: { type: 'string' }, description: 'GitHub repositories, owner/name (replaces the list)' },
        session_id: { type: 'string' },
      },
      required: ['project_id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const id = requireNumber(args, 'project_id');
      const patch: Record<string, unknown> = {};
      for (const key of ['title', 'description', 'status', 'priority', 'project_type', 'target_path', 'workspace', 'due_date']) {
        if (key in args) patch[key] = args[key] === '' && CLEARABLE.has(key) ? null : args[key];
      }
      const repos = getStringArray(args, 'repos');
      if (repos !== undefined && !getProject(id)) return null;
      const updated = Object.keys(patch).length ? updateProject(id, patch) : getProject(id);
      if (updated && repos !== undefined) {
        setProjectRepos(id, repos);
        patch['repos'] = repos;
      }
      if (updated) {
        recordActivity({
          project_id: id,
          session_id: getString(args, 'session_id'),
          action_type: 'update_project',
          action_details: Object.keys(patch).join(','),
          entity_type: 'project',
          entity_id: id,
        });
      }
      return updated ? { ...updated, repos: reposForProject(id) } : updated;
    },
  },
  {
    name: 'archive_project',
    description: 'Mark a project as archived (sets archived_at timestamp).',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'integer' }, session_id: { type: 'string' } },
      required: ['project_id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const id = requireNumber(args, 'project_id');
      const archived = archiveProject(id);
      recordActivity({
        project_id: id,
        session_id: getString(args, 'session_id'),
        action_type: 'archive_project',
        entity_type: 'project',
        entity_id: id,
      });
      return archived;
    },
  },
  {
    name: 'unarchive_project',
    description: 'Restore an archived project (clears archived_at).',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'integer' }, session_id: { type: 'string' } },
      required: ['project_id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const id = requireNumber(args, 'project_id');
      const unarchived = unarchiveProject(id);
      recordActivity({
        project_id: id,
        session_id: getString(args, 'session_id'),
        action_type: 'unarchive_project',
        entity_type: 'project',
        entity_id: id,
      });
      return unarchived;
    },
  },
  {
    name: 'delete_project',
    description: 'Permanently delete a project (cascades to subtasks, decisions, plans, etc.).',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'integer' }, session_id: { type: 'string' } },
      required: ['project_id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const id = requireNumber(args, 'project_id');
      const project = getProject(id);
      const deleted = deleteProject(id);
      if (deleted && project) {
        recordActivity({
          project_id: null,
          session_id: getString(args, 'session_id'),
          action_type: 'delete_project',
          action_details: project.title,
          entity_type: 'project',
          entity_id: id,
        });
      }
      return { deleted };
    },
  },
];
