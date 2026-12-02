import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, Key } from 'lucide-react';
import { Button } from './ui/Button';
import { Loading } from './ui/Loading';
import { ApiError, createAgentToken, errorMessage, listAgentTokens, revokeAgentToken, type AgentToken } from '../lib/api';
import { formatDateTime, timeSince } from '../lib/format';
import { showToast, toastError } from '../lib/toast';

/**
 * Tokens for agents and devices: each works for /mcp and the Claude Code hook
 * only, never for this dashboard's own API, and can be revoked on its own.
 *
 * A new token's value exists in this component's memory until its box is
 * closed or the page is left. It is never written to browser storage: the
 * server shows it once and so does this page.
 */
export function AgentTokens() {
  const [tokens, setTokens] = useState<AgentToken[] | null>(null);
  // A server without agent tokens answers 404: then there is nothing to show.
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'selected'>('idle');
  const valueRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setTokens((await listAgentTokens()).tokens);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setUnavailable(true);
      else setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      const result = await createAgentToken(trimmed);
      setCreated({ name: result.record.name, token: result.token });
      setCopyState('idle');
      setName('');
      await load();
    } catch (err) {
      toastError('Could not create the token', err);
    } finally {
      setCreating(false);
    }
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.token);
      setCopyState('copied');
    } catch {
      // No clipboard access (a plain http address, a refused permission):
      // select the value so the keyboard shortcut copies it.
      valueRef.current?.focus();
      valueRef.current?.select();
      setCopyState('selected');
    }
  }

  async function revoke(token: AgentToken) {
    if (!window.confirm(`Revoke “${token.name}”? Whatever uses this token stops working at once.`)) return;
    setBusyId(token.id);
    try {
      await revokeAgentToken(token.id);
      showToast('ok', `Token “${token.name}” revoked.`);
      await load();
    } catch (err) {
      toastError('Could not revoke the token', err);
    } finally {
      setBusyId(null);
    }
  }

  if (unavailable) return null;
  return (
    <section className="mb-8">
      <h2 className="text-sm uppercase tracking-wider text-text-muted mb-1 flex items-center gap-2">
        <Key className="w-3.5 h-3.5" /> Agent tokens
      </h2>
      <p className="text-xs text-text-muted mb-3">
        Give each device or agent its own token for MCP and hooks. It cannot change settings or install plugins, and you can
        revoke it without touching the others.
      </p>

      {created && (
        <div className="mb-4 rounded border border-success/50 bg-success/10 p-3" role="status">
          <div className="text-sm text-text font-medium break-words">Token “{created.name}” created</div>
          <p className="text-xs text-text-muted mt-1 mb-2">
            Copy it now. It is shown only this once and cannot be looked up later; if it is lost, revoke it and create a new one.
          </p>
          <div className="flex gap-2">
            <input
              ref={valueRef}
              readOnly
              value={created.token}
              aria-label="The new token"
              spellCheck={false}
              autoComplete="off"
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 bg-bg border border-border rounded px-2 py-1 text-sm text-text font-mono focus:outline-none focus:border-accent"
            />
            <Button variant="primary" onClick={() => void copy()} className="flex items-center gap-1 flex-shrink-0">
              {copyState === 'copied' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copyState === 'copied' ? 'Copied' : 'Copy'}
            </Button>
          </div>
          {copyState === 'selected' && (
            <p className="text-xs text-warning mt-2">
              This browser did not allow copying. The token is selected: press Ctrl+C (⌘C on a Mac).
            </p>
          )}
          <p className="text-xs text-text-muted mt-2">
            Where it goes: the Claude Code plugin’s token setting, or <code>Authorization: Bearer &lt;token&gt;</code> in an MCP
            client’s configuration.
          </p>
          <div className="mt-3">
            <Button size="sm" variant="default" onClick={() => setCreated(null)}>
              Done, I have saved it
            </Button>
          </div>
        </div>
      )}

      {error ? (
        <div className="text-sm text-danger break-words mb-3" role="alert">
          Could not load the agent tokens: {error}
        </div>
      ) : tokens === null ? (
        <Loading className="mb-3" />
      ) : tokens.length === 0 ? (
        <div className="text-sm text-text-muted mb-3">No agent tokens yet.</div>
      ) : (
        <ul className="border border-border rounded divide-y divide-border mb-3">
          {tokens.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-3 py-2">
              <div className="flex-1 min-w-0">
                <div className="text-sm break-words">{t.name}</div>
                <div className="text-xs text-text-muted break-words">
                  created {formatDateTime(t.created_at)} · last used{' '}
                  {t.last_used_at ? <span title={formatDateTime(t.last_used_at)}>{timeSince(t.last_used_at)}</span> : 'never'}
                </div>
              </div>
              <Button size="sm" variant="danger" disabled={busyId === t.id} onClick={() => void revoke(t)} aria-label={`Revoke ${t.name}`}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={(e) => void create(e)} className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[12rem]">
          <label htmlFor="agent-token-name" className="block text-xs text-text-muted mb-1">
            Name of the device or agent
          </label>
          <input
            id="agent-token-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            placeholder="e.g. Work laptop"
            className="w-full bg-panel-2 border border-border rounded px-2 py-1 text-sm text-text placeholder:text-text-dim focus:outline-none focus:border-accent"
          />
        </div>
        <Button type="submit" variant="primary" disabled={creating || name.trim() === ''}>
          {creating ? 'Creating…' : 'New token'}
        </Button>
      </form>
    </section>
  );
}
