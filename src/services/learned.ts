// What Shinobi learned and waits for the owner to keep or forget.
//
// Two kinds wait: decision drafts (proposed by an agent at session closeout,
// extracted from a transcript or a voice note) and suggested dead ends (an
// approach given up in a session, a pull request closed without merging, a
// revert, the git history). The Learned page lists them from every project.
// Keeping a draft makes it a decision; keeping a dead end confirms it (that
// path is reviewDeadEnd in dead-ends/suggest.ts).

import { recordActivity } from '../models/activity.js';
import { approveDraft, countDraftsByStatus, listDrafts, rejectDraft, type ApproveDraftOverrides, type DecisionDraft } from '../models/decision_drafts.js';
import { getDecision } from '../models/decisions.js';
import { countSuggestedDeadEnds, listSuggestedDeadEnds, type DeadEnd } from '../models/dead_ends.js';
import { projectTitles } from '../models/projects.js';
import { embedText, updateRowEmbedding } from './embedding/store.js';
import { sendPushSafe, type SafePushResult } from './push/web-push.js';

/** The dashboard page where they wait. */
export const LEARNED_PAGE = '/learned';
const MAX_EACH = 200;
const MAX_PUSH_BODY = 300;

export interface Learned {
  decisions: Array<DecisionDraft & { project_title: string }>;
  dead_ends: Array<DeadEnd & { project_title: string }>;
  /** How many wait; more than the lists hold when there are over 200 of a kind. */
  count: number;
}

export function listLearned(): Learned {
  const drafts = listDrafts({ status: 'pending', limit: MAX_EACH });
  const deadEnds = listSuggestedDeadEnds({ limit: MAX_EACH });
  const titles = projectTitles([...drafts, ...deadEnds].map((row) => row.project_id));
  const title = (id: number): string => titles.get(id) ?? `Project #${id}`;
  return {
    decisions: drafts.map((d) => ({ ...d, project_title: title(d.project_id) })),
    dead_ends: deadEnds.map((d) => ({ ...d, project_title: title(d.project_id) })),
    count: countLearned(),
  };
}

export function countLearned(): number {
  return countDraftsByStatus().pending + countSuggestedDeadEnds();
}

/** Keep a draft: it becomes a decision, found by meaning at once. */
export async function keepDecisionDraft(
  id: number,
  overrides: ApproveDraftOverrides = {},
): Promise<{ draft: DecisionDraft; decisionId: number } | null> {
  const result = approveDraft(id, overrides);
  if (!result) return null;
  const decision = getDecision(result.decisionId);
  if (decision) await updateRowEmbedding('decisions', decision.id, embedText.decisions(decision));
  recordActivity({
    project_id: result.draft.project_id,
    session_id: null,
    action_type: 'decision_draft_kept',
    action_details: (decision?.summary ?? result.draft.summary).slice(0, 200),
    entity_type: 'decision',
    entity_id: result.decisionId,
  });
  return result;
}

/** Forget a draft: it stays rejected, so the Drafts tab of its project still shows it. */
export function forgetDecisionDraft(id: number): DecisionDraft | null {
  const draft = rejectDraft(id);
  if (!draft) return null;
  recordActivity({
    project_id: draft.project_id,
    session_id: null,
    action_type: 'decision_draft_forgotten',
    action_details: draft.summary.slice(0, 200),
    entity_type: 'decision_draft',
    entity_id: draft.id,
  });
  return draft;
}

/** One notification for what a session left to keep or forget. Never throws. */
export async function notifyLearned(project: { id: number; title: string }, items: string[]): Promise<SafePushResult | null> {
  if (items.length === 0) return null;
  const n = items.length;
  const body = `${project.title}: ${items.map((t) => t.replace(/\s+/g, ' ').trim()).join(' · ')}`;
  return sendPushSafe({
    title: `${n} thing${n === 1 ? '' : 's'} to keep or forget`,
    body: body.length > MAX_PUSH_BODY ? `${body.slice(0, MAX_PUSH_BODY - 1)}…` : body,
    tag: `learned-${project.id}`,
    url: LEARNED_PAGE,
  });
}
