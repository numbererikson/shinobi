import { recordActivity } from '../../models/activity.js';
import { countDraftsByStatus, listDrafts, type ApproveDraftOverrides } from '../../models/decision_drafts.js';
import {
  decisionsForFile,
  getDecision,
  listDecisions,
  logDecision,
  updateDecisionStatus,
  type DecisionKind,
  type DecisionStatus,
} from '../../models/decisions.js';
import { embedText, updateRowEmbedding } from '../../services/embedding/store.js';
import { forgetDecisionDraft, keepDecisionDraft } from '../../services/learned.js';
import {
  getNumber,
  getString,
  getStringArray,
  requireNumber,
  requireString,
} from './args.js';
import type { ShinobiTool } from './types.js';

const KIND_ENUM = ['architecture', 'library', 'pattern', 'tradeoff', 'workaround', 'other'] as const;
const STATUS_ENUM = ['open', 'fix_now', 'fix_later', 'wontfix', 'fixed', 'false_positive'] as const;

export const decisionTools: ShinobiTool[] = [
  {
    name: 'log_decision',
    description: 'Record a decision in the durable decision log. Architectural choices, library picks, tradeoffs, workarounds. Embeds summary+rationale for semantic recall when SHINOBI_EMBED_PROVIDER is configured.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'integer' },
        subtask_id: { type: 'integer' },
        summary: { type: 'string', description: 'Short one-liner' },
        rationale: { type: 'string', description: 'Full reasoning' },
        alternatives_considered: { type: 'string' },
        files_touched: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        kind: { type: 'string', enum: [...KIND_ENUM], default: 'other' },
        session_id: { type: 'string' },
      },
      required: ['project_id', 'summary', 'rationale'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const decision = logDecision({
        project_id: requireNumber(args, 'project_id'),
        subtask_id: getNumber(args, 'subtask_id') ?? null,
        summary: requireString(args, 'summary'),
        rationale: requireString(args, 'rationale'),
        alternatives_considered: getString(args, 'alternatives_considered'),
        files_touched: getStringArray(args, 'files_touched'),
        tags: getStringArray(args, 'tags'),
        kind: getString(args, 'kind') as DecisionKind | undefined,
        claude_session_id: getString(args, 'session_id'),
      });
      const embedded = await updateRowEmbedding('decisions', decision.id, embedText.decisions(decision));
      recordActivity({
        project_id: decision.project_id,
        session_id: decision.claude_session_id,
        action_type: 'log_decision',
        action_details: decision.summary,
        entity_type: 'decision',
        entity_id: decision.id,
      });
      return { ...decision, embedded: embedded !== null, embedding_provider: embedded?.provider ?? null };
    },
  },
  {
    name: 'decisions_for_file',
    description: 'Return every decision whose files_touched contains the given path. Useful when opening a file you have not touched in months.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string' },
        limit: { type: 'integer', default: 50 },
      },
      required: ['file_path'],
      additionalProperties: false,
    },
    handler: (args) => decisionsForFile(requireString(args, 'file_path'), getNumber(args, 'limit') ?? 50),
  },
  {
    name: 'update_decision_status',
    description: 'Move a decision through its lifecycle (open / fix_now / fix_later / wontfix / fixed / false_positive). Stamps decided_at automatically on closing states.',
    inputSchema: {
      type: 'object',
      properties: {
        decision_id: { type: 'integer' },
        status: { type: 'string', enum: [...STATUS_ENUM] },
        fixed_in_commit_sha: { type: 'string' },
        session_id: { type: 'string' },
      },
      required: ['decision_id', 'status'],
      additionalProperties: false,
    },
    handler: (args) => {
      const decisionId = requireNumber(args, 'decision_id');
      const status = requireString(args, 'status') as DecisionStatus;
      const updated = updateDecisionStatus(decisionId, status, getString(args, 'fixed_in_commit_sha'));
      if (updated) {
        recordActivity({
          project_id: updated.project_id,
          session_id: getString(args, 'session_id'),
          action_type: 'decision_status_changed',
          action_details: `${status}`,
          entity_type: 'decision',
          entity_id: updated.id,
        });
      }
      return updated;
    },
  },
  {
    name: 'review_proposed_decision',
    description:
      'Review decisions that were proposed and nobody confirmed: by an agent at session_closeout (proposed_decisions), or read from a transcript or a voice note. ' +
      'agent_bootstrap hands over those of its project. Check each against the code, the git history and the project\'s decisions. ' +
      'action list: those waiting (optionally for one project). keep: it holds and a later session should know it; it becomes a decision (pass a clearer summary, rationale or kind if needed). ' +
      'forget: a duplicate of a decision or a rule, trivia, or what the code contradicts. Pass reason with keep and forget: it goes to the project timeline. ' +
      'Ask the user only about a choice the code cannot settle.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'keep', 'forget'] },
        id: { type: 'integer', description: 'The proposed decision (required except for list)' },
        project_id: { type: 'integer', description: 'list: only this project' },
        reason: { type: 'string', description: 'keep / forget: why, as checked' },
        summary: { type: 'string', description: 'keep: a clearer one-liner' },
        rationale: { type: 'string', description: 'keep: a clearer reasoning' },
        kind: { type: 'string', enum: [...KIND_ENUM], description: 'keep: a better kind' },
        session_id: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const action = requireString(args, 'action');
      if (action === 'list') {
        const projectId = getNumber(args, 'project_id');
        const proposed = listDrafts({ ...(projectId !== undefined ? { projectId } : {}), status: 'pending', limit: 200 });
        return { proposed, count: countDraftsByStatus(projectId).pending };
      }
      if (action !== 'keep' && action !== 'forget') throw new Error('action must be list, keep or forget');
      const id = requireNumber(args, 'id');
      const reason = getString(args, 'reason')?.trim();
      if (!reason) throw new Error(`reason is required: say why proposed decision #${id} is ${action === 'keep' ? 'kept' : 'forgotten'}`);
      const review = { sessionId: getString(args, 'session_id') ?? null, reason };
      if (action === 'forget') {
        const draft = forgetDecisionDraft(id, review);
        if (!draft) throw new Error(`proposed decision #${id} not found`);
        return { action, draft };
      }
      const overrides: ApproveDraftOverrides = {};
      const summary = getString(args, 'summary')?.trim();
      const rationale = getString(args, 'rationale')?.trim();
      const kind = getString(args, 'kind');
      if (summary) overrides.summary = summary;
      if (rationale) overrides.rationale = rationale;
      if (kind) overrides.kind = kind as DecisionKind;
      const result = await keepDecisionDraft(id, overrides, review);
      if (!result) throw new Error(`proposed decision #${id} not found`);
      return { action, draft: result.draft, decision: getDecision(result.decisionId) };
    },
  },
];

void listDecisions;
