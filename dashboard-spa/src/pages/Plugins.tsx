import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Package, RefreshCw } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { PluginFiles } from '../components/PluginFiles';
import { PluginProposals } from '../components/PluginProposals';
import { PluginWishes } from '../components/PluginWishes';
import { Badge } from '../components/ui/Badge';
import { Loading } from '../components/ui/Loading';
import { errorMessage, listPluginProposals, listPlugins, type PluginProposal, type PluginWish, type PluginsResponse } from '../lib/api';

export function Plugins() {
  const [state, setState] = useState<PluginsResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** Null: not known yet. */
  const [made, setMade] = useState<{ proposals: PluginProposal[]; wishes: PluginWish[] } | null>(null);
  /** Another number draws the list of installed files anew: an install changed it. */
  const [filesKey, setFilesKey] = useState(0);

  const loadMade = useCallback(async () => {
    try {
      setMade(await listPluginProposals());
    } catch {
      setMade(null);
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await listPlugins();
      setState(data);
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    void loadMade();
    // The agent's notification may bring back a page that was open all along.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadMade();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh, loadMade]);

  const loaded = state?.loaded ?? [];

  return (
    <div className="max-w-4xl">
      <header className="border-b border-border pb-3 mb-6">
        <h1 className="text-2xl text-text flex items-center gap-2">
          <Package className="w-6 h-6 text-accent" /> Plugins
        </h1>
        <p className="text-text-muted text-xs mt-1">
          A plugin is a single file that adds tools and pages to Shinobi. Wish for one, or install one from the catalog or a URL; it loads at the next
          restart.
        </p>
      </header>

      {made && (
        <>
          <PluginProposals
            proposals={made.proposals}
            onChange={() => {
              setFilesKey((key) => key + 1);
              void loadMade();
            }}
          />
          <PluginWishes wishes={made.wishes} explain={made.wishes.length === 0 && made.proposals.length === 0} onChange={() => void loadMade()} />
        </>
      )}

      <PluginFiles key={filesKey} />

      <section>
        <div className="flex items-baseline justify-between gap-3 mb-3">
          <h2 className="text-sm text-text">Loaded at last startup{state ? ` (${loaded.length})` : ''}</h2>
          <button onClick={() => void refresh()} className="text-[11px] uppercase tracking-wider text-accent hover:underline">
            <RefreshCw className="w-3 h-3 inline mr-0.5" /> Refresh
          </button>
        </div>
        {err ? (
          <div className="text-danger text-sm flex items-start gap-2 mb-3" role="alert">
            <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span className="flex-1 min-w-0 break-words">Could not load the plugin list: {err}</span>
            <Button size="sm" variant="default" onClick={() => void refresh()}>
              Retry
            </Button>
          </div>
        ) : !state ? (
          <Loading />
        ) : loaded.length === 0 ? (
          <div className="text-text-muted text-sm">None yet. Install a plugin above, then restart Shinobi.</div>
        ) : (
          <div className="space-y-2">
            {loaded.map((p) => (
              <div key={p.name} className="bg-panel border border-border rounded p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-text font-medium min-w-0 break-words">{p.name}</div>
                  <Badge className={p.source === 'user' ? 'bg-warning/30 text-warning' : 'bg-accent/30 text-accent'}>{p.source}</Badge>
                </div>
                <div className="text-text-muted text-xs font-mono break-all mt-1">{p.module_path}</div>
                {p.tools_registered.length > 0 && (
                  <div className="text-text-subtle text-[11px] mt-2 break-words">tools: {p.tools_registered.join(', ')}</div>
                )}
                {p.error && (
                  <div className="text-danger text-xs mt-2 break-words">Error: {p.error}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
