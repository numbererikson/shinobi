import { useCallback, useEffect, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import type { ProjectOutletCtx } from '../ProjectLayout';
import { Button } from '../../components/ui/Button';
import { Loading } from '../../components/ui/Loading';
import {
  costIngest,
  errorMessage,
  getProjectCostStats,
  getProjectTimeStats,
  snapshotTotal,
  type ProjectCostStats,
  type ProjectTimeStats,
  type SnapshotListKind,
} from '../../lib/api';
import { formatDateTime, parseServerTime } from '../../lib/format';
import { STATUS_LABEL } from '../../lib/labels';
import { showToast, toastError } from '../../lib/toast';

function fmtDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="bg-panel border border-border rounded p-3">
      <div className="text-[11px] uppercase tracking-wider text-text-muted">{label}</div>
      <div className="text-2xl text-text mt-1">{typeof value === 'number' ? value.toLocaleString() : value}</div>
      {hint && <div className="text-[11px] text-text-subtle mt-0.5">{hint}</div>}
    </div>
  );
}

function StatsFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="text-danger text-sm flex items-start gap-2 mb-3" role="alert">
      <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
      <span className="flex-1 min-w-0 break-words">Could not load these figures: {message}</span>
      <Button size="sm" variant="default" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

export function Analytics() {
  const { snapshot, openSubtask } = useOutletContext<ProjectOutletCtx>();
  const { subtasks, decisions, activity, plan_history, draft_counts, project } = snapshot;

  const [timeStats, setTimeStats] = useState<ProjectTimeStats | null>(null);
  const [costStats, setCostStats] = useState<ProjectCostStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [ingesting, setIngesting] = useState(false);
  // Only the newest request may write its answer (project switched, Retry pressed twice).
  const requestSeq = useRef(0);

  const loadStats = useCallback(async () => {
    const request = ++requestSeq.current;
    setStatsError(null);
    try {
      const [time, cost] = await Promise.all([getProjectTimeStats(project.id), getProjectCostStats(project.id)]);
      if (request !== requestSeq.current) return;
      setTimeStats(time);
      setCostStats(cost);
    } catch (e) {
      if (request !== requestSeq.current) return;
      setStatsError(errorMessage(e));
    }
  }, [project.id]);

  useEffect(() => {
    setTimeStats(null);
    setCostStats(null);
    void loadStats();
    return () => {
      requestSeq.current++;
    };
  }, [loadStats]);

  const runIngest = async (): Promise<void> => {
    setIngesting(true);
    try {
      const r = await costIngest({ since_hours: 24 * 30 });
      showToast('ok', `Read ${r.parsed.toLocaleString()} transcripts and saved ${r.upserted.toLocaleString()} sessions, about $${r.total_cost_usd.toFixed(2)} in all.`);
      await loadStats();
    } catch (e) {
      toastError('Could not ingest the transcripts', e);
    } finally {
      setIngesting(false);
    }
  };

  const subtaskTitleById = new Map(subtasks.map((s) => [s.id, s.title]));

  /** A task named in a figures row: opens its drawer; plain text when the task is gone. */
  const taskRef = (id: number) => {
    const title = subtaskTitleById.get(id);
    if (title === undefined) return <span className="text-text-muted">#{id} (deleted)</span>;
    return (
      <button type="button" onClick={() => openSubtask(id)} className="text-left hover:text-accent hover:underline">
        #{id} {title}
      </button>
    );
  };

  const subCounts = {
    todo: subtasks.filter((s) => s.status === 'todo').length,
    in_progress: subtasks.filter((s) => s.status === 'in_progress').length,
    done: subtasks.filter((s) => s.status === 'done').length,
  };

  // Totals are the server's own counts. A figure worked out from a loaded list
  // covers only the rows that were loaded: when the list was cut, the figure
  // says which part it counted.
  const total = (kind: SnapshotListKind) => snapshotTotal(snapshot, kind);
  const countedIn = (kind: 'decisions' | 'activity'): string | undefined =>
    total(kind) > snapshot[kind].length ? `in the latest ${snapshot[kind].length.toLocaleString()}` : undefined;

  // Open and fixed decisions and the events of the last day: the server's
  // figures over every row when it sends them (no hint needed). A server that
  // does not send them gets the loaded rows counted, with the hint.
  interface Figure {
    value: number;
    hint?: string;
  }
  const byStatus = snapshot.counts?.decisions_by_status;
  const decisionsWith = (status: 'open' | 'fixed'): Figure =>
    byStatus
      ? { value: byStatus[status] ?? 0 } // a status with no decisions is left out of the map
      : { value: decisions.filter((d) => d.status === status).length, hint: countedIn('decisions') };
  const openDecisions = decisionsWith('open');
  const fixedDecisions = decisionsWith('fixed');

  const serverLast24h = snapshot.counts?.activity_last_24h;
  const now = Date.now();
  const eventsLast24h: Figure =
    typeof serverLast24h === 'number'
      ? { value: serverLast24h }
      : {
          value: activity.filter((a) => {
            const t = parseServerTime(a.created_at);
            return t !== null && now - t.getTime() < 86_400_000;
          }).length,
          hint: countedIn('activity'),
        };

  const actionCounts = new Map<string, number>();
  for (const a of activity) actionCounts.set(a.action_type, (actionCounts.get(a.action_type) ?? 0) + 1);
  const recentActions = [...actionCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);

  return (
    <div>
      <section className="mb-6">
        <h3 className="text-sm text-text mb-3">Tasks</h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="total" value={total('subtasks')} />
          <Stat label={STATUS_LABEL.todo} value={subCounts.todo} />
          <Stat label={STATUS_LABEL.in_progress} value={subCounts.in_progress} />
          <Stat label={STATUS_LABEL.done} value={subCounts.done} />
        </div>
      </section>

      <section className="mb-6">
        <h3 className="text-sm text-text mb-3">Memory</h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="decisions" value={total('decisions')} />
          <Stat label="decisions open" value={openDecisions.value} hint={openDecisions.hint} />
          <Stat label="decisions fixed" value={fixedDecisions.value} hint={fixedDecisions.hint} />
          <Stat label="drafts pending" value={draft_counts.pending} />
          <Stat label="drafts approved" value={draft_counts.approved} />
          <Stat label="dead ends" value={total('dead_ends')} />
          <Stat label="notes" value={total('notes')} />
          <Stat label="plan versions" value={plan_history.length} />
        </div>
      </section>

      <section className="mb-6">
        <h3 className="text-sm text-text mb-3">Time on task</h3>
        {statsError && <StatsFailed message={statsError} onRetry={() => void loadStats()} />}
        {timeStats === null ? (
          statsError ? null : <Loading />
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
              <Stat label="total time" value={fmtDuration(timeStats.total_seconds)} />
              <Stat label="sessions with a task" value={timeStats.session_count} />
              <Stat label="tasks tracked" value={timeStats.per_subtask.length} />
            </div>
            {timeStats.per_subtask.length === 0 ? (
              <div className="text-text-muted text-sm">
                No time-tracked sessions yet. A session counts toward a task when it is linked to it at <code>claim_task</code>.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[11px] uppercase tracking-wider text-text-muted text-left">
                      <th className="pb-2 pr-3">Task</th>
                      <th className="pb-2 pr-3 text-right">Duration</th>
                      <th className="pb-2 pr-3 text-right">Sessions</th>
                      <th className="pb-2 text-right">Last touched</th>
                    </tr>
                  </thead>
                  <tbody>
                    {timeStats.per_subtask.slice(0, 20).map((row) => (
                      <tr key={row.subtask_id} className="border-b border-border/40">
                        <td className="py-1.5 pr-3 text-text">{taskRef(row.subtask_id)}</td>
                        <td className="py-1.5 pr-3 text-text text-right font-mono">{fmtDuration(row.total_seconds)}</td>
                        <td className="py-1.5 pr-3 text-text text-right">{row.session_count}{row.open_sessions > 0 ? <span className="text-warning"> ({row.open_sessions} open)</span> : null}</td>
                        <td className="py-1.5 text-text-muted text-right text-xs whitespace-nowrap">{row.last_session_at ? formatDateTime(row.last_session_at) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="mb-6">
        <div className="flex items-baseline justify-between gap-3 mb-3">
          <h3 className="text-sm text-text">AI token cost</h3>
          <button
            onClick={() => void runIngest()}
            disabled={ingesting}
            className="text-[11px] uppercase tracking-wider text-accent hover:underline disabled:text-text-dim"
          >
            {ingesting ? 'Ingesting…' : 'Ingest transcripts'}
          </button>
        </div>
        {statsError && <StatsFailed message={statsError} onRetry={() => void loadStats()} />}
        {costStats === null ? (
          statsError ? null : <Loading />
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
              <Stat label="total cost" value={`$${costStats.total_cost_usd.toFixed(2)}`} />
              <Stat label="costed sessions" value={costStats.session_count} />
              <Stat label="tasks with cost" value={costStats.per_subtask.length} />
            </div>
            {costStats.per_subtask.length === 0 ? (
              <div className="text-text-muted text-sm">
                No cost data yet. Use “Ingest transcripts” above to read the Claude Code transcripts in <code>~/.claude/projects/</code>.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-[11px] uppercase tracking-wider text-text-muted text-left">
                      <th className="pb-2 pr-3">Task</th>
                      <th className="pb-2 pr-3 text-right">Cost (USD)</th>
                      <th className="pb-2 pr-3 text-right">Input tokens</th>
                      <th className="pb-2 pr-3 text-right">Output tokens</th>
                      <th className="pb-2 text-right">Models</th>
                    </tr>
                  </thead>
                  <tbody>
                    {costStats.per_subtask.slice(0, 20).map((row) => (
                      <tr key={row.subtask_id} className="border-b border-border/40">
                        <td className="py-1.5 pr-3 text-text">{taskRef(row.subtask_id)}</td>
                        <td className="py-1.5 pr-3 text-text text-right font-mono">${row.total_cost_usd.toFixed(4)}</td>
                        <td className="py-1.5 pr-3 text-text-muted text-right font-mono text-xs">{row.total_input_tokens.toLocaleString()}</td>
                        <td className="py-1.5 pr-3 text-text-muted text-right font-mono text-xs">{row.total_output_tokens.toLocaleString()}</td>
                        <td className="py-1.5 text-text-muted text-right text-xs">{row.by_model.map((m) => m.model.replace('claude-', '')).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="mb-6">
        <h3 className="text-sm text-text mb-3">Activity</h3>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-4">
          <Stat label="sessions" value={total('sessions')} />
          <Stat label="events" value={total('activity')} />
          <Stat label="events in 24 h" value={eventsLast24h.value} hint={eventsLast24h.hint} />
        </div>
        <h3 className="text-sm text-text mb-3">
          Actions by count
          {total('activity') > activity.length && (
            <span className="text-text-muted font-normal">
              {' '}(the latest {activity.length.toLocaleString()} of {total('activity').toLocaleString()} events)
            </span>
          )}
        </h3>
        {recentActions.length === 0 ? (
          <div className="text-text-muted text-sm">No activity yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-[11px] uppercase tracking-wider text-text-muted text-left"><th className="pb-2 pr-3">Action</th><th className="pb-2">Count</th></tr></thead>
              <tbody>
                {recentActions.map(([action, count]) => (
                  <tr key={action} className="border-b border-border/40">
                    <td className="py-1.5 pr-3 text-text font-mono text-xs">{action}</td>
                    <td className="py-1.5 text-text">{count.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
