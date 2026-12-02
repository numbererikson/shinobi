import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Loading } from '../components/ui/Loading';
import { cancelApprovalApi, errorMessage, listApprovalsApi, respondToApprovalApi, type Approval } from '../lib/api';
import { formatDateTime, timeSince, truncate } from '../lib/format';
import { toastError } from '../lib/toast';

const POLL_MS = 4000;

export function Approvals() {
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  // "/approvals#approval-12" (a notification's link) scrolls to that approval.
  const location = useLocation();
  const focusId = /^#approval-(\d+)$/.exec(location.hash)?.[1] ?? null;
  const scrolledFor = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await listApprovalsApi();
      setApprovals(data);
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // Once per visit, after the list is on screen: the list refreshes every few
  // seconds and must not pull the page back each time.
  const loaded = approvals !== null;
  useEffect(() => {
    if (!loaded || !focusId) return;
    const visit = `${location.key}:${focusId}`;
    if (scrolledFor.current === visit) return;
    scrolledFor.current = visit;
    document.getElementById(`approval-${focusId}`)?.scrollIntoView({ block: 'center' });
  }, [loaded, focusId, location.key]);

  async function respond(id: number, value: string) {
    setBusy(id);
    try {
      await respondToApprovalApi(id, value);
      await load();
    } catch (e) {
      toastError('Could not send the answer', e);
    } finally {
      setBusy(null);
    }
  }

  async function cancel(id: number) {
    if (!window.confirm('Cancel this approval request? The agent that asked gets no answer.')) return;
    setBusy(id);
    try {
      await cancelApprovalApi(id);
      await load();
    } catch (e) {
      toastError('Could not cancel the approval', e);
    } finally {
      setBusy(null);
    }
  }

  if (!approvals) {
    if (err) {
      return (
        <div className="max-w-3xl">
          <div className="text-danger text-sm mb-3 break-words" role="alert">Could not load the approvals: {err}</div>
          <Button variant="primary" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      );
    }
    return <Loading />;
  }

  const pending = approvals.filter((a) => a.status === 'pending');
  const recent = approvals.filter((a) => a.status !== 'pending').slice(0, 50);

  const meta = (a: Approval) => (
    <div className="text-text-muted text-xs">
      #{a.id}
      {a.project_id && <> · <Link to={`/projects/${a.project_id}`} className="hover:text-accent hover:underline">project #{a.project_id}</Link></>}
      <> · <span title={formatDateTime(a.created_at)}>{timeSince(a.created_at)}</span></>
    </div>
  );

  return (
    <div className="max-w-3xl">
      <header className="border-b border-border pb-3 mb-6 flex items-baseline justify-between gap-3">
        <h1 className="text-2xl text-text">Approvals</h1>
        <span className="text-text-muted text-xs flex items-center gap-1">
          <Loader2 className="w-3 h-3 animate-spin" />
          Updates every {POLL_MS / 1000} s
        </span>
      </header>

      {err && (
        <div className="mb-4 px-3 py-2 rounded border border-danger/40 bg-danger/10 text-danger text-sm break-words" role="alert">
          The list could not be refreshed and may be out of date: {err}
        </div>
      )}

      <section className="mb-8">
        <h2 className="text-sm mb-3 uppercase tracking-wider text-text-muted">
          Pending ({pending.length})
        </h2>
        {pending.length === 0 ? (
          <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
            No pending approvals. They appear when an agent calls <code>request_approval</code>, and a notification goes to
            every subscribed device — see <Link to="/push" className="text-accent underline">Push notifications</Link>.
          </div>
        ) : (
          <div className="space-y-3">
            {pending.map((a) => (
              <div
                key={a.id}
                id={`approval-${a.id}`}
                className={clsx(
                  'bg-panel border border-l-4 border-l-warning rounded-md p-4',
                  String(a.id) === focusId ? 'border-accent' : 'border-warning/40',
                )}
              >
                <div className="flex items-baseline justify-between gap-3 mb-2">
                  {meta(a)}
                  <Badge className="bg-warning text-bg">pending</Badge>
                </div>
                <div className="text-text mb-3 whitespace-pre-wrap break-words">{a.prompt}</div>
                <div className="flex flex-wrap gap-2">
                  {a.options.map((opt) => (
                    <Button key={opt} variant="primary" disabled={busy === a.id} onClick={() => void respond(a.id, opt)}>
                      {opt}
                    </Button>
                  ))}
                  <Button variant="default" disabled={busy === a.id} onClick={() => void cancel(a.id)}>
                    Cancel request
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="text-sm mb-3 uppercase tracking-wider text-text-muted">
          Recent ({recent.length})
        </h2>
        {recent.length === 0 ? (
          <div className="text-text-muted text-sm">No answered approvals yet.</div>
        ) : (
          <div className="space-y-1.5">
            {recent.map((a) => (
              <div
                key={a.id}
                id={`approval-${a.id}`}
                className={clsx('bg-panel border rounded p-3 text-sm', String(a.id) === focusId ? 'border-accent' : 'border-border')}
              >
                <div className="flex items-baseline justify-between gap-3 mb-1">
                  {meta(a)}
                  {a.status === 'responded' ? (
                    <Badge className="bg-success text-bg">
                      <CheckCircle2 className="w-3 h-3 inline mr-0.5" />
                      {a.response_value}
                    </Badge>
                  ) : a.status === 'expired' ? (
                    <Badge className="bg-text-dim text-text">expired</Badge>
                  ) : (
                    <Badge className="bg-text-dim text-text">
                      <AlertCircle className="w-3 h-3 inline mr-0.5" />
                      {a.status}
                    </Badge>
                  )}
                </div>
                <div className="text-text text-xs break-words">{truncate(a.prompt, 200)}</div>
                {a.response_note && <div className="text-text-muted text-xs mt-1 break-words">Note: {a.response_note}</div>}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
