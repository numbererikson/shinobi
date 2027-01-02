import { useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { TopBar } from './TopBar';
import { Dock } from './Dock';
import { CommandPalette } from './CommandPalette';
import { PushHealthBar } from './PushHealthBar';
import { Toaster } from './Toaster';
import { Button } from './ui/Button';
import { Loading } from './ui/Loading';
import { errorMessage, listProjects } from '../lib/api';
import { usePushHealth } from '../lib/usePushHealth';
import type { Project } from '../lib/types';

/** The grid floor under the page: lines running to a point on the horizon. */
function Floor() {
  return (
    <svg className="hud-floor" viewBox="0 0 1440 360" preserveAspectRatio="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="1" fill="none" vectorEffect="non-scaling-stroke">
        {[-500, -160, 180, 450, 720, 990, 1260, 1600, 1940].map((x) => (
          <path key={x} d={`M720 0 L${x} 360`} vectorEffect="non-scaling-stroke" />
        ))}
        <path d="M0 50 H1440" opacity=".3" />
        <path d="M0 115 H1440" opacity=".45" />
        <path d="M0 200 H1440" opacity=".6" />
        <path d="M0 300 H1440" opacity=".8" />
      </g>
    </svg>
  );
}

export function Layout() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  // Is this device still receiving notifications? Checked once the shell has
  // loaded (so the session is signed in), in the background, once per page load.
  const pushHealth = usePushHealth(projects !== null);

  // `main` is the scroll container (not the document), so a new page starts at its top.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [location.pathname]);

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
        <div className="hud-sky" aria-hidden="true" />
        <div className="hud max-w-md text-center p-6">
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
        <div className="hud-sky" aria-hidden="true" />
        <Loading />
      </div>
    );
  }

  return (
    // Fixed to the viewport height: `main` scrolls on its own, so the top bar
    // stays in view and sticky bars inside `main` stick. The dock floats over
    // the bottom of `main`, which keeps room for it.
    <div className="h-viewport flex flex-col overflow-hidden">
      <div className="hud-sky" aria-hidden="true" />
      <Floor />
      <TopBar />
      <main ref={mainRef} className="flex-1 min-w-0 overflow-y-auto scrollbar-thin">
        {/* Not on the Push page: that page says the same in its own words. The
            sign-in page is not part of this app, so the bar cannot appear there. */}
        {location.pathname !== '/push' && <PushHealthBar health={pushHealth} />}
        <div className="px-4 md:px-8 pt-3 pb-[calc(7rem+env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] md:pl-8 md:pr-8">
          <Outlet context={{ projects }} />
        </div>
      </main>
      <Dock />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <Toaster />
    </div>
  );
}
