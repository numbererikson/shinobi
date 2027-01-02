import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { Code, MoreHorizontal, Package, Search, Settings as SettingsIcon } from 'lucide-react';
import { PluginIcon } from './PluginIcon';
import { listPluginPages, type PluginPageSummary } from '../lib/api';
import { useDialog } from '../lib/useDialog';
import { useModules } from '../lib/modules';

interface App {
  key: string;
  to: string;
  label: string;
  icon: ReactNode;
  active: boolean;
}

/** One tile's width in the dock, gap included (w-11 + gap-2). */
const TILE = 52;
/** Below this width Plugins and Settings move from the dock into All apps. */
const NARROW = 640;

const DEVELOPMENT_PATHS = ['/projects', '/sessions', '/approvals', '/learned', '/conventions', '/unfiled'];

function Tile({ app, size = 'dock' }: { app: App; size?: 'dock' | 'grid' }) {
  return (
    <span
      className={clsx(
        'hud-hex grid place-items-center transition-transform',
        size === 'dock' ? 'w-11 h-12' : 'w-12 h-[54px]',
        app.active
          ? 'text-bg bg-gradient-to-br from-text via-accent to-accent-2 drop-shadow-[0_0_12px_rgb(var(--c-accent)/0.75)] -translate-y-1'
          : 'text-text bg-accent/10 hover:bg-accent/20',
      )}
    >
      {app.icon}
    </span>
  );
}

function useWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

/**
 * The apps at the bottom of every page: Development and every plugin page,
 * in the owner's order (Settings → Modules), then Plugins and Settings. As
 * many as the screen holds; the rest open from "All apps".
 */
export function Dock() {
  const path = useLocation().pathname;
  const { developmentOn } = useModules();
  const [pages, setPages] = useState<PluginPageSummary[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const width = useWidth();

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      listPluginPages()
        .then((r) => {
          if (!cancelled) setPages(r.pages);
        })
        .catch(() => {
          /* older server without plugin pages */
        });
    void load();
    window.addEventListener('shinobi:modules-changed', load);
    return () => {
      cancelled = true;
      window.removeEventListener('shinobi:modules-changed', load);
    };
  }, []);

  useEffect(() => setSheetOpen(false), [path]);

  const apps: App[] = useMemo(() => {
    const list: App[] = [];
    if (developmentOn) {
      list.push({
        key: 'development',
        to: '/projects',
        label: 'Development',
        icon: <Code className="w-[18px] h-[18px]" />,
        active: DEVELOPMENT_PATHS.some((p) => path === p || path.startsWith(`${p}/`)),
      });
    }
    for (const p of pages) {
      list.push({ key: p.id, to: `/apps/${p.id}`, label: p.title, icon: <PluginIcon name={p.icon} className="w-[18px] h-[18px]" />, active: path === `/apps/${p.id}` });
    }
    return list;
  }, [developmentOn, pages, path]);

  const system: App[] = [
    { key: 'plugins', to: '/plugins', label: 'Plugins', icon: <Package className="w-[18px] h-[18px]" />, active: path === '/plugins' },
    { key: 'settings', to: '/settings', label: 'Settings', icon: <SettingsIcon className="w-[18px] h-[18px]" />, active: path === '/settings' },
  ];

  const narrow = width < NARROW;
  // What fits: the screen less the dock's padding, less Plugins and Settings and the divider when they stay in the dock.
  const room = Math.max(2, Math.floor((width - 48 - (narrow ? 0 : 2 * TILE + 16)) / TILE));
  const overflow = narrow || apps.length > room;
  const shown = overflow ? apps.slice(0, Math.max(1, room - 1)) : apps;

  return (
    <>
      <nav
        aria-label="Apps"
        className="fixed z-30 left-1/2 -translate-x-1/2 bottom-[calc(12px+env(safe-area-inset-bottom))] flex items-center gap-2 px-3 py-2 hud-cut bg-bg/70 backdrop-blur-xl shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.3),inset_0_1px_0_rgb(var(--c-accent)/0.35)]"
      >
        {shown.map((a) => (
          <Link key={a.key} to={a.to} title={a.label} aria-label={a.label} aria-current={a.active ? 'page' : undefined}>
            <Tile app={a} />
          </Link>
        ))}
        {overflow && (
          <button type="button" onClick={() => setSheetOpen(true)} title="All apps" aria-label="All apps" aria-haspopup="dialog">
            <span className="hud-hex grid place-items-center w-11 h-12 text-accent bg-accent/20 hover:bg-accent/30">
              <MoreHorizontal className="w-5 h-5" />
            </span>
          </button>
        )}
        {!narrow && (
          <>
            <span className="w-px h-8 bg-accent/25 mx-1" aria-hidden="true" />
            {system.map((a) => (
              <Link key={a.key} to={a.to} title={a.label} aria-label={a.label} aria-current={a.active ? 'page' : undefined}>
                <Tile app={a} />
              </Link>
            ))}
          </>
        )}
      </nav>
      {sheetOpen && <AllApps apps={[...apps, ...system]} onClose={() => setSheetOpen(false)} />}
    </>
  );
}

/** Every app in the owner's order, with a search, over the page. */
function AllApps({ apps, onClose }: { apps: App[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  useDialog(true, ref, onClose);
  const needle = q.trim().toLowerCase();
  const found = needle ? apps.filter((a) => a.label.toLowerCase().includes(needle)) : apps;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="All apps"
        tabIndex={-1}
        className="hud relative w-full sm:w-[min(92vw,560px)] max-h-[85dvh] overflow-y-auto p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] focus:outline-none"
      >
        <div className="flex items-baseline mb-4">
          <h2 className="hud-label text-sm">All apps</h2>
          <span className="ml-auto font-label text-[10px] uppercase tracking-[0.2em] text-text-muted">{apps.length} · your order</span>
        </div>
        <label className="flex items-center gap-2 mb-5 px-3 py-2.5 bg-accent/5 shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.28)]">
          <Search className="w-4 h-4 text-text-muted" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find an app…"
            className="flex-1 bg-transparent text-sm text-text placeholder:text-text-dim focus:outline-none"
          />
        </label>
        {found.length === 0 ? (
          <p className="text-sm text-text-muted">No app by that name.</p>
        ) : (
          <ul className="grid grid-cols-4 gap-x-2 gap-y-5">
            {found.map((a) => (
              <li key={a.key}>
                <Link to={a.to} onClick={onClose} className="flex flex-col items-center gap-2 text-center text-xs text-text hover:text-accent">
                  <Tile app={a} size="grid" />
                  <span className="leading-tight break-words max-w-full">{a.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-6 text-center font-label text-[10px] uppercase tracking-[0.2em] text-text-muted">
          Order: <Link to="/settings" onClick={onClose} className="text-accent hover:underline">Settings → Modules</Link>
        </p>
      </div>
    </div>
  );
}
