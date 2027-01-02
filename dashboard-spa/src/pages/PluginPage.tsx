import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { AlertCircle, ChevronRight, PlayCircle, RefreshCw } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Loading } from '../components/ui/Loading';
import { PluginIcon } from '../components/PluginIcon';
import { PluginChart } from '../components/PluginChart';
import { NotFound } from './NotFound';
import { showToast } from '../lib/toast';
import { notifyThemeChanged } from '../lib/theme';
import {
  ApiError,
  errorMessage,
  getPluginPage,
  runPluginPageAction,
  type PluginBlock,
  type PluginButton,
  type PluginFormField,
  type PluginPage as Page,
  type PluginTone,
} from '../lib/api';

const toneText: Record<PluginTone, string> = {
  default: 'text-text',
  muted: 'text-text-muted',
  ok: 'text-success',
  warn: 'text-warning',
  error: 'text-danger',
};

const toneDot: Record<PluginTone, string> = {
  default: 'bg-border-2',
  muted: 'bg-text-dim',
  ok: 'bg-success',
  warn: 'bg-warning',
  error: 'bg-danger',
};

const figureWidth = { sm: 'w-24', md: 'w-40', lg: 'w-full max-w-md' } as const;

const fieldClass =
  'w-full min-w-0 bg-panel border border-border rounded px-3 py-1.5 text-sm text-text placeholder:text-text-dim focus:outline-none focus:border-accent';

type PressFn = (b: PluginButton) => Promise<boolean>;

export function PluginPage() {
  const { pageId = '' } = useParams<{ pageId: string }>();
  const [loaded, setLoaded] = useState<{ id: string; page: Page } | null>(null);
  /** The first load failed: there is nothing to show yet. */
  const [loadError, setLoadError] = useState<{ status: number; message: string } | null>(null);
  /** A later refresh failed: the last content stays on screen under a banner. */
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Bumped after every load, successful or not, to arm the next auto-refresh.
  const [round, setRound] = useState(0);
  // Requests are numbered and only the newest may write its answer.
  const requestSeq = useRef(0);
  const hasContent = useRef(false);
  const openPageId = useRef(pageId);
  openPageId.current = pageId;

  const load = useCallback(async () => {
    const request = ++requestSeq.current;
    try {
      const fresh = await getPluginPage(pageId);
      if (request !== requestSeq.current) return;
      hasContent.current = true;
      setLoaded({ id: pageId, page: fresh });
      setLoadError(null);
      setRefreshError(null);
    } catch (e) {
      if (request !== requestSeq.current) return;
      if (hasContent.current) setRefreshError(errorMessage(e));
      else setLoadError({ status: e instanceof ApiError ? e.status : 0, message: errorMessage(e) });
    } finally {
      if (request === requestSeq.current) setRound((n) => n + 1);
    }
  }, [pageId]);

  useEffect(() => {
    hasContent.current = false;
    setLoaded(null);
    setLoadError(null);
    setRefreshError(null);
    void load();
    return () => {
      requestSeq.current++; // whatever is still in flight belongs to the page being left
    };
  }, [load]);

  // Until the effect above has cleared it, `loaded` may still hold the previous page.
  const page = loaded && loaded.id === pageId ? loaded.page : null;

  // Auto-refresh while the page is visible, at the rate the plugin asked for.
  // A failed refresh keeps the rhythm, so the page recovers by itself.
  const refreshSeconds = page?.refreshSeconds ?? null;
  useEffect(() => {
    if (!refreshSeconds) return;
    const timer = setTimeout(() => {
      if (document.visibilityState === 'visible') void load();
      else setRound((n) => n + 1); // re-arm without fetching
    }, refreshSeconds * 1000);
    return () => clearTimeout(timer);
  }, [refreshSeconds, round, load]);

  async function press(button: PluginButton): Promise<boolean> {
    if (button.confirm && !window.confirm(button.confirm)) return false;
    const key = `${button.tool}:${button.label}`;
    setBusy(key);
    try {
      const r = await runPluginPageAction(pageId, button.tool, button.args);
      // A button may have switched the theme (the Themes app): reloading it is one small request.
      if (r.ok) notifyThemeChanged();
      if (r.page && openPageId.current === pageId) {
        // The action's own answer is newer than any refresh still in flight.
        requestSeq.current++;
        hasContent.current = true;
        setLoaded({ id: pageId, page: r.page });
        setRefreshError(null);
        setRound((n) => n + 1);
      }
      showToast(r.ok ? 'ok' : 'err', r.ok ? `${button.label} ✓` : r.error ?? 'The action failed.');
      return r.ok;
    } catch (e) {
      showToast('err', errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  if (!page) {
    if (loadError?.status === 404) return <NotFound />;
    if (loadError) {
      return (
        <div className="p-6">
          <div className="text-danger text-sm flex items-start gap-2 mb-3">
            <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span className="min-w-0 break-words">Could not load this page: {loadError.message}</span>
          </div>
          <Button variant="primary" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      );
    }
    return <Loading className="p-6" />;
  }

  return (
    <div className="min-h-full">
      <div className="max-w-5xl">
        <div className="flex items-center gap-4 mb-6">
          <span className="hud-hex grid place-items-center w-14 h-16 shrink-0 text-bg bg-gradient-to-br from-text via-accent to-accent-2 drop-shadow-[0_0_14px_rgb(var(--c-accent)/0.7)]" aria-hidden="true">
            <PluginIcon name={page.icon} className="w-6 h-6" />
          </span>
          <div className="flex-1 min-w-0">
            <p className="font-mono text-xs text-accent truncate">
              &gt; apps / {page.id} <span className="text-text-muted">· {page.plugin}</span>
            </p>
            <h1 className="hud-glow-text w-fit max-w-full text-3xl sm:text-4xl leading-tight truncate pb-1">{page.title}</h1>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void load()} title="Refresh" aria-label="Refresh">
            <RefreshCw className="w-3.5 h-3.5" />
          </Button>
        </div>

        {refreshError && (
          <div className="mb-4 px-3 py-2 rounded border border-danger/40 bg-danger/10 text-danger text-sm flex items-start gap-2" role="alert">
            <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span className="min-w-0 break-words">
              Refresh failed, showing what was loaded last: {refreshError}
              {page.refreshSeconds ? <span className="block">Trying again automatically.</span> : null}
            </span>
          </div>
        )}

        {page.error && (
          <Card className="plugin-card p-3 mb-4 border-danger/60">
            <div className="text-danger text-sm flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" /> {page.error}
            </div>
          </Card>
        )}

        <div className="space-y-4">
          {page.blocks.map((b, i) => (
            <Block key={i} block={b} busy={busy} onPress={press} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Block({ block, busy, onPress }: { block: PluginBlock; busy: string | null; onPress: PressFn }) {
  switch (block.type) {
    case 'heading':
      return <h2 className="plugin-heading text-sm uppercase tracking-wider text-text-muted pt-2">{block.text}</h2>;
    case 'text':
      return <p className={clsx('text-sm whitespace-pre-wrap', toneText[block.tone ?? 'default'])}>{block.text}</p>;
    case 'stats':
      return (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {block.items.map((s, i) => (
            <Card key={i} className="plugin-card p-3">
              <div className="text-[11px] uppercase tracking-wider text-text-muted">{s.label}</div>
              <div className={clsx('text-lg font-semibold mt-1 break-words', toneText[s.tone ?? 'default'])}>{s.value}</div>
              {s.hint && <div className="text-xs text-text-muted mt-0.5">{s.hint}</div>}
            </Card>
          ))}
        </div>
      );
    case 'table':
      return (
        <Card className="plugin-card overflow-x-auto">
          {block.rows.length === 0 ? (
            <div className="p-3 text-sm text-text-muted italic">{block.empty ?? 'Nothing here.'}</div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-text-muted border-b border-border">
                  {block.columns.map((c, i) => (
                    <th key={i} className="px-3 py-2 font-medium">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((r, i) => (
                  <tr key={i} className="border-b border-border last:border-0">
                    {r.map((cell, j) => (
                      <td key={j} className="px-3 py-2 align-top">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      );
    case 'list':
      return (
        <Card className="plugin-card">
          {block.items.length === 0 ? (
            <div className="p-3 text-sm text-text-muted italic">{block.empty ?? 'Nothing here.'}</div>
          ) : (
            <ul>
              {block.items.map((it, i) => (
                <li key={i} className="px-3 py-2 border-b border-border last:border-0 flex items-start gap-2">
                  <span className={clsx('mt-1.5 w-2 h-2 rounded-full flex-shrink-0', toneDot[it.tone ?? 'default'])} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm break-words">{it.title}</div>
                    {it.subtitle && <div className="text-xs text-text-muted break-words">{it.subtitle}</div>}
                  </div>
                  {it.badge && (
                    <span className="text-[10px] uppercase tracking-wider bg-border-2 rounded px-1.5 py-0.5 flex-shrink-0">{it.badge}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      );
    case 'progress': {
      const pct = block.max > 0 ? Math.round((block.value / block.max) * 100) : 0;
      return (
        <div>
          <div className="flex justify-between text-sm mb-1">
            <span>{block.label}</span>
            <span className="text-text-muted">{block.hint ?? `${pct}%`}</span>
          </div>
          <div className="h-2 rounded bg-border overflow-hidden">
            <div className="plugin-bar h-full bg-accent-2" style={{ width: `${pct}%` }} />
          </div>
        </div>
      );
    }
    case 'actions':
      return (
        <div className="flex flex-wrap gap-2">
          {block.buttons.map((b, i) => (
            <Button key={i} variant={b.variant ?? 'default'} disabled={busy !== null} onClick={() => void onPress(b)}>
              {busy === `${b.tool}:${b.label}` ? '…' : b.label}
            </Button>
          ))}
        </div>
      );
    case 'input':
      return <InputBlock block={block} busy={busy} onPress={onPress} />;
    case 'chart':
      return <PluginChart block={block} />;
    case 'figure':
      return <FigureBlock block={block} />;
    case 'form':
      // Re-mount when the plugin sends new initial values, so the fields show them.
      return <FormBlock key={JSON.stringify(block.fields.map((f) => [f.name, f.value]))} block={block} busy={busy} onPress={onPress} />;
    case 'divider':
      return <hr className="border-border" />;
    default:
      return null;
  }
}

function InputBlock({ block, busy, onPress }: { block: Extract<PluginBlock, { type: 'input' }>; busy: string | null; onPress: PressFn }) {
  const [value, setValue] = useState('');
  const text = value.trim();
  const inputId = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text) return;
    const ok = await onPress({ label: block.button, tool: block.tool, args: { ...(block.args ?? {}), [block.arg]: text } });
    if (ok) setValue('');
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-1">
      {block.label && <label htmlFor={inputId} className="text-sm text-text-muted">{block.label}</label>}
      <div className="flex gap-2">
        <input
          id={inputId}
          aria-label={block.label ? undefined : block.placeholder ?? block.button}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={block.placeholder}
          maxLength={block.maxLength}
          className={clsx(fieldClass, 'flex-1')}
        />
        <Button type="submit" variant="primary" disabled={busy !== null || !text}>
          {busy === `${block.tool}:${block.button}` ? '…' : block.button}
        </Button>
      </div>
    </form>
  );
}

/**
 * The SVG is drawn through <img> from a data URI: the browser treats it as a
 * picture, so it can animate but never runs script or fetches anything.
 * `video` is a YouTube link (checked on the server) that opens in a new tab.
 */
function FigureBlock({ block }: { block: Extract<PluginBlock, { type: 'figure' }> }) {
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(block.svg)}`;
  const body = (
    <div className={clsx('flex gap-4', block.size === 'lg' ? 'flex-col' : 'flex-col sm:flex-row sm:items-start')}>
      <img src={src} alt={block.alt} className={clsx('flex-shrink-0 h-auto', figureWidth[block.size])} loading="lazy" decoding="async" />
      {(block.caption || block.bullets || block.video) && (
        <div className="flex-1 min-w-0 text-sm">
          {block.caption && <p className="whitespace-pre-wrap text-text">{block.caption}</p>}
          {block.bullets && (
            <ul className="mt-2 space-y-1 list-disc pl-5 text-text-muted">
              {block.bullets.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          )}
          {block.video && (
            <a
              href={block.video}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex items-center gap-1.5 rounded border border-border px-2.5 py-1 text-xs font-medium text-accent hover:bg-panel"
            >
              <PlayCircle className="w-4 h-4" />
              Watch video
            </a>
          )}
        </div>
      )}
    </div>
  );

  if (block.collapsed && block.title) {
    return (
      <Card className="plugin-card">
        <details className="group">
          <summary className="list-none cursor-pointer px-3 py-2 flex items-center gap-2 text-sm font-medium select-none">
            <ChevronRight className="w-4 h-4 text-accent transition-transform group-open:rotate-90" />
            {block.title}
          </summary>
          <div className="px-3 pb-3">{body}</div>
        </details>
      </Card>
    );
  }
  return (
    <Card className="plugin-card p-3">
      {block.title && <div className="text-sm font-medium mb-2">{block.title}</div>}
      {body}
    </Card>
  );
}

type FieldValue = string | number | boolean;

function initialValue(f: PluginFormField): FieldValue {
  if (f.value !== undefined) return f.value;
  switch (f.kind) {
    case 'toggle':
      return false;
    case 'slider':
      return f.min ?? 0;
    case 'select':
      return f.options?.[0]?.value ?? '';
    default:
      return '';
  }
}

function FormBlock({ block, busy, onPress }: { block: Extract<PluginBlock, { type: 'form' }>; busy: string | null; onPress: PressFn }) {
  const [values, setValues] = useState<Record<string, FieldValue>>(() =>
    Object.fromEntries(block.fields.map((f) => [f.name, initialValue(f)])),
  );
  const set = (name: string, v: FieldValue) => setValues((prev) => ({ ...prev, [name]: v }));
  // Two forms on one page may both have a field called "name": the form's own
  // id keeps their element ids apart, so each label points at its own field.
  const formId = useId();

  // Empty optional fields are left out; numbers are sent as numbers.
  const args: Record<string, unknown> = { ...(block.args ?? {}) };
  let missing = false;
  for (const f of block.fields) {
    const v = values[f.name];
    if (f.kind === 'toggle' || f.kind === 'slider') {
      args[f.name] = v;
      continue;
    }
    const text = typeof v === 'string' ? v.trim() : String(v ?? '');
    if (text === '') {
      if (f.required) missing = true;
      continue;
    }
    if (f.kind === 'number') {
      const n = Number(text.replace(',', '.'));
      if (!Number.isFinite(n)) {
        missing = true;
        continue;
      }
      args[f.name] = n;
    } else {
      args[f.name] = text;
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (missing) return;
    await onPress({ label: block.button, tool: block.tool, args });
  }

  return (
    <Card className="plugin-card p-3">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {block.title && <div className="text-sm font-medium">{block.title}</div>}
        <div className="grid gap-3 sm:grid-cols-2">
          {block.fields.map((f) => (
            <Field key={f.name} id={`${formId}-${f.name}`} field={f} value={values[f.name] ?? initialValue(f)} onChange={(v) => set(f.name, v)} />
          ))}
        </div>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={busy !== null || missing}>
            {busy === `${block.tool}:${block.button}` ? '…' : block.button}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Field({ id, field: f, value, onChange }: { id: string; field: PluginFormField; value: FieldValue; onChange: (v: FieldValue) => void }) {
  const label = (
    <label htmlFor={id} className="text-xs text-text-muted flex justify-between gap-2">
      <span>
        {f.label}
        {f.required && <span className="text-danger"> *</span>}
      </span>
      {f.kind === 'slider' && (
        <span className="text-text font-medium">
          {String(value)}
          {f.unit ? ` ${f.unit}` : ''}
        </span>
      )}
    </label>
  );
  const hint = f.hint && <div className="text-[11px] text-text-subtle">{f.hint}</div>;
  const wide = f.kind === 'textarea';

  let control;
  switch (f.kind) {
    case 'textarea':
      control = (
        <textarea id={id} value={String(value)} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} maxLength={f.maxLength} rows={3} className={fieldClass} />
      );
      break;
    case 'number':
      control = (
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="number"
            inputMode="decimal"
            value={String(value)}
            onChange={(e) => onChange(e.target.value)}
            placeholder={f.placeholder}
            min={f.min}
            max={f.max}
            step={f.step ?? 'any'}
            className={fieldClass}
          />
          {f.unit && <span className="text-xs text-text-muted">{f.unit}</span>}
        </div>
      );
      break;
    case 'slider':
      control = (
        <input
          id={id}
          type="range"
          value={Number(value)}
          onChange={(e) => onChange(Number(e.target.value))}
          min={f.min}
          max={f.max}
          step={f.step ?? 1}
          className="w-full accent-accent"
        />
      );
      break;
    case 'select':
      control = (
        <select id={id} value={String(value)} onChange={(e) => onChange(e.target.value)} className={fieldClass}>
          {f.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
      break;
    case 'toggle':
      control = (
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} className="accent-accent w-4 h-4" />
          <span>{f.placeholder ?? 'Yes'}</span>
        </label>
      );
      break;
    default:
      control = (
        <input id={id} value={String(value)} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} maxLength={f.maxLength} className={fieldClass} />
      );
  }

  return (
    <div className={clsx('flex flex-col gap-1', wide && 'sm:col-span-2')}>
      {label}
      {control}
      {hint}
    </div>
  );
}
