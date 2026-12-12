import { useState, type FormEvent } from 'react';
import { Copy, Sparkles } from 'lucide-react';
import { Button } from './ui/Button';
import { Step } from './ui/Step';
import { addPluginWish, removePluginWish, type PluginWish } from '../lib/api';
import { formatDateTime, timeSince } from '../lib/format';
import { showToast, toastError } from '../lib/toast';

const MAX_WISH = 1000;

/** What to paste into a chat with the agent. It works without anything else: the wish is in it. */
function messageFor(w: PluginWish): string {
  return `Make my Shinobi wish #${w.id} (a plugin, with propose_plugin): ${w.wish}`;
}

/**
 * Where the owner writes what Shinobi should be able to do. Shinobi has no AI
 * of its own: the wish waits here until the owner's agent makes the plugin.
 */
export function PluginWishes({ wishes, explain, onChange }: { wishes: PluginWish[]; explain: boolean; onChange: () => void }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const wish = draft.trim();
    if (!wish || busy) return;
    setBusy(true);
    try {
      await addPluginWish(wish);
      setDraft('');
      showToast('ok', 'Wish saved. Now tell your agent.');
    } catch (err) {
      toastError('Could not save the wish', err);
    } finally {
      setBusy(false);
      onChange();
    }
  }

  async function remove(w: PluginWish) {
    if (!window.confirm('Remove this wish?')) return;
    setBusy(true);
    try {
      await removePluginWish(w.id);
    } catch (err) {
      toastError('Could not remove the wish', err);
    } finally {
      setBusy(false);
      onChange();
    }
  }

  async function copy(w: PluginWish) {
    try {
      await navigator.clipboard.writeText(messageFor(w));
      showToast('ok', 'Copied. Paste it into a chat with your agent.');
    } catch {
      // No clipboard access (a plain http address, a refused permission).
      window.prompt('Copy this message:', messageFor(w));
    }
  }

  return (
    <section className="bg-panel border border-border rounded-lg p-5 mb-6">
      <h2 className="text-sm text-text flex items-center gap-2 mb-1">
        <Sparkles className="w-4 h-4 text-accent" /> Make a wish
      </h2>
      <form onSubmit={(e) => void save(e)}>
        <label htmlFor="plugin-wish" className="block text-sm text-text-muted mb-2">
          What should Shinobi do for you? Use your own words, in any language.
        </label>
        <textarea
          id="plugin-wish"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={MAX_WISH}
          rows={3}
          placeholder="For example: count the glasses of water I drink and remind me every two hours."
          className="w-full bg-bg border border-border rounded p-3 text-base sm:text-sm text-text placeholder:text-text-dim focus:outline-none focus:border-accent"
        />
        <Button type="submit" variant="primary" className="mt-2" disabled={busy || !draft.trim()}>
          Save wish
        </Button>
      </form>

      {wishes.length > 0 && (
        <ul className="space-y-3 mt-5" aria-label="Wishes that wait">
          {wishes.map((w) => (
            <li key={w.id} className="bg-bg border border-border rounded p-4">
              <p className="text-sm text-text break-words whitespace-pre-wrap">{w.wish}</p>
              <p className="text-xs text-text-muted mt-1" title={formatDateTime(w.created_at)}>
                Not made yet · wished {timeSince(w.created_at)}
              </p>
              <p className="text-sm text-text mt-3">
                Next: copy the message and paste it into a new chat with your agent, for example Claude Code.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={() => void copy(w)}>
                  <Copy className="w-3.5 h-3.5 mr-1 inline" />
                  Copy message
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(w)}>
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <details className="mt-5" open={explain}>
        <summary className="cursor-pointer select-none text-sm text-text">How it works</summary>
        <ol className="space-y-3 mt-3">
          <Step n={1} title="Write your wish and save it">
            It only waits here for now. Shinobi cannot write the plugin: it has no AI of its own.
          </Step>
          <Step n={2} title="Tell your agent">
            The agent is the AI you use with Shinobi, for example Claude Code on your computer. Open a new chat with it and write{' '}
            <span className="text-text">“Make my Shinobi wish”</span>. It may ask you a question or two.
          </Step>
          <Step n={3} title="Wait for the notification">
            When the plugin is written, your devices are notified and it appears at the top of this page, with what it does in plain words.
          </Step>
          <Step n={4} title="Press Install, then Restart">
            Nothing runs before you do. Not what you wanted? Press Dismiss, or tell the agent what to change.
          </Step>
        </ol>
      </details>
    </section>
  );
}
