import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useParams } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import { ProjectTabs } from '../components/ProjectTabs';
import { SubtaskDrawer } from '../components/SubtaskDrawer';
import { Button } from '../components/ui/Button';
import { PriorityBadge, StatusBadge } from '../components/ui/Badge';
import { WorkspaceBadge } from '../components/WorkspaceBadge';
import { ApiError, errorMessage, getProjectSnapshot, type ProjectSnapshot } from '../lib/api';
import { Loading } from '../components/ui/Loading';
import { formatDate, formatDateTime, timeSince } from '../lib/format';
import { NotFound } from './NotFound';

export interface ProjectOutletCtx {
  snapshot: ProjectSnapshot;
  refresh: () => Promise<void>;
  openSubtask: (id: number) => void;
}

interface LoadError {
  status: number;
  message: string;
}

export function ProjectLayout() {
  const params = useParams<{ id: string }>();
  // "/projects/abc" and "/projects/null" name no project.
  const id = /^\d+$/.test(params.id ?? '') ? Number(params.id) : NaN;
  const validId = Number.isSafeInteger(id) && id > 0;
  const [loaded, setLoaded] = useState<ProjectSnapshot | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [selectedSubtaskId, setSelectedSubtaskId] = useState<number | null>(null);
  // "#t1097" (a search hit) opens that task's drawer.
  const { hash, key: locationKey } = useLocation();
  const hashTaskId = Number(/^#t(\d+)$/.exec(hash)?.[1] ?? NaN);
  // Requests are numbered and only the newest may write its answer: a slow
  // response for the project just left must not replace the one now open.
  const requestSeq = useRef(0);

  const refresh = useCallback(async () => {
    if (!validId) return;
    const request = ++requestSeq.current;
    try {
      const fresh = await getProjectSnapshot(id);
      if (request !== requestSeq.current) return;
      setLoaded(fresh);
      setError(null);
    } catch (e) {
      if (request !== requestSeq.current) return;
      setError({ status: e instanceof ApiError ? e.status : 0, message: errorMessage(e) });
    }
  }, [id, validId]);

  useEffect(() => {
    setLoaded(null);
    setError(null);
    setSelectedSubtaskId(null);
    void refresh();
    return () => {
      requestSeq.current++; // whatever is still in flight belongs to the page being left
    };
  }, [id, refresh]);

  // Keyed on the navigation too, not only on the hash: choosing the same search
  // hit again after closing the drawer is a new visit to the same address.
  useEffect(() => {
    if (Number.isFinite(hashTaskId)) setSelectedSubtaskId(hashTaskId);
  }, [hashTaskId, locationKey]);

  // Until the effect above has cleared it, `loaded` may still hold the previous project.
  const snapshot = loaded && loaded.project.id === id ? loaded : null;

  const selectedSubtask = useMemo(
    () => snapshot?.subtasks.find((s) => s.id === selectedSubtaskId) ?? null,
    [snapshot, selectedSubtaskId],
  );

  if (!validId) return <NotFound />;

  if (!snapshot) {
    if (error?.status === 404) return <NotFound />;
    if (error) {
      return (
        <div className="max-w-xl">
          <div className="text-danger text-sm flex items-start gap-2 mb-3">
            <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <span className="min-w-0 break-words">Could not load this project: {error.message}</span>
          </div>
          <Button variant="primary" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      );
    }
    return <Loading />;
  }

  const { project } = snapshot;

  return (
    <div>
      <header className="pb-3 mb-2">
        <p className="font-mono text-xs text-accent mb-1">&gt; projects / {project.id}</p>
        <h1 className="hud-glow-text w-fit max-w-full text-3xl sm:text-4xl leading-tight break-words pb-1">{project.title}</h1>
        <div className="mt-2 text-xs text-text-muted flex items-center gap-2 flex-wrap">
          <WorkspaceBadge workspace={project.workspace} />
          <span>·</span>
          <StatusBadge status={project.status} />
          <span>·</span>
          <PriorityBadge priority={project.priority} />
          {project.due_date && (
            <>
              <span>·</span>
              <span>due {formatDate(project.due_date)}</span>
            </>
          )}
          {project.target_path && (
            <>
              <span>·</span>
              <span className="font-mono break-all">target {project.target_path}</span>
            </>
          )}
          {project.recent_summary_at && (
            <>
              <span>·</span>
              <span title={formatDateTime(project.recent_summary_at)}>summary {timeSince(project.recent_summary_at)}</span>
            </>
          )}
        </div>
      </header>

      {error && (
        <div className="mb-4 px-3 py-2 rounded border border-danger/40 bg-danger/10 text-danger text-sm flex items-center gap-2" role="alert">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span className="flex-1 min-w-0 break-words">Refresh failed, showing what was loaded last: {error.message}</span>
          <Button size="sm" variant="default" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      )}

      <ProjectTabs
        projectId={id}
        draftPendingCount={snapshot.draft_counts.pending}
        deadEndSuggestionCount={snapshot.dead_ends.filter((d) => d.status === 'suggested' || (d.stale_at && !d.obsolete_at)).length}
      />

      <Outlet
        context={
          {
            snapshot,
            refresh,
            openSubtask: (sid: number) => setSelectedSubtaskId(sid),
          } satisfies ProjectOutletCtx
        }
      />

      <SubtaskDrawer
        subtask={selectedSubtask}
        onClose={() => setSelectedSubtaskId(null)}
        onChanged={refresh}
      />
    </div>
  );
}
