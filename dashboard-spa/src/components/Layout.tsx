import { useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { Menu, X } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { CommandPalette } from './CommandPalette';
import { PushHealthBar } from './PushHealthBar';
import { Toaster } from './Toaster';
import { Button } from './ui/Button';
import { Loading } from './ui/Loading';
import { errorMessage, listProjects } from '../lib/api';
import { useDialog } from '../lib/useDialog';
import { usePushHealth } from '../lib/usePushHealth';
import type { Project } from '../lib/types';

export function Layout() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  // The mobile menu is a modal dialog while it is open: focus moves into it,
  // Escape closes it, and focus returns to the menu button.
  useDialog(drawerOpen, drawerRef, () => setDrawerOpen(false));

  // Is this device still receiving notifications? Checked once the shell has
  // loaded (so the session is signed in), in the background, once per page load.
  const pushHealth = usePushHealth(projects !== null);

  // `main` is the scroll container (not the document), so a new page starts at its top.
  useEffect(() => {
    setDrawerOpen(false);
    mainRef.current?.scrollTo({ top: 0 });
  }, [location.pathname]);

  // From md up the sidebar is a fixed column, not a drawer: nothing to keep open.
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 768px)');
    const onChange = () => {
      if (wide.matches) setDrawerOpen(false);
    };
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    }
    function onOpenEvent() { setPaletteOpen(true); }
    window.addEventListener('keydown', onKey);
    window.addEventListener('cmd-palette:open', onOpenEvent);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('cmd-palette:open', onOpenEvent);
    };
  }, []);

  const loadProjects = useCallback(async (isCurrent: () => boolean = () => true) => {
    setErr(null);
    try {
      const p = await listProjects({ sort: 'active', include_archived: true });
      if (isCurrent()) setProjects(p);
    } catch (e) {
      if (isCurrent()) setErr(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadProjects(() => !cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadProjects]);

  if (err) {
    return (
      <div className="h-viewport flex items-center justify-center p-4">
        <div className="max-w-md text-center">
          <h1 className="text-xl text-text mb-2">Could not load projects</h1>
          <p className="text-sm text-danger mb-4 break-words">{err}</p>
          <Button variant="primary" onClick={() => void loadProjects()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }

  if (!projects) {
    return (
      <div className="h-viewport flex items-center justify-center">
        <Loading />
      </div>
    );
  }

  return (
    // Fixed to the viewport height: the sidebar and `main` scroll on their own,
    // so the sidebar stays in view and sticky bars inside `main` stick.
    <div className="h-viewport flex overflow-hidden">
      {drawerOpen && (
        <div
          className="md:hidden fixed inset-0 bg-black/50 z-40"
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* One sidebar for both layouts: a full-height column from md up, a
          slide-over drawer below it. Safe-area padding: as a home-screen app on
          iPhone the page runs under the status bar / notch (black-translucent +
          viewport-fit=cover). */}
      <div
        ref={drawerRef}
        id="app-menu"
        tabIndex={-1}
        role={drawerOpen ? 'dialog' : undefined}
        aria-modal={drawerOpen ? true : undefined}
        aria-label={drawerOpen ? 'Menu' : undefined}
        className={clsx(
          drawerOpen ? 'flex' : 'hidden md:flex',
          'flex-shrink-0 bg-panel-2 focus:outline-none',
          'max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:shadow-2xl',
          'max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)] max-md:pl-[env(safe-area-inset-left)]',
        )}
      >
        <Sidebar projects={projects} />
      </div>

      <main ref={mainRef} className="flex-1 min-w-0 overflow-y-auto">
        {/* Mobile top bar with hamburger */}
        <div className="md:hidden sticky top-0 z-30 bg-bg/95 backdrop-blur border-b border-border pb-3 pt-[calc(0.75rem+env(safe-area-inset-top))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] flex items-center gap-3">
          <button
            onClick={() => setDrawerOpen((v) => !v)}
            className="text-text hover:text-accent"
            aria-label={drawerOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={drawerOpen}
            aria-controls="app-menu"
          >
            {drawerOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <span className="text-text font-semibold tracking-wider">Shinobi 🥷</span>
        </div>
        {/* Not on the Push page: that page says the same in its own words. The
            sign-in page is not part of this app, so the bar cannot appear there. */}
        {location.pathname !== '/push' && <PushHealthBar health={pushHealth} />}
        <div className="p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:p-8">
          <Outlet context={{ projects }} />
        </div>
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <Toaster />
    </div>
  );
}
