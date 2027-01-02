import { useEffect, useMemo, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { clsx } from 'clsx';
import { PluginIcon } from '../components/PluginIcon';
import {
  getProjectSnapshot,
  getTodayTiles,
  listAllSessions,
  snapshotTotal,
  type ProjectSnapshot,
  type TileData,
  type TodayTile,
} from '../lib/api';
import { parseServerTime, timeSince } from '../lib/format';
import { useModules } from '../lib/modules';
import type { ActivityRow, Priority, Project, Session, Subtask } from '../lib/types';

interface OutletCtx {
  projects: Project[];
}

/** A session counts as working when it has not been closed and began in the last twelve hours. */
const OPEN_SESSION_HOURS = 12;
const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

function greeting(now: Date): string {
  const h = now.getHours();
  if (h < 5) return 'Working late.';
  if (h < 12) return 'Good morning.';
  if (h < 18) return 'Good afternoon.';
  return 'Good evening.';
}

function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

function clock(iso: string): string {
  const d = parseServerTime(iso);
  return d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
}

/** How an event reads in the feed: a verb and the colour it is drawn in. */
function verbOf(type: string): { verb: string; tone: string } {
  if (type === 'complete_task' || type === 'subtask_auto_completed') return { verb: 'DONE', tone: 'text-success' };
  if (type.includes('decision')) return { verb: 'DECISION', tone: 'text-accent-2' };
  if (type.includes('dead_end')) return { verb: 'DEAD END', tone: 'text-danger' };
  if (type === 'dispatch_blocked' || type === 'pr_closed_without_merge') return { verb: 'BLOCKED', tone: 'text-danger' };
  if (type === 'claim_task' || type === 'dispatch_claim') return { verb: 'CLAIMED', tone: 'text-warning' };
  if (type === 'create_task') return { verb: 'NEW TASK', tone: 'text-accent' };
  if (type === 'session_closeout') return { verb: 'CLOSEOUT', tone: 'text-accent-3' };
  if (type === 'request_approval') return { verb: 'APPROVAL', tone: 'text-warning' };
  if (type === 'pr_opened') return { verb: 'PR', tone: 'text-accent' };
  if (type === 'notify') return { verb: 'NOTIFY', tone: 'text-accent' };
  return { verb: type.replace(/_/g, ' ').toUpperCase(), tone: 'text-text-muted' };
}

const PRIORITY_CHIP: Record<Priority, string> = {
  urgent: 'rgb(var(--c-danger))',
  high: 'rgb(var(--c-warning))',
  medium: 'rgb(var(--c-orange))',
  low: 'rgb(var(--c-text-muted))',
};

function PriorityChip({ priority }: { priority: Priority }) {
  return (
    <span
      className="font-label text-[10.5px] uppercase tracking-[0.2em] px-2 py-0.5 whitespace-nowrap"
      style={{ color: PRIORITY_CHIP[priority], boxShadow: `inset 0 0 0 1px ${PRIORITY_CHIP[priority]}` }}
    >
      {priority}
    </span>
  );
}

/** Ten skewed segments: done lit, in progress striped, the rest dark. */
function Segments({ done, running, total, className }: { done: number; running: number; total: number; className?: string }) {
  const on = total > 0 ? Math.round((done / total) * 10) : 0;
  const run = total > 0 ? Math.min(10 - on, Math.round((running / total) * 10)) : 0;
  return (
    <div className={clsx('hud-segs grid-cols-[repeat(10,14px)] sm:grid-cols-[repeat(10,18px)]', className)} aria-hidden="true">
      {Array.from({ length: 10 }, (_, i) => (
        <i key={i} className={i < on ? 'on' : i < on + run ? 'run' : undefined} />
      ))}
    </div>
  );
}

/** The agents drawn as a glowing core on a radar, one satellite per working session. */
function Core({ sessions, projectTitle }: { sessions: Session[]; projectTitle: (id: number | null) => string }) {
  const shown = sessions.slice(0, 2);
  return (
    <div className="relative h-[240px] hidden lg:block" aria-hidden="true">
      <svg className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 overflow-visible" width="470" height="260" viewBox="-235 -130 470 260">
        <defs>
          <radialGradient id="today-orb" cx="36%" cy="30%" r="75%">
            <stop offset="0" stopColor="#fff" />
            <stop offset=".2" stopColor="rgb(var(--c-text))" />
            <stop offset=".55" stopColor="rgb(var(--c-accent))" />
            <stop offset=".85" stopColor="rgb(var(--c-accent-2))" />
            <stop offset="1" stopColor="rgb(var(--c-bg))" />
          </radialGradient>
          <radialGradient id="today-halo" r="50%">
            <stop offset="0" stopColor="rgb(var(--c-accent))" stopOpacity=".45" />
            <stop offset="1" stopColor="rgb(var(--c-accent))" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="today-sweep" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="rgb(var(--c-accent))" stopOpacity="0" />
            <stop offset="1" stopColor="rgb(var(--c-accent))" stopOpacity=".45" />
          </linearGradient>
          <filter id="today-glow" x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation="2.5" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="today-soft">
            <feGaussianBlur stdDeviation="6" />
          </filter>
        </defs>
        <circle r="128" fill="url(#today-halo)" />
        <g fill="none" stroke="rgb(var(--c-accent))">
          <circle r="118" strokeWidth="1" opacity=".45" strokeDasharray="2 6" />
          <circle r="104" strokeWidth="1" opacity=".3" />
          <path d="M-128 0 h14 M114 0 h14 M0 -128 v14 M0 114 v14" strokeWidth="1.5" opacity=".7" />
        </g>
        <g className="hud-spin">
          <path d="M0 0 L0 -104 A104 104 0 0 1 90 -52 Z" fill="url(#today-sweep)" opacity=".8" />
          <circle r="126" fill="none" stroke="rgb(var(--c-accent))" strokeWidth="3" opacity=".8" strokeDasharray="60 732" filter="url(#today-glow)" />
        </g>
        <ellipse rx="200" ry="44" fill="none" stroke="rgb(var(--c-accent))" strokeWidth="1" opacity=".35" transform="rotate(-12)" />
        <ellipse rx="176" ry="32" fill="none" stroke="rgb(var(--c-accent-2))" strokeWidth="1" opacity=".4" transform="rotate(9)" />
        <circle r="70" fill="url(#today-orb)" />
        <g opacity=".35" fill="none" stroke="#fff" strokeWidth=".8">
          <ellipse rx="70" ry="22" />
          <ellipse rx="70" ry="46" />
          <ellipse rx="26" ry="70" />
          <ellipse rx="52" ry="70" />
        </g>
        <ellipse cx="-22" cy="-32" rx="26" ry="13" fill="#fff" opacity=".4" filter="url(#today-soft)" transform="rotate(-30 -22 -32)" />
        <path d="M-200 0 A200 44 0 0 0 200 0" fill="none" stroke="rgb(var(--c-accent))" strokeWidth="2" transform="rotate(-12)" filter="url(#today-glow)" />
        <g filter="url(#today-glow)">
          {shown[0] && <circle cx="186" cy="-52" r="5.5" fill="rgb(var(--c-success))" />}
          {shown[1] && <circle cx="-170" cy="58" r="5.5" fill="rgb(var(--c-success))" />}
        </g>
      </svg>
      {shown.map((s, i) => (
        <div
          key={s.session_id}
          className={clsx(
            'absolute flex items-center gap-2 px-2.5 py-1.5 hud-cut bg-bg/70 font-label text-[10.5px] uppercase tracking-[0.2em] text-text shadow-[inset_0_0_0_1px_rgb(var(--c-accent)/0.4)] max-w-[260px]',
            i === 0 ? 'right-0 top-5' : 'left-0 bottom-5',
          )}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-success shadow-[0_0_8px_rgb(var(--c-success))] shrink-0" />
          <span className="truncate">
            agent <span className="text-text-muted">· {projectTitle(s.project_id)}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function sortFocus(subtasks: Subtask[]): Subtask[] {
  const byPriority = (a: Subtask, b: Subtask) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.sort_order - b.sort_order;
  const running = subtasks.filter((t) => t.status === 'in_progress').sort(byPriority);
  const next = subtasks.filter((t) => t.status === 'todo').sort(byPriority);
  return [...running, ...next].slice(0, 3);
}

function FocusWindow({ project, snapshot }: { project: Project; snapshot: ProjectSnapshot | null }) {
  const subtasks = snapshot?.subtasks ?? [];
  const running = subtasks.filter((t) => t.status === 'in_progress').length;
  const focus = sortFocus(subtasks);
  return (
    <section className="hud p-5 xl:col-span-2 min-w-0">
      <div className="flex items-center gap-3">
        <h2 className="hud-label text-[11px]">Focus // today</h2>
        <Link to={`/projects/${project.id}`} className="ml-auto text-xs text-text-muted hover:text-accent">open board →</Link>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-3">
        <Link to={`/projects/${project.id}`} className="text-lg font-semibold text-text hover:text-accent min-w-0 truncate">{project.title}</Link>
        <div className="ml-auto flex items-center gap-3">
          <Segments done={project.subtasks_done} running={running} total={project.subtasks_total} />
          <span className="font-mono text-sm text-text tabular-nums">
            {String(project.subtasks_done).padStart(2, '0')}/{String(project.subtasks_total).padStart(2, '0')}
          </span>
        </div>
      </div>
      {snapshot === null ? (
        <p className="mt-4 text-sm text-text-muted">Loading the board…</p>
      ) : focus.length === 0 ? (
        <p className="mt-4 text-sm text-text-muted">Nothing open on this project. Ask Claude to plan the next step.</p>
      ) : (
        <ul className="mt-2">
          {focus.map((t) => (
            <li key={t.id} className="flex items-center gap-3 py-2.5 border-t border-accent/10">
              <span
                className={clsx('w-[15px] h-[15px] shrink-0 shadow-[inset_0_0_0_1.5px_rgb(var(--c-accent)),0_0_8px_rgb(var(--c-accent)/0.4)]', t.status === 'in_progress' && 'bg-[linear-gradient(135deg,rgb(var(--c-accent))_50%,transparent_50%)]')}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="text-[14.5px] font-semibold text-text truncate">{t.title}</div>
                <div className={clsx('font-label text-[10.5px] uppercase tracking-[0.2em] mt-0.5', t.status === 'in_progress' ? 'text-success' : 'text-text-muted')}>
                  {t.status === 'in_progress' ? `▶ active${t.last_claimed_at ? ` · claimed ${timeSince(t.last_claimed_at)}` : ''}` : 'next up'}
                </div>
              </div>
              <span className="ml-auto">
                <PriorityChip priority={t.priority} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LiveWindow({ activity, project }: { activity: ActivityRow[]; project: Project | null }) {
  const rows = activity.slice(0, 6);
  return (
    <section className="hud p-5 min-w-0 flex flex-col">
      <div className="flex items-center gap-3">
        <h2 className="hud-label text-[11px]">Live // agent feed</h2>
        {project && <Link to={`/projects/${project.id}/timeline`} className="ml-auto text-xs text-text-muted hover:text-accent">all →</Link>}
      </div>
      {rows.length === 0 ? (
        <p className="mt-4 font-mono text-xs text-text-muted">
          &gt; waiting for the first event<span className="hud-caret" />
        </p>
      ) : (
        <ol className="mt-3 space-y-2.5 font-mono text-[11.8px] leading-relaxed">
          {rows.map((a) => {
            const { verb, tone } = verbOf(a.action_type);
            return (
              <li key={a.id} className="grid grid-cols-[44px_1fr] gap-2">
                <span className="text-text-dim tabular-nums">{clock(a.created_at)}</span>
                <span className="text-text/85 break-words">
                  <span className={clsx('font-bold', tone)}>{verb}</span>
                  {a.action_details && <> {a.action_details.length > 90 ? `${a.action_details.slice(0, 90)}…` : a.action_details}</>}
                </span>
              </li>
            );
          })}
          <li className="grid grid-cols-[44px_1fr] gap-2 text-accent">
            <span />
            <span>
              &gt; <span className="hud-caret" />
            </span>
          </li>
        </ol>
      )}
    </section>
  );
}

function DeadEndWindow({ snapshot, project }: { snapshot: ProjectSnapshot | null; project: Project | null }) {
  const live = (snapshot?.dead_ends ?? []).filter((d) => !d.obsolete_at);
  const latest = live[0];
  const toReview = live.filter((d) => d.status === 'suggested').length;
  const total = snapshot ? snapshotTotal(snapshot, 'dead_ends') : 0;
  if (!latest) {
    return (
      <section className="hud p-5 min-w-0">
        <h2 className="hud-label text-[11px]">Dead ends</h2>
        <p className="mt-3 text-lg font-semibold text-text">No dead end on record.</p>
        <p className="mt-2 text-sm text-text-muted leading-relaxed">When an approach fails, agents log it here and Shinobi warns the next agent before it tries again.</p>
      </section>
    );
  }
  return (
    <section className="hud hud-danger p-5 min-w-0 flex flex-col">
      <h2 className="hud-label text-[11px]">⚠ Tried before</h2>
      <p className="mt-3 text-lg font-semibold leading-snug text-text">{latest.attempted_approach.length > 90 ? `${latest.attempted_approach.slice(0, 90)}…` : latest.attempted_approach}</p>
      <p className="mt-2 text-sm leading-relaxed text-danger/90">{latest.failure_reason.length > 150 ? `${latest.failure_reason.slice(0, 150)}…` : latest.failure_reason}</p>
      <div className="mt-auto pt-4 flex items-center gap-3 font-label text-[11px] uppercase tracking-[0.2em] text-danger">
        {toReview > 0 && project && (
          <Link to={`/projects/${project.id}/dead-ends`} className="hover:underline">{toReview} to review</Link>
        )}
        <span className="ml-auto">{total} on record</span>
      </div>
    </section>
  );
}

const TONE_TEXT: Record<NonNullable<TileData['tone']>, string> = { ok: 'text-success', warn: 'text-warning', danger: 'text-danger' };

/** A plugin's tile: figure and unit, caption, lines, progress in ten segments, a bar chart at the bottom. */
function AppTile({ tile: t }: { tile: TodayTile }) {
  const d = t.tile;
  const title = (
    <span className="flex items-center gap-2 min-w-0">
      {t.icon && <PluginIcon name={t.icon} className="w-3.5 h-3.5 shrink-0" />}
      <span className="truncate">{t.module}</span>
    </span>
  );
  const top = d.bars && d.bars.length > 0 ? Math.max(...d.bars, 1) : 1;
  return (
    <section className={clsx('hud p-4 min-w-0 flex flex-col', d.bars && d.bars.length > 0 && 'min-h-[172px]')}>
      <div className="flex items-center gap-3 min-w-0">
        <h3 className="hud-label text-[11px] min-w-0">
          {t.page ? <Link to={`/apps/${t.page}`} className="hover:underline">{title}</Link> : title}
        </h3>
        {d.caption && <span className="ml-auto shrink-0 text-xs text-text-muted truncate max-w-[50%]">{d.caption}</span>}
      </div>
      {(d.value || d.unit) && (
        <p className="mt-3 flex items-baseline gap-2 min-w-0">
          {d.value && (
            <span className={clsx('font-mono text-[32px] leading-none font-bold tracking-tight [text-shadow:0_0_18px_rgb(var(--c-accent)/0.35)] truncate', d.tone ? TONE_TEXT[d.tone] : 'text-text')}>
              {d.value}
            </span>
          )}
          {d.unit && <span className="text-[13px] text-text-muted truncate">{d.unit}</span>}
        </p>
      )}
      {d.progress && <Segments done={d.progress.value} running={0} total={d.progress.max} className="mt-3" />}
      {d.lines && d.lines.length > 0 && (
        <ul className="mt-3 space-y-1 text-[13px] text-text-muted">
          {d.lines.map((l, i) => (
            <li key={i} className={clsx('break-words', i === 0 && !d.value && clsx('text-[15px] font-semibold', d.tone ? TONE_TEXT[d.tone] : 'text-text'))}>{l}</li>
          ))}
        </ul>
      )}
      {d.bars && d.bars.length > 0 && (
        <div className="mt-auto pt-4 flex items-end gap-[3px] h-[60px]" aria-hidden="true">
          {d.bars.map((b, i) => (
            <i
              key={i}
              className={clsx('flex-1 min-w-[2px]', i === d.bars!.length - 1 ? 'bg-text shadow-[0_0_10px_rgb(var(--c-accent))]' : 'bg-gradient-to-b from-accent to-accent/20')}
              style={{ height: `${Math.max(4, Math.round((b / top) * 100))}%` }}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * The start page: what the agents are doing now, the project in focus, the
 * last dead end, and one tile per app, in the owner's order.
 */
export function Today() {
  const { projects } = useOutletContext<OutletCtx>();
  const { modules, developmentOn } = useModules();
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [tiles, setTiles] = useState<TodayTile[] | null>(null);
  const [now, setNow] = useState(() => new Date());

  // The open project worked on last (the list comes sorted by activity).
  const focus = useMemo(() => projects.find((p) => !p.archived_at && p.status !== 'done') ?? null, [projects]);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getTodayTiles()
      .then((r) => !cancelled && setTiles(r.tiles))
      .catch(() => !cancelled && setTiles([]));
    if (developmentOn) {
      listAllSessions(50)
        .then((r) => {
          if (cancelled) return;
          const since = Date.now() - OPEN_SESSION_HOURS * 3600_000;
          setSessions(r.filter((s) => !s.ended_at && (parseServerTime(s.started_at)?.getTime() ?? 0) > since));
        })
        .catch(() => !cancelled && setSessions([]));
    }
    return () => {
      cancelled = true;
    };
  }, [developmentOn]);

  useEffect(() => {
    if (!focus || !developmentOn) return;
    let cancelled = false;
    getProjectSnapshot(focus.id)
      .then((s) => !cancelled && setSnapshot(s))
      .catch(() => !cancelled && setSnapshot(null));
    return () => {
      cancelled = true;
    };
  }, [focus, developmentOn]);

  const titleOf = (id: number | null) => projects.find((p) => p.id === id)?.title ?? 'session';
  const running = snapshot?.subtasks.filter((t) => t.status === 'in_progress').length ?? 0;
  const toReview = (snapshot?.dead_ends ?? []).filter((d) => d.status === 'suggested' && !d.obsolete_at).length;
  const pluginCount = (modules ?? []).filter((m) => m.kind === 'plugin' && m.enabled).length;

  let line: string;
  if (sessions.length === 1) line = 'One agent is on it.';
  else if (sessions.length > 1) line = `${countWord(sessions.length)} agents are on it.`;
  else if (running > 0) line = `${countWord(running)} ${running === 1 ? 'task' : 'tasks'} in progress.`;
  else line = 'All quiet.';

  const dateLine = now.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: 'short' }).toLowerCase();

  return (
    <div className="max-w-[1500px] mx-auto">
      <section className="grid lg:grid-cols-[1fr_470px] items-center lg:min-h-[240px] mb-5">
        <div className="min-w-0">
          <p className="font-mono text-[12.5px] text-accent [text-shadow:0_0_10px_rgb(var(--c-accent)/0.6)]">
            &gt; shinobi status{' '}
            <span className="text-text-muted [text-shadow:none]">
              · {dateLine} · {pluginCount} {pluginCount === 1 ? 'plugin' : 'plugins'}
            </span>
          </p>
          <h1 className="mt-3 text-[40px] sm:text-[56px] xl:text-[66px] leading-[1.02] tracking-[-0.045em] font-bold text-text">
            {greeting(now)}
            <br />
            <span className="hud-glow-text">{line}</span>
            <span className="hud-caret" aria-hidden="true" />
          </h1>
          {developmentOn && focus && (
            <div className="flex flex-wrap gap-2.5 mt-5">
              <Link to={`/projects/${focus.id}`} className="hud-chip" title={focus.title}>
                <b className="text-text font-semibold truncate min-w-0">{focus.title}</b>
                <span className="shrink-0">{String(focus.subtasks_done).padStart(2, '0')}/{String(focus.subtasks_total).padStart(2, '0')}</span>
              </Link>
              {running > 0 && (
                <span className="hud-chip" style={{ ['--chip' as string]: 'var(--c-success)' }}>
                  <b className="text-text font-semibold">{running}</b> in progress
                </span>
              )}
              {toReview > 0 && (
                <Link to={`/projects/${focus.id}/dead-ends`} className="hud-chip" style={{ ['--chip' as string]: 'var(--c-danger)' }}>
                  <b className="text-text font-semibold">{toReview}</b> {toReview === 1 ? 'dead end' : 'dead ends'} to review
                </Link>
              )}
            </div>
          )}
        </div>
        <Core sessions={sessions} projectTitle={titleOf} />
      </section>

      {developmentOn && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 mb-8">
          {focus ? (
            <FocusWindow project={focus} snapshot={snapshot} />
          ) : (
            <section className="hud p-5 xl:col-span-2">
              <h2 className="hud-label text-[11px]">Focus // today</h2>
              <p className="mt-3 text-lg font-semibold text-text">No open project yet.</p>
              <p className="mt-2 text-sm text-text-muted">Ask Claude to create one: it plans the tasks here and keeps its decisions and dead ends with them.</p>
            </section>
          )}
          <LiveWindow activity={snapshot?.activity ?? []} project={focus} />
          <DeadEndWindow snapshot={snapshot} project={focus} />
        </div>
      )}

      {tiles !== null && tiles.length > 0 && (
        <>
          <div className="flex items-center gap-4 mb-4">
            <h2 className="hud-label text-[11.5px] shrink-0">Your apps</h2>
            <span className="font-label text-[11px] uppercase tracking-[0.14em] text-text-muted hidden sm:inline">· the apps that show a tile · in your order</span>
            <span className="flex-1 h-px bg-gradient-to-r from-accent/40 to-transparent" aria-hidden="true" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {tiles.map((t) => (
              <AppTile key={`${t.plugin}:${t.module}`} tile={t} />
            ))}
          </div>
        </>
      )}

      {!developmentOn && tiles !== null && tiles.length === 0 && (
        <section className="hud p-5 max-w-xl">
          <p className="text-sm text-text-muted">
            No app has anything for today. Switch modules on in <Link to="/settings" className="text-accent hover:underline">Settings → Modules</Link>.
          </p>
        </section>
      )}
    </div>
  );
}
