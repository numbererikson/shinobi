import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../lib/migrations.js';
import { closeDb, getDb } from '../lib/db.js';
import { createProject } from './projects.js';
import {
  checkDeadEnds,
  confirmDeadEnd,
  countSuggestedDeadEnds,
  deadEndsForText,
  dismissDeadEnd,
  getDeadEnd,
  listDeadEnds,
  listSuggestedDeadEnds,
  logDeadEnd,
  purgeExpiredSuggestions,
  setDeadEndObsolete,
  suggestDeadEnd,
  withdrawSuggestion,
} from './dead_ends.js';

let tmp: string;
let projectId: number;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-deadends-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
  projectId = createProject({ title: 'Dead ends test' }).id;
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

describe('logDeadEnd', () => {
  it('roundtrips never_retry as boolean and files as array', () => {
    const d = logDeadEnd({
      project_id: projectId,
      attempted_approach: 'mock sqlite in memory',
      failure_reason: 'fts semantics diverged',
      files_involved: ['src/lib/db.ts'],
      never_retry: true,
    });
    const got = getDeadEnd(d.id);
    expect(got?.never_retry).toBe(true);
    expect(got?.files_involved).toEqual(['src/lib/db.ts']);
  });
});

describe('checkDeadEnds', () => {
  it('matches a prior failure by approach (FTS)', () => {
    logDeadEnd({
      project_id: projectId,
      attempted_approach: 'use websocketrelay for the realtime channel',
      failure_reason: 'does not survive container restart',
    });
    const hits = checkDeadEnds({ approach: 'websocketrelay', projectId });
    expect(hits.some((h) => h.attempted_approach.includes('websocketrelay'))).toBe(true);
  });

  it('matches by file overlap even when the approach text does not', () => {
    const d = logDeadEnd({
      project_id: projectId,
      attempted_approach: 'unrelated wording aaa',
      failure_reason: 'nope',
      files_involved: ['src/server/http.ts'],
    });
    const hits = checkDeadEnds({
      approach: 'zzznomatchzzz',
      files: ['src/server/http.ts'],
      projectId,
    });
    expect(hits.map((h) => h.id)).toContain(d.id);
  });

  it('matches by file overlap across device path forms', () => {
    const d = logDeadEnd({
      project_id: projectId,
      attempted_approach: 'device path overlap marker',
      failure_reason: 'nope',
      files_involved: ['c:\\laragon\\www\\app\\src\\server\\relay.ts'],
    });
    const hits = checkDeadEnds({
      approach: 'zzznomatchzzz2',
      files: ['/home/user/app/src/server/relay.ts'],
      projectId,
    });
    expect(hits.map((h) => h.id)).toContain(d.id);
  });

  it('scopes matches to the given project', () => {
    const other = createProject({ title: 'other' }).id;
    logDeadEnd({ project_id: other, attempted_approach: 'uniquemarker approach', failure_reason: 'x' });
    const hits = checkDeadEnds({ approach: 'uniquemarker', projectId });
    expect(hits.every((h) => h.project_id === projectId)).toBe(true);
  });
});

describe('listDeadEnds', () => {
  it('returns only the requested project, newest first', () => {
    const list = listDeadEnds({ projectId });
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((d) => d.project_id === projectId)).toBe(true);
  });
});

describe('obsolete dead ends and free-text matching', () => {
  it('drops obsolete ones from checks but keeps them in the list', () => {
    const d = logDeadEnd({
      project_id: projectId,
      attempted_approach: 'esbuild bundling of better-sqlite3 native module',
      failure_reason: 'native binding cannot be bundled on node 18',
      files_involved: ['scripts/bundle.ts'],
    });
    expect(checkDeadEnds({ approach: 'esbuild', files: ['scripts/bundle.ts'] }).map((x) => x.id)).toContain(d.id);
    const obs = setDeadEndObsolete(d.id, true, 'node 22 ships the binding');
    expect(obs?.obsolete_reason).toBe('node 22 ships the binding');
    expect(obs?.obsolete_at).toBeTruthy();
    expect(checkDeadEnds({ approach: 'esbuild', files: ['scripts/bundle.ts'] }).map((x) => x.id)).not.toContain(d.id);
    expect(checkDeadEnds({ approach: 'esbuild', includeObsolete: true }).map((x) => x.id)).toContain(d.id);
    expect(listDeadEnds({ projectId }).map((x) => x.id)).toContain(d.id);
    expect(deadEndsForText('bundle better-sqlite3 with esbuild again').map((x) => x.id)).not.toContain(d.id);
    setDeadEndObsolete(d.id, false);
    expect(getDeadEnd(d.id)?.obsolete_at).toBeNull();
    expect(deadEndsForText('try bundling better-sqlite3 with esbuild again').map((x) => x.id)).toContain(d.id);
  });

  it('free text needs two shared significant words, so one common word is not enough', () => {
    logDeadEnd({ project_id: projectId, attempted_approach: 'cloudflare tunnel with tls 1.3 minimum', failure_reason: 'anthropic egress negotiates tls 1.2 only' });
    expect(deadEndsForText('raise the cloudflare minimum tls version').length).toBeGreaterThan(0);
    expect(deadEndsForText('update the cloudflare dashboard colours')).toEqual([]);
    expect(deadEndsForText('ok')).toEqual([]);
    expect(deadEndsForText('cloudflare')).toEqual([]);
    expect(deadEndsForText('now the cloudflare one')).toEqual([]);
  });

  it('free text matches whole words and short inflections, not fragments, and longer prompts need more overlap', () => {
    const d = logDeadEnd({
      project_id: projectId,
      attempted_approach: 'raising the cloudflare minimum tls to 1.3 so every upgrade reaches the server',
      failure_reason: 'the egress gateway negotiates 1.2 and the shinobi handshake broke',
    });
    const ids = (t: string) => deadEndsForText(t).map((x) => x.id);
    expect(ids('podigni cloudflare minimum na serveru')).toContain(d.id); // serveru ~ server
    expect(ids('rade grade na nasem serveru')).not.toContain(d.id); // "rade" is only inside "upgrade"
    expect(
      ids('besplatni dodaci curseforge rade na nasem serveru mogu instalirati dinosauri auti netko bira gateway'),
    ).not.toContain(d.id); // 1 of 12 words is not enough for a long prompt
    expect(ids('egress gateway negotiates handshake')).not.toContain(d.id); // words of the reason, not of what was tried
  });
});

describe('suggested dead ends', () => {
  it('suggests once per source_ref, shows in lookups, and stays out of the hooks', () => {
    const first = suggestDeadEnd({
      project_id: projectId,
      attempted_approach: 'bump the zeppelin base image to the newest major',
      failure_reason: 'closed without merging',
      source: 'github_pr',
      source_ref: 'github_pr:o/r#1',
      evidence: 'x'.repeat(5000),
      evidence_url: 'https://github.com/o/r/pull/1',
    });
    expect(first.created).toBe(true);
    expect(first.dead).toMatchObject({ status: 'suggested', source: 'github_pr', evidence_url: 'https://github.com/o/r/pull/1' });
    expect(first.dead.evidence!.length).toBe(2000);
    const again = suggestDeadEnd({ project_id: projectId, attempted_approach: 'other', failure_reason: 'x', source: 'github_pr', source_ref: 'github_pr:o/r#1' });
    expect(again).toMatchObject({ created: false, dead: { id: first.dead.id } });

    expect(checkDeadEnds({ approach: 'zeppelin', projectId }).map((d) => d.id)).toContain(first.dead.id);
    expect(checkDeadEnds({ approach: 'zeppelin', projectId, confirmedOnly: true })).toEqual([]);
    expect(deadEndsForText('bump the zeppelin base image again')).toEqual([]);
    expect(listSuggestedDeadEnds({ projectId }).map((d) => d.id)).toContain(first.dead.id);
    expect(countSuggestedDeadEnds(projectId)).toBeGreaterThan(0);
  });

  it('confirm makes it a dead end (with a new reason); dismiss deletes; a confirmed one cannot be dismissed', () => {
    const { dead } = suggestDeadEnd({ project_id: projectId, attempted_approach: 'quokka cache layer', failure_reason: 'reverted', source: 'git_revert', source_ref: 'git_revert:o/r@abc' });
    const confirmed = confirmDeadEnd(dead.id, { failure_reason: 'evicted hot keys under load', never_retry: true });
    expect(confirmed).toMatchObject({ status: 'confirmed', failure_reason: 'evicted hot keys under load', never_retry: true, source: 'git_revert' });
    // Confirmed: now the hooks inject it too.
    expect(deadEndsForText('quokka cache layer again').map((d) => d.id)).toContain(dead.id);
    expect(() => dismissDeadEnd(dead.id)).toThrow(/obsolete/);

    const other = suggestDeadEnd({ project_id: projectId, attempted_approach: 'wombat sync', failure_reason: 'abandoned', source: 'closeout' }).dead;
    expect(dismissDeadEnd(other.id)?.id).toBe(other.id);
    expect(getDeadEnd(other.id)).toBeNull();
  });

  it('withdraws a pending suggestion, and expires unconfirmed ones after 30 days', () => {
    suggestDeadEnd({ project_id: projectId, attempted_approach: 'platypus queue', failure_reason: 'closed', source: 'github_pr', source_ref: 'github_pr:o/r#2' });
    expect(withdrawSuggestion('github_pr:o/r#2')).toBe(true);
    expect(withdrawSuggestion('github_pr:o/r#2')).toBe(false);

    const old = suggestDeadEnd({ project_id: projectId, attempted_approach: 'narwhal parser', failure_reason: 'closed', source: 'github_pr', source_ref: 'github_pr:o/r#3' }).dead;
    const kept = logDeadEnd({ project_id: projectId, attempted_approach: 'narwhal tokenizer', failure_reason: 'too slow' });
    getDb().prepare("UPDATE dead_ends SET created_at = datetime('now', '-31 days') WHERE id IN (?, ?)").run(old.id, kept.id);
    expect(checkDeadEnds({ approach: 'narwhal', projectId }).map((d) => d.id)).toEqual([kept.id]);
    expect(listDeadEnds({ projectId, limit: 500 }).map((d) => d.id)).not.toContain(old.id);
    expect(purgeExpiredSuggestions()).toBe(1);
    expect(getDeadEnd(old.id)).toBeNull();
    expect(getDeadEnd(kept.id)).not.toBeNull();
  });
});
