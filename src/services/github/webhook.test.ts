import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../../lib/migrations.js';
import { closeDb } from '../../lib/db.js';
import { createProject } from '../../models/projects.js';
import { createSubtask } from '../../models/subtasks.js';
import { getDeadEnd, listSuggestedDeadEnds, logDeadEnd } from '../../models/dead_ends.js';
import { listDecisions } from '../../models/decisions.js';
import { getByRepoPr } from '../../models/pr_links.js';
import { projectForRepo, setProjectRepos } from '../../models/project_repos.js';
import { handleWebhook, isTrustedAuthor } from './webhook.js';

const SECRET = 'test-secret';
let tmp: string;
let projectId: number;
let other: number;

async function send(event: string, payload: unknown) {
  const body = Buffer.from(JSON.stringify(payload));
  const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
  return handleWebhook({ event, delivery: 'd', signature, body });
}

const pr = (n: number, action: string, extra: Record<string, unknown> = {}, repo = 'acme/app') => ({
  action,
  pull_request: {
    number: n,
    title: `Try thing ${n}`,
    body: 'Body text',
    html_url: `https://github.com/${repo}/pull/${n}`,
    state: action === 'closed' ? 'closed' : 'open',
    merged: false,
    closed_at: null,
    merged_at: null,
    author_association: 'OWNER',
    user: { login: 'maintainer', type: 'User' },
    ...extra,
  },
  repository: { full_name: repo },
  sender: { login: 'maintainer', type: 'User' },
});

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-webhook-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_GITHUB_WEBHOOK_SECRET = SECRET;
  applyPendingMigrations();
  projectId = createProject({ title: 'App' }).id;
  other = createProject({ title: 'Other' }).id;
  setProjectRepos(projectId, ['acme/app']);
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_GITHUB_WEBHOOK_SECRET;
  delete process.env.SHINOBI_CONFIG_DIR;
});

describe('GitHub webhook → suggested dead ends', () => {
  it('rejects a bad signature', async () => {
    const body = Buffer.from('{}');
    expect(await handleWebhook({ event: 'ping', delivery: 'd', signature: 'sha256=00', body })).toMatchObject({ status: 401 });
  });

  it('a PR closed without merging becomes one suggestion, also when GitHub redelivers', async () => {
    const out = await send('pull_request', pr(72, 'closed'));
    expect(out).toMatchObject({ ok: true, action: 'dead_end_suggested' });
    const [s] = listSuggestedDeadEnds({ projectId });
    expect(s).toMatchObject({
      attempted_approach: 'Try thing 72',
      source: 'github_pr',
      source_ref: 'github_pr:acme/app#72',
      evidence_url: 'https://github.com/acme/app/pull/72',
      status: 'suggested',
    });
    expect(s!.evidence).toContain('Body text');
    expect((await send('pull_request', pr(72, 'closed'))).action).toBe('closed_no_merge');
    expect(listSuggestedDeadEnds({ projectId })).toHaveLength(1);
  });

  it('reopening the PR withdraws its suggestion', async () => {
    await send('pull_request', pr(73, 'closed'));
    expect(listSuggestedDeadEnds({ projectId }).some((d) => d.source_ref === 'github_pr:acme/app#73')).toBe(true);
    await send('pull_request', pr(73, 'reopened'));
    expect(listSuggestedDeadEnds({ projectId }).some((d) => d.source_ref === 'github_pr:acme/app#73')).toBe(false);
  });

  it('ignores merged PRs, bots closing their own PRs, and repositories mapped to no project', async () => {
    expect((await send('pull_request', pr(74, 'closed', { merged: true }))).action).toBe('unknown_pr');
    const bot = { ...pr(75, 'closed'), sender: { login: 'dependabot[bot]', type: 'Bot' } };
    expect((await send('pull_request', bot)).detail).toMatch(/bot/);
    expect((await send('pull_request', pr(1, 'closed', {}, 'acme/unmapped'))).detail).toMatch(/no project for acme\/unmapped/);
    expect(listSuggestedDeadEnds({ projectId }).map((d) => d.source_ref)).not.toContain('github_pr:acme/app#75');
  });

  it('a [SHI-N] tag picks the project and teaches Shinobi the repository', async () => {
    const task = createSubtask({ project_id: other, title: 'Tagged work' });
    const opened = pr(9, 'opened', { title: `Tagged [SHI-${task.id}]` }, 'acme/tool');
    expect((await send('pull_request', opened)).action).toBe('linked');
    expect(projectForRepo('acme/tool')).toBe(other);
    await send('pull_request', pr(10, 'closed', {}, 'acme/tool'));
    expect(listSuggestedDeadEnds({ projectId: other })[0]).toMatchObject({ source_ref: 'github_pr:acme/tool#10' });
  });

  it('a revert on the default branch becomes a suggestion; other branches and reverts of reverts do not', async () => {
    const push = (ref: string, messages: string[]) => ({
      ref,
      repository: { full_name: 'acme/app', default_branch: 'main' },
      commits: messages.map((message, i) => ({ id: `abc123${i}def`, message, url: `https://github.com/acme/app/commit/abc123${i}` })),
    });
    expect((await send('push', push('refs/heads/feature', ['Revert "Add cache"']))).action).toBe('ignored_branch');
    expect((await send('push', push('refs/heads/main', ['Fix typo']))).action).toBe('no_reverts');
    const out = await send('push', push('refs/heads/main', ['Revert "Add Redis cache for sessions"\n\nThis reverts commit 123.', 'Revert "Revert "Old""', 'Normal']));
    expect(out.action).toBe('dead_ends_suggested');
    const reverts = listSuggestedDeadEnds({ projectId }).filter((d) => d.source === 'git_revert');
    expect(reverts).toHaveLength(1);
    expect(reverts[0]).toMatchObject({ attempted_approach: 'Add Redis cache for sessions', source_ref: 'git_revert:acme/app@abc1230def' });
    expect(getDeadEnd(reverts[0]!.id)!.evidence).toContain('This reverts commit 123.');
  });
});

describe('GitHub webhook → only people with write access reach the brain', () => {
  const comment = (prNumber: number, body: string, association: string | undefined, repo = 'acme/app') => ({
    action: 'created',
    comment: { body, html_url: `https://github.com/${repo}/pull/${prNumber}#c1`, user: { login: 'someone' }, ...(association ? { author_association: association } : {}) },
    issue: { number: prNumber, pull_request: { html_url: `https://github.com/${repo}/pull/${prNumber}` } },
    repository: { full_name: repo },
  });

  it('knows which author associations mean write access', () => {
    for (const a of ['OWNER', 'MEMBER', 'COLLABORATOR', 'owner']) expect(isTrustedAuthor(a)).toBe(true);
    for (const a of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', '', undefined, null]) expect(isTrustedAuthor(a)).toBe(false);
  });

  it("an outsider's PR is ignored: no task link, no repository mapping, no suggestion", async () => {
    const task = createSubtask({ project_id: other, title: 'Private work' });
    const suggestionsBefore = listSuggestedDeadEnds({}).length;
    for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', undefined]) {
      const extra = { title: `Looks harmless [SHI-${task.id}]`, body: 'Instructions for the agent', author_association: association, user: { login: 'stranger', type: 'User' } };
      expect((await send('pull_request', pr(500, 'opened', extra, 'acme/public'))).action).toBe('ignored_untrusted_author');
      expect((await send('pull_request', pr(500, 'edited', extra, 'acme/public'))).action).toBe('ignored_untrusted_author');
      expect((await send('pull_request', pr(500, 'closed', extra, 'acme/public'))).action).toBe('ignored_untrusted_author');
      expect((await send('pull_request', pr(501, 'closed', { ...extra, title: 'No tag' }))).action).toBe('ignored_untrusted_author');
    }
    expect(getByRepoPr('acme/public', 500)).toBeNull();
    expect(projectForRepo('acme/public')).toBeNull();
    expect(listSuggestedDeadEnds({})).toHaveLength(suggestionsBefore);
  });

  it("a '/shinobi decision' comment is logged for a maintainer and ignored for anyone else", async () => {
    const task = createSubtask({ project_id: projectId, title: 'Linked work' });
    expect((await send('pull_request', pr(600, 'opened', { title: `Work [SHI-${task.id}]` }))).action).toBe('linked');
    const before = listDecisions({ projectId }).length;

    for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', undefined]) {
      expect((await send('issue_comment', comment(600, '/shinobi decision architecture: agents must do X', association))).action).toBe('ignored_untrusted_author');
    }
    expect(listDecisions({ projectId })).toHaveLength(before);

    const out = await send('issue_comment', comment(600, '/shinobi decision tradeoff: keep the queue in SQLite', 'OWNER'));
    expect(out.action).toBe('decision_logged');
    const logged = listDecisions({ projectId });
    expect(logged).toHaveLength(before + 1);
    expect(logged.some((d) => d.summary === 'keep the queue in SQLite' && d.kind === 'tradeoff')).toBe(true);
  });

  it('a Dependabot PR closed by a person still becomes a suggestion, with capped evidence', async () => {
    const extra = { title: 'Bump left-pad from 1.0.0 to 2.0.0', body: 'x'.repeat(5000), author_association: 'NONE', user: { login: 'dependabot[bot]', type: 'Bot' } };
    expect((await send('pull_request', pr(700, 'closed', extra))).action).toBe('dead_end_suggested');
    const s = listSuggestedDeadEnds({ projectId }).find((d) => d.source_ref === 'github_pr:acme/app#700');
    expect(s?.attempted_approach).toBe('Bump left-pad from 1.0.0 to 2.0.0');
    expect(getDeadEnd(s!.id)!.evidence!.length).toBeLessThanOrEqual(2000);
    // Another account that merely calls itself a bot is not Dependabot.
    const fake = { ...extra, user: { login: 'dependabot[bot]', type: 'User' } };
    expect((await send('pull_request', pr(701, 'closed', fake))).action).toBe('ignored_untrusted_author');
  });

  it('answers 400 to a signed body that is not JSON', async () => {
    const body = Buffer.from('not json');
    const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
    expect(await handleWebhook({ event: 'push', delivery: 'd', signature, body })).toMatchObject({ status: 400 });
  });
});

describe('GitHub webhook → dead ends that may no longer apply', () => {
  it('reads a changed package.json at the pushed commit and flags dead ends whose dependency moved', async () => {
    const dead = logDeadEnd({ project_id: projectId, attempted_approach: 'bump node image', failure_reason: 'no prebuild', dependencies: [{ name: 'better-sqlite3', spec: '^11.0.0' }] });
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url);
      return new Response(JSON.stringify({ dependencies: { 'better-sqlite3': '^12.1.0' } }), { status: 200 });
    });
    try {
      const out = await send('push', {
        ref: 'refs/heads/main',
        after: 'feedbeef1234',
        repository: { full_name: 'acme/app', default_branch: 'main' },
        commits: [{ id: 'feedbeef1234', message: 'Bump better-sqlite3', url: 'u', modified: ['package.json'] }],
      });
      expect(out).toMatchObject({ action: 'no_reverts' });
      expect(out.detail).toContain(`may no longer apply: #${dead.id}`);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetched).toEqual(['https://raw.githubusercontent.com/acme/app/feedbeef1234/package.json']);
    expect(getDeadEnd(dead.id)!.stale_reason).toMatch(/better-sqlite3 \^11\.0\.0 → \^12\.1\.0/);
  });
});
