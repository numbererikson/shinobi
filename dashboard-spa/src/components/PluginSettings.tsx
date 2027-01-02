import { useCallback, useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { Button } from './ui/Button';
import { getPluginSettings, savePluginSettings, type PluginSetting, type PluginSettingValue } from '../lib/api';
import { showToast, toastError } from '../lib/toast';

const inputClass =
  'bg-panel-2 border border-border rounded px-2 py-1 text-sm text-text font-mono flex-1 min-w-0 placeholder:text-text-dim focus:outline-none focus:border-accent disabled:opacity-60';

/** A change waiting for Save: text as typed, null to clear the stored value. */
type Draft = string | null;

function shownDefault(s: PluginSetting): string | null {
  if (s.default === undefined) return null;
  if (s.kind === 'boolean') return s.default ? 'on' : 'off';
  if (s.kind === 'select') return s.options?.find((o) => o.value === s.default)?.label ?? String(s.default);
  return String(s.default);
}

/**
 * The settings a plugin declared (an address, an account, a password), as a
 * form under its row on the Plugins page. They are the plugin's own: stored
 * by Shinobi for this plugin, a secret sealed and never shown again, and
 * deleted with the plugin. The plugin reads them when a tool runs, so a saved
 * change applies without a restart.
 */
export function PluginSettings({ file, onSaved }: { file: string; onSaved: () => Promise<void> }) {
  const [settings, setSettings] = useState<PluginSetting[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setSettings((await getPluginSettings(file)).settings);
    } catch (e) {
      toastError(`Could not read the settings of ${file}`, e);
    }
  }, [file]);

  useEffect(() => {
    void load();
  }, [load]);

  if (settings === null) return <div className="px-3 pb-3 text-xs text-text-muted">Loading settings…</div>;

  const dirty = Object.keys(drafts).length > 0;
  const setDraft = (key: string, value: Draft) => setDrafts((d) => ({ ...d, [key]: value }));
  const discard = (key: string) =>
    setDrafts((d) => {
      const next = { ...d };
      delete next[key];
      return next;
    });

  async function save() {
    const values: Record<string, PluginSettingValue | null> = {};
    for (const [key, draft] of Object.entries(drafts)) values[key] = draft === null || draft === '' ? null : draft;
    setSaving(true);
    try {
      const r = await savePluginSettings(file, values);
      if (!r.ok) throw new Error(r.error ?? 'The server did not say why.');
      setSettings(r.settings);
      setDrafts({});
      showToast('ok', `Settings of ${file} saved. They apply to the next call, without a restart.`);
      await onSaved();
    } catch (e) {
      toastError(`Could not save the settings of ${file}`, e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="px-3 pb-3 pt-1 space-y-3">
      {settings.map((s) => {
        const id = `plugin-setting-${file}-${s.key}`;
        const hintId = `${id}-hint`;
        const draft = drafts[s.key];
        const isDirty = s.key in drafts;
        const willClear = isDirty && draft === null;
        const stored = s.value === null ? '' : String(s.value);
        const current = isDirty ? (draft ?? '') : stored;
        const fallback = shownDefault(s);
        return (
          <div key={s.key} className="bg-bg border border-border rounded p-3">
            <div className="flex flex-wrap items-baseline gap-x-2 mb-1">
              <label htmlFor={id} className="text-sm text-text">{s.label}</label>
              {s.required && <span className="text-[10px] uppercase tracking-wider text-text-muted">required</span>}
              {s.secret && <span className="text-[10px] uppercase tracking-wider text-text-muted">secret</span>}
              {willClear ? (
                <span className="text-[10px] uppercase tracking-wider text-danger">will be removed</span>
              ) : isDirty ? (
                <span className="text-[10px] uppercase tracking-wider text-warning">unsaved</span>
              ) : s.unreadable ? (
                <span className="text-[10px] uppercase tracking-wider text-danger">enter again</span>
              ) : s.set ? (
                <span className="text-[10px] uppercase tracking-wider text-success">set</span>
              ) : s.required && fallback === null ? (
                <span className="text-[10px] uppercase tracking-wider text-warning">missing</span>
              ) : null}
            </div>
            <p id={hintId} className="text-xs text-text-muted mb-2 break-words">
              {s.description}
              {s.unreadable && ' A value is stored, but it was sealed with a key this server does not have (the database was restored without its secret.key).'}
              {fallback !== null && !s.set && ` Default: ${fallback}.`}
            </p>
            <div className="flex gap-2 items-center">
              {s.kind === 'select' || s.kind === 'boolean' ? (
                <select
                  id={id}
                  aria-describedby={hintId}
                  disabled={saving}
                  value={current}
                  onChange={(e) => setDraft(s.key, e.target.value === '' ? null : e.target.value)}
                  className={inputClass}
                >
                  <option value="">{fallback !== null ? `(default: ${fallback})` : '(not set)'}</option>
                  {(s.kind === 'boolean' ? [{ value: 'true', label: 'on' }, { value: 'false', label: 'off' }] : s.options ?? []).map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  aria-describedby={hintId}
                  // A secret is never filled in: the server does not send it back.
                  type={s.secret ? 'password' : s.kind === 'number' ? 'number' : s.kind === 'url' ? 'url' : 'text'}
                  autoComplete={s.secret ? 'new-password' : 'off'}
                  spellCheck={false}
                  disabled={saving}
                  value={s.secret ? (typeof draft === 'string' ? draft : '') : current}
                  placeholder={
                    willClear
                      ? '(will be removed when you save)'
                      : s.secret && s.set
                        ? 'Stored; type to replace'
                        : s.placeholder ?? (fallback !== null ? fallback : '(not set)')
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    if (s.secret && v === '') discard(s.key);
                    else setDraft(s.key, v);
                  }}
                  className={inputClass}
                />
              )}
              {s.set && !willClear && s.kind !== 'select' && s.kind !== 'boolean' && (
                <Button size="sm" variant="default" disabled={saving} onClick={() => setDraft(s.key, null)} title="Remove this value when you save">
                  Clear
                </Button>
              )}
              {isDirty && (
                <Button size="sm" variant="ghost" disabled={saving} onClick={() => discard(s.key)} title="Discard this change" aria-label={`Discard the change to ${s.label}`}>
                  <RotateCw className="w-3 h-3" />
                </Button>
              )}
            </div>
          </div>
        );
      })}
      <div className="flex justify-end gap-2">
        {dirty && (
          <Button size="sm" variant="default" disabled={saving} onClick={() => setDrafts({})}>
            Discard
          </Button>
        )}
        <Button size="sm" variant="primary" disabled={saving || !dirty} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save settings'}
        </Button>
      </div>
    </div>
  );
}
