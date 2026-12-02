import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loading } from '../components/ui/Loading';
import { errorMessage, getSessionsCount, listAllSessions } from '../lib/api';
import { formatDateTime, timeSince } from '../lib/format';
import type { Session } from '../lib/types';

/** How many sessions the page loads: the latest ones. The total is asked for separately. */
const SESSIONS_LIMIT = 500;

export function AllSessions() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  // The real number of sessions; null until known, and on a server that does not report it.
  const [total, setTotal] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    listAllSessions(SESSIONS_LIMIT)
      .then(setSessions)
      .catch((e: unknown) => setErr(errorMessage(e)));
    getSessionsCount()
      .then((r) => setTotal(r.total))
      .catch(() => setTotal(null));
  }, []);

  if (err) return <div className="text-danger" role="alert">Could not load the sessions: {err}</div>;
  if (!sessions) return <Loading />;

  const count = Math.max(total ?? 0, sessions.length);

  return (
    <div>
      <header className="border-b border-border pb-3 mb-6">
        <h1 className="text-2xl text-text">All sessions</h1>
        <div className="text-text-muted text-xs mt-1">
          {count.toLocaleString()} session{count === 1 ? '' : 's'}
          {count > sessions.length && `, showing the latest ${sessions.length.toLocaleString()}`}
        </div>
      </header>

      {sessions.length === 0 ? (
        <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
          No sessions yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[11px] uppercase tracking-wider text-text-muted text-left">
                <th className="font-medium pb-2 pr-3">Session ID</th>
                <th className="font-medium pb-2 pr-3 w-24">Project</th>
                <th className="font-medium pb-2 pr-3 w-32">Started</th>
                <th className="font-medium pb-2 pr-3 w-32">Ended</th>
                <th className="font-medium pb-2 pr-3 w-24">Duration</th>
                <th className="font-medium pb-2 w-20">Tool calls</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.session_id} className="border-b border-border/40 hover:bg-panel/40">
                  <td className="py-2 pr-3 text-text font-mono text-xs">
                    <Link to={`/sessions/${encodeURIComponent(s.session_id)}`} className="text-accent hover:underline">
                      {s.session_id}
                    </Link>
                  </td>
                  <td className="py-2 pr-3 text-text-muted">
                    {s.project_id ? (
                      <Link to={`/projects/${s.project_id}`} className="hover:text-accent hover:underline">#{s.project_id}</Link>
                    ) : ''}
                  </td>
                  <td className="py-2 pr-3 text-text-muted text-xs whitespace-nowrap" title={formatDateTime(s.started_at)}>{timeSince(s.started_at)}</td>
                  <td className="py-2 pr-3 text-text-muted text-xs whitespace-nowrap" title={formatDateTime(s.ended_at)}>{s.ended_at ? timeSince(s.ended_at) : 'active'}</td>
                  <td className="py-2 pr-3 text-text-muted text-xs">{s.duration_seconds ? `${Math.floor(s.duration_seconds / 60)}m` : ''}</td>
                  <td className="py-2 text-text-muted text-xs">{s.tool_calls_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
