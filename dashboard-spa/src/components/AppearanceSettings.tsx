import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { applyTokens, listThemes, notifyThemeChanged, selectTheme, type ThemeInfo, type ThemeToken } from '../lib/theme';

/** The colours a theme card shows: background, panels, the accents and the signal colours. */
const SWATCH: ThemeToken[] = ['bg', 'panel-2', 'accent', 'accent-2', 'accent-3', 'success', 'warning', 'danger'];

/**
 * Settings → Appearance: the themes the Themes plugin offers (ready ones and
 * the ones Claude made). A choice applies at once and is kept on the server,
 * so every device shows it.
 */
export function AppearanceSettings() {
  const [themes, setThemes] = useState<ThemeInfo[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    listThemes()
      .then((r) => {
        setThemes(r.themes);
        setSelected(r.selected);
      })
      .catch(() => setThemes([]));
  }, []);

  async function choose(t: ThemeInfo) {
    setBusy(t.id);
    setError(null);
    applyTokens(t.tokens);
    try {
      const r = await selectTheme(t.id);
      setSelected(r.selected);
      notifyThemeChanged();
    } catch (e) {
      setError(errorMessage(e));
      notifyThemeChanged();
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mb-8">
      <h2 className="hud-label text-[11px] mb-3">Appearance</h2>
      {themes === null ? null : themes.length === 0 ? (
        <p className="text-sm text-text-muted">
          Themes come from the Themes plugin. Switch it on under Modules below to choose one, or ask Claude to make you a new one.
        </p>
      ) : (
        <>
          <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {themes.map((t) => {
              const on = t.id === selected;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => void choose(t)}
                    disabled={busy !== null}
                    aria-pressed={on}
                    className={clsx('hud w-full text-left p-3 disabled:cursor-wait', on && 'drop-shadow-[0_0_10px_rgb(var(--c-accent)/0.35)]')}
                  >
                    <span className="flex h-7 mb-2.5 overflow-hidden hud-cut" aria-hidden="true">
                      {SWATCH.map((k) => (
                        <span key={k} className="flex-1" style={{ background: t.tokens[k] }} />
                      ))}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-text">{t.name}</span>
                      {on && (
                        <span className="ml-auto flex items-center gap-1 font-label text-[10px] uppercase tracking-[0.2em] text-accent">
                          <Check className="w-3 h-3" /> in use
                        </span>
                      )}
                    </span>
                    {t.description && <span className="block text-xs text-text-muted mt-1">{t.description}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-text-muted mt-3">
            Want another look? Tell Claude, for example “make me a theme in deep purple and gold”, or describe it on the Themes app’s page.
          </p>
          {error && <p className="text-sm text-danger mt-2" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
