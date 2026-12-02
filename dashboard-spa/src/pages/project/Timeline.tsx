import { useOutletContext } from 'react-router-dom';
import { Badge } from '../../components/ui/Badge';
import { CappedNote } from '../../components/ui/CappedNote';
import { snapshotTotal } from '../../lib/api';
import { externalHttpUrl, formatDateTime, timeSince, truncate } from '../../lib/format';
import type { ProjectOutletCtx } from '../ProjectLayout';

/**
 * An event's reference: a link when it is a web address (a pull request, a
 * commit page), plain text otherwise (a bare commit hash). Never a link to
 * anything but http(s): the value was written by an agent or a webhook.
 */
function Reference({ value }: { value: string }) {
  const url = externalHttpUrl(value);
  if (!url) return <span className="text-text-subtle font-mono" title={value}>{truncate(value, 12)}</span>;
  return (
    <a
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      title={url.href}
      className="text-accent font-mono hover:underline break-all"
    >
      {truncate(url.host + url.pathname, 48)} ↗
    </a>
  );
}

export function Timeline() {
  const { snapshot } = useOutletContext<ProjectOutletCtx>();
  const { activity } = snapshot;

  if (activity.length === 0) {
    return (
      <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
        No activity yet. Write paths (claim_task, log_decision, etc.) populate this timeline.
      </div>
    );
  }

  return (
    <div className="space-y-px">
      <CappedNote shown={activity.length} total={snapshotTotal(snapshot, 'activity')} what="events" />
      {activity.map((a) => (
        // Four columns from sm up; on a phone the time and action share the
        // first line and the details and session id each get their own.
        <div
          key={a.id}
          className="grid grid-cols-[5.5rem_minmax(0,1fr)] sm:grid-cols-[110px_160px_minmax(0,1fr)_140px] gap-x-3 gap-y-1 py-2 border-b border-border/40 items-baseline text-xs"
        >
          <div className="text-text-muted font-mono" title={formatDateTime(a.created_at)}>{timeSince(a.created_at)}</div>
          <div className="text-accent min-w-0 break-words">{a.action_type}</div>
          <div className="col-span-2 sm:col-span-1 min-w-0 text-text flex flex-wrap items-center gap-2">
            {a.action_details && <span className="min-w-0 break-words">{a.action_details}</span>}
            {a.entity_type && <Badge>{a.entity_type}#{a.entity_id ?? '?'}</Badge>}
            {a.ref_url && <Reference value={a.ref_url} />}
          </div>
          {a.session_id && (
            <div className="col-span-2 sm:col-span-1 min-w-0 text-text-muted font-mono text-[11px] break-all">{a.session_id}</div>
          )}
        </div>
      ))}
    </div>
  );
}
