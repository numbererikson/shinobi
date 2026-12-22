// Turning failure signals into dead-end suggestions, and reviewing them.
//
// Shinobi never writes a confirmed dead end on its own: a signal (a PR closed
// without merging, a revert, an approach abandoned in a session) becomes a
// *suggestion* with its evidence. It shows in check_dead_ends at half weight
// right away. The next session on the project checks it against the code and
// confirms it (optionally rewording it) or dismisses it, with the reason; the
// owner can do the same on the dashboard. Unreviewed suggestions expire after
// 30 days (services/learned.ts purges them).

import { recordActivity } from '../../models/activity.js';
import {
  clearDeadEndStale,
  confirmDeadEnd,
  dismissDeadEnd,
  getDeadEnd,
  setDeadEndObsolete,
  suggestDeadEnd,
  withdrawSuggestion,
  type ConfirmDeadEndPatch,
  type DeadEnd,
  type SuggestDeadEndInput,
} from '../../models/dead_ends.js';
import { embedText, updateRowEmbedding } from '../embedding/store.js';
import { reviewDetails } from '../learned.js';

/** Record a suggestion and embed it. A repeated `source_ref` returns the existing row. */
export async function recordSuggestion(input: SuggestDeadEndInput): Promise<{ dead: DeadEnd; created: boolean }> {
  const result = suggestDeadEnd(input);
  if (!result.created) return result;
  await updateRowEmbedding('dead_ends', result.dead.id, embedText.dead_ends(result.dead));
  recordActivity({
    project_id: result.dead.project_id,
    session_id: input.claude_session_id ?? null,
    action_type: 'dead_end_suggested',
    action_details: `${input.source}: ${result.dead.attempted_approach.slice(0, 180)}`,
    entity_type: 'dead_end',
    entity_id: result.dead.id,
    ref_url: input.evidence_url ?? null,
  });
  return result;
}

/** Take back a pending suggestion whose cause went away (a reopened PR). */
export function withdrawSuggestionFor(sourceRef: string, projectId: number | null): boolean {
  const removed = withdrawSuggestion(sourceRef);
  if (removed) {
    recordActivity({
      project_id: projectId,
      session_id: null,
      action_type: 'dead_end_suggestion_withdrawn',
      action_details: sourceRef,
      entity_type: 'dead_end',
      entity_id: null,
    });
  }
  return removed;
}

export type ReviewAction = 'confirm' | 'dismiss' | 'still_applies' | 'obsolete';

/**
 * Review a dead end:
 * - confirm a suggestion (optionally with a better approach / reason / dependencies);
 * - dismiss a suggestion (deleted; `reason` goes to the timeline);
 * - still_applies: a flagged dead end holds after the change (flag cleared,
 *   recorded versions moved forward);
 * - obsolete: it no longer applies (needs `reason`; history kept).
 * A changed approach is embedded again.
 */
export async function reviewDeadEnd(
  id: number,
  action: ReviewAction,
  patch: ConfirmDeadEndPatch & { reason?: string } = {},
  sessionId: string | null = null,
): Promise<{ action: ReviewAction; dead: DeadEnd }> {
  const before = getDeadEnd(id);
  if (!before) throw new Error(`dead end #${id} not found`);
  if (action === 'still_applies' || action === 'obsolete') {
    let dead: DeadEnd;
    if (action === 'still_applies') {
      if (!before.stale_at) throw new Error(`dead end #${id} is not flagged as possibly no longer applying`);
      dead = clearDeadEndStale(id)!;
    } else {
      const reason = patch.reason?.trim();
      if (!reason) throw new Error('reason is required when marking a dead end obsolete');
      dead = setDeadEndObsolete(id, true, reason)!;
    }
    recordActivity({
      project_id: dead.project_id,
      session_id: sessionId,
      action_type: action === 'still_applies' ? 'dead_end_still_applies' : 'dead_end_obsolete',
      action_details: `#${id}${action === 'obsolete' ? `: ${patch.reason}` : ''}`.slice(0, 200),
      entity_type: 'dead_end',
      entity_id: id,
    });
    return { action, dead };
  }
  if (action === 'dismiss') {
    const dismissed = dismissDeadEnd(id)!;
    recordActivity({
      project_id: dismissed.project_id,
      session_id: sessionId,
      action_type: 'dead_end_dismissed',
      action_details: reviewDetails(dismissed.attempted_approach, patch.reason),
      entity_type: 'dead_end',
      entity_id: id,
    });
    return { action, dead: dismissed };
  }
  const confirmed = confirmDeadEnd(id, patch)!;
  if (confirmed.attempted_approach !== before.attempted_approach) {
    await updateRowEmbedding('dead_ends', id, embedText.dead_ends(confirmed));
  }
  recordActivity({
    project_id: confirmed.project_id,
    session_id: sessionId,
    action_type: 'dead_end_confirmed',
    action_details: confirmed.attempted_approach.slice(0, 200),
    entity_type: 'dead_end',
    entity_id: id,
  });
  return { action, dead: getDeadEnd(id)! };
}
