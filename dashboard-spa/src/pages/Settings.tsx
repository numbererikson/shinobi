import { useCallback, useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { AlertCircle, CheckCircle2, Loader2, RotateCw } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Loading } from '../components/ui/Loading';
import { AgentTokens } from '../components/AgentTokens';
import { ConnectedApps } from '../components/ConnectedApps';
import { ModulesSettings } from '../components/ModulesSettings';
import { AppearanceSettings } from '../components/AppearanceSettings';
import { errorMessage, getSettings, patchSettings, type RedactedSetting, type SettingSpec } from '../lib/api';

/** A change waiting for Save: a string sets the value, null removes the setting. */
type DraftValue = string | null;

const GROUP_LABEL: Record<string, string> = {
  storage: 'Storage',
  dashboard: 'Dashboard',
  embedding: 'Embedding (semantic recall)',
  sync: 'Sync',
  push: 'Push notifications',
  github: 'GitHub',
  telemetry: 'Telemetry',
  digest: 'Weekly digest',
};

function groupLabel(group: string): string {
  return GROUP_LABEL[group] ?? group.charAt(0).toUpperCase() + group.slice(1);
}

interface Status {
  kind: 'ok' | 'err' | 'busy';
  text: string;
}

const inputClass =
  'bg-panel-2 border border-border rounded px-2 py-1 text-sm text-text font-mono flex-1 min-w-0 placeholder:text-text-dim focus:outline-none focus:border-accent disabled:opacity-60';

export function Settings() {
  const [specs, setSpecs] = useState<SettingSpec[] | null>(null);
  const [values, setValues] = useState<RedactedSetting[]>([]);
  const [envPath, setEnvPath] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, DraftValue>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await getSettings();
      setSpecs(data.specs);
      setValues(data.values);
      if (data.env_path) setEnvPath(data.env_path);
      setDraft({});
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!specs) {
    if (loadError) {
      return (
        <div className="max-w-3xl">
          <h1 className="text-2xl text-text mb-4">Settings</h1>
          <div className="text-danger text-sm flex items-start gap-2 mb-3" role="alert">
            <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span className="min-w-0 break-words">Could not load the settings: {loadError}</span>
          </div>
          <Button variant="primary" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      );
    }
    return <Loading />;
  }

  const valueByKey = new Map(values.map((v) => [v.key, v]));
  const groups = new Map<string, SettingSpec[]>();
  for (const spec of specs) {
    if (!groups.has(spec.group)) groups.set(spec.group, []);
    groups.get(spec.group)!.push(spec);
  }
  const changeCount = Object.keys(draft).length;

  function setDraftValue(key: string, value: DraftValue) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function clearDraft(key: string) {
    setDraft((d) => {
      const { [key]: _, ...rest } = d;
      void _;
      return rest;
    });
  }

  /** What typing in a field, or choosing an option, means for one setting. */
  function onInput(spec: SettingSpec, current: RedactedSetting | undefined, raw: string) {
    if (spec.secret) {
      // A secret's field only ever holds what was typed now. Empty means
      // "no change"; removing the secret is the Clear button.
      if (raw === '') clearDraft(spec.key);
      else setDraftValue(spec.key, raw);
      return;
    }
    const stored = current?.value ?? '';
    if (raw === stored) clearDraft(spec.key);
    else if (raw === '') setDraftValue(spec.key, null);
    else setDraftValue(spec.key, raw);
  }

  async function save() {
    if (saving || changeCount === 0) return;
    const patch: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(draft)) {
      if (value === null) {
        patch[key] = null;
        continue;
      }
      // Pasted keys often carry a trailing space. Only spaces is not a value
      // and not a request to remove one either: leave that setting alone.
      const trimmed = value.trim();
      if (trimmed !== '') patch[key] = trimmed;
    }
    if (Object.keys(patch).length === 0) {
      setDraft({});
      setStatus({ kind: 'err', text: 'Nothing to save: the changed fields were empty.' });
      return;
    }
    setSaving(true);
    setStatus({ kind: 'busy', text: 'Saving…' });
    try {
      const result = await patchSettings(patch);
      if (!result.ok) throw new Error(result.error ?? 'The settings were not saved.');
      if (result.env_path) setEnvPath(result.env_path);
      const needRestart = Object.keys(patch).filter((k) => specs?.find((s) => s.key === k)?.requiresRestart);
      setStatus({
        kind: 'ok',
        text:
          `Saved: ${result.written ?? 0} written, ${result.cleared ?? 0} removed.` +
          (needRestart.length > 0 ? ` Restart Shinobi to apply ${needRestart.join(', ')}.` : ''),
      });
      if (result.values) {
        setValues(result.values);
        setDraft({});
      } else {
        await load();
      }
    } catch (e) {
      // The server's own reason when it refused a value (400), e.g. a line break in it.
      setStatus({ kind: 'err', text: `Not saved: ${errorMessage(e)}` });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-3xl">
      <header className="border-b border-border pb-3 mb-6 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h1 className="text-2xl text-text">Settings</h1>
        <span className="text-text-muted text-xs min-w-0 break-all">
          {envPath ? (
            <>
              saved to <code>{envPath}</code>, the previous file is kept as a backup
            </>
          ) : (
            'saved to Shinobi’s .env file, the previous file is kept as a backup'
          )}
        </span>
      </header>

      <AppearanceSettings />

      {[...groups.entries()].map(([group, entries]) => (
        <section key={group} className="mb-8">
          <h2 className="hud-label text-[11px] mb-3">{groupLabel(group)}</h2>
          <div className="space-y-3">
            {entries.map((spec) => {
              const current = valueByKey.get(spec.key);
              const isDirty = spec.key in draft;
              const draftVal = draft[spec.key];
              const willClear = isDirty && draftVal === null;
              const inputId = `setting-${spec.key}`;
              const hintId = `setting-${spec.key}-hint`;
              return (
                <div key={spec.key} className="hud p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-1">
                    <div className="min-w-0">
                      <label htmlFor={inputId} className="text-sm text-text font-medium">
                        {spec.label}
                      </label>
                      {spec.requiresRestart && (
                        <span className="ml-2 text-[10px] uppercase tracking-wider text-warning">restart required</span>
                      )}
                      <code className="ml-2 text-[11px] text-text-muted font-mono break-all">{spec.key}</code>
                    </div>
                    {current?.is_set && !isDirty && (
                      <span className="text-[10px] uppercase tracking-wider text-success">set</span>
                    )}
                    {isDirty && !willClear && (
                      <span className="text-[10px] uppercase tracking-wider text-warning">unsaved</span>
                    )}
                    {willClear && (
                      <span className="text-[10px] uppercase tracking-wider text-danger">will be removed</span>
                    )}
                  </div>
                  <p id={hintId} className="text-xs text-text-muted mb-2 break-words">
                    {spec.description}
                    {spec.secret && current?.is_set && (
                      <>
                        {' '}
                        A value is stored{current.value ? <> (<code>{current.value}</code>)</> : null} and is never shown here in full.
                      </>
                    )}
                  </p>
                  <div className="flex gap-2 items-center">
                    {spec.enumValues ? (
                      <select
                        id={inputId}
                        aria-describedby={hintId}
                        disabled={saving}
                        value={isDirty ? (draftVal ?? '') : (current?.value ?? '')}
                        onChange={(e) => onInput(spec, current, e.target.value)}
                        className={inputClass}
                      >
                        <option value="">(unset)</option>
                        {spec.enumValues.map((v) => (
                          <option key={v} value={v}>{v}</option>
                        ))}
                      </select>
                    ) : spec.secret ? (
                      // Never pre-filled: the server only has a display mask
                      // ("***abcd"), and a mask must not be saved back as the value.
                      <input
                        id={inputId}
                        aria-describedby={hintId}
                        type="password"
                        autoComplete="new-password"
                        spellCheck={false}
                        disabled={saving}
                        value={typeof draftVal === 'string' ? draftVal : ''}
                        placeholder={
                          willClear
                            ? '(will be removed when you save)'
                            : current?.is_set
                              ? 'Type a new value to replace the stored one'
                              : spec.placeholder ?? '(not set)'
                        }
                        onChange={(e) => onInput(spec, current, e.target.value)}
                        className={inputClass}
                      />
                    ) : (
                      <input
                        id={inputId}
                        aria-describedby={hintId}
                        type="text"
                        spellCheck={false}
                        disabled={saving}
                        value={isDirty ? (draftVal ?? '') : (current?.value ?? '')}
                        placeholder={willClear ? '(will be removed when you save)' : spec.placeholder ?? '(not set)'}
                        onChange={(e) => onInput(spec, current, e.target.value)}
                        className={inputClass}
                      />
                    )}
                    {!spec.enumValues && current?.is_set && !willClear && (
                      <Button size="sm" variant="default" disabled={saving} onClick={() => setDraftValue(spec.key, null)} title="Remove this setting when you save">
                        Clear
                      </Button>
                    )}
                    {isDirty && (
                      <Button size="sm" variant="ghost" disabled={saving} onClick={() => clearDraft(spec.key)} title="Discard this change" aria-label={`Discard the change to ${spec.label}`}>
                        <RotateCw className="w-3 h-3" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <ModulesSettings />
      <AgentTokens />
      <ConnectedApps />

      {/* Above the dock, which floats over the bottom of the page. */}
      <div className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 bg-bg/90 backdrop-blur hud-cut shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.25)] py-3 px-4 flex flex-wrap items-center justify-end gap-2">
        {status && (
          <div
            role={status.kind === 'err' ? 'alert' : 'status'}
            className={clsx(
              'flex-1 min-w-[12rem] text-sm flex items-start gap-2',
              status.kind === 'ok' ? 'text-success' : status.kind === 'err' ? 'text-danger' : 'text-warning',
            )}
          >
            {status.kind === 'ok' && <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" />}
            {status.kind === 'err' && <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />}
            {status.kind === 'busy' && <Loader2 className="w-4 h-4 mt-0.5 flex-shrink-0 animate-spin" />}
            <span className="min-w-0 break-words">{status.text}</span>
          </div>
        )}
        <Button variant="default" onClick={() => setDraft({})} disabled={saving || changeCount === 0}>
          Discard all
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={saving || changeCount === 0}>
          {saving ? 'Saving…' : `Save (${changeCount} change${changeCount === 1 ? '' : 's'})`}
        </Button>
      </div>
    </div>
  );
}
