// GitHub webhook handler. Validates HMAC-SHA256 (X-Hub-Signature-256),
// dispatches by X-GitHub-Event header, and updates pr_links + subtasks
// + decisions accordingly. PRs closed without merging and reverts on the
// default branch become dead-end suggestions.
//
// The signature proves a delivery comes from GitHub, not who wrote the text in
// it: on a public repository anyone can open a pull request or comment on one.
// Text that ends up in front of agents (a decision, a dead-end suggestion, a
// task link) is therefore taken only from people with write access to the
// repository (author_association OWNER / MEMBER / COLLABORATOR). A push to the
// default branch already requires that access.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { recordActivity } from '../../models/activity.js';
import { logDecision } from '../../models/decisions.js';
import { getByRepoPr, markPrState, upsertPrLink } from '../../models/pr_links.js';
import { learnProjectRepo, normalizeRepo, projectForRepo } from '../../models/project_repos.js';
import { getSubtask, updateSubtask } from '../../models/subtasks.js';
import { checkPushForStaleness } from '../dead-ends/staleness.js';
import { recordSuggestion, withdrawSuggestionFor } from '../dead-ends/suggest.js';
import { readEnvFile } from '../../dashboard/settings-store.js';

const TAG_RE = /\[SHI-(\d+)\]/i;
const DECISION_RE = /\/shinobi\s+decision\s+([a-zA-Z_-]+)\s*:\s*([\s\S]+)/i;

export interface WebhookContext {
  event: string;
  delivery: string;
  signature: string | null;
  /** Raw request body: verified first, parsed only after the signature holds. */
  body: Buffer;
}

/** GitHub's author_association values that mean write access to the repository. */
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MAX_EVIDENCE_CHARS = 2000;
const MAX_RATIONALE_CHARS = 4000;

export function isTrustedAuthor(association: string | null | undefined): boolean {
  return typeof association === 'string' && TRUSTED_ASSOCIATIONS.has(association.toUpperCase());
}

function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export interface WebhookOutcome {
  ok: boolean;
  status: number;
  action?: string;
  detail?: string;
  error?: string;
}

function readSecret(): string | null {
  const env = readEnvFile().values;
  return env['SHINOBI_GITHUB_WEBHOOK_SECRET'] ?? process.env['SHINOBI_GITHUB_WEBHOOK_SECRET'] ?? null;
}

export function verifySignature(secret: string, body: Buffer, signatureHeader: string | null): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const provided = signatureHeader.slice('sha256='.length);
  const computed = createHmac('sha256', secret).update(body).digest('hex');
  const a = Buffer.from(provided, 'utf-8');
  const b = Buffer.from(computed, 'utf-8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractSubtaskTag(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = TAG_RE.exec(text);
  return m ? Number(m[1]) : null;
}

interface Sender {
  login: string;
  /** 'User' | 'Bot' | 'Organization' */
  type?: string;
}

interface PullRequestPayload {
  action: string;
  pull_request: {
    number: number;
    title: string;
    body: string | null;
    html_url: string;
    state: string;
    merged: boolean;
    closed_at: string | null;
    merged_at: string | null;
    /** The PR author's relation to the repository. */
    author_association?: string;
    user?: Sender;
  };
  repository: { full_name: string };
  sender?: Sender;
}

interface IssueCommentPayload {
  action: string;
  comment: { body: string; html_url: string; user: { login: string }; author_association?: string };
  issue: { number: number; pull_request?: { html_url: string } };
  repository: { full_name: string };
}

interface PushPayload {
  ref: string;
  /** The commit the branch points to after the push. */
  after?: string;
  repository: { full_name: string; default_branch?: string };
  commits?: { id: string; message: string; url: string; added?: string[]; modified?: string[]; removed?: string[] }[];
  sender?: Sender;
}

export async function handleWebhook(ctx: WebhookContext): Promise<WebhookOutcome> {
  const secret = readSecret();
  if (!secret) {
    return { ok: false, status: 503, error: 'SHINOBI_GITHUB_WEBHOOK_SECRET not configured' };
  }
  if (!verifySignature(secret, ctx.body, ctx.signature)) {
    return { ok: false, status: 401, error: 'invalid signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(ctx.body.toString('utf-8'));
  } catch {
    return { ok: false, status: 400, error: 'invalid JSON body' };
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false, status: 400, error: 'invalid JSON body' };

  if (ctx.event === 'ping') return { ok: true, status: 200, action: 'pong' };
  if (ctx.event === 'pull_request') return handlePullRequest(parsed as PullRequestPayload);
  if (ctx.event === 'issue_comment') return handleIssueComment(parsed as IssueCommentPayload);
  if (ctx.event === 'push') return handlePush(parsed as PushPayload);

  return { ok: true, status: 200, action: 'ignored', detail: `event=${ctx.event}` };
}

/** The project an event belongs to: a [SHI-N] tag wins, then the repository's mapping. */
function projectFor(repo: string, tag: number | null): number | null {
  if (tag !== null) {
    const projectId = getSubtask(tag)?.project_id;
    if (projectId) return projectId;
  }
  return projectForRepo(repo);
}

const isBot = (sender: Sender | undefined): boolean => sender?.type === 'Bot' || (sender?.login ?? '').endsWith('[bot]');
/** Dependabot's own PRs carry generated text; closing one unmerged is still a signal worth suggesting. */
const isDependabotPr = (author: Sender | undefined): boolean => author?.type === 'Bot' && author.login === 'dependabot[bot]';
const prRef = (repo: string, n: number): string => `github_pr:${normalizeRepo(repo)}#${n}`;

async function handlePullRequest(payload: PullRequestPayload): Promise<WebhookOutcome> {
  const pr = payload.pull_request;
  const repo = payload.repository.full_name;
  const trusted = isTrustedAuthor(pr.author_association);
  // An outsider's PR must not link itself to a task, map the repository to a
  // project, or put its title and body in front of agents as a "past failure".
  if (!trusted && !isDependabotPr(pr.user)) {
    return { ok: true, status: 200, action: 'ignored_untrusted_author', detail: `${repo}#${pr.number}` };
  }
  // Only a trusted author's [SHI-N] tag counts: it decides which project is written to.
  const tag = trusted ? (extractSubtaskTag(pr.title) ?? extractSubtaskTag(pr.body) ?? null) : null;

  if (payload.action === 'reopened') {
    // Closed without merging was not the end after all.
    withdrawSuggestionFor(prRef(repo, pr.number), projectFor(repo, tag));
  }

  if (payload.action === 'opened' || payload.action === 'reopened' || payload.action === 'edited') {
    if (!tag) return { ok: true, status: 200, action: 'no_tag' };
    const subtask = getSubtask(tag);
    if (!subtask) return { ok: true, status: 200, action: 'subtask_not_found', detail: `[SHI-${tag}]` };
    if (subtask.project_id) learnProjectRepo(repo, subtask.project_id);
    upsertPrLink({
      subtask_id: tag,
      project_id: subtask.project_id ?? null,
      repo,
      pr_number: pr.number,
      pr_url: pr.html_url,
      title: pr.title,
      state: 'open',
    });
    recordActivity({
      project_id: subtask.project_id ?? null,
      session_id: null,
      action_type: 'pr_opened',
      action_details: `${repo}#${pr.number}: ${pr.title}`,
      entity_type: 'pull_request',
      entity_id: pr.number,
      ref_url: pr.html_url,
    });
    return { ok: true, status: 200, action: 'linked', detail: `[SHI-${tag}] ↔ ${repo}#${pr.number}` };
  }

  if (payload.action === 'closed') {
    const newState: 'merged' | 'closed' = pr.merged ? 'merged' : 'closed';
    const link = markPrState({
      repo,
      pr_number: pr.number,
      state: newState,
      closed_at: pr.closed_at,
      merged_at: pr.merged_at,
    });
    if (newState === 'merged') {
      if (!link) return { ok: true, status: 200, action: 'unknown_pr' };
      // Auto-complete the linked subtask.
      updateSubtask(link.subtask_id, { status: 'done' });
      recordActivity({
        project_id: link.project_id,
        session_id: null,
        action_type: 'subtask_auto_completed',
        action_details: `merged ${repo}#${pr.number}: ${pr.title}`,
        entity_type: 'subtask',
        entity_id: link.subtask_id,
        ref_url: pr.html_url,
      });
      return { ok: true, status: 200, action: 'auto_completed', detail: `subtask #${link.subtask_id} → done` };
    }

    const projectId = link?.project_id ?? projectFor(repo, tag);
    if (link) {
      recordActivity({
        project_id: link.project_id,
        session_id: null,
        action_type: 'pr_closed_without_merge',
        action_details: `closed without merge: ${repo}#${pr.number}`,
        entity_type: 'pull_request',
        entity_id: pr.number,
        ref_url: pr.html_url,
      });
    }
    // A bot closing its own PR (Dependabot superseding a bump) is housekeeping, not a failure.
    if (isBot(payload.sender)) return { ok: true, status: 200, action: 'closed_no_merge', detail: 'closed by a bot: no suggestion' };
    if (projectId === null) return { ok: true, status: 200, action: 'closed_no_merge', detail: `no project for ${repo}: map it with update_project(repos)` };
    const { dead, created } = await recordSuggestion({
      project_id: projectId,
      attempted_approach: pr.title,
      failure_reason: `Pull request ${repo}#${pr.number} was closed without merging. Confirm it with the reason it failed, or dismiss it.`,
      evidence: pr.body ? cap(`PR body:\n${pr.body}`, MAX_EVIDENCE_CHARS) : null,
      evidence_url: pr.html_url,
      source: 'github_pr',
      source_ref: prRef(repo, pr.number),
    });
    return { ok: true, status: 200, action: created ? 'dead_end_suggested' : 'closed_no_merge', detail: `dead end #${dead.id}` };
  }

  return { ok: true, status: 200, action: 'ignored_pr_action', detail: payload.action };
}

const REVERT_RE = /^Revert "(.+)"\s*$/m;

/**
 * A revert on the default branch means a change did not work out: each one
 * becomes a suggestion (the reverted commit's subject as the approach).
 * Reverts of reverts and other branches are left alone.
 */
async function handlePush(payload: PushPayload): Promise<WebhookOutcome> {
  const repo = payload.repository.full_name;
  const branch = payload.repository.default_branch ?? 'main';
  if (payload.ref !== `refs/heads/${branch}`) return { ok: true, status: 200, action: 'ignored_branch', detail: payload.ref };
  const projectId = projectForRepo(repo);
  if (projectId === null) return { ok: true, status: 200, action: 'no_project', detail: `map ${repo} with update_project(repos)` };
  const commits = payload.commits ?? [];

  // Dead ends whose recorded dependencies or files this push changed.
  const staleness = payload.after
    ? await checkPushForStaleness({ repo, projectId, sha: payload.after, commits })
    : { stale: [], touched: [], manifests: [] };
  const staleNote = staleness.stale.length ? `; may no longer apply: ${staleness.stale.map((id) => `#${id}`).join(', ')}` : '';

  const reverts = commits.flatMap((c) => {
    const subject = c.message.split('\n')[0] ?? '';
    const m = REVERT_RE.exec(subject);
    return m && !m[1]!.startsWith('Revert "') ? [{ commit: c, reverted: m[1]! }] : [];
  });
  if (reverts.length === 0) return { ok: true, status: 200, action: 'no_reverts', detail: `stale check: ${staleness.manifests.length} manifest(s) read${staleNote}` };
  const ids: number[] = [];
  for (const { commit, reverted } of reverts) {
    const { dead } = await recordSuggestion({
      project_id: projectId,
      attempted_approach: reverted,
      failure_reason: `Reverted in ${commit.id.slice(0, 7)} on ${branch}. Confirm it with the reason it failed, or dismiss it.`,
      evidence: cap(`Revert commit message:\n${commit.message}`, MAX_EVIDENCE_CHARS),
      evidence_url: commit.url,
      source: 'git_revert',
      source_ref: `git_revert:${normalizeRepo(repo)}@${commit.id}`,
    });
    ids.push(dead.id);
  }
  return { ok: true, status: 200, action: 'dead_ends_suggested', detail: `${ids.map((id) => `#${id}`).join(', ')}${staleNote}` };
}

function handleIssueComment(payload: IssueCommentPayload): WebhookOutcome {
  if (payload.action !== 'created') return { ok: true, status: 200, action: 'ignored_comment_action' };
  if (!payload.issue.pull_request) return { ok: true, status: 200, action: 'comment_on_issue_not_pr' };
  // Anyone can comment on a public repository's pull request; a decision is
  // logged only for a commenter with write access.
  if (!isTrustedAuthor(payload.comment.author_association)) {
    return { ok: true, status: 200, action: 'ignored_untrusted_author' };
  }

  const match = DECISION_RE.exec(payload.comment.body);
  if (!match) return { ok: true, status: 200, action: 'no_decision_syntax' };

  const kind = match[1]!.toLowerCase();
  const body = match[2]!.trim();

  const repo = payload.repository.full_name;
  const link = getByRepoPr(repo, payload.issue.number);
  if (!link) return { ok: true, status: 200, action: 'no_linked_pr' };
  if (link.project_id === null) return { ok: true, status: 200, action: 'pr_has_no_project' };

  const validKinds = ['architecture', 'library', 'pattern', 'tradeoff', 'workaround', 'other'] as const;
  const normalizedKind: (typeof validKinds)[number] = (validKinds as readonly string[]).includes(kind)
    ? (kind as (typeof validKinds)[number])
    : 'other';

  const summary = body.split('\n')[0]!.slice(0, 200);
  const rationale = cap(body.length > summary.length ? body : summary, MAX_RATIONALE_CHARS);
  const decision = logDecision({
    project_id: link.project_id,
    subtask_id: link.subtask_id,
    summary,
    rationale,
    kind: normalizedKind,
  });
  recordActivity({
    project_id: link.project_id,
    session_id: null,
    action_type: 'decision_from_pr_comment',
    action_details: `${repo}#${link.pr_number} by ${payload.comment.user.login}: ${summary.slice(0, 120)}`,
    entity_type: 'decision',
    entity_id: decision.id,
    ref_url: payload.comment.html_url,
  });
  return { ok: true, status: 200, action: 'decision_logged', detail: `decision #${decision.id} (${normalizedKind})` };
}
