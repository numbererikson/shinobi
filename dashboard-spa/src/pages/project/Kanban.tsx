import { Check, Play, Undo2 } from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { PriorityBadge } from '../../components/ui/Badge';
import { patchSubtask } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { STATUS_LABEL } from '../../lib/labels';
import { toastError } from '../../lib/toast';
import type { Status, Subtask } from '../../lib/types';
import type { ProjectOutletCtx } from '../ProjectLayout';

const COLS: Status[] = ['todo', 'in_progress', 'done'];
/** Each column's window colour: a palette variable, so a theme recolours it. */
const COL_COLOUR: Record<Status, string> = { todo: 'var(--c-text-muted)', in_progress: 'var(--c-accent)', done: 'var(--c-success)' };

export function Kanban() {
  const { snapshot, refresh, openSubtask } = useOutletContext<ProjectOutletCtx>();
  const { project, subtasks } = snapshot;

  const byCol: Record<Status, Subtask[]> = { todo: [], in_progress: [], done: [] };
  for (const s of subtasks) byCol[s.status]?.push(s);

  async function transition(id: number, status: Status) {
    try {
      await patchSubtask(id, { status });
      await refresh();
    } catch (e) {
      toastError('Could not change the status', e);
    }
  }

  return (
    <>
      {project.description && (
        <pre className="hud p-3 mb-6 whitespace-pre-wrap text-xs font-mono text-text">
          {project.description}
        </pre>
      )}

      {project.recent_summary_md && (
        <div className="hud p-4 mb-6">
          <div className="text-[11px] uppercase tracking-wider text-text-muted mb-2">
            Recent session summary
          </div>
          <div className="text-sm text-text whitespace-pre-wrap leading-relaxed">
            {project.recent_summary_md}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {COLS.map((col) => (
          <div key={col} className="hud p-3 min-h-[200px]" style={{ ['--hud-k' as string]: COL_COLOUR[col] }}>
            <h3 className="hud-label text-[11px] mb-3 flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-[rgb(var(--hud-k))] shadow-[0_0_8px_rgb(var(--hud-k))]" aria-hidden="true" />
              {STATUS_LABEL[col]}
              <span className="ml-auto font-mono text-text tracking-normal [text-shadow:none]">{byCol[col].length}</span>
            </h3>
            <div className="space-y-2">
              {byCol[col].length === 0 ? (
                <div className="text-text-subtle text-xs">No tasks.</div>
              ) : (
                byCol[col].map((s) => (
                  // The card opens the task on a click anywhere; for the keyboard
                  // the title is the button. The status buttons sit beside it,
                  // not inside it: a button may not contain another button.
                  <div
                    key={s.id}
                    onClick={() => openSubtask(s.id)}
                    className="hud-cut bg-bg/60 shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.18)] p-2.5 text-xs hover:shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.55)] hover:bg-accent/5 transition-[box-shadow,background-color] cursor-pointer"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openSubtask(s.id);
                      }}
                      className="block w-full text-left text-text font-medium mb-1 break-words hover:text-accent"
                    >
                      {s.title}
                    </button>
                    <div className="text-text-muted flex flex-wrap gap-2 items-center text-[11px]">
                      <PriorityBadge priority={s.priority} />
                      {s.due_date && <span>due {formatDate(s.due_date)}</span>}
                      {s.depends_on && s.depends_on.length > 0 && (
                        <span>depends on {s.depends_on.map((d) => `#${d}`).join(', ')}</span>
                      )}
                      {s.claude_session_id && <span title={s.claude_session_id}>session</span>}
                    </div>
                    <div
                      className="flex flex-wrap gap-1.5 mt-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {s.status !== 'todo' && (
                        <Button size="sm" variant="ghost" onClick={() => void transition(s.id, 'todo')} className="flex items-center gap-1">
                          <Undo2 className="w-3 h-3" /> {STATUS_LABEL.todo}
                        </Button>
                      )}
                      {s.status !== 'in_progress' && (
                        <Button size="sm" variant="ghost" onClick={() => void transition(s.id, 'in_progress')} className="flex items-center gap-1">
                          <Play className="w-3 h-3" /> {STATUS_LABEL.in_progress}
                        </Button>
                      )}
                      {s.status !== 'done' && (
                        <Button size="sm" variant="ghost" onClick={() => void transition(s.id, 'done')} className="flex items-center gap-1">
                          <Check className="w-3 h-3" /> {STATUS_LABEL.done}
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
