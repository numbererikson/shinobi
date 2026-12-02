import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { FolderKanban, ListTodo, Lightbulb, AlertTriangle, FileText, Search } from 'lucide-react';
import { errorMessage, recall, type RecallResult } from '../lib/api';
import { truncate } from '../lib/format';
import { STATUS_LABEL } from '../lib/labels';
import { useDialog } from '../lib/useDialog';

type Kind = 'project' | 'subtask' | 'decision' | 'dead_end' | 'note';

interface FlatHit {
  kind: Kind;
  id: number;
  title: string;
  subtitle: string;
  /**
   * Where the hit opens. A task or note without a project opens on the Unfiled
   * page; null only for a decision or dead end without one, which has no page.
   */
  href: string | null;
}

/** A number is an id ("7", "#1097"), so one digit is enough to search. */
function isSearchable(q: string): boolean {
  return q.length >= 2 || /^\d$/.test(q);
}

const KIND_META: Record<Kind, { label: string; icon: typeof FolderKanban }> = {
  project: { label: 'Projects', icon: FolderKanban },
  subtask: { label: 'Tasks', icon: ListTodo },
  decision: { label: 'Decisions', icon: Lightbulb },
  dead_end: { label: 'Dead ends', icon: AlertTriangle },
  note: { label: 'Notes', icon: FileText },
};

const NO_PROJECT = ' · not in a project';
const UNFILED = ' · unfiled';

function projectHref(projectId: number | null, suffix: string): string | null {
  return typeof projectId === 'number' && Number.isInteger(projectId) ? `/projects/${projectId}${suffix}` : null;
}

function flatten(r: RecallResult): FlatHit[] {
  const out: FlatHit[] = [];
  for (const p of r.projects) {
    out.push({
      kind: 'project',
      id: p.id,
      title: p.title,
      subtitle: p.workspace ? `workspace: ${p.workspace}` : 'no workspace',
      href: `/projects/${p.id}`,
    });
  }
  for (const s of r.subtasks) {
    const inProject = projectHref(s.project_id, `#t${s.id}`);
    out.push({
      kind: 'subtask',
      id: s.id,
      title: s.title,
      subtitle: `task #${s.id} · ${STATUS_LABEL[s.status] ?? s.status}${inProject ? '' : UNFILED}`,
      href: inProject ?? `/unfiled#task-${s.id}`,
    });
  }
  for (const d of r.decisions) {
    const href = projectHref(d.project_id, '/decisions');
    out.push({
      kind: 'decision',
      id: d.id,
      title: d.summary,
      subtitle: `decision #${d.id} · ${d.kind}${href ? '' : NO_PROJECT}`,
      href,
    });
  }
  for (const de of r.dead_ends) {
    const href = projectHref(de.project_id, '/dead-ends');
    out.push({
      kind: 'dead_end',
      id: de.id,
      title: truncate(de.attempted_approach, 100),
      subtitle: `dead end #${de.id}${de.never_retry ? ' · never retry' : ''}${href ? '' : NO_PROJECT}`,
      href,
    });
  }
  for (const n of r.notes) {
    const inProject = projectHref(n.project_id, '/notes');
    out.push({
      kind: 'note',
      id: n.id,
      title: truncate(n.body, 100),
      subtitle: `note #${n.id}${inProject ? '' : UNFILED}`,
      href: inProject ?? `/unfiled#note-${n.id}`,
    });
  }
  return out;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<RecallResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Focus goes to the search field, Tab stays in the palette, Escape closes it
  // and focus returns to where it was.
  useDialog(open, panelRef, onClose, inputRef);

  useEffect(() => {
    if (open) {
      setQuery('');
      setResult(null);
      setError(null);
      setSelected(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!isSearchable(trimmed)) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    // An answer that arrives after the query changed (or the palette closed) is dropped.
    let cancelled = false;
    const handle = setTimeout(() => {
      recall(trimmed, 6)
        .then((r) => {
          if (cancelled) return;
          setResult(r);
          setError(null);
          setSelected(0);
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          setResult(null);
          setError(errorMessage(e));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, open]);

  const hits = useMemo(() => (result ? flatten(result) : []), [result]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, hits.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelected((s) => Math.max(s - 1, 0));
      } else if (e.key === 'Enter') {
        const hit = hits[selected];
        if (hit?.href) {
          e.preventDefault();
          navigate(hit.href);
          onClose();
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, hits, selected, navigate, onClose]);

  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-cmd-idx="${selected}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  if (!open) return null;

  const grouped = (['project', 'subtask', 'decision', 'dead_end', 'note'] as Kind[])
    .map((k) => ({ kind: k, items: hits.filter((h) => h.kind === k) }))
    .filter((g) => g.items.length > 0);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center pt-20 px-4"
      onClick={onClose}
    >
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabIndex={-1}
        className="relative w-full max-w-2xl bg-panel border border-border rounded-lg shadow-2xl overflow-hidden focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
          <Search className="w-4 h-4 text-text-muted" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects, tasks, decisions, dead ends, notes…"
            aria-label="Search"
            className="flex-1 bg-transparent text-text placeholder:text-text-dim outline-none text-sm"
          />
          <kbd className="text-[10px] text-text-subtle border border-border rounded px-1.5 py-0.5">esc</kbd>
        </div>

        <div ref={listRef} className="max-h-[60vh] overflow-y-auto">
          {!isSearchable(query.trim()) ? (
            <div className="px-4 py-6 text-center text-text-subtle text-sm">
              Type at least 2 characters, or an id such as 1097.
            </div>
          ) : error ? (
            <div className="px-4 py-6 text-center text-danger text-sm" role="alert">
              Search failed: {error}
            </div>
          ) : loading && hits.length === 0 ? (
            <div className="px-4 py-6 text-center text-text-muted text-sm" role="status">Searching…</div>
          ) : hits.length === 0 ? (
            <div className="px-4 py-6 text-center text-text-muted text-sm">
              No matches for "{query}".
            </div>
          ) : (
            grouped.map((g) => {
              const meta = KIND_META[g.kind];
              const Icon = meta.icon;
              return (
                <div key={g.kind} className="py-1">
                  <div className="px-4 py-1.5 text-[10px] uppercase tracking-wider text-text-subtle flex items-center gap-1.5">
                    <Icon className="w-3 h-3" />
                    {meta.label}
                    <span>· {g.items.length}</span>
                  </div>
                  {g.items.map((hit) => {
                    const idx = hits.indexOf(hit);
                    const isSelected = idx === selected;
                    const rowClass = `w-full text-left px-4 py-2 flex flex-col gap-0.5 border-l-2 ${
                      isSelected ? 'bg-panel-2 border-accent' : 'border-transparent hover:bg-panel-2/60'
                    }`;
                    const body = (
                      <>
                        <span className="text-sm text-text truncate">{hit.title}</span>
                        <span className="text-[11px] text-text-muted truncate">{hit.subtitle}</span>
                      </>
                    );
                    const href = hit.href;
                    if (href === null) {
                      // Nothing to open: shown so the match is not silently missing.
                      return (
                        <div key={`${hit.kind}-${hit.id}`} data-cmd-idx={idx} onMouseEnter={() => setSelected(idx)} className={`${rowClass} cursor-default`}>
                          {body}
                        </div>
                      );
                    }
                    return (
                      <button
                        key={`${hit.kind}-${hit.id}`}
                        data-cmd-idx={idx}
                        onMouseEnter={() => setSelected(idx)}
                        onFocus={() => setSelected(idx)}
                        onClick={() => {
                          navigate(href);
                          onClose();
                        }}
                        className={rowClass}
                      >
                        {body}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-border text-[10px] text-text-subtle flex items-center justify-between">
          <span className="flex items-center gap-3">
            <span><kbd className="border border-border rounded px-1 py-0.5">↑</kbd> <kbd className="border border-border rounded px-1 py-0.5">↓</kbd> navigate</span>
            <span><kbd className="border border-border rounded px-1 py-0.5">↵</kbd> open</span>
            <span><kbd className="border border-border rounded px-1 py-0.5">esc</kbd> close</span>
          </span>
          {result && <span>{hits.length} {hits.length === 1 ? 'result' : 'results'}</span>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
