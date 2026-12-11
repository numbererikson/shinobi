import { useState } from 'react';
import { AlertCircle, Download, Sparkles } from 'lucide-react';
import { Button } from './ui/Button';
import { dismissPluginProposal, installPluginProposal, type PluginProposal } from '../lib/api';
import { formatDateTime, timeSince } from '../lib/format';
import { showToast, toastError } from '../lib/toast';

/**
 * Plugins an agent wrote for the owner (propose_plugin). Nothing of them has
 * run: this is where the owner sees what one does, reads it, and installs or
 * dismisses it. `onChange` runs after either.
 */
export function PluginProposals({ proposals, onChange }: { proposals: PluginProposal[]; onChange: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);

  async function act(p: PluginProposal, kind: 'install' | 'dismiss') {
    const question =
      kind === 'install'
        ? `${p.replaces ? 'Replace the installed version of' : 'Install'} “${p.title}”? It will run with full access to this server. Install only what you asked for.`
        : `Dismiss “${p.title}”? The code is deleted.`;
    if (!window.confirm(question)) return;
    setBusy(p.id);
    try {
      if (kind === 'install') {
        // The hash of the code shown here: if it has changed since, the server refuses.
        await installPluginProposal(p.id, p.sha256);
        showToast('ok', `${p.title} installed. Restart Shinobi to load it.`);
      } else {
        await dismissPluginProposal(p.id);
        showToast('ok', `${p.title} dismissed.`);
      }
    } catch (e) {
      toastError(kind === 'install' ? `Could not install ${p.title}` : `Could not dismiss ${p.title}`, e);
    } finally {
      setBusy(null);
      onChange();
    }
  }

  return (
    <section className="bg-panel border border-border rounded-lg p-5 mb-6">
      <h2 className="text-sm text-text flex items-center gap-2 mb-1">
        <Sparkles className="w-4 h-4 text-accent" /> Made for you
      </h2>
      <p className="text-xs text-text-muted">
        Missing something? Tell your agent: <span className="text-text">“Make me a Shinobi plugin that …”</span>. It writes the plugin, and you install it here.
      </p>

      {proposals.length > 0 && (
        <ul className="space-y-3 mt-4">
          {proposals.map((p) => (
            <li key={p.id} className="bg-bg border border-accent/50 rounded p-4">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-text font-medium min-w-0 break-words">{p.title}</span>
                <span className="text-xs text-text-muted" title={formatDateTime(p.created_at)}>
                  {p.replaces ? 'new version' : 'new'} · {timeSince(p.created_at)}
                </span>
              </div>
              <p className="text-sm text-text-muted mt-1 break-words">{p.description}</p>

              {p.notes.length > 0 && (
                <ul className="mt-3 space-y-1 text-xs">
                  {p.notes.map((n) => (
                    <li key={n.text} className={n.careful ? 'text-warning flex items-start gap-1.5' : 'text-text-muted flex items-start gap-1.5'}>
                      {n.careful ? <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> : <span className="w-3.5 text-center flex-shrink-0">·</span>}
                      <span className="min-w-0 break-words">{n.text}</span>
                    </li>
                  ))}
                </ul>
              )}

              <details className="mt-3 text-xs text-text-muted">
                <summary className="cursor-pointer select-none">
                  Read the code ({p.code.split('\n').length.toLocaleString()} lines)
                </summary>
                <div className="mt-2 text-text-muted break-all">
                  {p.file}
                  {p.tools.length > 0 && <> · tools: {p.tools.join(', ')}</>}
                </div>
                <pre className="mt-2 max-h-96 overflow-auto bg-panel border border-border rounded p-3 text-text font-mono text-[11px] leading-relaxed">{p.code}</pre>
              </details>

              <p className="mt-3 text-xs text-text-muted">
                The list above is read from the code and can miss something. Install only what you asked your agent for.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void act(p, 'install')}>
                  <Download className="w-3.5 h-3.5 mr-1 inline" />
                  {busy === p.id ? 'Working…' : p.replaces ? 'Install new version' : 'Install'}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void act(p, 'dismiss')}>
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
