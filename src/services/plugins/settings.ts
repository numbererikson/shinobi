import { getPluginSettings, listStoredSettingKeys, writePluginSettings, type PluginSettingValue } from '../../models/plugin_settings.js';

/**
 * Plugin settings: what a plugin needs to reach the thing it drives (an
 * address, an account, a password, an API key).
 *
 * The plugin declares them while it registers (`registry.registerSettings`),
 * the owner enters them on the dashboard's Plugins page, and the plugin reads
 * them when a tool runs (`registry.settings.get` / `require`), so a change
 * applies without a restart. They are the plugin's, not Shinobi's: they never
 * go into Shinobi's own settings file, a secret is stored sealed, and removing
 * the plugin deletes them. A plugin only reads its settings; only the owner
 * writes them, from the dashboard.
 */

export type PluginSettingKind = 'text' | 'url' | 'number' | 'boolean' | 'select';

export interface PluginSettingDef {
  /** Lowercase letters, digits and underscores; the name the plugin reads it by. */
  key: string;
  label: string;
  description?: string;
  /** Default 'text'. */
  kind?: PluginSettingKind;
  /** A password or an API key: stored sealed and never shown again (text and url only). */
  secret?: boolean;
  /** The plugin cannot work without it; the Plugins page says it is missing. */
  required?: boolean;
  /** Used while the owner has entered nothing. Not for a secret. */
  default?: PluginSettingValue;
  placeholder?: string;
  /** The choices of a select. */
  options?: { value: string; label: string }[];
}

/** A declaration after validation: the kind is always there. */
export type DeclaredSetting = PluginSettingDef & { kind: PluginSettingKind };

export interface PluginSettingsReader {
  /** The value the owner entered, else the declared default, else null. */
  get<T extends PluginSettingValue = PluginSettingValue>(key: string): T | null;
  /** Like get, but throws an error that tells the owner where to enter a missing value. */
  require<T extends PluginSettingValue = PluginSettingValue>(key: string): T;
}

/** One setting as the Plugins page shows it. A secret's value never leaves the server. */
export interface PluginSettingView extends DeclaredSetting {
  /** A value is stored and readable. */
  set: boolean;
  /** The stored value; null for a secret and for a setting with none. */
  value: PluginSettingValue | null;
  /** A value is stored but cannot be opened (the database was restored without its secret.key): enter it again. */
  unreadable: boolean;
}

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const KINDS: readonly PluginSettingKind[] = ['text', 'url', 'number', 'boolean', 'select'];
const MAX_SETTINGS = 40;
const MAX_VALUE_CHARS = 4096;
const CONTROL = /[\u0000-\u001f\u007f]/;

const shortName = (plugin: string): string => plugin.replace(/^(?:user|bundled)\//, '');

function text(plugin: string, field: string, value: unknown, max: number, required: boolean): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw new Error(`plugin '${plugin}': settings: ${field} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

/** Check what a plugin declares; the error names the plugin and the setting. */
export function validateSettingDefs(plugin: string, defs: unknown): DeclaredSetting[] {
  if (!Array.isArray(defs) || defs.length === 0 || defs.length > MAX_SETTINGS) {
    throw new Error(`plugin '${plugin}': registerSettings takes a list of 1 to ${MAX_SETTINGS} settings`);
  }
  const seen = new Set<string>();
  return defs.map((raw): DeclaredSetting => {
    const def = (raw ?? {}) as PluginSettingDef;
    if (typeof def.key !== 'string' || !KEY.test(def.key)) {
      throw new Error(`plugin '${plugin}': setting key '${String(def.key)}' must match ${KEY}`);
    }
    if (seen.has(def.key)) throw new Error(`plugin '${plugin}': setting '${def.key}' is declared twice`);
    seen.add(def.key);
    const at = `'${def.key}'`;
    const kind = def.kind ?? 'text';
    if (!KINDS.includes(kind)) throw new Error(`plugin '${plugin}': setting ${at}: kind must be one of ${KINDS.join(', ')}`);
    const out: DeclaredSetting = { key: def.key, label: text(plugin, `${at} label`, def.label, 80, true)!, kind };
    const description = text(plugin, `${at} description`, def.description, 400, false);
    if (description !== undefined) out.description = description;
    const placeholder = text(plugin, `${at} placeholder`, def.placeholder, 120, false);
    if (placeholder !== undefined) out.placeholder = placeholder;
    if (def.secret !== undefined) {
      if (typeof def.secret !== 'boolean') throw new Error(`plugin '${plugin}': setting ${at}: secret must be true or false`);
      if (def.secret && kind !== 'text' && kind !== 'url') throw new Error(`plugin '${plugin}': setting ${at}: only a text or url setting can be secret`);
      if (def.secret && def.default !== undefined) throw new Error(`plugin '${plugin}': setting ${at}: a secret has no default`);
      out.secret = def.secret;
    }
    if (def.required !== undefined) {
      if (typeof def.required !== 'boolean') throw new Error(`plugin '${plugin}': setting ${at}: required must be true or false`);
      out.required = def.required;
    }
    if (kind === 'select') {
      const options = def.options;
      if (!Array.isArray(options) || options.length === 0 || options.length > 50) {
        throw new Error(`plugin '${plugin}': setting ${at}: a select needs 1 to 50 options`);
      }
      out.options = options.map((o) => {
        const option = (o ?? {}) as { value?: unknown; label?: unknown };
        return {
          value: text(plugin, `${at} option value`, option.value, 200, true)!,
          label: text(plugin, `${at} option label`, option.label, 80, true)!,
        };
      });
    } else if (def.options !== undefined) {
      throw new Error(`plugin '${plugin}': setting ${at}: only a select has options`);
    }
    if (def.default !== undefined) out.default = normalizeValue(plugin, out, def.default, true) ?? undefined;
    return out;
  });
}

/**
 * A value for one setting, as stored: null clears it. Numbers and true/false
 * typed into a form arrive as text and are converted. Throws an error the
 * owner can read.
 */
export function normalizeValue(plugin: string, def: DeclaredSetting, raw: unknown, declaring = false): PluginSettingValue | null {
  const bad = (what: string): Error =>
    new Error(declaring ? `plugin '${plugin}': setting '${def.key}': the default ${what}` : `${def.label}: ${what}`);
  if (raw === null || raw === undefined || raw === '') return null;
  switch (def.kind) {
    case 'number': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : Number.NaN;
      if (!Number.isFinite(n)) throw bad('must be a number');
      return n;
    }
    case 'boolean':
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true' || raw === 'false') return raw === 'true';
      throw bad('must be true or false');
    case 'select':
      if (typeof raw !== 'string' || !def.options!.some((o) => o.value === raw)) {
        throw bad(`must be one of ${def.options!.map((o) => o.value).join(', ')}`);
      }
      return raw;
    case 'url': {
      if (typeof raw !== 'string') throw bad('must be an address');
      const value = raw.trim();
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw bad('must be an address such as http://192.0.2.10:3000');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw bad('must start with http:// or https://');
      if (value.length > MAX_VALUE_CHARS) throw bad(`must be at most ${MAX_VALUE_CHARS} characters`);
      return value;
    }
    default:
      if (typeof raw !== 'string') throw bad('must be text');
      if (raw.length > MAX_VALUE_CHARS) throw bad(`must be at most ${MAX_VALUE_CHARS} characters`);
      if (CONTROL.test(raw)) throw bad('must be one line without control characters');
      return raw;
  }
}

function findDef(plugin: string, defs: readonly DeclaredSetting[] | null, key: string): DeclaredSetting {
  const def = defs?.find((d) => d.key === key);
  if (!def) throw new Error(`plugin '${plugin}': setting '${key}' is not declared (registry.registerSettings)`);
  return def;
}

/** Reads one plugin's settings at call time, against the declarations defsOf returns. */
export function createSettingsReader(plugin: string, defsOf: () => readonly DeclaredSetting[] | null): PluginSettingsReader {
  const get = <T extends PluginSettingValue>(key: string): T | null => {
    const def = findDef(plugin, defsOf(), key);
    const stored = getPluginSettings(plugin).get(key);
    return (stored ?? def.default ?? null) as T | null;
  };
  return {
    get,
    require<T extends PluginSettingValue>(key: string): T {
      const value = get<T>(key);
      if (value === null) {
        const def = findDef(plugin, defsOf(), key);
        throw new Error(`The ${shortName(plugin)} plugin needs "${def.label}": enter it on the Plugins page of the Shinobi dashboard (/plugins).`);
      }
      return value;
    },
  };
}

/** The settings of one plugin as the Plugins page shows them. */
export function describeSettings(plugin: string, defs: readonly DeclaredSetting[]): PluginSettingView[] {
  const stored = getPluginSettings(plugin);
  const present = new Set(listStoredSettingKeys(plugin));
  return defs.map((def) => {
    const value = stored.get(def.key) ?? null;
    return {
      ...def,
      set: value !== null,
      value: def.secret ? null : value,
      unreadable: value === null && present.has(def.key),
    };
  });
}

/** Labels of the required settings that have neither a value nor a default. */
export function missingSettings(plugin: string, defs: readonly DeclaredSetting[]): string[] {
  if (!defs.some((d) => d.required && d.default === undefined)) return [];
  const stored = getPluginSettings(plugin);
  return defs.filter((d) => d.required && d.default === undefined && !stored.has(d.key)).map((d) => d.label);
}

/**
 * Save what the owner entered: every key must be declared, null or an empty
 * string clears a value. Either every value is saved or none.
 */
export function saveSettings(plugin: string, defs: readonly DeclaredSetting[], values: Record<string, unknown>): void {
  const changes = Object.entries(values).map(([key, raw]) => {
    const def = defs.find((d) => d.key === key);
    if (!def) throw new Error(`${shortName(plugin)} has no setting '${key}'`);
    return { key, value: normalizeValue(plugin, def, raw), secret: def.secret === true };
  });
  writePluginSettings(plugin, changes);
}

// ---- declarations of the plugins this server loaded ----

const declared = new Map<string, DeclaredSetting[]>();

export function registerPluginSettings(plugin: string, defs: unknown): void {
  if (declared.has(plugin)) throw new Error(`plugin '${plugin}': registerSettings may be called once`);
  declared.set(plugin, validateSettingDefs(plugin, defs));
}

export function declaredSettings(plugin: string): DeclaredSetting[] | null {
  return declared.get(plugin) ?? null;
}

export function resetPluginSettings(): void {
  declared.clear();
}
