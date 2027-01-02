import { jsonFetch } from './api';

/** The sixteen palette variables a theme sets (`--c-<token>`). */
export const THEME_TOKENS = [
  'bg', 'panel', 'panel-2', 'border', 'border-2', 'text', 'text-muted', 'text-subtle',
  'text-dim', 'accent', 'accent-2', 'accent-3', 'success', 'warning', 'danger', 'orange',
] as const;
export type ThemeToken = (typeof THEME_TOKENS)[number];

export interface ThemeInfo {
  id: string;
  name: string;
  description?: string;
  plugin: string;
  tokens: Record<ThemeToken, string>;
}

export interface ThemesResponse {
  selected: string | null;
  themes: ThemeInfo[];
}

const STORE_KEY = 'shinobi.theme.tokens';
const CHANGED = 'shinobi:theme-changed';

export function listThemes(): Promise<ThemesResponse> {
  return jsonFetch<ThemesResponse>('/api/themes');
}

export function selectTheme(id: string): Promise<{ selected: string }> {
  return jsonFetch<{ selected: string }>('/api/themes/selected', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  });
}

/** '#39ff88' → '57 255 136'; null for anything else. */
function channels(hex: string): string | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}` : null;
}

/**
 * Put a theme's colours on <html>, or take them off (null): without a theme
 * the stylesheet's own palette (the Shinobi theme) shows. Also keeps the
 * browser's theme colour (the phone's status bar) on the background.
 */
export function applyTokens(tokens: Partial<Record<ThemeToken, string>> | null): void {
  const root = document.documentElement;
  for (const t of THEME_TOKENS) {
    const value = tokens?.[t] ? channels(tokens[t]!) : null;
    if (value) root.style.setProperty(`--c-${t}`, value);
    else root.style.removeProperty(`--c-${t}`);
  }
  const bg = tokens?.bg && channels(tokens.bg) ? tokens.bg : null;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', bg ?? '#010603');
}

// Browser storage can be switched off; the theme then loads from the server each time.
function remember(tokens: Record<ThemeToken, string> | null): void {
  try {
    if (tokens) window.localStorage.setItem(STORE_KEY, JSON.stringify(tokens));
    else window.localStorage.removeItem(STORE_KEY);
  } catch {
    /* not remembered */
  }
}

function remembered(): Record<ThemeToken, string> | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Record<ThemeToken, string>) : null;
  } catch {
    return null;
  }
}

/** Load the selected theme from the server and show it. */
export async function refreshTheme(): Promise<ThemesResponse | null> {
  try {
    const r = await listThemes();
    const current = r.themes.find((t) => t.id === r.selected) ?? null;
    applyTokens(current?.tokens ?? null);
    remember(current?.tokens ?? null);
    return r;
  } catch {
    // An older server without themes, or signed out: keep what shows.
    return null;
  }
}

/** Tell the page the theme changed (after a choice in Settings). */
export function notifyThemeChanged(): void {
  window.dispatchEvent(new Event(CHANGED));
}

/**
 * Once per page load: the last theme at once from the browser (no flash of
 * the default colours), then the server's choice, again whenever the tab
 * comes back into view (Claude may have switched it in a conversation) and
 * after a choice in Settings.
 */
export function startThemes(): void {
  applyTokens(remembered());
  void refreshTheme();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshTheme();
  });
  window.addEventListener(CHANGED, () => void refreshTheme());
}
