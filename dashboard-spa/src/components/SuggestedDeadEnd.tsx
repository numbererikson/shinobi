import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { confirmDeadEnd, dismissDeadEnd } from '../lib/api';
import { externalHttpUrl, formatDate, formatDateTime, timeSince } from '../lib/format';
import { toastError } from '../lib/toast';
import type { DeadEnd } from '../lib/types';

export const DEAD_END_SOURCE: Record<DeadEnd['source'], string> = {
  manual: 'logged',
  github_pr: 'PR closed without merging',
  git_revert: 'reverted commit',
  closeout: 'given up in a session',
  git_history: 'found in the git history',
};

/**
 * A dead end waiting for review, with its evidence. Keep confirms it (with the
 * reason typed here, if any); Forget deletes it. `project` shows which project
 * it belongs to, where several projects are listed together; `expiresAt` when
 * it goes away unless someone reviews it.
 */
export function SuggestedDeadEnd({
  dead,
  onDone,
  project,
  expiresAt,
}: {
  dead: DeadEnd;
  onDone: (kept: boolean) => Promise<void>;
  project?: { id: number; title: string };
  expiresAt?: string;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function act(keep: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      if (keep) await confirmDeadEnd(dead.id, reason.trim() ? { failure_reason: reason.trim() } : {});
      else await dismissDeadEnd(dead.id);
      await onDone(keep);
    } catch (e) {
      toastError(keep ? 'Could not keep the dead end' : 'Could not forget the dead end', e);
      setBusy(false);
    }
  }

  // Only an http(s) address becomes a link.
  const evidenceLink = externalHttpUrl(dead.evidence_url);

  return (
    <div className="bg-panel border border-warning/50 rounded p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
        <Badge className="bg-warning text-bg">{project ? 'did not work' : 'suggested'}</Badge>
        {project && (
          <Link to={`/projects/${project.id}/dead-ends`} className="text-text hover:text-accent hover:underline">
            {project.title}
          </Link>
        )}
        <span>{DEAD_END_SOURCE[dead.source]}</span>
        <span title={formatDateTime(dead.created_at)}>· {timeSince(dead.created_at)}</span>
        {expiresAt && <span title={formatDateTime(expiresAt)}>· gone after {formatDate(expiresAt)} unless reviewed</span>}
        {evidenceLink && (
          <a href={evidenceLink.href} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
            Open evidence ↗
          </a>
        )}
      </div>
      <div className="mt-2 text-text font-medium break-words">{dead.attempted_approach}</div>
      <div className="mt-1 text-sm text-text-muted break-words">{dead.failure_reason}</div>
      {dead.evidence && (
        <details className="mt-2 text-xs text-text-muted">
          <summary className="cursor-pointer select-none">Evidence</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words font-sans">{dead.evidence}</pre>
        </details>
      )}
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Why did it fail? (optional, replaces the text above)"
        aria-label={`Why dead end ${dead.id} failed (optional)`}
        rows={2}
        className="mt-3 w-full bg-bg border border-border rounded px-3 py-2 text-sm text-text placeholder:text-text-dim focus:outline-none focus:border-accent"
      />
      <div className="mt-2 flex gap-2">
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void act(true)}>
          Keep
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act(false)}>
          Forget
        </Button>
      </div>
    </div>
  );
}
