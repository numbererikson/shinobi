// What Shinobi learned and waits for review.
//
// Two kinds wait: decision drafts (proposed by an agent at session closeout,
// extracted from a transcript or a voice note) and suggested dead ends (an
// approach given up in a session, a pull request closed without merging, a
// revert, the git history). The next session on the project reviews them:
// agent_bootstrap hands them over, the session checks each against the code
// and records its verdict with the reason (review_proposed_decision,
// review_dead_end), and it asks the owner only about a choice the code cannot
// settle. The Learned page lists what waits from every project; the owner can
// keep or forget one there too. What nobody reviews is purged after 30 days.

import { recordActivity } from '../models/activity.js';
import {
  approveDraft,
  countDraftsByStatus,
  DRAFT_TTL_DAYS,
  listDrafts,
  purgeExpiredDrafts,
  rejectDraft,
  type ApproveDraftOverrides,
  type DecisionDraft,
} from '../models/decision_drafts.js';
import { getDecision } from '../models/decisions.js';
import { countSuggestedDeadEnds, listSuggestedDeadEnds, purgeExpiredSuggestions, SUGGESTION_TTL_DAYS, type DeadEnd } from '../models/dead_ends.js';
import { projectTitles } from '../models/projects.js';
import { embedText, updateRowEmbedding } from './embedding/store.js';

const MAX_EACH = 200;
const DAY_MS = 86_400_000;

/** Who reviewed an item and why: a session records both, the owner on the dashboard neither. */
export interface Review {
  sessionId?: string | null;
  reason?: string;
}

type Waiting<T> = T & { project_title: string; expires_at: string };

export interface Learned {
  decisions: Array<Waiting<DecisionDraft>>;
  dead_ends: Array<Waiting<DeadEnd>>;
  /** How many wait; more than the lists hold when there are over 200 of a kind. */
  count: number;
}

/** When an item created at `createdAt` is purged unless someone reviews it, in the database's own format (UTC). */
export function expiresAt(createdAt: string, days: number): string {
  const created = new Date(`${createdAt.replace(' ', 'T')}${createdAt.includes('T') ? '' : 'Z'}`);
  return new Date(created.getTime() + days * DAY_MS).toISOString().slice(0, 19).replace('T', ' ');
}

export function listLearned(): Learned {
  const drafts = listDrafts({ status: 'pending', limit: MAX_EACH });
  const deadEnds = listSuggestedDeadEnds({ limit: MAX_EACH });
  const titles = projectTitles([...drafts, ...deadEnds].map((row) => row.project_id));
  const title = (id: number): string => titles.get(id) ?? `Project #${id}`;
  return {
    decisions: drafts.map((d) => ({ ...d, project_title: title(d.project_id), expires_at: expiresAt(d.created_at, DRAFT_TTL_DAYS) })),
    dead_ends: deadEnds.map((d) => ({ ...d, project_title: title(d.project_id), expires_at: expiresAt(d.created_at, SUGGESTION_TTL_DAYS) })),
    count: countLearned(),
  };
}

export function countLearned(): number {
  return countDraftsByStatus().pending + countSuggestedDeadEnds();
}

/** The line a review leaves in the project's timeline: what it was about and, from a session, why. */
export function reviewDetails(summary: string, reason: string | undefined): string {
  const why = reason?.trim();
  return (why ? `${summary.slice(0, 120)} · ${why}` : summary).slice(0, 200);
}

/**
 * Keep a draft: it becomes a decision, found by meaning at once. The decision
 * stays the proposing session's; the review is recorded in the timeline.
 */
export async function keepDecisionDraft(
  id: number,
  overrides: ApproveDraftOverrides = {},
  review: Review = {},
): Promise<{ draft: DecisionDraft; decisionId: number } | null> {
  const result = approveDraft(id, overrides);
  if (!result) return null;
  const decision = getDecision(result.decisionId);
  if (decision) await updateRowEmbedding('decisions', decision.id, embedText.decisions(decision));
  recordActivity({
    project_id: result.draft.project_id,
    session_id: review.sessionId ?? null,
    action_type: 'decision_draft_kept',
    action_details: reviewDetails(decision?.summary ?? result.draft.summary, review.reason),
    entity_type: 'decision',
    entity_id: result.decisionId,
  });
  return result;
}

/** Forget a draft: it stays rejected, so the Drafts tab of its project still shows it. */
export function forgetDecisionDraft(id: number, review: Review = {}): DecisionDraft | null {
  const draft = rejectDraft(id);
  if (!draft) return null;
  recordActivity({
    project_id: draft.project_id,
    session_id: review.sessionId ?? null,
    action_type: 'decision_draft_forgotten',
    action_details: reviewDetails(draft.summary, review.reason),
    entity_type: 'decision_draft',
    entity_id: draft.id,
  });
  return draft;
}

/** Purge what nobody reviewed in time, now and once a day (long-running servers). */
export function scheduleLearnedPurge(): void {
  const run = (): void => {
    try {
      const drafts = purgeExpiredDrafts();
      const deadEnds = purgeExpiredSuggestions();
      if (drafts + deadEnds > 0) {
        process.stderr.write(`shinobi: purged ${drafts} proposed decision(s) and ${deadEnds} dead-end suggestion(s) nobody reviewed in time\n`);
      }
    } catch (err) {
      process.stderr.write(`shinobi: purge of unreviewed proposals failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  };
  run();
  setInterval(run, DAY_MS).unref();
}
