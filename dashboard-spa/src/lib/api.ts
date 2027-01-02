import type {
  ActivityRow,
  Decision,
  DecisionDraft,
  DecisionStatus,
  DraftCounts,
  Plan,
  PlanVersion,
  Project,
  Session,
  Subtask,
  SyncActionResponse,
  SyncStatusResponse,
  Context as ContextRow,
  DeadEnd,
  Learned,
  Note,
} from './types';

/** A request the server answered with an error, or could not be reached at all (status 0). */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** Text of anything thrown, for showing to the user. Never an object printed as "[object Object]". */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return textOf(e) ?? 'Something went wrong.';
}

let redirectingToSignin = false;

/** The session ended (cookie expired or token rotated): go to the sign-in form and come back here. */
function redirectToSignin(): void {
  if (redirectingToSignin) return;
  redirectingToSignin = true;
  const here = window.location.pathname + window.location.search;
  window.location.assign(`/auth/signin?next=${encodeURIComponent(here)}`);
}

/**
 * One field of an error body as text: a string as it is, `{ message: "..." }`
 * unwrapped. Anything else gives nothing, so an object never reaches the screen
 * as "[object Object]".
 */
function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() !== '' ? value.trim() : null;
  if (value && typeof value === 'object') {
    const inner = (value as { message?: unknown }).message;
    if (typeof inner === 'string' && inner.trim() !== '') return inner.trim();
  }
  return null;
}

/**
 * The server's own words for a failed request, else a short generic line.
 * `error` is the sentence to show in most answers ("draft not found"). Where
 * the server puts a bare code there and the sentence in `message`
 * (`{ error: "forbidden", message: "An agent token works on /mcp ..." }`),
 * the message is shown.
 */
function failureMessage(status: number, body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object') {
      const error = textOf((parsed as { error?: unknown }).error);
      const message = textOf((parsed as { message?: unknown }).message);
      const errorIsBareCode = error !== null && !/\s/.test(error);
      if (error && !(errorIsBareCode && message)) return error;
      if (message) return message;
    }
  } catch {
    /* not JSON: a proxy's HTML error page, an empty body */
  }
  if (status === 404) return 'Not found.';
  if (status === 413) return 'The upload is too large.';
  if (status >= 500) return `The server reported an error (${status}).`;
  return `The request failed (${status}).`;
}

/**
 * Every API call goes through here. A body that is not a file upload is sent
 * as JSON. Failures are thrown as ApiError; a 401 also leaves for the sign-in form.
 */
export async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!(init?.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch {
    throw new ApiError(0, 'Cannot reach the Shinobi server. Check the connection and try again.');
  }
  if (res.status === 401) {
    redirectToSignin();
    throw new ApiError(401, 'You are signed out. Opening the sign-in page…');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new ApiError(res.status, failureMessage(res.status, body));
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, 'The server sent a response the dashboard could not read.');
  }
}

// ---- Session (is sign-in on, which version) ----

export interface SessionInfo {
  auth_enabled: boolean;
  version: string;
}

export function getSession(): Promise<SessionInfo> {
  return jsonFetch<SessionInfo>('/api/session');
}

export function listProjects(opts?: { sort?: 'active' | 'priority' | 'created'; include_archived?: boolean }): Promise<Project[]> {
  const params = new URLSearchParams();
  if (opts?.sort) params.set('sort', opts.sort);
  if (opts?.include_archived) params.set('include_archived', 'true');
  const qs = params.toString();
  return jsonFetch<Project[]>(`/api/projects${qs ? `?${qs}` : ''}`);
}

export interface ProjectSnapshot {
  project: Project;
  subtasks: Subtask[];
  decisions: Decision[];
  dead_ends: DeadEnd[];
  /** What warnings about them came to in the last 30 days. Missing on a server that does not count it. */
  dead_end_warnings?: { given: number; helped: number; unhelpful: number };
  notes: Note[];
  activity: ActivityRow[];
  sessions: Session[];
  context: ContextRow | null;
  latest_plan: Plan | null;
  plan_history: PlanVersion[];
  draft_counts: DraftCounts;
  /**
   * How many rows the project really has. The server cuts the lists above at
   * its own limit (the latest rows; subtasks are not cut), so a list's length
   * is not the total.
   */
  counts?: SnapshotCounts;
}

/** The lists of a snapshot that have a total in `counts`. */
export type SnapshotListKind = 'subtasks' | 'decisions' | 'dead_ends' | 'notes' | 'activity' | 'sessions';

export interface SnapshotCounts extends Record<SnapshotListKind, number> {
  /** Decisions per status, over all of them. A status with no decisions is left out (zero). */
  decisions_by_status?: Record<string, number>;
  /** Events of the last 24 hours, over all of them. */
  activity_last_24h?: number;
}

/** The project's real total of one kind of row; the loaded list's length on a server that does not report totals. */
export function snapshotTotal(snapshot: ProjectSnapshot, kind: SnapshotListKind): number {
  return Math.max(snapshot.counts?.[kind] ?? 0, snapshot[kind].length);
}

export function getProjectSnapshot(id: number): Promise<ProjectSnapshot> {
  return jsonFetch<ProjectSnapshot>(`/api/projects/${id}/snapshot`);
}

// ---- Notes and tasks that belong to no project (Unfiled page) ----

/** How many unfiled notes and tasks exist in all. */
export interface UnfiledCounts {
  notes: number;
  subtasks: number;
}

export interface Unfiled {
  /** The latest ones only (newest first); `counts` has the totals. */
  notes: Note[];
  subtasks: Subtask[];
  counts?: UnfiledCounts;
}

export function getUnfiled(): Promise<Unfiled> {
  return jsonFetch<Unfiled>('/api/unfiled');
}

/** The totals alone, for the sidebar: no rows are transferred. */
export function getUnfiledCount(): Promise<UnfiledCounts> {
  return jsonFetch<UnfiledCounts>('/api/unfiled/count');
}

/** Give an unfiled task a project (archived ones too). */
export function moveSubtaskToProject(id: number, projectId: number): Promise<{ ok: boolean; subtask: Subtask | null }> {
  return jsonFetch(`/api/subtasks/${id}`, { method: 'PATCH', body: JSON.stringify({ project_id: projectId }) });
}

/** Give an unfiled note a project (archived ones too). */
export function moveNoteToProject(id: number, projectId: number): Promise<{ ok: boolean; note: Note | null }> {
  return jsonFetch(`/api/notes/${id}`, { method: 'PATCH', body: JSON.stringify({ project_id: projectId }) });
}

export interface RecallResult {
  query: string;
  projects: Project[];
  subtasks: Subtask[];
  decisions: Decision[];
  dead_ends: DeadEnd[];
  notes: Note[];
}

export function recall(query: string, limit = 8): Promise<RecallResult> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return jsonFetch<RecallResult>(`/api/recall?${params.toString()}`);
}

export interface GlobalConventions {
  conventions: string | null;
  updated_at: string | null;
}

export function getConventions(): Promise<GlobalConventions> {
  return jsonFetch<GlobalConventions>('/api/conventions');
}

export function saveConventions(conventions: string): Promise<GlobalConventions> {
  return jsonFetch<GlobalConventions>('/api/conventions', { method: 'PUT', body: JSON.stringify({ conventions }) });
}

export function patchSubtask(id: number, patch: Partial<Pick<Subtask, 'status'>>): Promise<{ ok: boolean; subtask: Subtask | null }> {
  return jsonFetch(`/api/subtasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export function patchDecisionStatus(id: number, status: DecisionStatus): Promise<{ ok: boolean; decision: Decision | null }> {
  return jsonFetch(`/api/decisions/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
}

export function getLearned(): Promise<Learned> {
  return jsonFetch('/api/learned');
}

export function getDecisionDrafts(projectId: number): Promise<{ drafts: DecisionDraft[]; counts: DraftCounts }> {
  return jsonFetch(`/api/projects/${projectId}/decision-drafts`);
}

export function approveDraft(id: number): Promise<{ ok: boolean; decision_id: number; draft: DecisionDraft }> {
  return jsonFetch(`/api/decision-drafts/${id}/approve`, { method: 'POST', body: '{}' });
}

export function rejectDraft(id: number): Promise<{ ok: boolean; draft: DecisionDraft }> {
  return jsonFetch(`/api/decision-drafts/${id}/reject`, { method: 'POST', body: '{}' });
}

export function confirmDeadEnd(id: number, patch: { failure_reason?: string; attempted_approach?: string } = {}): Promise<{ ok: boolean; dead: DeadEnd }> {
  return jsonFetch(`/api/dead-ends/${id}/confirm`, { method: 'POST', body: JSON.stringify(patch) });
}

export function dismissDeadEnd(id: number): Promise<{ ok: boolean; dead: DeadEnd }> {
  return jsonFetch(`/api/dead-ends/${id}/dismiss`, { method: 'POST', body: '{}' });
}

export function deadEndStillApplies(id: number): Promise<{ ok: boolean; dead: DeadEnd }> {
  return jsonFetch(`/api/dead-ends/${id}/still-applies`, { method: 'POST', body: '{}' });
}

export function markDeadEndObsolete(id: number, reason: string): Promise<{ ok: boolean; dead: DeadEnd }> {
  return jsonFetch(`/api/dead-ends/${id}/obsolete`, { method: 'POST', body: JSON.stringify({ reason }) });
}

export function listAllSessions(limit = 200): Promise<Session[]> {
  return jsonFetch<Session[]>(`/api/sessions?limit=${limit}`);
}

/** How many sessions exist in all, whatever the list's limit. */
export function getSessionsCount(): Promise<{ total: number }> {
  return jsonFetch<{ total: number }>('/api/sessions/count');
}

export function getSessionDetail(sessionId: string): Promise<{ session: Session; activity: ActivityRow[] }> {
  return jsonFetch(`/api/sessions/${encodeURIComponent(sessionId)}`);
}

export interface SettingSpec {
  key: string;
  label: string;
  description: string;
  /** Section the setting is listed under, e.g. "storage", "dashboard", "embedding". */
  group: string;
  secret?: boolean;
  enumValues?: string[];
  placeholder?: string;
  requiresRestart?: boolean;
}

export interface RedactedSetting {
  key: string;
  /** For a secret this is a display mask ("***abcd"), never the value itself. */
  value: string | null;
  is_set: boolean;
  is_secret: boolean;
}

export interface SettingsResponse {
  specs: SettingSpec[];
  values: RedactedSetting[];
  /** The file the settings are written to, when the server reports it. */
  env_path?: string;
}

export interface WriteSettingsResponse {
  ok: boolean;
  written?: number;
  cleared?: number;
  backup_path?: string | null;
  env_path?: string;
  values?: RedactedSetting[];
  error?: string;
}

export function getSettings(): Promise<SettingsResponse> {
  return jsonFetch<SettingsResponse>('/api/settings');
}

export function patchSettings(patch: Record<string, string | null>): Promise<WriteSettingsResponse> {
  return jsonFetch<WriteSettingsResponse>('/api/settings', {
    method: 'POST',
    body: JSON.stringify({ patch }),
  });
}

export interface PushSubscriptionRow {
  id: number;
  endpoint: string;
  device_label: string | null;
  user_agent: string | null;
  created_at: string;
  /** When the server last tried to push to this device, whatever the outcome. */
  last_sent_at: string | null;
  /** Why the latest try failed; null when the push service accepted it. */
  last_error: string | null;
  /** The latest try the push service accepted. Missing on a server that does not record it. */
  last_success_at?: string | null;
  /**
   * What the device's own app reported back. The four fields below are missing
   * on a server that does not record them.
   */
  /** When the app on the device last confirmed showing a notification. */
  last_shown_at?: string | null;
  /** Pushes the push service accepted since that last confirmation. */
  unconfirmed_count?: number;
  /** When the first of those unconfirmed pushes was sent. */
  unconfirmed_since?: string | null;
  /** The stable id of the browser profile that subscribed (see lib/push.ts). */
  device_id?: string | null;
  /**
   * Set when the device's browser shows pushes by itself: the origin it uses
   * the dashboard under. Such a device confirms nothing. Missing on a server
   * that does not send pushes that way.
   */
  declarative_origin?: string | null;
}

export interface Approval {
  id: number;
  project_id: number | null;
  session_id: string | null;
  prompt: string;
  options: string[];
  status: 'pending' | 'responded' | 'expired' | 'cancelled';
  response_value: string | null;
  response_note: string | null;
  responded_at: string | null;
  responded_by: string | null;
  expires_at: string | null;
  created_at: string;
}

export function getVapidPublicKey(): Promise<{ public_key: string }> {
  return jsonFetch('/api/push/vapid-key');
}

export interface InboxNotification {
  id: number;
  title: string;
  body: string;
  tag: string | null;
  url: string | null;
  created_at: string;
  read_at: string | null;
  /**
   * Devices subscribed when it was sent, and how many of their push services
   * accepted it. Null or absent when the server did not record it.
   */
  devices_total?: number | null;
  devices_accepted?: number | null;
  /**
   * How many devices confirmed showing it. Null next to a set `devices_total`
   * means none did; absent on a server that does not record it.
   */
  devices_shown?: number | null;
  /** How many of the accepted devices can confirm at all. Null or absent: all of them. */
  devices_confirming?: number | null;
}

export function listNotifications(): Promise<{ notifications: InboxNotification[]; unread: number }> {
  return jsonFetch('/api/notifications');
}

export function deleteNotification(id: number): Promise<{ ok: boolean }> {
  return jsonFetch(`/api/notifications/${id}`, { method: 'DELETE' });
}

export function clearNotifications(): Promise<{ ok: boolean; deleted: number }> {
  return jsonFetch('/api/notifications', { method: 'DELETE' });
}

export function markNotificationsRead(): Promise<{ ok: boolean; marked: number }> {
  return jsonFetch('/api/notifications/read', { method: 'POST', body: '{}' });
}

export function listPushSubscriptions(): Promise<PushSubscriptionRow[]> {
  return jsonFetch('/api/push/subscriptions');
}

/**
 * `device_id` is this browser profile's stable id: the server then drops its
 * other entries with the same id, so subscribing again leaves no stale entry.
 */
export function postPushSubscription(input: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  device_label?: string;
  device_id?: string;
  /** This browser shows pushes by itself (see lib/push.ts). */
  declarative: boolean;
}): Promise<{ ok: boolean; subscription: PushSubscriptionRow }> {
  return jsonFetch('/api/push/subscribe', { method: 'POST', body: JSON.stringify(input) });
}

export function deletePushSubscription(id: number): Promise<{ ok: boolean }> {
  return jsonFetch(`/api/push/subscriptions/${id}`, { method: 'DELETE' });
}

export function sendTestPush(): Promise<{ ok: boolean; total: number; succeeded: number; failed: number; pruned_endpoints: string[] }> {
  return jsonFetch('/api/push/test', { method: 'POST' });
}

export function listApprovalsApi(status?: 'pending' | 'responded' | 'expired' | 'cancelled'): Promise<Approval[]> {
  const qs = status ? `?status=${status}` : '';
  return jsonFetch<Approval[]>(`/api/approvals${qs}`);
}

export function respondToApprovalApi(id: number, value: string, note?: string): Promise<{ ok: boolean; approval: Approval }> {
  return jsonFetch(`/api/approvals/${id}/respond`, { method: 'POST', body: JSON.stringify({ value, note }) });
}

export function cancelApprovalApi(id: number): Promise<{ ok: boolean; approval: Approval }> {
  return jsonFetch(`/api/approvals/${id}/cancel`, { method: 'POST', body: '{}' });
}

export function getSyncStatus(): Promise<SyncStatusResponse> {
  return jsonFetch<SyncStatusResponse>('/api/sync/status');
}

export function syncPush(): Promise<SyncActionResponse> {
  return jsonFetch<SyncActionResponse>('/api/sync/push', { method: 'POST' });
}

export function syncPull(): Promise<SyncActionResponse> {
  return jsonFetch<SyncActionResponse>('/api/sync/pull', { method: 'POST' });
}

export interface TaskTimeStats {
  subtask_id: number;
  total_seconds: number;
  total_minutes: number;
  session_count: number;
  open_sessions: number;
  first_session_at: string | null;
  last_session_at: string | null;
}

export interface ProjectTimeStats {
  project_id: number;
  total_seconds: number;
  total_minutes: number;
  session_count: number;
  per_subtask: TaskTimeStats[];
}

export function getProjectTimeStats(id: number): Promise<ProjectTimeStats> {
  return jsonFetch<ProjectTimeStats>(`/api/projects/${id}/time-stats`);
}

export interface TaskCostStats {
  subtask_id: number;
  total_cost_usd: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_creation_tokens: number;
  total_cache_read_tokens: number;
  session_count: number;
  by_model: Array<{ model: string; cost_usd: number; sessions: number }>;
}

export interface ProjectCostStats {
  project_id: number;
  total_cost_usd: number;
  session_count: number;
  per_subtask: TaskCostStats[];
}

export function getProjectCostStats(id: number): Promise<ProjectCostStats> {
  return jsonFetch<ProjectCostStats>(`/api/projects/${id}/cost-stats`);
}

export interface CostIngestResult {
  ok: boolean;
  scanned: number;
  parsed: number;
  upserted: number;
  total_cost_usd: number;
  errors: Array<{ path: string; error: string }>;
}

export function costIngest(opts: { source?: string; since_hours?: number; project?: string } = {}): Promise<CostIngestResult> {
  return jsonFetch<CostIngestResult>('/api/cost/ingest', {
    method: 'POST',
    body: JSON.stringify(opts),
  });
}

// ---- Plugins loaded by the running server (Plugins page) ----

export interface LoadedPlugin {
  name: string;
  source: string;
  module_path: string;
  tools_registered: string[];
  error: string | null;
}

export interface PluginsResponse {
  loaded: LoadedPlugin[];
}

export function listPlugins(): Promise<PluginsResponse> {
  return jsonFetch<PluginsResponse>('/api/plugins');
}

export interface TelemetrySummary {
  enabled: boolean;
  total_events: number;
  unsent_events: number;
  last_recorded_at: string | null;
  last_sent_at: string | null;
  endpoint_configured: boolean;
  by_event_type: Array<{ event_type: string; count: number }>;
  last_7d_count: number;
}

export function getTelemetrySummary(): Promise<TelemetrySummary> {
  return jsonFetch<TelemetrySummary>('/api/telemetry/summary');
}

export function flushTelemetry(): Promise<{ ok: boolean; attempted: number; sent: number; endpoint: string | null; error?: string }> {
  return jsonFetch('/api/telemetry/flush', { method: 'POST', body: '{}' });
}

// ---- Plugin pages (sidebar → Apps) ----

export type PluginTone = 'default' | 'muted' | 'ok' | 'warn' | 'error';

export interface PluginButton {
  label: string;
  tool: string;
  args?: Record<string, unknown>;
  confirm?: string;
  variant?: 'default' | 'primary' | 'danger';
}

export type PluginBlock =
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string; tone?: PluginTone }
  | { type: 'stats'; items: { label: string; value: string; hint?: string; tone?: PluginTone }[] }
  | { type: 'table'; columns: string[]; rows: string[][]; empty?: string }
  | { type: 'list'; items: { title: string; subtitle?: string; badge?: string; tone?: PluginTone }[]; empty?: string }
  | { type: 'progress'; label: string; value: number; max: number; hint?: string }
  | { type: 'actions'; buttons: PluginButton[] }
  | { type: 'input'; label?: string; placeholder?: string; button: string; tool: string; arg: string; args?: Record<string, unknown>; maxLength: number }
  | { type: 'chart'; kind: 'line' | 'bar'; labels: string[]; series: { name: string; values: (number | null)[] }[]; title?: string; unit?: string }
  | { type: 'figure'; svg: string; alt: string; title?: string; caption?: string; bullets?: string[]; size: 'sm' | 'md' | 'lg'; collapsed?: boolean; video?: string }
  | { type: 'form'; tool: string; button: string; title?: string; args?: Record<string, unknown>; fields: PluginFormField[] }
  | { type: 'divider' };

export interface PluginFormField {
  name: string;
  label: string;
  kind: 'text' | 'textarea' | 'number' | 'select' | 'slider' | 'toggle';
  value?: string | number | boolean;
  placeholder?: string;
  hint?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  required?: boolean;
  options?: { value: string; label: string }[];
}

export interface PluginPageSummary {
  id: string;
  title: string;
  icon: string;
  plugin: string;
}

export interface PluginPage extends PluginPageSummary {
  blocks: PluginBlock[];
  refreshSeconds: number | null;
  error: string | null;
}

export interface PluginActionResponse {
  ok: boolean;
  error?: string;
  result?: unknown;
  page?: PluginPage;
}

/** What a plugin's tile shows (registry.tile), already cut to size by the server. */
export interface TileData {
  value?: string;
  unit?: string;
  caption?: string;
  lines?: string[];
  bars?: number[];
  progress?: { value: number; max: number };
  tone?: 'ok' | 'warn' | 'danger';
}

/** One app's tile on Today. */
export interface TodayTile {
  plugin: string;
  module: string;
  page: string | null;
  icon: string | null;
  tile: TileData;
}

export function getTodayTiles(): Promise<{ tiles: TodayTile[] }> {
  return jsonFetch<{ tiles: TodayTile[] }>('/api/today/tiles');
}

export function listPluginPages(): Promise<{ pages: PluginPageSummary[] }> {
  return jsonFetch<{ pages: PluginPageSummary[] }>('/api/plugin-pages');
}

export function getPluginPage(id: string): Promise<PluginPage> {
  return jsonFetch<PluginPage>(`/api/plugin-pages/${encodeURIComponent(id)}`);
}

export function runPluginPageAction(id: string, tool: string, args?: Record<string, unknown>): Promise<PluginActionResponse> {
  return jsonFetch<PluginActionResponse>(`/api/plugin-pages/${encodeURIComponent(id)}/action`, {
    method: 'POST',
    body: JSON.stringify({ tool, args: args ?? {} }),
  });
}

// ---- OAuth connected apps (Settings) ----

export interface ConnectedApp {
  client_id: string;
  client_name: string | null;
  redirect_hosts: string[];
  approved_at: string | null;
  last_used_at: string | null;
}

/** `enabled: false` means this server has no OAuth (no /mcp, sign-in off, or SHINOBI_OAUTH=off). */
export function listConnectedApps(): Promise<{ clients: ConnectedApp[]; enabled?: boolean }> {
  return jsonFetch<{ clients: ConnectedApp[]; enabled?: boolean }>('/api/oauth/clients');
}

export function revokeConnectedApp(clientId: string): Promise<{ deleted: boolean }> {
  return jsonFetch<{ deleted: boolean }>(`/api/oauth/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
}

// ---- Agent tokens (Settings): a credential for /mcp and the Claude Code hook only ----

export interface AgentToken {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export function listAgentTokens(): Promise<{ tokens: AgentToken[] }> {
  return jsonFetch<{ tokens: AgentToken[] }>('/api/agent-tokens');
}

/** `token` is the secret itself. The server returns it this once and never again. */
export function createAgentToken(name: string): Promise<{ token: string; record: AgentToken }> {
  return jsonFetch<{ token: string; record: AgentToken }>('/api/agent-tokens', { method: 'POST', body: JSON.stringify({ name }) });
}

export function revokeAgentToken(id: number): Promise<{ ok: boolean }> {
  return jsonFetch<{ ok: boolean }>(`/api/agent-tokens/${id}`, { method: 'DELETE' });
}

// ---- Modules (Settings → Modules) ----

export interface ModuleInfo {
  id: string;
  name: string;
  kind: 'builtin' | 'plugin';
  enabled: boolean;
  tools: number;
  pages: string[];
  error: string | null;
}

export function listModules(): Promise<{ modules: ModuleInfo[] }> {
  return jsonFetch<{ modules: ModuleInfo[] }>('/api/modules');
}

export function setModuleEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; modules: ModuleInfo[] }> {
  return jsonFetch<{ ok: boolean; modules: ModuleInfo[] }>('/api/modules/toggle', {
    method: 'POST',
    body: JSON.stringify({ id, enabled }),
  });
}

/** The owner's order of the apps: every plugin module id, first to last. */
export function setModuleOrder(ids: string[]): Promise<{ ok: boolean; modules: ModuleInfo[] }> {
  return jsonFetch<{ ok: boolean; modules: ModuleInfo[] }>('/api/modules/order', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

// ---- Single-file plugins (Plugins page) ----

export interface PluginFileInfo {
  file: string;
  url: string | null;
  sha256: string | null;
  installed_at: string | null;
  loaded: boolean;
  error: string | null;
  pending_restart: boolean;
  /** The version the installed file declares; null when it declares none. */
  version?: string | null;
  /** An agent wrote it (propose_plugin): it came from no address. */
  by_agent?: boolean;
  /** How many settings the loaded plugin declares. */
  settings_declared: number;
  /** Labels of its required settings that have no value yet. */
  settings_missing: string[];
}

export type PluginSettingValue = string | number | boolean;

/** One setting of a plugin; a secret's value never comes back, only whether one is stored. */
export interface PluginSetting {
  key: string;
  label: string;
  description?: string;
  kind: 'text' | 'url' | 'number' | 'boolean' | 'select';
  secret?: boolean;
  required?: boolean;
  default?: PluginSettingValue;
  placeholder?: string;
  options?: { value: string; label: string }[];
  set: boolean;
  value: PluginSettingValue | null;
  /** Stored, but the database was restored without its secret.key: enter it again. */
  unreadable: boolean;
}

/** A plugin an agent wrote that waits for the owner. */
export interface PluginProposal {
  id: number;
  file: string;
  title: string;
  description: string;
  code: string;
  /** The hash of `code`; sent back on install. */
  sha256: string;
  created_at: string;
  /** Tools the code registers. */
  tools: string[];
  /** What else the code appears to do; `careful`: worth a second look. */
  notes: Array<{ text: string; careful: boolean }>;
  /** An earlier version of it is installed. */
  replaces: boolean;
}

/** A plugin the owner wished for, until an agent proposes one. */
export interface PluginWish {
  id: number;
  wish: string;
  created_at: string;
}

export interface CatalogPlugin {
  id: string;
  name: string;
  description: string;
  url: string;
  installed: boolean;
  /** The file name the entry installs as: what ties it to an installed plugin file. */
  file?: string;
  /** The version the catalog offers, and the hash its file must have. */
  version?: string | null;
  sha256?: string | null;
  installed_version?: string | null;
  update_available?: boolean;
}

export interface PluginUpdateCheck {
  file: string;
  url: string;
  update_available: boolean;
  installed_version?: string | null;
  available_version?: string | null;
  error: string | null;
}

/** What the plugin-file actions answer; a refusal arrives as a thrown ApiError. */
export interface PluginFileActionResponse {
  ok: boolean;
  error?: string;
}

export function listPluginFiles(): Promise<{ files: PluginFileInfo[]; restart_needed: boolean; can_restart: boolean }> {
  return jsonFetch('/api/plugins/files');
}

export function getPluginCatalog(): Promise<{ plugins: CatalogPlugin[]; error?: string }> {
  return jsonFetch('/api/plugins/catalog');
}

export function installPluginFromUrl(url: string): Promise<PluginFileActionResponse> {
  return jsonFetch('/api/plugins/install-url', { method: 'POST', body: JSON.stringify({ url }) });
}

export function checkPluginUpdates(): Promise<{ updates: PluginUpdateCheck[] }> {
  return jsonFetch('/api/plugins/updates');
}

export function updatePluginFile(file: string): Promise<PluginFileActionResponse> {
  return jsonFetch('/api/plugins/update', { method: 'POST', body: JSON.stringify({ file }) });
}

export function getPluginSettings(file: string): Promise<{ plugin: string; settings: PluginSetting[] }> {
  return jsonFetch(`/api/plugins/files/${encodeURIComponent(file)}/settings`);
}

/** null clears a value; a key left out stays as it is. */
export function savePluginSettings(file: string, values: Record<string, PluginSettingValue | null>): Promise<{ ok: boolean; error?: string; settings: PluginSetting[] }> {
  return jsonFetch(`/api/plugins/files/${encodeURIComponent(file)}/settings`, { method: 'PUT', body: JSON.stringify({ values }) });
}

export function removePluginFile(file: string): Promise<PluginFileActionResponse> {
  return jsonFetch(`/api/plugins/files/${encodeURIComponent(file)}`, { method: 'DELETE' });
}

export function listPluginProposals(): Promise<{ proposals: PluginProposal[]; wishes: PluginWish[] }> {
  return jsonFetch('/api/plugins/proposals');
}

export function addPluginWish(wish: string): Promise<{ ok: boolean; wish: PluginWish }> {
  return jsonFetch('/api/plugins/wishes', { method: 'POST', body: JSON.stringify({ wish }) });
}

export function removePluginWish(id: number): Promise<PluginFileActionResponse> {
  return jsonFetch(`/api/plugins/wishes/${id}`, { method: 'DELETE' });
}

export function installPluginProposal(id: number, sha256: string): Promise<PluginFileActionResponse> {
  return jsonFetch(`/api/plugins/proposals/${id}/install`, { method: 'POST', body: JSON.stringify({ sha256 }) });
}

export function dismissPluginProposal(id: number): Promise<PluginFileActionResponse> {
  return jsonFetch(`/api/plugins/proposals/${id}`, { method: 'DELETE' });
}

export function restartShinobi(): Promise<PluginFileActionResponse> {
  return jsonFetch('/api/system/restart', { method: 'POST' });
}
