import { useEffect, useState } from 'react';
import { ApiError, getUnfiled, getUnfiledCount } from './api';

const CHANGED = 'shinobi:unfiled-changed';

/** Tell the sidebar that an unfiled note or task was just added (a voice note saved without a project). */
export function notifyUnfiledChanged(): void {
  window.dispatchEvent(new Event(CHANGED));
}

/**
 * How many notes and tasks belong to no project. Asks for the totals only;
 * a server without that endpoint (404) is asked for the lists instead.
 */
async function countUnfiled(): Promise<number> {
  try {
    const counts = await getUnfiledCount();
    return counts.notes + counts.subtasks;
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 404) throw e;
    const lists = await getUnfiled();
    return (lists.counts?.notes ?? lists.notes.length) + (lists.counts?.subtasks ?? lists.subtasks.length);
  }
}

/**
 * The number behind the sidebar's "Unfiled" link. Zero until loaded and when
 * it cannot be read, so the link stays hidden rather than showing a guess.
 */
export function useUnfiledCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      countUnfiled()
        .then((n) => {
          if (!cancelled) setCount(n);
        })
        .catch(() => {
          if (!cancelled) setCount(0);
        });
    void load();
    window.addEventListener(CHANGED, load);
    return () => {
      cancelled = true;
      window.removeEventListener(CHANGED, load);
    };
  }, []);
  return count;
}
