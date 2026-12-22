import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { GraduationCap } from 'lucide-react';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Loading } from '../components/ui/Loading';
import { Step } from '../components/ui/Step';
import { SuggestedDeadEnd } from '../components/SuggestedDeadEnd';
import { approveDraft, errorMessage, getLearned, rejectDraft } from '../lib/api';
import { formatDate, formatDateTime, timeSince } from '../lib/format';
import { showToast, toastError } from '../lib/toast';
import type { Learned as LearnedData } from '../lib/types';

type Draft = LearnedData['decisions'][number];
type Dead = LearnedData['dead_ends'][number];
type Item = { kind: 'decision'; at: string; draft: Draft } | { kind: 'dead_end'; at: string; dead: Dead };

const DRAFT_SOURCE: Record<string, string> = {
  closeout: 'proposed at the end of a session',
  extraction: 'read from a transcript',
  voice: 'from a voice note',
};

/** A decision an agent proposed: Keep makes it a decision of its project, Forget rejects it. */
function ProposedDecision({ draft, onDone }: { draft: Draft; onDone: (kept: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false);

  async function act(keep: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      if (keep) await approveDraft(draft.id);
      else await rejectDraft(draft.id);
      await onDone(keep);
    } catch (e) {
      toastError(keep ? 'Could not keep the decision' : 'Could not forget the decision', e);
      setBusy(false);
    }
  }

  return (
    <div className="bg-panel border border-accent/50 rounded p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
        <Badge className="bg-accent text-bg">decision</Badge>
        <Link to={`/projects/${draft.project_id}/decision-drafts`} className="text-text hover:text-accent hover:underline">
          {draft.project_title}
        </Link>
        <span>{DRAFT_SOURCE[draft.source] ?? draft.source}</span>
        <span title={formatDateTime(draft.created_at)}>· {timeSince(draft.created_at)}</span>
        <span title={formatDateTime(draft.expires_at)}>· gone after {formatDate(draft.expires_at)} unless reviewed</span>
      </div>
      <div className="mt-2 text-text font-medium break-words">{draft.summary}</div>
      <div className="mt-1 text-sm text-text-muted break-words whitespace-pre-wrap">{draft.rationale}</div>
      {draft.alternatives_considered && (
        <div className="mt-1 text-xs text-text-muted break-words">Also considered: {draft.alternatives_considered}</div>
      )}
      <div className="mt-3 flex gap-2">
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

/**
 * What the agents learned in their sessions, from every project, waiting for
 * the next session on its project to check it. The owner can keep or forget
 * an item here too; nothing here asks for it.
 */
export function Learned() {
  const [data, setData] = useState<LearnedData | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await getLearned());
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
    // Back from the background (the phone was locked, another app was open): a fresh list.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  async function done(kept: boolean) {
    showToast('ok', kept ? 'Kept. Shinobi remembers it from now on.' : 'Forgotten.');
    await load();
  }

  const header = (
    <header className="border-b border-border pb-3 mb-6">
      <h1 className="text-2xl text-text flex items-center gap-2">
        <GraduationCap className="w-6 h-6 text-accent" /> Learned
      </h1>
      <p className="text-sm text-text-muted mt-1">
        What your agent learned while working with you, before anyone checked it. The next session on each project checks it against the code.
        You do not have to do anything here.
      </p>
    </header>
  );

  if (!data) {
    return (
      <div className="max-w-3xl">
        {header}
        {err ? (
          <>
            <div className="text-danger text-sm mb-3 break-words" role="alert">
              Could not load what was learned: {err}
            </div>
            <Button variant="primary" onClick={() => void load()}>
              Try again
            </Button>
          </>
        ) : (
          <Loading />
        )}
      </div>
    );
  }

  const items: Item[] = [
    ...data.decisions.map((draft): Item => ({ kind: 'decision', at: draft.created_at, draft })),
    ...data.dead_ends.map((dead): Item => ({ kind: 'dead_end', at: dead.created_at, dead })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="max-w-3xl">
      {header}

      {err && (
        <div className="mb-4 px-3 py-2 rounded border border-danger/40 bg-danger/10 text-danger text-sm break-words" role="alert">
          The list could not be refreshed and may be out of date: {err}
        </div>
      )}

      {items.length === 0 ? (
        <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
          Nothing waits. What a session learns appears here until the next session on its project checks it.
        </div>
      ) : (
        <section aria-label="Waiting for the next session">
          <h2 className="text-sm mb-3 uppercase tracking-wider text-text-muted">
            Waiting for the next session ({data.count})
            {data.count > items.length && <span className="normal-case tracking-normal"> · the newest {items.length} are shown</span>}
          </h2>
          <div className="space-y-3">
            {items.map((item) =>
              item.kind === 'decision' ? (
                <ProposedDecision key={`d${item.draft.id}`} draft={item.draft} onDone={done} />
              ) : (
                <SuggestedDeadEnd
                  key={`x${item.dead.id}`}
                  dead={item.dead}
                  project={{ id: item.dead.project_id, title: item.dead.project_title }}
                  expiresAt={item.dead.expires_at}
                  onDone={done}
                />
              ),
            )}
          </div>
        </section>
      )}

      <details className="mt-8 bg-panel border border-border rounded-lg p-5" open={items.length === 0}>
        <summary className="cursor-pointer select-none text-sm text-text">How it works</summary>
        <ol className="space-y-3 mt-3">
          <Step n={1} title="Your agent notices things while it works">
            Your agent is the AI you work with, for example Claude Code. It notices choices a later session should know about, and things it tried
            that did not work. With the GitHub webhook, Shinobi also notices a pull request closed without merging and a reverted commit.
          </Step>
          <Step n={2} title="When the session ends, they wait here">
            Nothing is remembered yet, and nothing is sent to your phone.
          </Step>
          <Step n={3} title="The next session checks them">
            When an agent works on the same project again, Shinobi hands it what waits. The agent checks each against the code: it keeps what holds
            and is worth knowing, and forgets duplicates, trivia and what the code contradicts. Why, it writes on the project's Timeline. It asks
            you only about a choice the code cannot settle.
          </Step>
          <Step n={4} title="What nobody checks goes away">
            After 30 days, so nothing you ignored ends up in the memory. If you want to decide yourself, Keep and Forget are on every item.
          </Step>
        </ol>
      </details>
    </div>
  );
}
