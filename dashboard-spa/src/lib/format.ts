/**
 * A timestamp from the server as a Date: SQLite's "2026-05-24 10:00:00" (UTC,
 * no zone written) or an ISO string. Null when it cannot be read.
 */
export function parseServerTime(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso.replace(' ', 'T') + (iso.includes('T') || iso.includes('Z') ? '' : 'Z'));
  return isNaN(d.getTime()) ? null : d;
}

/** Date and time in the viewer's own zone and format; the raw text when it cannot be read. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = parseServerTime(iso);
  return d ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : iso;
}

/** A calendar date ("2026-05-24", e.g. a due date) in the viewer's format. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '';
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : parseServerTime(value);
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { dateStyle: 'medium' }) : value;
}

/** A preview of a long text: cut at `max` characters and marked with "…". */
export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/**
 * A stored link (written by an agent or a webhook) that may go into an href:
 * http and https only. Null for anything else, "javascript:" included.
 */
export function externalHttpUrl(value: string | null | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

export function timeSince(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = parseServerTime(iso);
  if (!d) return iso;
  const seconds = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (seconds < 60) return `${Math.floor(seconds)}s ago`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.floor(minutes)}m ago`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.floor(hours)}h ago`;
  const days = hours / 24;
  if (days < 30) return `${Math.floor(days)}d ago`;
  const months = days / 30;
  if (months < 12) return `${Math.floor(months)}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

// Badge colours for workspaces: the `ws` palette in tailwind.config.js, each
// readable (AA) under the dark `text-bg` label. Full class names, so Tailwind
// finds them.
const WORKSPACE_CLASSES = [
  'bg-ws-1 text-bg',
  'bg-ws-2 text-bg',
  'bg-ws-3 text-bg',
  'bg-ws-4 text-bg',
  'bg-ws-5 text-bg',
  'bg-ws-6 text-bg',
];

/** The same workspace name always gets the same colour, whatever it is called. */
export function workspaceBgClass(workspace: string | null | undefined): string {
  const name = (workspace ?? '').trim().toLowerCase();
  if (!name) return 'bg-border-2 text-text italic';
  // FNV-1a over the name's characters.
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return WORKSPACE_CLASSES[(hash >>> 0) % WORKSPACE_CLASSES.length];
}

/**
 * A stored link (a notification's `url`) as a path inside this dashboard, or
 * null when it would lead anywhere else. "//host", "/\host" and paths that
 * normalise to them count as elsewhere.
 */
export function sameOriginPath(url: string | null | undefined): string | null {
  if (!url || !url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return null;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    const path = parsed.pathname + parsed.search + parsed.hash;
    return path.startsWith('//') ? null : path;
  } catch {
    return null;
  }
}
