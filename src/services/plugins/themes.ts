import { stderr } from 'node:process';
import { getSelectedThemeId, setSelectedThemeId } from '../../models/dashboard_theme.js';
import { isModuleEnabled, modulePositions, placeOf } from '../modules.js';
import { withTimeout } from './invoke.js';

/**
 * Dashboard themes.
 *
 * A theme is data, never CSS: sixteen colours, one for each colour variable
 * the dashboard draws with (`--c-bg` … `--c-orange`). Plugins offer themes
 * (`registry.registerThemes`), the owner picks one (the Themes plugin, or
 * PUT /api/themes/selected), and the dashboard applies the colours. Every
 * theme is checked before it is offered: all sixteen colours are there, it is
 * dark, and text stays readable on its backgrounds (WCAG contrast).
 */

export const THEME_TOKENS = [
  'bg',
  'panel',
  'panel-2',
  'border',
  'border-2',
  'text',
  'text-muted',
  'text-subtle',
  'text-dim',
  'accent',
  'accent-2',
  'accent-3',
  'success',
  'warning',
  'danger',
  'orange',
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];

export interface ThemeDef {
  /** Lowercase letters, digits and dashes, starting with a letter; at most 40 characters. */
  id: string;
  name: string;
  description?: string;
  /** Every token, each `#rrggbb`. */
  tokens: Record<ThemeToken, string>;
}

/** A theme as the dashboard lists it: which plugin offers it. */
export interface ThemeInfo extends ThemeDef {
  plugin: string;
}

export interface ThemeList {
  /** The theme the dashboard shows: the owner's choice when offered, else `shinobi` when offered, else null. */
  selected: string | null;
  themes: ThemeInfo[];
}

/** Asked each time themes are listed, so a theme saved a moment ago is offered at once. */
export type ThemeProvider = () => ThemeDef[] | Promise<ThemeDef[]>;

/** What a plugin gets as `registry.themes`. */
export interface PluginThemes {
  /** The id the owner chose last, or null when none was chosen. Not checked against what is offered now. */
  selected(): string | null;
  /** Make `id` the dashboard's theme. Refuses an id no loaded (and switched-on) plugin offers. */
  select(id: string): Promise<void>;
  /** Every theme on offer and the one the dashboard shows, as GET /api/themes. */
  list(): Promise<ThemeList>;
  /** Check a theme as the host will: returns it cleaned up, or throws an error that names what to fix. */
  check(def: unknown): ThemeDef;
}

export const DEFAULT_THEME = 'shinobi';
const THEME_ID = /^[a-z][a-z0-9-]{0,39}$/;
const HEX = /^#[0-9a-f]{6}$/i;
const MAX_NAME = 40;
const MAX_DESCRIPTION = 200;
const PROVIDER_TIMEOUT_MS = 3_000;
const MAX_THEMES_PER_PROVIDER = 100;

/** The contrast rules: each foreground at least `min`:1 on each background. */
const CONTRAST_RULES: { fg: ThemeToken[]; on: ThemeToken[]; min: number }[] = [
  { fg: ['text'], on: ['bg', 'panel', 'panel-2'], min: 7 },
  { fg: ['text-muted', 'text-subtle'], on: ['bg', 'panel', 'panel-2'], min: 4.5 },
  { fg: ['accent', 'success', 'warning', 'danger'], on: ['bg', 'panel'], min: 3 },
];

// ---- contrast ----------------------------------------------------------------

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of `#rrggbb`. */
export function relativeLuminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio of two `#rrggbb` colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Rounded down, so a ratio shown as 4.50 never fails a 4.5 rule. */
const shownRatio = (r: number): string => (Math.floor(r * 100) / 100).toFixed(2);

// ---- checking ----------------------------------------------------------------

/**
 * Check a theme: its shape (id, name, all sixteen `#rrggbb` colours), that it
 * is dark, and the contrast rules. Returns a clean copy (colours lowercase,
 * colours it does not know left out); throws an error that names the colour,
 * the background and the ratio, so whoever made the theme can fix it.
 */
export function checkTheme(def: unknown): ThemeDef {
  if (!def || typeof def !== 'object' || Array.isArray(def)) throw new Error('a theme must be an object with id, name and tokens');
  const raw = def as Record<string, unknown>;
  if (typeof raw['id'] !== 'string' || !THEME_ID.test(raw['id'])) {
    throw new Error(`theme id '${String(raw['id'])}' must match ${THEME_ID} (lowercase letters, digits and dashes, starting with a letter)`);
  }
  const id = raw['id'];
  const at = `theme '${id}'`;
  const name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
  if (name.length === 0 || name.length > MAX_NAME) throw new Error(`${at}: name must be 1 to ${MAX_NAME} characters`);
  let description: string | undefined;
  if (raw['description'] !== undefined && raw['description'] !== null) {
    if (typeof raw['description'] !== 'string' || raw['description'].trim().length > MAX_DESCRIPTION) {
      throw new Error(`${at}: description must be text of at most ${MAX_DESCRIPTION} characters`);
    }
    description = raw['description'].trim() || undefined;
  }
  const given = raw['tokens'];
  if (!given || typeof given !== 'object' || Array.isArray(given)) {
    throw new Error(`${at}: tokens must be an object with all ${THEME_TOKENS.length} colours: ${THEME_TOKENS.join(', ')}`);
  }
  const tokens = {} as Record<ThemeToken, string>;
  for (const token of THEME_TOKENS) {
    const value = (given as Record<string, unknown>)[token];
    if (value === undefined) throw new Error(`${at}: token '${token}' is missing (a theme needs all ${THEME_TOKENS.length}: ${THEME_TOKENS.join(', ')})`);
    if (typeof value !== 'string' || !HEX.test(value)) throw new Error(`${at}: token '${token}' must be a colour written #rrggbb (got ${JSON.stringify(value)})`);
    tokens[token] = value.toLowerCase();
  }

  if (relativeLuminance(tokens.bg) >= relativeLuminance(tokens.text)) {
    throw new Error(`${at}: bg ${tokens.bg} is lighter than text ${tokens.text}; only dark themes are supported: a dark bg with light text`);
  }
  for (const rule of CONTRAST_RULES) {
    for (const fg of rule.fg) {
      for (const bg of rule.on) {
        const ratio = contrastRatio(tokens[fg], tokens[bg]);
        if (ratio < rule.min) {
          throw new Error(
            `${at}: ${fg} ${tokens[fg]} on ${bg} ${tokens[bg]} has a contrast of ${shownRatio(ratio)}:1, it needs at least ${rule.min}:1 ` +
              `(make ${fg} lighter or ${bg} darker)`,
          );
        }
      }
    }
  }
  return description === undefined ? { id, name, tokens } : { id, name, description, tokens };
}

// ---- collecting --------------------------------------------------------------

interface ProviderEntry {
  plugin: string;
  provider: ThemeProvider;
}

const warned = new Set<string>();

/** A theme or provider that is left out is logged once per process, not on every list. */
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  stderr.write(`themes: ${message}\n`);
}

/**
 * Ask each provider (in the order given) for its themes. A provider that
 * throws or takes longer than 3 s is skipped, an invalid theme is left out,
 * and an id offered twice keeps the first.
 */
async function collectThemes(entries: ProviderEntry[]): Promise<ThemeInfo[]> {
  const answers = await Promise.all(
    entries.map(async ({ plugin, provider }) => {
      try {
        const themes = await withTimeout(Promise.resolve().then(() => provider()), PROVIDER_TIMEOUT_MS, `themes of ${plugin}`);
        if (!Array.isArray(themes)) throw new Error('the provider must return a list of themes');
        return { plugin, themes: themes.slice(0, MAX_THEMES_PER_PROVIDER) as unknown[] };
      } catch (err) {
        warnOnce(`${plugin}: provider skipped: ${err instanceof Error ? err.message : String(err)}`);
        return { plugin, themes: [] as unknown[] };
      }
    }),
  );
  const out: ThemeInfo[] = [];
  const seen = new Set<string>();
  for (const { plugin, themes } of answers) {
    for (const raw of themes) {
      let theme: ThemeDef;
      try {
        theme = checkTheme(raw);
      } catch (err) {
        warnOnce(`${plugin}: theme left out: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (seen.has(theme.id)) {
        warnOnce(`${plugin}: theme '${theme.id}' left out: another plugin offers that id`);
        continue;
      }
      seen.add(theme.id);
      out.push({ ...theme, plugin });
    }
  }
  return out;
}

/** The themes handle over a set of providers: the host's (every loaded plugin) or a test registry's own. */
export function createThemesHandle(entries: () => ProviderEntry[]): PluginThemes {
  const list = async (): Promise<ThemeList> => {
    const themes = await collectThemes(entries());
    const stored = getSelectedThemeId();
    const selected = stored !== null && themes.some((t) => t.id === stored) ? stored : themes.some((t) => t.id === DEFAULT_THEME) ? DEFAULT_THEME : null;
    return { selected, themes };
  };
  return {
    selected: getSelectedThemeId,
    list,
    check: checkTheme,
    async select(id) {
      if (typeof id !== 'string') throw new Error('a theme id is text');
      const { themes } = await list();
      if (!themes.some((t) => t.id === id)) {
        const offered = themes.map((t) => t.id).join(', ');
        throw new Error(`no theme '${id}' is on offer${offered ? ` (the themes are: ${offered})` : ': no plugin offers themes (is the Themes module switched off?)'}`);
      }
      setSelectedThemeId(id);
    },
  };
}

// ---- the providers of the plugins this server loaded --------------------------

const providers = new Map<string, ThemeProvider>();

/** One provider per plugin: a second call throws, as registerSettings does. */
export function registerThemeProvider(plugin: string, provider: ThemeProvider): void {
  if (typeof provider !== 'function') throw new Error(`plugin '${plugin}': registerThemes takes a function that returns the plugin's themes`);
  if (providers.has(plugin)) throw new Error(`plugin '${plugin}': registerThemes may be called once`);
  providers.set(plugin, provider);
}

export function resetThemeProviders(): void {
  providers.clear();
}

/** The provider a loaded plugin registered, if any (`shinobi plugin check` shows and checks its themes). */
export function themeProviderOf(plugin: string): ThemeProvider | undefined {
  return providers.get(plugin);
}

/** Providers of switched-on modules, in the places of their modules (as the dock). */
function enabledProviders(): ProviderEntry[] {
  const positions = modulePositions();
  return [...providers.entries()]
    .filter(([plugin]) => isModuleEnabled(plugin))
    .sort(([a], [b]) => placeOf(positions, a) - placeOf(positions, b))
    .map(([plugin, provider]) => ({ plugin, provider }));
}

/** The host's themes: what GET /api/themes answers and `registry.themes` of every loaded plugin. */
export const hostThemes: PluginThemes = createThemesHandle(enabledProviders);
