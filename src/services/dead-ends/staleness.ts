// When a dead end may no longer apply.
//
// A push to the default branch tells which files changed. Changed manifests
// (package.json, composer.json) are read at the pushed commit, and every
// dead end of the project that records one of their dependencies is compared:
// a different declared version flags it as possibly no longer applying, with
// the change as the reason. A deleted file from files_involved flags it too.
// Other edits to files_involved are only counted: code changes all the time,
// and that alone does not retire a failure.

import { recordActivity } from '../../models/activity.js';
import {
  bumpFilesChanged,
  deadEndsToWatch,
  markDeadEndStale,
  setDeadEndDependencies,
  type DeadEnd,
  type StaleChange,
} from '../../models/dead_ends.js';
import { filePathsMatch, normalizeFilePath } from '../../lib/paths.js';
import { fetchManifest, isManifestPath, manifestDependencies, type ManifestFetcher } from './dependencies.js';

export interface PushedCommit {
  added?: string[];
  modified?: string[];
  removed?: string[];
}

export interface StalenessResult {
  /** Dead ends flagged now. */
  stale: number[];
  /** Dead ends whose files_involved were touched (counted). */
  touched: number[];
  /** Manifests read at the pushed commit. */
  manifests: string[];
}

const touches = (dead: DeadEnd, paths: Set<string>): string[] =>
  [...paths].filter((p) => dead.files_involved?.some((f) => filePathsMatch(f, p)));

/** Check the dead ends of `projectId` against a push to the default branch at `sha`. */
export async function checkPushForStaleness(
  input: { repo: string; projectId: number; sha: string; commits: PushedCommit[] },
  fetcher: ManifestFetcher = fetchManifest,
): Promise<StalenessResult> {
  const changed = new Set<string>();
  const removed = new Set<string>();
  for (const c of input.commits) {
    for (const p of [...(c.added ?? []), ...(c.modified ?? [])]) changed.add(normalizeFilePath(p));
    for (const p of c.removed ?? []) removed.add(normalizeFilePath(p));
  }
  // A file removed and added again in the same push is still there.
  for (const p of changed) removed.delete(p);

  const watched = deadEndsToWatch(input.projectId);
  const result: StalenessResult = { stale: [], touched: [], manifests: [] };
  if (watched.length === 0) return result;

  // Every changed manifest, read once: dependency name → the versions declared now.
  const declared = new Map<string, Set<string>>();
  const needsManifests = watched.some((d) => d.dependencies?.length);
  for (const path of needsManifests ? [...changed].filter(isManifestPath) : []) {
    const content = await fetcher(input.repo, input.sha, path);
    if (content === null) continue;
    result.manifests.push(path);
    for (const [name, spec] of manifestDependencies(path, content)) {
      if (!declared.has(name)) declared.set(name, new Set());
      declared.get(name)!.add(spec);
    }
  }

  for (const dead of watched) {
    const changes: StaleChange[] = [];
    let baselined = false;
    const deps = (dead.dependencies ?? []).map((d) => {
      const now = declared.get(d.name);
      if (!now) return d;
      if (d.spec === null) {
        // Recorded without a version: the first manifest that declares it sets the baseline.
        if (now.size === 1) {
          baselined = true;
          return { name: d.name, spec: [...now][0]! };
        }
        return d;
      }
      if (!now.has(d.spec)) changes.push({ name: d.name, from: d.spec, to: [...now] });
      return d;
    });
    if (baselined) setDeadEndDependencies(dead.id, deps);

    const gone = touches(dead, removed);
    const reasons = [
      ...changes.map((c) => `${c.name} ${c.from} → ${c.to.join(' | ')}`),
      ...gone.map((p) => `${p} was deleted`),
    ];
    if (reasons.length) {
      markDeadEndStale(dead.id, `Changed since this was recorded: ${reasons.join('; ')} (${input.sha.slice(0, 7)}).`, changes);
      result.stale.push(dead.id);
      recordActivity({
        project_id: dead.project_id,
        session_id: null,
        action_type: 'dead_end_stale',
        action_details: `#${dead.id}: ${reasons.join('; ')}`.slice(0, 300),
        entity_type: 'dead_end',
        entity_id: dead.id,
      });
    }
    if (touches(dead, changed).length) result.touched.push(dead.id);
  }
  bumpFilesChanged(result.touched);
  return result;
}
