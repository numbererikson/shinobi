import { handleClaudeCodeHook, type ClaudeCodeHookInput } from '../services/hooks/claude-code.js';
import { deleteAllNotifications, deleteNotification, listNotifications, markAllNotificationsRead, unreadNotificationCount } from '../models/notifications.js';
import { serve, type ServerType } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { cwd, stderr, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { getPackageVersion } from '../lib/version.js';

import {
  createAuthMiddleware,
  dashboardTokenPath,
  isLoopbackHost,
  resolveDashboardToken,
  type AuthMiddlewareOptions,
  type TokenSource,
} from './auth.js';
import { listActivity } from '../models/activity.js';
import { getContext } from '../models/context.js';
import { deadEndWarnings, listDeadEnds } from '../models/dead_ends.js';
import { listDecisions, updateDecisionStatus, type DecisionStatus } from '../models/decisions.js';
import { getNote, listNotes, updateNote } from '../models/notes.js';
import { getLatestPlan, listPlanVersions } from '../models/plans.js';
import {
  archiveProject,
  createProject,
  deleteProject,
  getProject,
  listProjects,
  unarchiveProject,
  updateProject,
  type Priority,
  type Status,
} from '../models/projects.js';
import { listSubtasks, listUnfiledSubtasks, getSubtask, updateSubtask } from '../models/subtasks.js';
import { countSessions, projectRowCounts, unfiledCounts } from '../models/row_counts.js';
import { createAgentToken, listAgentTokens, revokeAgentToken } from '../models/agent_tokens.js';
import { getSession, getProjectTimeStats, getTaskTimeStats, listSessions } from '../models/sessions.js';
import { getProjectCostStats, getTaskCostStats } from '../models/session_costs.js';
import { costIngest } from '../commands/cost.js';
import { handleWebhook } from '../services/github/webhook.js';
import { listLinksForProject } from '../models/pr_links.js';
import { detectAvailableProvider } from '../services/embedding/detect.js';
import { listLoadedPlugins } from '../services/plugins/state.js';
import { listPluginPages, renderPluginPage, runPluginPageAction } from '../services/plugins/pages.js';
import { runPluginPushAction } from '../services/plugins/notify.js';
import { dismissProposal, installProposal, listProposals } from '../services/plugins/proposals.js';
import { addPluginWish, listPluginWishes, removePluginWish } from '../models/plugin_wishes.js';
import { startPluginScheduler } from '../services/plugins/schedules.js';
import { registerOAuthRoutes } from './oauth.js';
import { createRequestGuard } from './request-guard.js';
import { dashboardRecall } from './recall.js';
import { getGlobalConventions, setGlobalConventions } from '../models/global_context.js';
import {
  canSelfRestart,
  checkPluginUpdates,
  fetchCatalog,
  installFromUrl,
  listPluginFiles,
  removePluginFile,
  restartNeeded,
  updatePluginFile,
} from '../services/plugins/files.js';
import { DEVELOPMENT, knownModuleIds, listModules, moduleOfTool, setModuleEnabled } from '../services/modules.js';
import { allTools } from '../server/tools/registry.js';
import {
  flushTelemetry,
  getTelemetrySummary,
  isTelemetryEnabled,
  purgeOldTelemetry,
  trackEvent,
} from '../services/telemetry/client.js';
import { listSavedDigests, runDigest } from '../commands/digest.js';
import { startDigestScheduler } from '../services/digest/scheduler.js';
import { startBackupScheduler } from '../services/backup/watch.js';
import { startBriefScheduler } from '../services/brief/brief.js';
import { countDraftsByStatus, listDrafts } from '../models/decision_drafts.js';
import { forgetDecisionDraft, keepDecisionDraft, listLearned, scheduleLearnedPurge } from '../services/learned.js';
import { syncPull, syncPush } from '../commands/sync.js';
import { loadConfig } from '../lib/config.js';
import { addNote } from '../models/notes.js';
import { recordActivity } from '../models/activity.js';
import { createDraft } from '../models/decision_drafts.js';
import { extractDecisions } from '../services/extraction/decision-extractor.js';
import { transcribeAudio } from '../services/transcription/whisper.js';
import { createHash } from 'node:crypto';
import { envPath, KNOWN_SETTINGS, listRedactedSettings, writeEnvPatch } from './settings-store.js';
import {
  deleteSubscription,
  isDeviceId,
  isWebOrigin,
  listSubscriptions,
  upsertSubscription,
} from '../models/push_subscriptions.js';
import { confirmReceipt } from '../models/push_receipts.js';
import {
  cancelApproval,
  getApproval,
  listApprovals,
  respondToApproval,
  type ApprovalStatus,
} from '../models/approvals.js';
import { ensureVapidConfigured, sendPushToAll } from '../services/push/web-push.js';
import { registerMcpRoutes } from '../server/http.js';
import { initToolRuntime } from '../server/mcp.js';
import { scheduleEmbeddingMaintenance } from '../services/embedding/background.js';
import { reviewDeadEnd, type ReviewAction } from '../services/dead-ends/suggest.js';
import { clientKeyOf, createRateLimiter, mcpRateLimiter } from '../lib/rate-limit.js';
import { securityHeaders } from './security-headers.js';
import { cacheControl } from './cache-control.js';
import { limitBody } from './body-limit.js';

export interface StartDashboardOptions {
  port?: number;
  host?: string;
  /**
   * Override auth. When omitted, auth is auto-enabled for non-loopback hosts
   * and disabled for 127.0.0.1 / localhost / ::1.
   */
  auth?: AuthMiddlewareOptions;
  /**
   * Expose the MCP streamable HTTP endpoint at /mcp alongside the dashboard.
   * Defaults to SHINOBI_MCP_HTTP=on|true|1 (off otherwise). The endpoint
   * shares the dashboard auth middleware — remote binds get token auth
   * automatically.
   */
  mcp?: boolean;
}

const STATUS_VALUES = ['todo', 'in_progress', 'done'] as const;
const PRIORITY_VALUES = ['low', 'medium', 'high', 'urgent'] as const;
const DECISION_STATUS_VALUES = ['open', 'fix_now', 'fix_later', 'wontfix', 'fixed', 'false_positive'] as const;
/** The most notes and tasks the Unfiled page gets of each kind (newest first). */
const UNFILED_LIST_CAP = 200;

function isOneOf<T extends readonly string[]>(values: T, value: unknown): value is T[number] {
  return typeof value === 'string' && values.includes(value);
}

const __filename = fileURLToPath(import.meta.url);
const SPA_DIR = resolve(dirname(__filename), '..', '..', 'dist', 'dashboard-spa');
const SPA_INDEX_PATH = resolve(SPA_DIR, 'index.html');

let cachedSpaIndex: string | null = null;
function loadSpaIndex(): string | null {
  if (cachedSpaIndex !== null) return cachedSpaIndex;
  if (!existsSync(SPA_INDEX_PATH)) return null;
  cachedSpaIndex = readFileSync(SPA_INDEX_PATH, 'utf-8');
  return cachedSpaIndex;
}

export interface BuildAppOptions {
  mcp?: boolean;
  /**
   * The server has no authentication because it is bound to loopback, so it
   * answers only local requests (see request-guard.ts). Defaults to "auth is
   * off"; startDashboard passes false when the operator switched auth off on
   * purpose behind another auth layer.
   */
  localOnly?: boolean;
}

function buildApp(auth?: AuthMiddlewareOptions, opts?: BuildAppOptions): Hono {
  const app = new Hono();

  // Compress every compressible response (JSON, HTML, JS, CSS, SVG; never
  // text/event-stream; files under 1 KB stay as they are). Behind a tunnel the bytes cross the
  // server's upload link: a CDN compresses only at its own edge, so without
  // this a project snapshot or a plugin page full of SVG travels in full.
  // Registered first so it wraps every route, including /mcp.
  app.use('*', compress());

  // On every response, the refusals below included: the dashboard loads only
  // its own scripts, is never framed, and sends no referrer to other sites.
  app.use('*', securityHeaders());

  // And every response says who may keep a copy: a CDN in front must never
  // hold the service worker of the previous release or a file behind the sign-in.
  app.use('*', cacheControl());

  // Before anything else looks at the request: a rebound host name or a
  // cross-site form must never reach a route, with or without auth.
  const authEnabled = Boolean(auth?.enabled && auth.token);
  app.use('*', createRequestGuard({ localOnly: opts?.localOnly ?? !authEnabled, authEnabled }));

  // Routes anyone can reach read only small bodies. (Wrong tokens are counted
  // per client inside the auth middleware, on every path.)
  app.use('/auth/*', limitBody(16 * 1024));
  app.use('/oauth/*', limitBody(64 * 1024));
  app.use('/api/github/webhook', limitBody(5 * 1024 * 1024));
  app.use('/api/push/shown/*', limitBody(1024));
  if (opts?.mcp) {
    const mcpLimiter = mcpRateLimiter();
    app.use('/mcp', mcpLimiter.middleware);
    app.use('/mcp/*', mcpLimiter.middleware);
  }

  // OAuth for the remote /mcp endpoint: only meaningful when auth is on and
  // /mcp is served. Opt out with SHINOBI_OAUTH=off.
  const oauthEnv = (process.env['SHINOBI_OAUTH'] ?? '').toLowerCase();
  const oauth = Boolean(opts?.mcp && auth?.enabled && auth.token && !['off', 'false', '0'].includes(oauthEnv));

  if (auth?.enabled) {
    app.use('*', createAuthMiddleware({ ...auth, oauth }));
  }

  if (oauth && auth?.token) {
    registerOAuthRoutes(app, { dashboardToken: auth.token });
  } else {
    // The Settings page asks on every server; without OAuth there is nothing to list.
    app.get('/api/oauth/clients', (c) => c.json({ clients: [], enabled: false }));
  }

  if (opts?.mcp) {
    registerMcpRoutes(app);
  }

  // ---- Agent tokens: one per device or agent, for /mcp and the hook only ----
  // Managed with the dashboard token or a signed-in browser; an agent token
  // itself is refused here by the auth middleware, so it cannot mint another.

  app.get('/api/agent-tokens', (c) => c.json({ tokens: listAgentTokens() }));

  app.post('/api/agent-tokens', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
    if (!body || typeof body.name !== 'string') return c.json({ ok: false, error: 'name required' }, 400);
    try {
      const created = createAgentToken(body.name);
      recordActivity({ action_type: 'agent_token_created', action_details: created.record.name });
      return c.json(created, 201);
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.delete('/api/agent-tokens/:id', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id)) return c.json({ ok: false, error: 'invalid id' }, 400);
    const name = listAgentTokens().find((t) => t.id === id)?.name;
    if (!revokeAgentToken(id)) return c.json({ ok: false, error: 'not found' }, 404);
    recordActivity({ action_type: 'agent_token_revoked', action_details: name ?? `#${id}` });
    return c.json({ ok: true });
  });

  // Track dashboard hits (opt-in, no-op when SHINOBI_TELEMETRY=off).
  app.use('*', async (c, next) => {
    await next();
    if (!isTelemetryEnabled()) return;
    const path = new URL(c.req.url).pathname;
    if (path.startsWith('/assets/') || path === '/health' || path === '/sw.js' || path.startsWith('/icon-')) return;
    // Only the shape of the path is kept: every id, token or long segment
    // becomes ":id" (/projects/12/notes → /projects/:id/notes), so a usage
    // event never names a project, task, session or one-time token.
    const bucket = path
      .split('/')
      .map((segment) => (/^\d+$/.test(segment) || /^[0-9a-f-]{8,}$/i.test(segment) || segment.length > 32 ? ':id' : segment))
      .join('/');
    trackEvent('view_hit', { path: bucket, status: c.res.status });
  });

  // SPA static assets (Vite-built JS/CSS bundles).
  // serveStatic resolves `root`/`path` relative to process.cwd(), which breaks
  // when the dashboard is launched from any directory other than the package
  // root. Convert paths to be relative to the cwd at call time so assets load
  // regardless of where the user invoked `shinobi dashboard`.
  const relSpaDir = relative(cwd(), SPA_DIR).replace(/\\/g, '/') || '.';
  app.use('/assets/*', serveStatic({ root: relSpaDir }));
  app.use('/manifest.webmanifest', serveStatic({ path: `${relSpaDir}/manifest.webmanifest` }));
  app.use('/sw.js', serveStatic({ path: `${relSpaDir}/sw.js` }));
  app.use('/icon-192.svg', serveStatic({ path: `${relSpaDir}/icon-192.svg` }));
  app.use('/icon-192.png', serveStatic({ path: `${relSpaDir}/icon-192.png` }));
  app.use('/icon-512.png', serveStatic({ path: `${relSpaDir}/icon-512.png` }));
  app.use('/apple-touch-icon.png', serveStatic({ path: `${relSpaDir}/apple-touch-icon.png` }));

  // SPA serves all GET routes (/, /projects/:id, /projects/:id/<tab>, /sessions, /sessions/:id, ...).
  // The catch-all at the bottom handles them; specific JSON / API routes registered
  // below are matched before the catch-all.

  // What Shinobi learned and waits to be kept or forgotten, from every project.
  app.get('/api/learned', (c) => c.json(listLearned()));

  app.post('/api/decision-drafts/:id/approve', async (c) => {
    const id = Number(c.req.param('id'));
    let body: Record<string, unknown> = {};
    try {
      body = await c.req.json();
    } catch {
      // empty body is fine — use draft fields as-is
    }
    try {
      const result = await keepDecisionDraft(id, body);
      if (!result) return c.json({ ok: false, error: 'draft not found' }, 404);
      return c.json({ ok: true, decision_id: result.decisionId, draft: result.draft });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/decision-drafts/:id/reject', (c) => {
    const id = Number(c.req.param('id'));
    try {
      const draft = forgetDecisionDraft(id);
      if (!draft) return c.json({ ok: false, error: 'draft not found' }, 404);
      return c.json({ ok: true, draft });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // Dead ends needing a decision: confirm (optionally with the reason) or dismiss a
  // suggestion; still-applies or obsolete (with a reason) for one that may no longer apply.
  app.post('/api/dead-ends/:id/:action{confirm|dismiss|still-applies|obsolete}', async (c) => {
    const id = Number(c.req.param('id'));
    const action = c.req.param('action').replace('-', '_') as ReviewAction;
    let body: Record<string, unknown> = {};
    try {
      body = await c.req.json();
    } catch {
      // empty body: confirm as suggested
    }
    const text = (k: string): string | undefined => (typeof body[k] === 'string' && (body[k] as string).trim() ? (body[k] as string).trim() : undefined);
    const patch: { attempted_approach?: string; failure_reason?: string; reason?: string } = {};
    const approach = text('attempted_approach');
    const failure = text('failure_reason');
    const obsoleteReason = text('reason');
    if (approach) patch.attempted_approach = approach;
    if (failure) patch.failure_reason = failure;
    if (obsoleteReason) patch.reason = obsoleteReason;
    try {
      const result = await reviewDeadEnd(id, action, patch);
      return c.json({ ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: message }, message.includes('not found') ? 404 : 400);
    }
  });

  // The board changes a task's status; the Unfiled page gives a task a project.
  app.patch('/api/subtasks/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json<{ status?: unknown; project_id?: unknown }>();
    const patch: { status?: Status; project_id?: number } = {};
    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !isOneOf(STATUS_VALUES, body.status)) {
        return c.json({ ok: false, error: 'invalid status' }, 400);
      }
      patch.status = body.status as Status;
    }
    if (body.project_id !== undefined) {
      if (typeof body.project_id !== 'number' || !Number.isInteger(body.project_id) || !getProject(body.project_id)) {
        return c.json({ ok: false, error: 'unknown project' }, 400);
      }
      patch.project_id = body.project_id;
    }
    if (patch.status === undefined && patch.project_id === undefined) {
      return c.json({ ok: false, error: 'no recognized fields' }, 400);
    }
    const before = getSubtask(id);
    const updated = updateSubtask(id, patch);
    if (updated && before && patch.project_id !== undefined && before.project_id !== patch.project_id) {
      recordActivity({
        project_id: patch.project_id,
        action_type: 'update_subtask',
        action_details: `moved from ${before.project_id === null ? 'no project' : `project ${before.project_id}`}`,
        entity_type: 'subtask',
        entity_id: id,
      });
    }
    return c.json({ ok: updated !== null, subtask: updated });
  });

  // A note saved without a project (a voice note, a note an agent added
  // outside any project) gets one on the Unfiled page.
  app.patch('/api/notes/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json<{ project_id?: unknown }>();
    if (body.project_id === undefined) return c.json({ ok: false, error: 'no recognized fields' }, 400);
    if (typeof body.project_id !== 'number' || !Number.isInteger(body.project_id) || !getProject(body.project_id)) {
      return c.json({ ok: false, error: 'unknown project' }, 400);
    }
    const before = getNote(id);
    if (!before) return c.json({ ok: false, error: 'not found' }, 404);
    const note = updateNote(id, { project_id: body.project_id });
    if (before.project_id !== body.project_id) {
      recordActivity({
        project_id: body.project_id,
        action_type: 'update_note',
        action_details: `moved from ${before.project_id === null ? 'no project' : `project ${before.project_id}`}`,
        entity_type: 'note',
        entity_id: id,
      });
    }
    return c.json({ ok: true, note });
  });

  app.patch('/api/decisions/:id/status', async (c) => {
    const id = Number(c.req.param('id'));
    const body = (await c.req.json()) as { status?: string; fixed_in_commit_sha?: string };
    if (!body.status) return c.json({ ok: false, error: 'status required' }, 400);
    if (!isOneOf(DECISION_STATUS_VALUES, body.status)) {
      return c.json({ ok: false, error: 'invalid status' }, 400);
    }
    const updated = updateDecisionStatus(id, body.status as DecisionStatus, body.fixed_in_commit_sha);
    return c.json({ ok: updated !== null, decision: updated });
  });

  app.get('/api/projects', (c) => {
    const sort = c.req.query('sort');
    const includeArchived = c.req.query('include_archived') === 'true';
    const workspace = c.req.query('workspace');
    const opts: Parameters<typeof listProjects>[0] = { includeArchived };
    if (sort === 'active' || sort === 'priority' || sort === 'created') opts.sort = sort;
    if (workspace) opts.workspace = workspace;
    return c.json(listProjects(opts));
  });

  app.get('/api/conventions', (c) => c.json(getGlobalConventions()));

  app.put('/api/conventions', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { conventions?: unknown } | null;
    if (!body || (typeof body.conventions !== 'string' && body.conventions !== null)) {
      return c.json({ error: 'conventions must be a string' }, 400);
    }
    const updated = setGlobalConventions(body.conventions);
    recordActivity({
      action_type: 'update_conventions',
      action_details: updated.conventions ? `${updated.conventions.length} characters (dashboard)` : 'cleared (dashboard)',
    });
    return c.json(updated);
  });

  app.get('/api/recall', (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 8), 20);
    return c.json(dashboardRecall(c.req.query('q') ?? '', limit));
  });

  app.get('/api/projects/:id/snapshot', (c) => {
    const id = Number(c.req.param('id'));
    const project = getProject(id);
    if (!project) return c.json({ error: 'not found' }, 404);
    return c.json({
      project,
      subtasks: listSubtasks({ projectId: id }),
      decisions: listDecisions({ projectId: id, limit: 500 }),
      dead_ends: listDeadEnds({ projectId: id, limit: 500 }),
      dead_end_warnings: deadEndWarnings(id),
      notes: listNotes({ projectId: id, limit: 500 }),
      activity: listActivity({ projectId: id, limit: 500 }),
      sessions: listSessions(id, 500),
      // The lists above are cut at 500 rows; these are the project's real totals.
      counts: projectRowCounts(id),
      context: getContext(id),
      latest_plan: getLatestPlan(id),
      plan_history: listPlanVersions(id),
      draft_counts: countDraftsByStatus(id),
    });
  });

  app.get('/api/projects/:id/decision-drafts', (c) => {
    const id = Number(c.req.param('id'));
    const project = getProject(id);
    if (!project) return c.json({ error: 'not found' }, 404);
    return c.json({
      drafts: listDrafts({ projectId: id, limit: 500 }),
      counts: countDraftsByStatus(id),
    });
  });

  // Notes and tasks saved without a project (a voice note, a task an agent
  // created outside any project): no project page shows them.
  app.get('/api/unfiled', (c) =>
    c.json({
      notes: listNotes({ projectId: null, limit: UNFILED_LIST_CAP }),
      subtasks: listUnfiledSubtasks(UNFILED_LIST_CAP),
      counts: unfiledCounts(),
    }),
  );

  app.get('/api/unfiled/count', (c) => c.json(unfiledCounts()));

  app.get('/api/sessions', (c) => {
    const limit = Number(c.req.query('limit') ?? '200');
    return c.json(listSessions(undefined, limit));
  });

  // Registered before /api/sessions/:sessionId, which would take "count" for an id.
  app.get('/api/sessions/count', (c) => c.json({ total: countSessions() }));

  app.get('/api/sessions/:sessionId', (c) => {
    const sessionId = c.req.param('sessionId');
    const session = getSession(sessionId);
    if (!session) return c.json({ error: 'not found' }, 404);
    return c.json({
      session,
      activity: listActivity({ sessionId, limit: 500 }),
    });
  });

  // Health endpoint is intentionally unauthenticated for probes.
  app.get('/health', (c) => c.json({ ok: true, version: getPackageVersion() }));

  // What the page needs to know about this server before it draws itself.
  app.get('/api/session', (c) => c.json({ auth_enabled: authEnabled, version: getPackageVersion() }));

  app.post('/api/projects', async (c) => {
    const body = (await c.req.json()) as { title?: string };
    if (!body.title) return c.json({ error: 'title required' }, 400);
    const project = createProject({ title: body.title });
    return c.json({ project }, 201);
  });

  app.patch('/api/projects/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = (await c.req.json()) as Record<string, unknown>;
    if ('status' in body && !isOneOf(STATUS_VALUES, body['status'])) {
      return c.json({ ok: false, error: 'invalid status' }, 400);
    }
    if ('priority' in body && !isOneOf(PRIORITY_VALUES, body['priority'])) {
      return c.json({ ok: false, error: 'invalid priority' }, 400);
    }
    const updated = updateProject(id, body as { status?: Status; priority?: Priority });
    return c.json({ ok: updated !== null, project: updated });
  });

  app.post('/api/projects/:id/archive', (c) => {
    const id = Number(c.req.param('id'));
    return c.json({ project: archiveProject(id) });
  });

  app.post('/api/projects/:id/unarchive', (c) => {
    const id = Number(c.req.param('id'));
    return c.json({ project: unarchiveProject(id) });
  });

  app.delete('/api/projects/:id', (c) => {
    const id = Number(c.req.param('id'));
    return c.json({ deleted: deleteProject(id) });
  });

  app.get('/api/tasks/:id', (c) => {
    const id = Number(c.req.param('id'));
    const subtask = getSubtask(id);
    return subtask ? c.json({ subtask }) : c.json({ error: 'not found' }, 404);
  });

  // ---- Sync (cross-machine DB snapshot) ----

  app.get('/api/sync/status', (c) => {
    const config = loadConfig();
    return c.json({
      configured: Boolean(config.sync),
      sync: config.sync ?? null,
    });
  });

  app.post('/api/sync/push', async (c) => {
    try {
      const started = Date.now();
      await syncPush();
      const config = loadConfig();
      return c.json({
        ok: true,
        action: 'push',
        elapsed_ms: Date.now() - started,
        sync: config.sync ?? null,
      });
    } catch (err) {
      return c.json(
        { ok: false, action: 'push', error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  });

  app.post('/api/sync/pull', async (c) => {
    try {
      const started = Date.now();
      await syncPull();
      const config = loadConfig();
      return c.json({
        ok: true,
        action: 'pull',
        elapsed_ms: Date.now() - started,
        sync: config.sync ?? null,
      });
    } catch (err) {
      return c.json(
        { ok: false, action: 'pull', error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  });

  // ---- Voice capture: audio → Whisper → text + actions ----

  app.post('/api/audio/transcribe', async (c) => {
    try {
      const form = await c.req.formData();
      const file = form.get('audio');
      if (!(file instanceof File)) {
        return c.json({ ok: false, error: 'audio file required' }, 400);
      }
      const buf = Buffer.from(await file.arrayBuffer());
      const result = await transcribeAudio(buf, file.name || 'recording.webm', file.type || 'audio/webm');
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  });

  app.post('/api/voice/save-note', async (c) => {
    try {
      const body = (await c.req.json()) as { project_id?: number; text?: string; tags?: string[]; session_id?: string };
      if (!body.text || body.text.trim() === '') {
        return c.json({ ok: false, error: 'text required' }, 400);
      }
      const note = addNote({
        project_id: typeof body.project_id === 'number' ? body.project_id : null,
        body: body.text,
        tags: Array.isArray(body.tags) ? body.tags : ['voice'],
        claude_session_id: body.session_id ?? null,
      });
      recordActivity({
        project_id: note.project_id,
        session_id: note.claude_session_id,
        action_type: 'voice_note',
        action_details: body.text.slice(0, 200),
        entity_type: 'note',
        entity_id: note.id,
      });
      return c.json({ ok: true, note });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  });

  app.post('/api/voice/meeting/process', async (c) => {
    // One-shot meeting pipeline: upload audio → Whisper transcribe → save
    // as a note tagged "meeting" → run decision extractor → return all
    // draft IDs so the user can review on the project Drafts tab.
    try {
      const form = await c.req.formData();
      const file = form.get('audio');
      const projectIdRaw = form.get('project_id');
      const sessionId = form.get('session_id');
      const titleRaw = form.get('title');
      if (!(file instanceof File)) return c.json({ ok: false, error: 'audio file required' }, 400);
      const projectId = typeof projectIdRaw === 'string' && projectIdRaw.length > 0 ? Number(projectIdRaw) : null;
      if (projectId === null || !Number.isFinite(projectId)) {
        return c.json({ ok: false, error: 'project_id required' }, 400);
      }

      const buf = Buffer.from(await file.arrayBuffer());
      const sizeBytes = buf.length;
      const transcription = await transcribeAudio(buf, file.name || 'meeting.webm', file.type || 'audio/webm');
      const transcript = transcription.text;
      if (transcript.length === 0) {
        return c.json({ ok: false, error: 'whisper returned empty transcript' }, 502);
      }

      const title = typeof titleRaw === 'string' && titleRaw.length > 0 ? titleRaw : `Meeting ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
      const noteBody = `# ${title}\n\n${transcript}`;
      const note = addNote({
        project_id: projectId,
        body: noteBody,
        tags: ['meeting', 'voice'],
        claude_session_id: typeof sessionId === 'string' ? sessionId : null,
      });
      recordActivity({
        project_id: projectId,
        session_id: typeof sessionId === 'string' ? sessionId : null,
        action_type: 'meeting_transcribed',
        action_details: `${title} (${(sizeBytes / 1024 / 1024).toFixed(2)} MB, ${transcript.length} chars)`,
        entity_type: 'note',
        entity_id: note.id,
      });

      const extracted = await extractDecisions(transcript);
      const sourceHash = createHash('sha256').update(transcript).digest('hex').slice(0, 32);
      const draftIds = extracted.decisions.map((d) =>
        createDraft({
          project_id: projectId,
          session_id: typeof sessionId === 'string' ? sessionId : null,
          kind: d.kind,
          summary: d.summary,
          rationale: d.rationale,
          alternatives_considered: d.alternatives_considered,
          files_touched: d.files_touched,
          source: 'voice',
          extractor_model: `${extracted.provider}:${extracted.model}`,
          source_text_hash: sourceHash,
        }).id,
      );
      if (draftIds.length > 0) {
        recordActivity({
          project_id: projectId,
          session_id: typeof sessionId === 'string' ? sessionId : null,
          action_type: 'meeting_decisions_extracted',
          action_details: `${draftIds.length} draft(s) via ${extracted.provider}:${extracted.model}`,
          entity_type: 'project',
          entity_id: projectId,
        });
      }

      return c.json({
        ok: true,
        note_id: note.id,
        title,
        transcript_chars: transcript.length,
        audio_size_bytes: sizeBytes,
        audio_duration_seconds: transcription.duration_seconds,
        transcription_provider: transcription.provider,
        transcription_model: transcription.model,
        extractor_provider: extracted.provider,
        extractor_model: extracted.model,
        drafts_extracted: draftIds.length,
        draft_ids: draftIds,
      });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.post('/api/voice/extract-decisions', async (c) => {
    try {
      const body = (await c.req.json()) as { project_id?: number; text?: string; session_id?: string };
      if (!body.project_id || !body.text || body.text.trim() === '') {
        return c.json({ ok: false, error: 'project_id + text required' }, 400);
      }
      const result = await extractDecisions(body.text);
      const sourceHash = createHash('sha256').update(body.text).digest('hex').slice(0, 32);
      const persistedIds = result.decisions.map((d) =>
        createDraft({
          project_id: body.project_id!,
          session_id: body.session_id ?? null,
          kind: d.kind,
          summary: d.summary,
          rationale: d.rationale,
          alternatives_considered: d.alternatives_considered,
          files_touched: d.files_touched,
          source: 'voice',
          extractor_model: `${result.provider}:${result.model}`,
          source_text_hash: sourceHash,
        }).id,
      );
      recordActivity({
        project_id: body.project_id,
        session_id: body.session_id ?? null,
        action_type: 'voice_extract_decisions',
        action_details: `${persistedIds.length} draft(s) via ${result.provider}:${result.model}`,
        entity_type: 'project',
        entity_id: body.project_id,
      });
      return c.json({
        ok: true,
        provider: result.provider,
        model: result.model,
        drafts_extracted: result.decisions.length,
        persisted_draft_ids: persistedIds,
      });
    } catch (err) {
      return c.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500,
      );
    }
  });

  // ---- Web Push subscriptions ----

  app.get('/api/push/vapid-key', (c) => {
    try {
      const { publicKey } = ensureVapidConfigured();
      return c.json({ public_key: publicKey });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  app.get('/api/push/subscriptions', (c) => {
    // The encryption keys (p256dh, auth) stay on the server: the page only
    // needs to list and remove devices.
    return c.json(listSubscriptions().map(({ p256dh: _p256dh, auth: _auth, ...device }) => device));
  });

  app.post('/api/push/subscribe', async (c) => {
    let body: {
      endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown };
      device_label?: unknown;
      device_id?: unknown;
      replaces?: unknown;
      declarative?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
    const endpoint = text(body.endpoint, 2048);
    const p256dh = text(body.keys?.p256dh, 512);
    const auth = text(body.keys?.auth, 512);
    if (!endpoint || !p256dh || !auth) {
      return c.json({ ok: false, error: 'endpoint, keys.p256dh, keys.auth required' }, 400);
    }
    // Shinobi sends every notification to this address: a push service is always https.
    if (!/^https:\/\/[^\s/]+\//.test(endpoint)) return c.json({ ok: false, error: 'endpoint must be the https address of a push service' }, 400);
    // The dashboard says whether its browser shows pushes by itself; the
    // request's own Origin header is the address to open when one is tapped.
    const origin = c.req.header('Origin');
    const declarative = typeof body.declarative === 'boolean' ? { declarative_origin: body.declarative && isWebOrigin(origin) ? origin : null } : {};
    const { p256dh: _p256dh, auth: _auth, ...device } = upsertSubscription({
      endpoint,
      p256dh,
      auth,
      device_label: text(body.device_label, 120),
      user_agent: text(c.req.header('User-Agent'), 400),
      // The browser profile's own random id: its earlier entry is replaced.
      device_id: isDeviceId(body.device_id) ? body.device_id : null,
      // Sent by the service worker when the browser itself replaced the subscription.
      replaces: text(body.replaces, 2048),
      ...declarative,
    });
    return c.json({ ok: true, subscription: device });
  });

  // The service worker reports a notification it showed. No session is asked
  // for: the token came inside the push, which only that device can decrypt,
  // and it works once. Without this the server would only ever know that a
  // push service accepted the message, never that the device got it.
  const shownLimiter = createRateLimiter({ name: 'push receipt', windowMs: 60_000, max: 120 });
  app.post('/api/push/shown/:token', (c) => {
    if (!shownLimiter.consume(clientKeyOf(c))) return c.json({ ok: false, error: 'too many requests' }, 429);
    return confirmReceipt(c.req.param('token')) ? c.body(null, 204) : c.json({ ok: false, error: 'unknown or used token' }, 404);
  });

  app.delete('/api/push/subscriptions/:id', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ ok: false, error: 'invalid id' }, 400);
    const removed = deleteSubscription(id);
    return c.json({ ok: removed });
  });

  app.post('/api/push/test', async (c) => {
    try {
      const result = await sendPushToAll({
        title: 'Shinobi test push',
        body: 'If you can see this, web push is configured correctly.',
        tag: 'shinobi-test',
        url: '/push',
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // ---- Claude Code hooks: past failures injected without the agent asking ----

  app.post('/api/hooks/claude-code', async (c) => {
    let input: unknown;
    try {
      input = await c.req.json();
    } catch {
      return c.body(null, 204);
    }
    const out = input && typeof input === 'object' ? await handleClaudeCodeHook(input as ClaudeCodeHookInput) : null;
    return out ? c.json(out) : c.body(null, 204);
  });

  // ---- Inbox: every push the server sent ----

  app.get('/api/notifications', (c) => {
    const limit = Number(c.req.query('limit') ?? 100);
    return c.json({ notifications: listNotifications(limit), unread: unreadNotificationCount() });
  });

  app.post('/api/notifications/read', (c) => c.json({ ok: true, marked: markAllNotificationsRead() }));

  app.delete('/api/notifications/:id', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id)) return c.json({ ok: false, error: 'invalid id' }, 400);
    return c.json({ ok: deleteNotification(id) });
  });

  app.delete('/api/notifications', (c) => c.json({ ok: true, deleted: deleteAllNotifications() }));

  // ---- Approvals ----

  app.get('/api/approvals', (c) => {
    const statusParam = c.req.query('status');
    const validStatuses: ApprovalStatus[] = ['pending', 'responded', 'expired', 'cancelled'];
    const status = statusParam && validStatuses.includes(statusParam as ApprovalStatus)
      ? (statusParam as ApprovalStatus)
      : undefined;
    return c.json(listApprovals(status ? { status } : {}));
  });

  app.post('/api/approvals/:id/respond', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ ok: false, error: 'invalid id' }, 400);
    let body: { value?: string; note?: string; responded_by?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    if (!body.value) return c.json({ ok: false, error: 'value required' }, 400);
    const approval = getApproval(id);
    if (!approval) return c.json({ ok: false, error: 'not found' }, 404);
    if (approval.status !== 'pending') {
      return c.json({ ok: false, error: `already ${approval.status}` }, 409);
    }
    const updated = respondToApproval(id, {
      value: body.value,
      note: body.note ?? null,
      responded_by: body.responded_by ?? 'dashboard',
    });
    return c.json({ ok: true, approval: updated });
  });

  app.post('/api/approvals/:id/cancel', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ ok: false, error: 'invalid id' }, 400);
    const approval = getApproval(id);
    if (!approval) return c.json({ ok: false, error: 'not found' }, 404);
    if (approval.status !== 'pending') {
      return c.json({ ok: false, error: `already ${approval.status}` }, 409);
    }
    const updated = cancelApproval(id);
    return c.json({ ok: true, approval: updated });
  });

  // ---- Time stats (per subtask + per project) ----

  app.get('/api/tasks/:id/time-stats', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ error: 'invalid id' }, 400);
    return c.json(getTaskTimeStats(id));
  });

  app.get('/api/projects/:id/time-stats', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ error: 'invalid id' }, 400);
    return c.json(getProjectTimeStats(id));
  });

  // ---- Cost stats (AI token spend per subtask / project) ----

  app.get('/api/tasks/:id/cost-stats', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ error: 'invalid id' }, 400);
    return c.json(getTaskCostStats(id));
  });

  app.get('/api/projects/:id/cost-stats', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ error: 'invalid id' }, 400);
    return c.json(getProjectCostStats(id));
  });

  app.post('/api/cost/ingest', async (c) => {
    let body: { source?: string; since_hours?: number; project?: string } = {};
    try {
      body = await c.req.json();
    } catch {
      // optional body
    }
    const result = costIngest({
      ...(body.source !== undefined ? { source: body.source } : {}),
      ...(body.since_hours !== undefined ? { sinceHours: body.since_hours } : {}),
      ...(body.project !== undefined ? { projectFilter: body.project } : {}),
      quiet: true,
    });
    return c.json({ ok: true, ...result });
  });

  // ---- Plugins loaded by this process ----

  app.get('/api/plugins', (c) => c.json({ loaded: listLoadedPlugins() }));

  // ---- Modules (Settings → Modules) ----

  app.get('/api/modules', (c) =>
    c.json({ modules: listModules(allTools().filter((t) => moduleOfTool(t.name) === DEVELOPMENT).length) }),
  );

  app.post('/api/modules/toggle', async (c) => {
    let body: { id?: unknown; enabled?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    if (typeof body.id !== 'string' || typeof body.enabled !== 'boolean') {
      return c.json({ ok: false, error: 'id (string) and enabled (boolean) required' }, 400);
    }
    if (!knownModuleIds().includes(body.id)) return c.json({ ok: false, error: 'unknown module' }, 404);
    setModuleEnabled(body.id, body.enabled);
    return c.json({ ok: true, modules: listModules(allTools().filter((t) => moduleOfTool(t.name) === DEVELOPMENT).length) });
  });

  // ---- Plugin pages (sidebar → Apps) ----

  app.get('/api/plugin-pages', (c) => c.json({ pages: listPluginPages() }));

  app.get('/api/plugin-pages/:id', async (c) => {
    const page = await renderPluginPage(c.req.param('id'));
    if (!page) return c.json({ error: 'page not found' }, 404);
    return c.json(page);
  });

  app.post('/api/plugin-pages/:id/action', async (c) => {
    let body: { tool?: unknown; args?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    if (typeof body.tool !== 'string') return c.json({ ok: false, error: 'tool required' }, 400);
    const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? (body.args as Record<string, unknown>) : {};
    const r = await runPluginPageAction(c.req.param('id'), body.tool, args);
    switch (r.status) {
      case 'not_found':
        return c.json({ ok: false, error: 'page not found' }, 404);
      case 'forbidden':
        return c.json({ ok: false, error: r.error }, 403);
      case 'failed':
        return c.json({ ok: false, error: r.error, page: r.page });
      default:
        return c.json({ ok: true, result: r.result, page: r.page });
    }
  });

  // A button on a plugin push notification: the service worker sends only the
  // one-time token; the server maps it to the plugin's own tool.
  app.post('/api/plugin-actions/:token', async (c) => {
    const r = await runPluginPushAction(c.req.param('token'));
    switch (r.status) {
      case 'not_found':
        return c.json({ ok: false, error: 'action not found, used or expired' }, 404);
      case 'forbidden':
        return c.json({ ok: false, error: r.error }, 403);
      case 'failed':
        // Not 2xx: the service worker tells the owner when a notification button did nothing.
        return c.json({ ok: false, error: r.error }, 500);
      default:
        return c.json({ ok: true, result: r.result });
    }
  });

  // ---- Single-file plugins: install from URL / catalog, update, remove, restart ----

  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  app.get('/api/plugins/files', (c) =>
    c.json({ files: listPluginFiles(), restart_needed: restartNeeded(), can_restart: canSelfRestart() }),
  );

  app.get('/api/plugins/catalog', async (c) => {
    try {
      return c.json({ plugins: await fetchCatalog() });
    } catch (err) {
      return c.json({ plugins: [], error: errorText(err) });
    }
  });

  app.post('/api/plugins/install-url', async (c) => {
    let body: { url?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    if (typeof body.url !== 'string') return c.json({ ok: false, error: 'url required' }, 400);
    try {
      return c.json({ ok: true, file: await installFromUrl(body.url), restart_needed: true });
    } catch (err) {
      return c.json({ ok: false, error: errorText(err) }, 400);
    }
  });

  app.get('/api/plugins/updates', async (c) => c.json({ updates: await checkPluginUpdates() }));

  app.post('/api/plugins/update', async (c) => {
    let body: { file?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    if (typeof body.file !== 'string') return c.json({ ok: false, error: 'file required' }, 400);
    try {
      return c.json({ ok: true, file: await updatePluginFile(body.file), restart_needed: true });
    } catch (err) {
      return c.json({ ok: false, error: errorText(err) }, 400);
    }
  });

  app.delete('/api/plugins/files/:file', (c) => {
    try {
      return c.json({ ok: true, removed: removePluginFile(c.req.param('file')), restart_needed: true });
    } catch (err) {
      return c.json({ ok: false, error: errorText(err) }, 400);
    }
  });

  // Plugins the owner wished for, and those an agent wrote (propose_plugin).
  // Behind the dashboard's own sign-in: an agent token cannot read, install or
  // dismiss one, nor wish for one.
  app.get('/api/plugins/proposals', (c) => c.json({ proposals: listProposals(), wishes: listPluginWishes() }));

  app.post('/api/plugins/wishes', async (c) => {
    let body: { wish?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    if (typeof body.wish !== 'string') return c.json({ ok: false, error: 'wish required' }, 400);
    try {
      return c.json({ ok: true, wish: addPluginWish(body.wish) });
    } catch (err) {
      return c.json({ ok: false, error: errorText(err) }, 400);
    }
  });

  app.delete('/api/plugins/wishes/:id', (c) => {
    removePluginWish(Number(c.req.param('id')));
    return c.json({ ok: true });
  });

  app.post('/api/plugins/proposals/:id/install', async (c) => {
    let body: { sha256?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    // The hash of the code the page showed: what is installed is what was read.
    if (typeof body.sha256 !== 'string') return c.json({ ok: false, error: 'sha256 required' }, 400);
    try {
      const file = installProposal(Number(c.req.param('id')), body.sha256);
      recordActivity({ action_type: 'plugin_installed', action_details: file.file });
      return c.json({ ok: true, file, restart_needed: true });
    } catch (err) {
      return c.json({ ok: false, error: errorText(err) }, 409);
    }
  });

  app.delete('/api/plugins/proposals/:id', (c) => {
    const dismissed = dismissProposal(Number(c.req.param('id')));
    if (dismissed) recordActivity({ action_type: 'plugin_dismissed', action_details: dismissed.file });
    return c.json({ ok: true });
  });

  // Exit and let the container's restart policy start a fresh process, which
  // (re)loads plugins. Only offered where a supervisor brings us back.
  app.post('/api/system/restart', (c) => {
    if (!canSelfRestart()) return c.json({ ok: false, error: 'not running under Docker: restart Shinobi yourself' }, 409);
    setTimeout(() => process.exit(0), 300);
    return c.json({ ok: true, restarting: true });
  });

  // ---- Weekly digest ----

  app.get('/api/digests', (c) => {
    return c.json({ files: listSavedDigests() });
  });

  app.post('/api/digests/generate', async (c) => {
    let body: { workspace?: string; since?: string; until?: string; no_write?: boolean; telegram?: boolean } = {};
    try {
      body = await c.req.json();
    } catch {
      // optional body
    }
    const opts: Parameters<typeof runDigest>[0] = { quiet: true };
    if (body.workspace !== undefined) opts.workspace = body.workspace;
    if (body.since !== undefined) opts.sinceIso = body.since;
    if (body.until !== undefined) opts.untilIso = body.until;
    if (body.no_write !== undefined) opts.noWrite = body.no_write;
    if (body.telegram !== undefined) opts.telegram = body.telegram;
    try {
      const r = await runDigest(opts);
      return c.json({ ok: true, ...r });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // ---- Telemetry (opt-in, anonymous) ----

  app.get('/api/telemetry/summary', (c) => {
    return c.json(getTelemetrySummary());
  });

  app.post('/api/telemetry/flush', async (c) => {
    const result = await flushTelemetry();
    return c.json(result, result.ok ? 200 : 502);
  });

  // ---- Embedding provider auto-detection ----

  app.get('/api/embedding/detect', async (c) => {
    try {
      const result = await detectAvailableProvider();
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // ---- GitHub webhook + PR links ----

  app.post('/api/github/webhook', async (c) => {
    const event = c.req.header('X-GitHub-Event') ?? '';
    const delivery = c.req.header('X-GitHub-Delivery') ?? '';
    const signature = c.req.header('X-Hub-Signature-256') ?? null;
    const raw = await c.req.arrayBuffer();
    const body = Buffer.from(raw);
    // Verified before it is parsed: see handleWebhook.
    const outcome = await handleWebhook({ event, delivery, signature, body });
    return c.json(outcome, outcome.status as 200 | 400 | 401 | 503);
  });

  app.get('/api/projects/:id/pr-links', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isFinite(id)) return c.json({ error: 'invalid id' }, 400);
    return c.json(listLinksForProject(id));
  });

  // ---- Settings (~/.shinobi/.env CRUD) ----

  app.get('/api/settings', (c) => {
    return c.json({
      specs: KNOWN_SETTINGS,
      values: listRedactedSettings(),
      env_path: envPath(),
    });
  });

  app.post('/api/settings', async (c) => {
    let body: { patch?: Record<string, string | null | undefined> };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'invalid JSON body' }, 400);
    }
    if (!body.patch || typeof body.patch !== 'object') {
      return c.json({ ok: false, error: 'patch object required' }, 400);
    }
    try {
      const result = writeEnvPatch(body.patch);
      return c.json({ ok: true, ...result, values: listRedactedSettings() });
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // SPA fallback: any GET that didn't match an earlier route serves the
  // React SPA's index.html. React Router takes over client-side routing.
  // Skips /api/* (would already 404 via Hono, but be explicit).
  app.get('*', (c) => {
    const path = c.req.path;
    if (path.startsWith('/api/') || path.startsWith('/assets/')) {
      return c.notFound();
    }
    const spa = loadSpaIndex();
    if (spa) return c.html(spa);
    return c.text('SPA not built yet — run `npm run build:spa`', 503);
  });

  return app;
}

export async function startDashboard(options: StartDashboardOptions = {}): Promise<ServerType> {
  const port = options.port ?? Number(process.env['SHINOBI_DASHBOARD_PORT'] ?? 8765);
  const host = options.host ?? process.env['SHINOBI_DASHBOARD_HOST'] ?? '127.0.0.1';

  // Auth resolution order:
  //   1. Explicit options.auth wins (used by tests + programmatic embedders).
  //   2. SHINOBI_DASHBOARD_AUTH=off → force off (use ONLY when fronted by
  //      another auth layer, e.g. Cloudflare Access).
  //   3. SHINOBI_DASHBOARD_AUTH=on OR SHINOBI_DASHBOARD_TOKEN set → force on
  //      (needed when fronted by a tunnel that still hits loopback).
  //   4. Loopback bind → off; non-loopback → on.
  let auth: AuthMiddlewareOptions;
  let tokenSource: TokenSource | null = null;
  const authEnv = (process.env['SHINOBI_DASHBOARD_AUTH'] ?? '').toLowerCase();
  const hasTokenEnv = (process.env['SHINOBI_DASHBOARD_TOKEN'] ?? '').length > 0;
  // Auth switched off on purpose: something in front (Cloudflare Access, a VPN)
  // authenticates, so requests legitimately arrive through a proxy.
  const forcedOff = !options.auth && (authEnv === 'off' || authEnv === 'false' || authEnv === '0');
  if (options.auth) {
    auth = options.auth;
  } else if (forcedOff) {
    auth = { enabled: false, token: null };
  } else if (authEnv === 'on' || authEnv === 'true' || authEnv === '1' || hasTokenEnv) {
    const resolved = resolveDashboardToken();
    tokenSource = resolved.source;
    auth = { enabled: true, token: resolved.token };
  } else if (isLoopbackHost(host)) {
    auth = { enabled: false, token: null };
  } else {
    const resolved = resolveDashboardToken();
    tokenSource = resolved.source;
    auth = { enabled: true, token: resolved.token };
  }

  const mcpEnv = (process.env['SHINOBI_MCP_HTTP'] ?? '').toLowerCase();
  const mcp = options.mcp ?? (mcpEnv === 'on' || mcpEnv === 'true' || mcpEnv === '1');
  if (mcp) {
    // Tools need migrations + registry + plugins before the first /mcp call.
    await initToolRuntime();
  }

  const app = buildApp(auth, { mcp, ...(forcedOff ? { localOnly: false } : {}) });
  // Keep the standard global Request/Response. By default the Node adapter
  // swaps in its own lighter classes, and then `fetch()` results are no longer
  // `instanceof Response` for other code in the process: transformers.js
  // stopped caching downloaded models, so the built-in embeddings never loaded.
  const server = serve({ fetch: app.fetch, port, hostname: host, overrideGlobalObjects: false });
  stdout.write(`shinobi dashboard: listening on http://${host}:${port}\n`);
  if (mcp) {
    stdout.write(`shinobi mcp: streamable HTTP endpoint at http://${host}:${port}/mcp\n`);
  }
  if (auth.enabled && auth.token) {
    const reason = isLoopbackHost(host) ? 'forced via env' : 'non-loopback bind';
    stdout.write(`shinobi dashboard: auth ON (${reason})\n`);
    stdout.write(tokenSource === 'env' ? `  token: the value of SHINOBI_DASHBOARD_TOKEN\n` : `  token file: ${dashboardTokenPath()}\n`);
    stdout.write(`  sign in at: http://${host}:${port}/ with that token (it is never printed)\n`);
  } else if (forcedOff) {
    stdout.write(`shinobi dashboard: auth OFF (SHINOBI_DASHBOARD_AUTH=off): every request is trusted, keep an authenticating proxy in front\n`);
  } else {
    stdout.write(`shinobi dashboard: auth OFF (loopback bind): answers only requests made to localhost on this machine\n`);
  }
  stderr.write(`shinobi dashboard: ready\n`);

  // Warm the embedding model and embed rows it has not seen (no-op without a provider).
  scheduleEmbeddingMaintenance({ warm: true });
  // Proposed decisions and suggested dead ends nobody reviewed in 30 days go away.
  scheduleLearnedPurge();
  // Usage events (only recorded when the owner switched telemetry on) are kept for 90 days.
  if (isTelemetryEnabled()) purgeOldTelemetry();

  // Best-effort: kick off the weekly digest scheduler (no-op when
  // SHINOBI_DIGEST_AUTO is unset/off).
  try {
    startDigestScheduler();
  } catch (err) {
    stderr.write(`digest scheduler: start failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }

  // Nightly `sync push` + push alerts when a backup fails or goes stale.
  try {
    startBackupScheduler();
  } catch (err) {
    stderr.write(`backup scheduler: start failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }

  // Plugin schedules tick only here — the one long-lived process that loads
  // plugins. stdio MCP processes register schedules but never run them.
  if (mcp) {
    startPluginScheduler();
    // The morning brief reads plugin sections, so it runs where plugins load.
    startBriefScheduler();
  }

  return server;
}

export { buildApp };
