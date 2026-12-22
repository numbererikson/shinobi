import { recordActivity } from '../../models/activity.js';
import { getDeadEnd, listStaleDeadEnds, listSuggestedDeadEnds, logDeadEnd, setDeadEndObsolete, type DeadEndDependency } from '../../models/dead_ends.js';
import { parseDependency } from '../../services/dead-ends/dependencies.js';
import { findDeadEnds } from '../../services/dead-ends/find.js';
import { reviewDeadEnd, type ReviewAction } from '../../services/dead-ends/suggest.js';

const REVIEW_ACTIONS: ReviewAction[] = ['confirm', 'dismiss', 'still_applies', 'obsolete'];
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

export const deadEndTools: ShinobiTool[] = [
  {
    name: 'log_dead_end',
    description:
      'Log an approach that demonstrably failed so future sessions do not re-try. The approach is embedded for search by meaning; the reason is searched by words. ' +
      'When the failure depends on a version (a package, node, php), list it in dependencies ("better-sqlite3@^11.0.0", "node@22"): a later push that changes it flags the dead end as possibly no longer applying.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'integer' },
        attempted_approach: { type: 'string' },
        failure_reason: { type: 'string' },
        files_involved: { type: 'array', items: { type: 'string' } },
        never_retry: { type: 'boolean', default: false },
        dependencies: { type: 'array', items: { type: 'string' }, description: 'name@version as declared in package.json / composer.json; version optional' },
        session_id: { type: 'string' },
      },
      required: ['project_id', 'attempted_approach', 'failure_reason'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const dead = logDeadEnd({
        project_id: requireNumber(args, 'project_id'),
        attempted_approach: requireString(args, 'attempted_approach'),
        failure_reason: requireString(args, 'failure_reason'),
        files_involved: getStringArray(args, 'files_involved'),
        never_retry: getBoolean(args, 'never_retry') ?? false,
        claude_session_id: getString(args, 'session_id'),
        dependencies: (getStringArray(args, 'dependencies') ?? []).map(parseDependency),
      });
      const embedded = await updateRowEmbedding('dead_ends', dead.id, embedText.dead_ends(dead));
      recordActivity({
        project_id: dead.project_id,
        session_id: dead.claude_session_id,
        action_type: 'log_dead_end',
        action_details: dead.attempted_approach.slice(0, 200),
        entity_type: 'dead_end',
        entity_id: dead.id,
      });
      return { ...dead, embedded: embedded !== null, embedding_provider: embedded?.provider ?? null };
    },
  },
  {
    name: 'check_dead_ends',
    description:
      'Preventive search BEFORE implementing an approach. Pass a description and optional file paths. ' +
      'Finds past failures by meaning (embeddings, also across languages), words and touched files, and ranks them: ' +
      'each match has a score and the signals that found it. Without an embedding provider it searches words and files only. ' +
      'Matches with status suggested were noticed by Shinobi (a PR closed unmerged, a revert, an abandoned approach) and are not confirmed yet: they count half; mention them, and review_dead_end them when the user knows.',
    inputSchema: {
      type: 'object',
      properties: {
        approach: { type: 'string', description: 'Plain description of the planned approach' },
        files: { type: 'array', items: { type: 'string' } },
        project_id: { type: 'integer' },
        limit: { type: 'integer', default: 10 },
        score_threshold: { type: 'number', description: "Minimum cosine for a match by meaning; defaults to the embedding model's own cut-off." },
        include_obsolete: { type: 'boolean', description: 'Also return dead ends marked obsolete (default false).' },
      },
      required: ['approach'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const files = getStringArray(args, 'files');
      const projectId = getNumber(args, 'project_id');
      const threshold = getNumber(args, 'score_threshold');
      const result = await findDeadEnds({
        approach: requireString(args, 'approach'),
        limit: getNumber(args, 'limit') ?? 10,
        includeObsolete: getBoolean(args, 'include_obsolete') === true,
        ...(files ? { files } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
        ...(threshold !== undefined ? { scoreThreshold: threshold } : {}),
      });
      return {
        matches: result.matches,
        count: result.matches.length,
        mode: result.mode,
        provider: result.provider,
        verdict: result.matches.length === 0 ? 'no_known_dead_ends' : 'matches_found',
      };
    },
  },
  {
    name: 'update_dead_end',
    description:
      'Mark a dead end as obsolete when it no longer applies (e.g. the dependency was upgraded or the bug fixed upstream), with the reason; ' +
      'or make it active again. Obsolete dead ends keep their history but drop out of check_dead_ends and the Claude Code hooks. ' +
      'Also takes your verdict on a warning the hook gave you about it: helped true or false.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        obsolete: { type: 'boolean', description: 'true = no longer applies; false = applies again' },
        helped: { type: 'boolean', description: 'true = the warning changed what you do; false = it did not fit the task' },
        reason: { type: 'string', description: 'Why it no longer applies (required when obsolete is true)' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: (args) => {
      const id = requireNumber(args, 'id');
      const obsolete = getBoolean(args, 'obsolete');
      const helped = getBoolean(args, 'helped');
      const reason = getString(args, 'reason');
      if (obsolete === undefined && helped === undefined) throw new Error('pass obsolete (with reason), helped, or both');
      if (obsolete && !reason?.trim()) throw new Error('reason is required when marking a dead end obsolete');
      const current = getDeadEnd(id);
      if (!current) throw new Error(`dead end ${id} not found`);
      if (helped !== undefined) {
        recordActivity({
          project_id: current.project_id,
          session_id: null,
          action_type: helped ? 'dead_end_helped' : 'dead_end_unhelpful',
          action_details: `#${id}`,
          entity_type: 'dead_end',
          entity_id: id,
        });
      }
      if (obsolete === undefined) return { id, helped };
      const updated = setDeadEndObsolete(id, obsolete, reason?.trim() ?? null)!;
      recordActivity({
        project_id: updated.project_id,
        session_id: null,
        action_type: obsolete ? 'dead_end_obsolete' : 'dead_end_reactivated',
        action_details: obsolete ? `#${id}: ${reason}`.slice(0, 200) : `#${id}`,
        entity_type: 'dead_end',
        entity_id: id,
      });
      return updated;
    },
  },
  {
    name: 'review_dead_end',
    description:
      "Review dead ends that need a decision: suggestions Shinobi made on its own (a PR closed without merging, a revert, an abandoned approach) and dead ends flagged " +
      "as possibly no longer applying (a recorded dependency changed, or a file was deleted). action list: both kinds waiting (optionally for one project). " +
      "agent_bootstrap hands over the suggestions of its project: check each against the code and the git history. " +
      "confirm: a suggestion really failed - pass failure_reason with why (and a clearer attempted_approach / dependencies if needed). dismiss: a suggestion was not a failure (superseded, done another way, a duplicate); deleted - pass reason. " +
      "still_applies: a flagged dead end holds after the change (flag cleared, recorded versions moved forward). obsolete: it no longer applies - pass reason. Ask the user only when the code and the history cannot settle it.",
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'confirm', 'dismiss', 'still_applies', 'obsolete'] },
        id: { type: 'integer', description: 'The dead end (required except for list)' },
        project_id: { type: 'integer', description: 'list: only this project' },
        attempted_approach: { type: 'string', description: 'confirm: a clearer description of what was tried' },
        failure_reason: { type: 'string', description: 'confirm: why it failed' },
        never_retry: { type: 'boolean' },
        dependencies: { type: 'array', items: { type: 'string' }, description: 'confirm: name@version it depends on' },
        reason: { type: 'string', description: 'dismiss: why it was not a failure; obsolete: why it no longer applies' },
        session_id: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const action = requireString(args, 'action');
      if (action === 'list') {
        const projectId = getNumber(args, 'project_id');
        const scope = projectId !== undefined ? { projectId } : {};
        const suggestions = listSuggestedDeadEnds(scope);
        const stale = listStaleDeadEnds(scope);
        return { suggestions, stale, count: suggestions.length + stale.length };
      }
      if (!REVIEW_ACTIONS.includes(action as ReviewAction)) throw new Error("action must be list, confirm, dismiss, still_applies or obsolete");
      const patch: { attempted_approach?: string; failure_reason?: string; never_retry?: boolean; dependencies?: DeadEndDependency[]; reason?: string } = {};
      const deps = getStringArray(args, 'dependencies');
      if (deps) patch.dependencies = deps.map(parseDependency);
      const obsoleteReason = getString(args, 'reason')?.trim();
      if (obsoleteReason) patch.reason = obsoleteReason;
      const approach = getString(args, 'attempted_approach')?.trim();
      const reason = getString(args, 'failure_reason')?.trim();
      const neverRetry = getBoolean(args, 'never_retry');
      if (approach) patch.attempted_approach = approach;
      if (reason) patch.failure_reason = reason;
      if (neverRetry !== undefined) patch.never_retry = neverRetry;
      return reviewDeadEnd(requireNumber(args, 'id'), action as ReviewAction, patch, getString(args, 'session_id') ?? null);
    },
  },
];
