import { useEffect, useMemo, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { Archive, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import { WorkspaceBadge } from '../components/WorkspaceBadge';
import { PriorityBadge, StatusBadge } from '../components/ui/Badge';
import { formatDate, formatDateTime, timeSince } from '../lib/format';
import type { Project } from '../lib/types';
import { useModules } from '../lib/modules';

const WORKSPACE_FILTER_KEY = 'shinobi.home.workspaceFilter';
const ALL_WORKSPACES = '__all__';
const NO_WORKSPACE = '__none__';

interface OutletCtx {
  projects: Project[];
}

// Browser storage can be switched off; the filter then simply is not remembered.
function readStoredFilter(): string {
  try {
    return window.localStorage.getItem(WORKSPACE_FILTER_KEY) ?? ALL_WORKSPACES;
  } catch {
    return ALL_WORKSPACES;
  }
}

function storeFilter(value: string): void {
  try {
    if (value === ALL_WORKSPACES) window.localStorage.removeItem(WORKSPACE_FILTER_KEY);
    else window.localStorage.setItem(WORKSPACE_FILTER_KEY, value);
  } catch {
    /* not remembered */
  }
}

function ProgressCell({ done, total }: { done: number; total: number }) {
  if (total === 0) {
    return <span className="text-text-muted text-xs">—</span>;
  }
  const pct = Math.round((done / total) * 100);
  const isDone = done === total;
  const barColor = isDone ? 'bg-success' : pct >= 50 ? 'bg-accent' : 'bg-warning';
  return (
    <div className="flex items-center gap-2 min-w-[140px]">
      <div className="flex-1 h-1.5 bg-border/40 rounded overflow-hidden">
        <div
          className={`h-full ${barColor} transition-all`}
          style={{ width: `${pct}%` }}
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`${done} of ${total} tasks done`}
        />
      </div>
      <span className="text-text-muted text-xs tabular-nums whitespace-nowrap">
        {done}/{total} · {pct}%
      </span>
    </div>
  );
}

function ProjectsTable({ rows, dim = false }: { rows: Project[]; dim?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-[11px] uppercase tracking-wider text-text-muted text-left">
            <th className="font-medium pb-2 pr-3">Workspace</th>
            <th className="font-medium pb-2 pr-3">Title</th>
            <th className="font-medium pb-2 pr-3">Status</th>
            <th className="font-medium pb-2 pr-3">Priority</th>
            <th className="font-medium pb-2 pr-3">Progress</th>
            <th className="font-medium pb-2 pr-3">Type</th>
            <th className="font-medium pb-2 pr-3">Target path</th>
            <th className="font-medium pb-2 pr-3">Due</th>
            <th className="font-medium pb-2">Created</th>
          </tr>
        </thead>
        <tbody className={dim ? 'opacity-60' : ''}>
          {rows.map((p) => (
            <tr key={p.id} className="border-b border-border/40 hover:bg-panel/40">
              <td className="py-2 pr-3"><WorkspaceBadge workspace={p.workspace} /></td>
              <td className="py-2 pr-3">
                <Link to={`/projects/${p.id}`} className="text-text hover:text-accent font-medium">
                  {p.title}
                </Link>
              </td>
              <td className="py-2 pr-3"><StatusBadge status={p.status} /></td>
              <td className="py-2 pr-3"><PriorityBadge priority={p.priority} /></td>
              <td className="py-2 pr-3">
                <ProgressCell done={p.subtasks_done} total={p.subtasks_total} />
              </td>
              <td className="py-2 pr-3 text-text-muted">{p.project_type ?? ''}</td>
              <td className="py-2 pr-3 text-text-muted font-mono text-xs">{p.target_path ?? ''}</td>
              <td className="py-2 pr-3 text-text-muted whitespace-nowrap">{formatDate(p.due_date)}</td>
              <td className="py-2 text-text-muted text-xs whitespace-nowrap" title={formatDateTime(p.created_at)}>{timeSince(p.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What separates the two closed buckets; shown next to each heading. */
const DONE_HINT =
  'Every task finished. Still linked to its files (Claude sees its decisions and dead ends), and a new task reopens it.';
const ARCHIVED_HINT = 'Put away by hand: no longer linked to files, digests or project lists. Decisions stay searchable.';

function ProjectsHome() {
  const { projects } = useOutletContext<OutletCtx>();
  const [showArchived, setShowArchived] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [storedFilter, setStoredFilter] = useState<string>(readStoredFilter);

  const workspaces = useMemo(() => {
    const seen = new Set<string>();
    let hasNoWorkspace = false;
    for (const p of projects) {
      if (p.workspace) seen.add(p.workspace);
      else hasNoWorkspace = true;
    }
    const sorted = Array.from(seen).sort((a, b) => a.localeCompare(b));
    return { named: sorted, hasNoWorkspace };
  }, [projects]);

  const showFilter = workspaces.named.length > 1 || (workspaces.named.length >= 1 && workspaces.hasNoWorkspace);

  // The remembered filter may name a workspace that is gone (deleted, renamed,
  // another database on this address), or the control may be hidden because a
  // single workspace is left. Then everything is shown and the stale choice is
  // forgotten, instead of an empty list with no way to clear it.
  const filterStillValid =
    storedFilter === ALL_WORKSPACES ||
    (showFilter && (storedFilter === NO_WORKSPACE ? workspaces.hasNoWorkspace : workspaces.named.includes(storedFilter)));
  const workspaceFilter = filterStillValid ? storedFilter : ALL_WORKSPACES;
  useEffect(() => {
    if (!filterStillValid) {
      setStoredFilter(ALL_WORKSPACES);
      storeFilter(ALL_WORKSPACES);
    }
  }, [filterStillValid]);

  function applyFilter(rows: Project[]) {
    if (workspaceFilter === ALL_WORKSPACES) return rows;
    if (workspaceFilter === NO_WORKSPACE) return rows.filter((p) => !p.workspace);
    return rows.filter((p) => p.workspace === workspaceFilter);
  }

  const notArchived = applyFilter(projects.filter((p) => !p.archived_at));
  // Finished projects fold away under "Done" so the list shows what is open.
  const active = notArchived.filter((p) => p.status !== 'done');
  const done = notArchived.filter((p) => p.status === 'done');
  const archived = applyFilter(projects.filter((p) => p.archived_at));

  function onWorkspaceChange(next: string) {
    setStoredFilter(next);
    storeFilter(next);
  }

  return (
    <div>
      <header className="flex items-baseline justify-between border-b border-border pb-3 mb-6">
        <h1 className="text-2xl text-text">Projects</h1>
        <span className="text-text-muted text-xs">
          {active.length} active · {done.length} done · {archived.length} archived
        </span>
      </header>

      {showFilter && (
        <div className="flex items-center gap-2 mb-4">
          <label htmlFor="workspace-filter" className="text-[11px] uppercase tracking-wider text-text-muted">
            Workspace
          </label>
          <select
            id="workspace-filter"
            value={workspaceFilter}
            onChange={(e) => onWorkspaceChange(e.target.value)}
            className="bg-panel border border-border rounded px-2 py-1 text-sm text-text hover:border-accent/60 focus:outline-none focus:border-accent"
          >
            <option value={ALL_WORKSPACES}>All workspaces</option>
            {workspaces.named.map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
            {workspaces.hasNoWorkspace && (
              <option value={NO_WORKSPACE}>No workspace</option>
            )}
          </select>
          {workspaceFilter !== ALL_WORKSPACES && (
            <button
              onClick={() => onWorkspaceChange(ALL_WORKSPACES)}
              className="text-xs text-text-muted hover:text-text"
            >
              Clear
            </button>
          )}
        </div>
      )}

      {projects.length === 0 ? (
        <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
          No projects yet. Create one via the <code>create_project</code> MCP tool, then refresh.
        </div>
      ) : active.length === 0 ? (
        <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
          {workspaceFilter === ALL_WORKSPACES ? 'No open projects.' : 'No open projects in this workspace.'}
        </div>
      ) : (
        <ProjectsTable rows={active} />
      )}

      {done.length > 0 && (
        <section className="mt-8">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-3">
            <button
              onClick={() => setShowDone((v) => !v)}
              className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-text-muted hover:text-text"
            >
              {showDone ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <CheckCircle2 className="w-3.5 h-3.5" />
              Done ({done.length})
            </button>
            <span className="text-[11px] text-text-muted">{DONE_HINT}</span>
          </div>
          {showDone && <ProjectsTable rows={done} dim />}
        </section>
      )}

      {archived.length > 0 && (
        <section className="mt-8">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-3">
            <button
              onClick={() => setShowArchived((v) => !v)}
              className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-text-muted hover:text-text"
            >
              {showArchived ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <Archive className="w-3.5 h-3.5" />
              Archived ({archived.length})
            </button>
            <span className="text-[11px] text-text-muted">{ARCHIVED_HINT}</span>
          </div>
          {showArchived && <ProjectsTable rows={archived} dim />}
        </section>
      )}
    </div>
  );
}

/** "/" is the Development module's home; with Development off, point at the other modules. */
export function Home() {
  const { modules, developmentOn } = useModules();
  if (developmentOn) return <ProjectsHome />;
  const on = (modules ?? []).filter((m) => m.enabled && m.pages.length > 0);
  return (
    <div className="max-w-xl">
      <h1 className="text-2xl text-text mb-4">Shinobi</h1>
      <p className="text-text-muted text-sm mb-4">The Development module is switched off. Your modules:</p>
      {on.length === 0 ? (
        <p className="text-sm">
          No module with a page is switched on. Turn one on in <Link to="/settings" className="text-accent">Settings → Modules</Link>.
        </p>
      ) : (
        <ul className="space-y-2">
          {on.map((m) => (
            <li key={m.id}>
              <Link to={`/apps/${m.pages[0]}`} className="block bg-panel border border-border rounded px-4 py-3 hover:border-accent/60">
                {m.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

