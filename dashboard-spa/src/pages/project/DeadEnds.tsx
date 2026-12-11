import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { CappedNote } from '../../components/ui/CappedNote';
import { confirmDeadEnd, deadEndStillApplies, dismissDeadEnd, markDeadEndObsolete, snapshotTotal } from '../../lib/api';
import { externalHttpUrl, formatDateTime, timeSince } from '../../lib/format';
import { showToast, toastError } from '../../lib/toast';
import type { DeadEnd } from '../../lib/types';
import type { ProjectOutletCtx } from '../ProjectLayout';

const SOURCE_LABEL: Record<DeadEnd['source'], string> = {
  manual: 'logged',
  github_pr: 'PR closed without merging',
  git_revert: 'reverted commit',
  closeout: 'abandoned in a session',
  git_history: 'found in the git history',
};

/** A dead end Shinobi noticed: its evidence, and confirm (with the reason) or dismiss. */
function Suggestion({ dead, onDone }: { dead: DeadEnd; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function act(kind: 'confirm' | 'dismiss') {
    if (busy) return;
    setBusy(true);
    try {
      if (kind === 'confirm') await confirmDeadEnd(dead.id, reason.trim() ? { failure_reason: reason.trim() } : {});
      else await dismissDeadEnd(dead.id);
      await onDone();
    } catch (e) {
      toastError(kind === 'confirm' ? 'Could not confirm the dead end' : 'Could not dismiss the suggestion', e);
      setBusy(false);
    }
  }

  // Only an http(s) address becomes a link.
  const evidenceLink = externalHttpUrl(dead.evidence_url);

  return (
    <div className="bg-panel border border-warning/50 rounded p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
        <Badge className="bg-warning text-bg">suggested</Badge>
        <span>{SOURCE_LABEL[dead.source]}</span>
        <span title={formatDateTime(dead.created_at)}>· {timeSince(dead.created_at)}</span>
        {evidenceLink && (
          <a href={evidenceLink.href} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
            Open evidence ↗
          </a>
        )}
      </div>
      <div className="mt-2 text-text font-medium">{dead.attempted_approach}</div>
      <div className="mt-1 text-sm text-text-muted">{dead.failure_reason}</div>
      {dead.evidence && (
        <details className="mt-2 text-xs text-text-muted">
          <summary className="cursor-pointer select-none">Evidence</summary>
          <pre className="mt-1 whitespace-pre-wrap font-sans">{dead.evidence}</pre>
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
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void act('confirm')}>
          Confirm dead end
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act('dismiss')}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

const depsText = (d: DeadEnd): string => (d.dependencies ?? []).map((x) => (x.spec ? `${x.name}@${x.spec}` : x.name)).join(', ');

/** A dead end whose recorded dependency changed: still applies, or obsolete (with the reason). */
function MaybeStale({ dead, onDone }: { dead: DeadEnd; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function act(kind: 'still' | 'obsolete') {
    if (busy) return;
    if (kind === 'obsolete' && !reason.trim()) {
      showToast('err', 'Write why it no longer applies first.');
      return;
    }
    setBusy(true);
    try {
      if (kind === 'still') await deadEndStillApplies(dead.id);
      else await markDeadEndObsolete(dead.id, reason.trim());
      await onDone();
    } catch (e) {
      toastError(kind === 'still' ? 'Could not keep the dead end' : 'Could not mark the dead end obsolete', e);
      setBusy(false);
    }
  }

  return (
    <div className="bg-panel border border-accent/50 rounded p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
        <Badge className="bg-accent-2 text-white">may no longer apply</Badge>
        <span title={formatDateTime(dead.created_at)}>recorded {timeSince(dead.created_at)}</span>
        {depsText(dead) && <span>· depends on {depsText(dead)}</span>}
      </div>
      <div className="mt-2 text-text font-medium">{dead.attempted_approach}</div>
      <div className="mt-1 text-sm text-text-muted">{dead.failure_reason}</div>
      <div className="mt-2 text-sm text-text">{dead.stale_reason}</div>
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="If it no longer applies: why? (required for Obsolete)"
        aria-label={`Why dead end ${dead.id} no longer applies`}
        rows={2}
        className="mt-3 w-full bg-bg border border-border rounded px-3 py-2 text-sm text-text placeholder:text-text-dim focus:outline-none focus:border-accent"
      />
      <div className="mt-2 flex gap-2">
        <Button variant="primary" size="sm" disabled={busy} onClick={() => void act('still')}>
          Still applies
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act('obsolete')}>
          Obsolete
        </Button>
      </div>
    </div>
  );
}

export function DeadEnds() {
  const { snapshot, refresh } = useOutletContext<ProjectOutletCtx>();
  const suggested = snapshot.dead_ends.filter((d) => d.status === 'suggested');
  const stale = snapshot.dead_ends.filter((d) => d.status !== 'suggested' && d.stale_at && !d.obsolete_at);
  const confirmed = snapshot.dead_ends.filter((d) => d.status !== 'suggested');
  const warnings = snapshot.dead_end_warnings;

  return (
    <div className="space-y-6">
      <CappedNote shown={snapshot.dead_ends.length} total={snapshotTotal(snapshot, 'dead_ends')} what="dead ends" />
      {warnings && warnings.given > 0 && (
        <p className="text-xs text-text-muted">
          Warnings to an agent in the last 30 days: {warnings.given.toLocaleString()}. Agents called{' '}
          {warnings.helped.toLocaleString()} useful and {warnings.unhelpful.toLocaleString()} not.
        </p>
      )}
      {stale.length > 0 && (
        <section>
          <h2 className="text-sm font-medium text-text mb-1">May no longer apply ({stale.length})</h2>
          <p className="text-xs text-text-muted mb-3">
            Something they depend on changed since they were recorded. They still warn, a little below the others, until you decide.
          </p>
          <div className="space-y-3">
            {stale.map((d) => (
              <MaybeStale key={d.id} dead={d} onDone={refresh} />
            ))}
          </div>
        </section>
      )}

      {suggested.length > 0 && (
        <section>
          <h2 className="text-sm font-medium text-text mb-1">Suggested — waiting for review ({suggested.length})</h2>
          <p className="text-xs text-text-muted mb-3">
            Shinobi noticed these failures. Until you confirm or dismiss them they already warn in check_dead_ends at half weight; unconfirmed ones
            expire after 30 days.
          </p>
          <div className="space-y-3">
            {suggested.map((d) => (
              <Suggestion key={d.id} dead={d} onDone={refresh} />
            ))}
          </div>
        </section>
      )}

      {confirmed.length === 0 ? (
        <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
          No dead ends yet. Use <code>log_dead_end</code> when an approach fails.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[11px] uppercase tracking-wider text-text-muted text-left">
                <th className="font-medium pb-2 pr-3 w-12">ID</th>
                <th className="font-medium pb-2 pr-3">Attempted</th>
                <th className="font-medium pb-2 pr-3">Why it failed</th>
                <th className="font-medium pb-2 pr-3 w-32">Files</th>
                <th className="font-medium pb-2 pr-3 w-24">Flag</th>
                <th className="font-medium pb-2 w-24">Logged</th>
              </tr>
            </thead>
            <tbody>
              {confirmed.map((d) => (
                <tr key={d.id} className="border-b border-border/40 hover:bg-panel/40 align-top">
                  <td className="py-3 pr-3 text-text-muted font-mono">{d.id}</td>
                  <td className="py-3 pr-3 text-text font-medium">{d.attempted_approach}</td>
                  <td className="py-3 pr-3 text-text-muted">{d.failure_reason}</td>
                  <td className="py-3 pr-3 text-text-muted text-xs">
                    {(d.files_involved ?? []).map((f) => <div key={f}>{f}</div>)}
                  </td>
                  <td className="py-3 pr-3 space-y-1">
                    {d.never_retry && <Badge className="bg-danger text-white">never retry</Badge>}
                    {d.obsolete_at && (
                      <span title={d.obsolete_reason ?? undefined}>
                        <Badge>obsolete</Badge>
                      </span>
                    )}
                    {d.source !== 'manual' && <div className="text-[11px] text-text-muted">{SOURCE_LABEL[d.source]}</div>}
                    {depsText(d) && <div className="text-[11px] text-text-muted">depends on {depsText(d)}</div>}
                    {d.files_changed > 0 && <div className="text-[11px] text-text-muted">files changed {d.files_changed}× since</div>}
                  </td>
                  <td className="py-3 text-text-muted text-xs whitespace-nowrap" title={formatDateTime(d.created_at)}>{timeSince(d.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
