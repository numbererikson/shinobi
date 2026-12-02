import { useEffect, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Loading } from '../components/ui/Loading';
import { errorMessage, getConventions, saveConventions, type GlobalConventions } from '../lib/api';
import { timeSince } from '../lib/format';

const PLACEHOLDER = `- Keep answers short; say what changed and which files.
- Never git push without being asked.
- Before claiming something works, check it.`;

/** The user's working rules for every project: agent_bootstrap and the SessionStart hook hand them to every session. */
export function Conventions() {
  const [saved, setSaved] = useState<GlobalConventions | null>(null);
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getConventions()
      .then((c) => {
        setSaved(c);
        setDraft(c.conventions ?? '');
      })
      .catch((e: unknown) => setErr(errorMessage(e)));
  }, []);

  const dirty = saved !== null && draft !== (saved.conventions ?? '');

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const next = await saveConventions(draft);
      setSaved(next);
      setDraft(next.conventions ?? '');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl">
      <header className="border-b border-border pb-3 mb-4 flex items-baseline justify-between gap-3">
        <h1 className="text-2xl text-text">Conventions</h1>
        {saved?.updated_at && <span className="text-text-muted text-xs">saved {timeSince(saved.updated_at)}</span>}
      </header>
      <p className="text-sm text-text-muted mb-4">
        How you want agents to work in <strong className="text-text">every</strong> project: language, when to ask first, what never to do.
        Each new Claude Code session gets them (with the Shinobi plugin or hook), and so does <code>agent_bootstrap</code>.
        Rules for one project belong in that project's Context.
      </p>
      {err && <div className="text-danger text-sm mb-3 break-words" role="alert">{err}</div>}
      {saved === null && !err ? (
        <Loading />
      ) : (
        <>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={PLACEHOLDER}
            rows={18}
            spellCheck={false}
            aria-label="Conventions for every project"
            className="w-full bg-panel-2 border border-border rounded p-3 text-sm text-text font-mono placeholder:text-text-dim focus:outline-none focus:border-accent"
          />
          <div className="flex items-center gap-2 mt-3">
            <Button variant="default" onClick={() => setDraft(saved?.conventions ?? '')} disabled={!dirty || busy}>
              Discard
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={!dirty || busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <span className="text-xs text-text-muted">{draft.length} characters · Markdown</span>
          </div>
        </>
      )}
    </div>
  );
}
