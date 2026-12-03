import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from 'clsx';
import { Info } from 'lucide-react';
import { Badge, PriorityBadge, StatusBadge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { CappedNote } from '../components/ui/CappedNote';
import { Loading } from '../components/ui/Loading';
import {
  errorMessage,
  getUnfiled,
  listProjects,
  moveNoteToProject,
  moveSubtaskToProject,
  type Unfiled as UnfiledLists,
} from '../lib/api';
import { formatDate, formatDateTime, timeSince } from '../lib/format';
import type { Project } from '../lib/types';
import { notifyUnfiledChanged } from '../lib/unfiled';

/**
 * Notes and tasks that belong to no project: a voice note saved without one,
 * a task an agent created on its own. Each can be given a project here, and
 * leaves the page when it has one. A search hit for such a row leads here
 * ("/unfiled#note-12", "/unfiled#task-5") and marks it.
 */
export function Unfiled() {
  const location = useLocation();
  const [lists, setLists] = useState<UnfiledLists | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [moved, setMoved] = useState<{ what: string; project: Project } | null>(null);
  const focus = /^#(note|task)-(\d+)$/.exec(location.hash);
  const focusKind = focus ? (focus[1] as 'note' | 'task') : null;
  const focusId = focus ? Number(focus[2]) : null;
  const focusKey = focus ? `${focus[1]}-${focus[2]}` : null;
  const scrolledFor = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLists(await getUnfiled());
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, location.key]);

  // Every project a row can go to, archived ones too: an old note may belong to a finished project.
  useEffect(() => {
    listProjects({ include_archived: true })
      .then(setProjects)
      .catch(() => setProjects([]));
  }, []);

  // Scroll to the row a search hit named: once per visit.
  const loaded = lists !== null;
  useEffect(() => {
    if (!loaded || !focusKey) return;
    const visit = `${location.key}:${focusKey}`;
    if (scrolledFor.current === visit) return;
    scrolledFor.current = visit;
    document.getElementById(focusKey)?.scrollIntoView({ block: 'center' });
  }, [loaded, focusKey, location.key]);

  const moveTask = async (id: number, project: Project): Promise<void> => {
    await moveSubtaskToProject(id, project.id);
    setLists((cur) =>
      cur && {
        ...cur,
        subtasks: cur.subtasks.filter((s) => s.id !== id),
        counts: cur.counts && { ...cur.counts, subtasks: Math.max(0, cur.counts.subtasks - 1) },
      },
    );
    setMoved({ what: `Task #${id}`, project });
    notifyUnfiledChanged();
  };

  const moveNote = async (id: number, project: Project): Promise<void> => {
    await moveNoteToProject(id, project.id);
    setLists((cur) =>
      cur && {
        ...cur,
        notes: cur.notes.filter((n) => n.id !== id),
        counts: cur.counts && { ...cur.counts, notes: Math.max(0, cur.counts.notes - 1) },
      },
    );
    setMoved({ what: `Note #${id}`, project });
    notifyUnfiledChanged();
  };

  const header = (
    <header className="border-b border-border pb-3 mb-6">
      <h1 className="text-2xl text-text">Unfiled</h1>
      <p className="text-text-muted text-xs mt-1">
        Notes and tasks that belong to no project, newest first. Give one a project to move it there; until then it is not part of any
        project’s board or notes.
      </p>
    </header>
  );

  if (!lists) {
    return (
      <div className="max-w-3xl">
        {header}
        {err ? (
          <>
            <div className="text-danger text-sm mb-3 break-words" role="alert">Could not load the unfiled notes and tasks: {err}</div>
            <Button variant="primary" onClick={() => void load()}>
              Try again
            </Button>
          </>
        ) : (
          <Loading />
        )}
      </div>
    );
  }

  const { notes, subtasks } = lists;
  // The lists hold the latest rows only; the totals come with them. A server
  // that sends no totals is taken at its lists' lengths.
  const noteTotal = Math.max(lists.counts?.notes ?? 0, notes.length);
  const taskTotal = Math.max(lists.counts?.subtasks ?? 0, subtasks.length);

  // The row a search hit pointed at is not on the page: say why, instead of
  // opening the page and marking nothing.
  let missing: string | null = null;
  if (focusKind === 'note' && !notes.some((n) => n.id === focusId)) {
    missing =
      noteTotal > notes.length
        ? `That note is older than the ${notes.length.toLocaleString()} shown here.`
        : 'That note is not among the unfiled notes. It may have been deleted or given a project.';
  } else if (focusKind === 'task' && !subtasks.some((s) => s.id === focusId)) {
    missing =
      taskTotal > subtasks.length
        ? `That task is older than the ${subtasks.length.toLocaleString()} shown here.`
        : 'That task is not among the unfiled tasks. It may have been deleted or given a project.';
  }

  return (
    <div className="max-w-3xl">
      {header}

      {err && (
        <div className="mb-4 px-3 py-2 rounded border border-danger/40 bg-danger/10 text-danger text-sm break-words" role="alert">
          The lists could not be refreshed and may be out of date: {err}
        </div>
      )}

      {missing && (
        <div className="mb-4 px-3 py-2 rounded border border-warning/50 bg-warning/10 text-sm flex items-start gap-2" role="status">
          <Info className="w-4 h-4 mt-0.5 text-warning flex-shrink-0" />
          <span className="min-w-0">{missing}</span>
        </div>
      )}

      {moved && (
        <div className="mb-4 px-3 py-2 rounded border border-border bg-panel text-sm break-words" role="status">
          {moved.what} is now in{' '}
          <Link to={`/projects/${moved.project.id}`} className="text-accent hover:underline">
            {moved.project.title}
          </Link>
          .
        </div>
      )}

      {noteTotal === 0 && taskTotal === 0 && (
        <div className="bg-panel border border-dashed border-border rounded p-6 text-center text-text-muted">
          Nothing unfiled. A note or task saved without a project appears here.
        </div>
      )}

      {subtasks.length > 0 && (
        <section className="mb-8">
          <h2 className="text-sm mb-3 uppercase tracking-wider text-text-muted">Tasks ({taskTotal.toLocaleString()})</h2>
          <CappedNote shown={subtasks.length} total={taskTotal} what="tasks" />
          <ul className="space-y-3">
            {subtasks.map((s) => (
              <li
                key={s.id}
                id={`task-${s.id}`}
                className={clsx('bg-panel border rounded-md p-4', focusKey === `task-${s.id}` ? 'border-accent' : 'border-border')}
              >
                <div className="flex items-center gap-2 flex-wrap mb-1">
                  <span className="text-text-muted text-xs font-mono">#{s.id}</span>
                  <StatusBadge status={s.status} />
                  <PriorityBadge priority={s.priority} />
                  {s.due_date && <span className="text-xs text-text-muted">due {formatDate(s.due_date)}</span>}
                  <span className="text-xs text-text-muted" title={formatDateTime(s.updated_at)}>updated {timeSince(s.updated_at)}</span>
                </div>
                <div className="text-sm text-text font-medium break-words">{s.title}</div>
                {s.description && (
                  <div className="text-sm text-text-muted whitespace-pre-wrap break-words mt-1">{s.description}</div>
                )}
                <MoveToProject label={`Project for task #${s.id}`} projects={projects} onMove={(p) => moveTask(s.id, p)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {notes.length > 0 && (
        <section>
          <h2 className="text-sm mb-3 uppercase tracking-wider text-text-muted">Notes ({noteTotal.toLocaleString()})</h2>
          <CappedNote shown={notes.length} total={noteTotal} what="notes" />
          <ul className="space-y-4">
            {notes.map((n) => (
              <li key={n.id} id={`note-${n.id}`}>
                <div className="flex items-center gap-2 mb-2 flex-wrap">
                  <Badge>note #{n.id}</Badge>
                  {(n.tags ?? []).map((t) => <Badge key={t}>{t}</Badge>)}
                  <span className="text-text-muted text-xs" title={formatDateTime(n.created_at)}>{timeSince(n.created_at)}</span>
                </div>
                <pre
                  className={clsx(
                    'bg-panel border rounded p-3 text-xs font-mono text-text whitespace-pre-wrap break-words',
                    focusKey === `note-${n.id}` ? 'border-accent' : 'border-border',
                  )}
                >
                  {n.body}
                </pre>
                {n.files_touched && n.files_touched.length > 0 && (
                  <div className="text-text-muted text-xs mt-1 break-words">Files: {n.files_touched.join(', ')}</div>
                )}
                <MoveToProject label={`Project for note #${n.id}`} projects={projects} onMove={(p) => moveNote(n.id, p)} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A project picker and a Move button under one unfiled row. */
function MoveToProject({
  label,
  projects,
  onMove,
}: {
  label: string;
  projects: Project[] | null;
  onMove: (project: Project) => Promise<void>;
}) {
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = (projects ?? []).filter((p) => !p.archived_at);
  const archived = (projects ?? []).filter((p) => p.archived_at);
  const optionLabel = (p: Project): string => `${p.workspace ? `[${p.workspace}] ` : ''}${p.title}`;

  const move = async () => {
    const project = (projects ?? []).find((p) => p.id === Number(choice));
    if (!project) return;
    setBusy(true);
    setError(null);
    try {
      await onMove(project);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 mt-3">
      <select
        aria-label={label}
        value={choice}
        disabled={projects === null || busy}
        onChange={(e) => setChoice(e.target.value)}
        className="min-w-0 max-w-full flex-1 sm:flex-none sm:w-72 bg-panel-2 border border-border rounded px-2 py-1 text-xs text-text focus:outline-none focus:border-accent"
      >
        <option value="">{projects === null ? 'Loading projects…' : 'Move to project…'}</option>
        {live.map((p) => (
          <option key={p.id} value={p.id}>
            {optionLabel(p)}
          </option>
        ))}
        {archived.length > 0 && (
          <optgroup label="Archived">
            {archived.map((p) => (
              <option key={p.id} value={p.id}>
                {optionLabel(p)}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <Button size="sm" variant="primary" disabled={!choice || busy} onClick={() => void move()}>
        {busy ? 'Moving…' : 'Move'}
      </Button>
      {error && (
        <span className="text-danger text-xs break-words" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
