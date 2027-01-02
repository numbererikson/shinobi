import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { Activity, Bell, Inbox as InboxIcon, LogOut, Menu, Search, X } from 'lucide-react';
import { SyncPanel } from './SyncPanel';
import { getSession, getTelemetrySummary, listNotifications } from '../lib/api';
import { useDialog } from '../lib/useDialog';
import { useModules } from '../lib/modules';
import { useUnfiledCount } from '../lib/unfiled';

/** Where a section of the Development module lives, and which paths count as inside it. */
interface Section {
  to: string;
  label: string;
  match: (path: string) => boolean;
}

const TODAY: Section = { to: '/', label: 'Today', match: (p) => p === '/' };
const DEVELOPMENT_SECTIONS: Section[] = [
  { to: '/projects', label: 'Projects', match: (p) => p === '/projects' || p.startsWith('/projects/') },
  { to: '/sessions', label: 'Sessions', match: (p) => p.startsWith('/sessions') },
  { to: '/approvals', label: 'Approvals', match: (p) => p === '/approvals' },
  { to: '/learned', label: 'Learned', match: (p) => p === '/learned' },
  { to: '/conventions', label: 'Conventions', match: (p) => p === '/conventions' },
];
const UNFILED: Section = { to: '/unfiled', label: 'Unfiled', match: (p) => p === '/unfiled' };

function useClock(): string {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function IconButton({ label, onClick, to, children, badge }: { label: string; onClick?: () => void; to?: string; children: ReactNode; badge?: number }) {
  const cls = 'relative grid place-items-center w-9 h-9 hud-cut bg-accent/5 text-text-muted hover:text-accent shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.25)] transition-colors';
  const inner = (
    <>
      {children}
      {badge !== undefined && badge > 0 && (
        <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 grid place-items-center text-[10px] font-bold bg-warning text-bg rounded-full">{badge}</span>
      )}
    </>
  );
  return to ? (
    <Link to={to} aria-label={label} title={label} className={cls}>{inner}</Link>
  ) : (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={cls}>{inner}</button>
  );
}

/**
 * The top of every page: the logo (home is Today), the sections of the
 * Development module, search, the inbox and a menu for the rest of the system.
 * Apps and the Plugins and Settings pages are in the dock at the bottom.
 */
export function TopBar() {
  const path = useLocation().pathname;
  const { developmentOn } = useModules();
  const unfiledCount = useUnfiledCount();
  const clock = useClock();
  const [unread, setUnread] = useState(0);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [telemetryOn, setTelemetryOn] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useDialog(menuOpen, menuRef, () => setMenuOpen(false));

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform ?? navigator.userAgent));
    getSession()
      .then((s) => setAuthEnabled(s.auth_enabled === true))
      .catch(() => setAuthEnabled(false));
    // Telemetry is an opt-in extra: only offered once configured.
    getTelemetrySummary()
      .then((t) => setTelemetryOn(t.enabled || t.total_events > 0))
      .catch(() => setTelemetryOn(false));
  }, []);

  useEffect(() => {
    const load = () =>
      listNotifications()
        .then((r) => setUnread(r.unread))
        .catch(() => setUnread(0));
    void load();
    const t = setInterval(() => void load(), 60_000);
    window.addEventListener('shinobi:inbox-read', load);
    return () => {
      clearInterval(t);
      window.removeEventListener('shinobi:inbox-read', load);
    };
  }, []);

  useEffect(() => setMenuOpen(false), [path]);

  const sections = [TODAY];
  if (developmentOn) {
    sections.push(...DEVELOPMENT_SECTIONS);
    // Notes and tasks without a project: the link appears only when there are some.
    if (unfiledCount > 0 || path === '/unfiled') sections.push(UNFILED);
  }

  return (
    <header className="flex-none z-30 pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 md:px-8 pt-4 pb-2">
        <Link to="/" className="flex items-center gap-3 shrink-0" aria-label="Shinobi, today">
          <span className="hud-hex grid place-items-center w-9 h-10 text-bg font-bold bg-gradient-to-br from-text via-accent to-accent-2 drop-shadow-[0_0_12px_rgb(var(--c-accent)/0.7)]" aria-hidden="true">
            忍
          </span>
          <span className="font-label font-semibold text-lg tracking-[0.32em] text-text">SHINOBI</span>
        </Link>

        <nav aria-label="Sections" className="order-3 md:order-none w-full md:w-auto md:mx-auto overflow-x-auto scrollbar-none">
          <ul className="flex w-max gap-0.5 p-1 hud-cut bg-accent/5 shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.22)]">
            {sections.map((s) => {
              const on = s.match(path);
              return (
                <li key={s.to}>
                  <Link
                    to={s.to}
                    aria-current={on ? 'page' : undefined}
                    className={clsx(
                      'block px-3.5 py-2 font-label text-xs uppercase tracking-[0.22em] transition-colors',
                      on ? 'hud-cut text-bg font-bold bg-gradient-to-b from-text to-accent shadow-[0_0_18px_rgb(var(--c-accent)/0.5)]' : 'text-text-muted hover:text-accent',
                    )}
                  >
                    {s.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="ml-auto md:ml-0 flex items-center gap-2">
          <span className="hidden lg:inline font-mono text-sm tracking-wider text-text mr-2 tabular-nums">{clock}</span>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('cmd-palette:open'))}
            className="hidden sm:flex items-center gap-2 h-9 px-3 hud-cut bg-accent/5 text-text-muted hover:text-accent shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.25)] text-sm"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Search</span>
            <kbd className="font-mono text-[10px] border border-border-2 px-1 py-0.5">{isMac ? '⌘' : 'Ctrl'} K</kbd>
          </button>
          <span className="sm:hidden">
            <IconButton label="Search" onClick={() => window.dispatchEvent(new CustomEvent('cmd-palette:open'))}>
              <Search className="w-4 h-4" />
            </IconButton>
          </span>
          <IconButton label={unread > 0 ? `Inbox, ${unread} unread` : 'Inbox'} to="/inbox" badge={unread}>
            <InboxIcon className="w-4 h-4" />
          </IconButton>
          <div className="relative">
            <IconButton label={menuOpen ? 'Close the menu' : 'Menu'} onClick={() => setMenuOpen((v) => !v)}>
              {menuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </IconButton>
            {menuOpen && <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} aria-hidden="true" />}
            {menuOpen && (
              <div
                ref={menuRef}
                role="dialog"
                aria-label="Menu"
                tabIndex={-1}
                className="hud absolute right-0 top-11 w-[min(92vw,340px)] p-4 z-50 focus:outline-none"
              >
                <ul className="mb-3 space-y-0.5">
                  <li>
                    <Link to="/push" className="flex items-center gap-2 px-2 py-2 text-sm text-text hover:text-accent">
                      <Bell className="w-4 h-4" /> Push notifications
                    </Link>
                  </li>
                  {(telemetryOn || path === '/telemetry') && (
                    <li>
                      <Link to="/telemetry" className="flex items-center gap-2 px-2 py-2 text-sm text-text hover:text-accent">
                        <Activity className="w-4 h-4" /> Telemetry
                      </Link>
                    </li>
                  )}
                  {authEnabled && (
                    <li>
                      {/* A plain form post: the server clears the cookie and answers with the sign-in page. */}
                      <form method="post" action="/auth/signout">
                        <button type="submit" className="w-full flex items-center gap-2 px-2 py-2 text-sm text-text hover:text-accent">
                          <LogOut className="w-4 h-4" /> Sign out
                        </button>
                      </form>
                    </li>
                  )}
                </ul>
                <SyncPanel />
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
