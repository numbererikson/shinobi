import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { Code, Package, Settings as SettingsIcon } from 'lucide-react';
import { PluginIcon } from './PluginIcon';
import { listPluginPages, type PluginPageSummary } from '../lib/api';
import { useModules } from '../lib/modules';

interface App {
  key: string;
  to: string;
  label: string;
  icon: ReactNode;
  active: boolean;
}

const DEVELOPMENT_PATHS = ['/projects', '/sessions', '/approvals', '/learned', '/conventions', '/unfiled'];

function Tile({ app }: { app: App }) {
  return (
    <span
      className={clsx(
        'hud-hex grid place-items-center w-11 h-12 transition-transform',
        app.active
          ? 'text-bg bg-gradient-to-br from-text via-accent to-accent-2 drop-shadow-[0_0_10px_rgb(var(--c-accent)/0.75)] -translate-y-1'
          : 'text-text bg-accent/10 hover:bg-accent/20',
      )}
    >
      {app.icon}
    </span>
  );
}

function DockLink({ app }: { app: App }) {
  return (
    <Link to={app.to} title={app.label} aria-label={app.label} aria-current={app.active ? 'page' : undefined} data-active={app.active || undefined} className="shrink-0">
      <Tile app={app} />
    </Link>
  );
}

/**
 * The apps at the bottom of every page: Development and every plugin page,
 * in the owner's order (Settings → Modules), then Plugins and Settings. When
 * they do not fit the screen the dock scrolls sideways, and its edges fade
 * where more apps are waiting.
 */
export function Dock() {
  const path = useLocation().pathname;
  const { developmentOn } = useModules();
  const [pages, setPages] = useState<PluginPageSummary[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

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

  // Which edges have apps beyond them: those edges fade.
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, apps.length]);

  // The open app stays in view, clear of the faded edges (scroll-px-7): scrolled to when the page changes.
  useEffect(() => {
    const active = scroller.current?.querySelector<HTMLElement>('[data-active]');
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measure();
  }, [path, apps.length, measure]);

  const fade = `linear-gradient(90deg, ${more.left ? 'transparent, #000 28px' : '#000, #000'}, ${more.right ? '#000 calc(100% - 28px), transparent' : '#000, #000'})`;

  return (
    <nav
      aria-label="Apps"
      className="fixed z-30 left-1/2 -translate-x-1/2 bottom-[calc(12px+env(safe-area-inset-bottom))] max-w-[calc(100vw-24px)] hud-cut bg-bg/70 backdrop-blur-xl shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.3),inset_0_1px_0_rgb(var(--c-accent)/0.35)]"
    >
      <div
        ref={scroller}
        onScroll={measure}
        className="flex items-center gap-2 px-3 pt-3 pb-2 overflow-x-auto overscroll-x-contain scrollbar-none scroll-px-7"
        style={{ WebkitMaskImage: fade, maskImage: fade }}
      >
        {apps.map((a) => (
          <DockLink key={a.key} app={a} />
        ))}
        <span className="shrink-0 w-px h-8 bg-accent/25 mx-1" aria-hidden="true" />
        {system.map((a) => (
          <DockLink key={a.key} app={a} />
        ))}
      </div>
    </nav>
  );
}
