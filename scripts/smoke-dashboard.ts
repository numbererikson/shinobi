// First: a throwaway config directory and database, never the developer's own.
import './smoke-env.js';

import { setTimeout as delay } from 'node:timers/promises';
import { applyPendingMigrations } from '../src/lib/migrations.js';
import { closeDb } from '../src/lib/db.js';
import { createProject, deleteProject } from '../src/models/projects.js';
import { claimSubtask, createSubtask } from '../src/models/subtasks.js';
import { logDecision } from '../src/models/decisions.js';
import { createDraft } from '../src/models/decision_drafts.js';
import { logDeadEnd, markDeadEndStale, suggestDeadEnd } from '../src/models/dead_ends.js';
import { addNote } from '../src/models/notes.js';
import { savePlan } from '../src/models/plans.js';
import { upsertContext } from '../src/models/context.js';
import { recordActivity } from '../src/models/activity.js';
import { closeSession, openSession } from '../src/models/sessions.js';
import { buildApp, startDashboard } from '../src/dashboard/server.js';
import { createSessionCookie } from '../src/dashboard/session-cookie.js';

applyPendingMigrations();

const project = createProject({
  title: 'Dashboard smoke',
  description: 'Renders every dashboard view',
  priority: 'high',
  target_path: 'src/',
});

const t1 = createSubtask({ project_id: project.id, title: 'First task', priority: 'urgent', sort_order: 1 });
const t2 = createSubtask({ project_id: project.id, title: 'Second task', priority: 'medium', sort_order: 2, status: 'in_progress' });
createSubtask({ project_id: project.id, title: 'Third task', priority: 'low', status: 'done' });

logDecision({
  project_id: project.id,
  summary: 'Use SQLite over Postgres',
  rationale: 'Embedded, zero infra, FTS5 + JSON1 cover us',
  alternatives_considered: 'Postgres, DuckDB',
  files_touched: ['src/lib/db.ts'],
  tags: ['storage'],
  kind: 'architecture',
});

logDeadEnd({
  project_id: project.id,
  attempted_approach: 'Mocked DB in tests',
  failure_reason: 'Mocks diverged from real FTS5',
  files_involved: ['tests/integration.test.ts'],
});

addNote({
  project_id: project.id,
  body: 'Flaky test on Tuesday turned out to be timezone shift, not rate limiter.',
  tags: ['flaky', 'timezone'],
});

savePlan({ project_id: project.id, plan_md: '# Plan v1\nStep 1: schema\nStep 2: models\nStep 3: server' });
savePlan({ project_id: project.id, plan_md: '# Plan v2\nMore detail.' });

upsertContext(project.id, {
  conventions: 'TypeScript strict, functional models, no classes.',
  dont_touch: ['vendor/', 'legacy/'],
  test_patterns: 'vitest, in-memory SQLite',
  deploy_notes: 'npm pack, distribute as .tgz, install via npm install -g',
  file_annotations: { 'src/lib/db.ts': 'singleton; do not open second connection' },
});

const sessionId = 'sess-smoke';
openSession({ session_id: sessionId, project_id: project.id, subtask_id: t2.id });
claimSubtask(t2.id, sessionId);
recordActivity({
  project_id: project.id,
  session_id: sessionId,
  action_type: 'claim_task',
  action_details: 'Started task #2',
  entity_type: 'subtask',
  entity_id: t2.id,
});
recordActivity({
  project_id: project.id,
  session_id: sessionId,
  action_type: 'commit_path_matched',
  action_details: 'feat: dashboard ready',
  entity_type: 'commit',
  ref_url: 'abc1234567',
});
logDecision({
  project_id: project.id,
  summary: 'Use FTS5 for recall fallback',
  rationale: 'No external embedding provider needed for v0.1',
  kind: 'pattern',
  claude_session_id: sessionId,
});
logDeadEnd({
  project_id: project.id,
  attempted_approach: 'Skip session bookkeeping in agent_bootstrap',
  failure_reason: 'Without it the per-session view has nothing to group on',
  claude_session_id: sessionId,
});
addNote({
  project_id: project.id,
  body: 'Per-session view groups everything by claude_session_id',
  claude_session_id: sessionId,
});
closeSession(sessionId, 'smoke session closed');

void t1;

const server = await startDashboard({ port: 38765, host: '127.0.0.1' });
await delay(200);

async function fetchOk(path: string): Promise<{ status: number; bodySize: number; sample: string }> {
  const res = await fetch(`http://127.0.0.1:38765${path}`);
  const text = await res.text();
  return { status: res.status, bodySize: text.length, sample: text.slice(0, 80).replace(/\n/g, ' ') };
}

const routes = [
  '/',
  '/health',
  '/sessions',
  `/projects/${project.id}`,
  `/projects/${project.id}/subtasks`,
  `/projects/${project.id}/decisions`,
  `/projects/${project.id}/dead-ends`,
  `/projects/${project.id}/notes`,
  `/projects/${project.id}/plans`,
  `/projects/${project.id}/context`,
  `/projects/${project.id}/sessions`,
  `/projects/${project.id}/timeline`,
  `/projects/${project.id}/analytics`,
  `/sessions/${encodeURIComponent(sessionId)}`,
  `/api/projects/${project.id}/snapshot`,
  '/api/plugin-pages',
  '/api/themes',
  '/api/today/tiles',
  '/apps/some-plugin-page',
  '/learned',
];

let pass = 0;
for (const path of routes) {
  const r = await fetchOk(path);
  const ok = r.status === 200;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.status}  ${String(r.bodySize).padStart(6)} bytes  ${path}`);
  if (ok) pass++;
}

const patchRes = await fetch(`http://127.0.0.1:38765/api/subtasks/${t2.id}`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ status: 'done' }),
});
console.log(`PATCH /api/subtasks/${t2.id} → ${patchRes.status}`);
if (patchRes.status === 200) pass++;

// A push notification button with an unknown (or used/expired) token runs nothing.
const actionRes = await fetch('http://127.0.0.1:38765/api/plugin-actions/not-a-real-token', { method: 'POST' });
console.log(`${actionRes.status === 404 ? 'PASS' : 'FAIL'}  POST /api/plugin-actions/<unknown> → ${actionRes.status}`);
if (actionRes.status === 404) pass++;

// Suggested dead ends: confirm with a reason, dismiss another, a confirmed one cannot be dismissed.
const suggestion = (n: number) => suggestDeadEnd({ project_id: project.id, attempted_approach: `Smoke suggestion ${n}`, failure_reason: 'closed', source: 'github_pr', source_ref: `github_pr:smoke/repo#${n}` }).dead;
const [toConfirm, toDismiss] = [suggestion(1), suggestion(2)];
const reviewCalls: Array<[string, string, Record<string, unknown>, number]> = [
  ['confirm a suggestion with a reason', `/api/dead-ends/${toConfirm.id}/confirm`, { failure_reason: 'smoke reason' }, 200],
  ['dismiss a suggestion', `/api/dead-ends/${toDismiss.id}/dismiss`, {}, 200],
  ['a confirmed dead end cannot be dismissed', `/api/dead-ends/${toConfirm.id}/dismiss`, {}, 400],
  ['a flagged dead end still applies', `/api/dead-ends/${markDeadEndStale(toConfirm.id, 'smoke change', [])!.id}/still-applies`, {}, 200],
  ['obsolete needs a reason', `/api/dead-ends/${toConfirm.id}/obsolete`, {}, 400],
  ['obsolete with a reason', `/api/dead-ends/${toConfirm.id}/obsolete`, { reason: 'smoke: fixed upstream' }, 200],
];
for (const [label, path, body, expected] of reviewCalls) {
  const res = await fetch(`http://127.0.0.1:38765${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ok = res.status === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'}  POST ${path} → ${res.status} (${label})`);
  if (ok) pass++;
}

// What was learned: listed from every project with its title and when it goes away; a draft is kept (it becomes a decision) or forgotten, once.
const draft = (summary: string) => createDraft({ project_id: project.id, summary, rationale: 'smoke', source: 'closeout' });
const [toKeep, toForget] = [draft('Smoke draft to keep'), draft('Smoke draft to forget')];
const learned = (await (await fetch('http://127.0.0.1:38765/api/learned')).json()) as { count: number; decisions: Array<{ id: number; project_title: string; expires_at: string }> };
const listed =
  learned.count >= 2 &&
  learned.decisions.some((d) => d.id === toKeep.id && d.project_title === project.title && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(d.expires_at));
console.log(`${listed ? 'PASS' : 'FAIL'}  GET /api/learned lists a draft with its project and when it goes away (count ${learned.count})`);
if (listed) pass++;
const draftCalls: Array<[string, string, number]> = [
  ['keep a draft', `/api/decision-drafts/${toKeep.id}/approve`, 200],
  ['a kept draft cannot be kept again', `/api/decision-drafts/${toKeep.id}/approve`, 400],
  ['forget a draft', `/api/decision-drafts/${toForget.id}/reject`, 200],
  ['an unknown draft', '/api/decision-drafts/999999/reject', 404],
];
for (const [label, path, expected] of draftCalls) {
  const res = await fetch(`http://127.0.0.1:38765${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const ok = res.status === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'}  POST ${path} → ${res.status} (${label})`);
  if (ok) pass++;
}

// /sessions/:id returns the SPA shell HTML — data loads client-side via the JSON APIs below.
const sessionDetail = await fetchOk(`/sessions/${encodeURIComponent(sessionId)}`);
const snapshotBody = await (await fetch(`http://127.0.0.1:38765/api/projects/${project.id}/snapshot`)).text();
const sessionApiBody = await (await fetch(`http://127.0.0.1:38765/api/sessions/${encodeURIComponent(sessionId)}`)).text();
let detailChecks = 0;
const detailExpectations: Array<[string, boolean]> = [
  ['decision summary present (snapshot)', snapshotBody.includes('Use FTS5 for recall fallback')],
  ['dead end approach present (snapshot)', snapshotBody.includes('Skip session bookkeeping')],
  ['note body present (snapshot)', snapshotBody.includes('Per-session view groups everything')],
  ['claimed subtask present (snapshot)', snapshotBody.includes('First task') || snapshotBody.includes('Second task')],
  ['activity action present (session API)', sessionApiBody.includes('claim_task')],
];
for (const [label, ok] of detailExpectations) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  session detail: ${label}`);
  if (ok) detailChecks++;
}
console.log(`/sessions/${sessionId} status=${sessionDetail.status} body=${sessionDetail.bodySize} bytes`);

console.log('\n--- auth middleware (in-process, no port) ---');
const AUTH_TOKEN = 'shinobi-test-token-do-not-use-irl-32bytes-min';
const authApp = buildApp({ enabled: true, token: AUTH_TOKEN });
let authPass = 0;
const authExpectations: Array<[string, Response]> = [
  ['GET /health bypasses auth → 200', await authApp.fetch(new Request('http://localhost/health'))],
  ['GET / without auth → 401', await authApp.fetch(new Request('http://localhost/'))],
  ['GET / with wrong token → 401', await authApp.fetch(new Request('http://localhost/?token=wrong'))],
  [`GET /?token=VALID → 401 (no tokens in URLs)`, await authApp.fetch(new Request(`http://localhost/?token=${AUTH_TOKEN}`))],
  ['GET / Bearer header → 200', await authApp.fetch(new Request('http://localhost/', { headers: { Authorization: `Bearer ${AUTH_TOKEN}` } }))],
  ['GET / X-Shinobi-Token header → 200', await authApp.fetch(new Request('http://localhost/', { headers: { 'X-Shinobi-Token': AUTH_TOKEN } }))],
  ['GET / with the token itself as the cookie → 401 (the cookie is a signed session)', await authApp.fetch(new Request('http://localhost/', { headers: { Cookie: `shinobi_token=${AUTH_TOKEN}` } }))],
  ['DELETE /api/projects/1 without auth → 401', await authApp.fetch(new Request('http://localhost/api/projects/1', { method: 'DELETE' }))],
];
for (const [label, res] of authExpectations) {
  const expected = label.includes('200') ? 200 : 401;
  const ok = res.status === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  actual=${res.status}`);
  if (ok) authPass++;
}
const signin = await authApp.fetch(
  new Request('http://localhost/auth/signin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: AUTH_TOKEN, next: '/push' }).toString(),
  }),
);
const setCookie = signin.headers.get('set-cookie') ?? '';
const cookieOk =
  signin.status === 303 &&
  signin.headers.get('location') === '/push' &&
  setCookie.includes('shinobi_token=v1.') &&
  setCookie.includes('HttpOnly') &&
  !setCookie.includes(AUTH_TOKEN);
console.log(`${cookieOk ? 'PASS' : 'FAIL'}  POST /auth/signin sets a session cookie (not the token) and returns to the page  status=${signin.status}`);
if (cookieOk) authPass++;

const sessionCookie = setCookie.split(';')[0] ?? '';
const withSession = await authApp.fetch(new Request('http://localhost/', { headers: { Cookie: sessionCookie } }));
const sessionOk = withSession.status === 200;
console.log(`${sessionOk ? 'PASS' : 'FAIL'}  GET / with the session cookie → 200  actual=${withSession.status}`);
if (sessionOk) authPass++;

// A device in use stays signed in: a cookie older than a day comes back renewed.
const oldCookie = createSessionCookie(AUTH_TOKEN, Date.now() - 2 * 24 * 60 * 60 * 1000);
const renewal = await authApp.fetch(new Request('http://localhost/', { headers: { Cookie: `shinobi_token=${oldCookie}` } }));
const renewed = renewal.headers.get('set-cookie') ?? '';
const renewOk = renewal.status === 200 && renewed.includes('shinobi_token=v1.') && !renewed.includes(oldCookie) && /Max-Age=2592000/.test(renewed);
console.log(`${renewOk ? 'PASS' : 'FAIL'}  GET / with a two-day-old session cookie renews it for 30 days  status=${renewal.status}`);
if (renewOk) authPass++;

const signout = await authApp.fetch(new Request('http://localhost/auth/signout', { method: 'POST', headers: { Cookie: sessionCookie, Origin: 'http://localhost' } }));
const cleared = signout.headers.get('set-cookie') ?? '';
const signoutOk = signout.status === 303 && signout.headers.get('location') === '/auth/signin' && /shinobi_token=;/.test(cleared) && /Max-Age=0/i.test(cleared);
console.log(`${signoutOk ? 'PASS' : 'FAIL'}  POST /auth/signout clears the cookie  status=${signout.status}`);
if (signoutOk) authPass++;

// A page on another site cannot act with the visitor's cookie.
const forged = await authApp.fetch(
  new Request('http://localhost/api/projects', { method: 'POST', headers: { Cookie: sessionCookie, Origin: 'https://evil.example', 'Content-Type': 'text/plain' }, body: '{"title":"forged"}' }),
);
const forgedOk = forged.status === 403;
console.log(`${forgedOk ? 'PASS' : 'FAIL'}  cross-origin POST with the session cookie → 403  actual=${forged.status}`);
if (forgedOk) authPass++;

// GitHub cannot send the token: the webhook skips token auth and checks its own signature
// (no secret configured here, so the handler answers 503, not the auth layer's 401).
const webhook = await authApp.fetch(new Request('http://localhost/api/github/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'ping' }, body: '{}' }));
const webhookOk = webhook.status === 503;
console.log(`${webhookOk ? 'PASS' : 'FAIL'}  POST /api/github/webhook without a token reaches the signature check  status=${webhook.status}`);
if (webhookOk) authPass++;

// An installed PWA has no address bar: the 401 page must offer a sign-in form.
const loginPage = await (await authApp.fetch(new Request('http://localhost/push', { headers: { Accept: 'text/html' } }))).text();
const formOk = loginPage.includes('<form method="post" action="/auth/signin"') && loginPage.includes('name="next" value="/push"') && loginPage.includes('name="token"');
console.log(`${formOk ? 'PASS' : 'FAIL'}  401 HTML page offers a sign-in form`);
if (formOk) authPass++;

// Icons keep their names, so their URLs carry a version: a replaced icon must not stay in browsers.
const signinIconOk = /\/icon-192\.svg\?v=[0-9a-f]{10}"/.test(loginPage);
console.log(`${signinIconOk ? 'PASS' : 'FAIL'}  the sign-in page links a versioned icon`);
if (signinIconOk) authPass++;
const shell = await (await fetch('http://127.0.0.1:38765/')).text();
const shellIconsOk = ['icon-192.svg', 'icon-192.png', 'apple-touch-icon.png', 'manifest.webmanifest'].every((f) => new RegExp(`href="/${f.replace(/\./g, '\\.')}\\?v=[0-9a-f]{10}"`).test(shell));
console.log(`${shellIconsOk ? 'PASS' : 'FAIL'}  the dashboard links versioned icons and manifest`);
if (shellIconsOk) authPass++;
const manifest = await (await fetch('http://127.0.0.1:38765/manifest.webmanifest')).json() as { icons: { src: string }[] };
const manifestIconsOk = manifest.icons.length > 0 && manifest.icons.every((i) => /\?v=[0-9a-f]{10}$/.test(i.src));
console.log(`${manifestIconsOk ? 'PASS' : 'FAIL'}  the manifest lists versioned icons`);
if (manifestIconsOk) authPass++;

const totalExpected = routes.length + 2 + reviewCalls.length + 1 + draftCalls.length + detailExpectations.length + authExpectations.length + 10;
const totalActual = pass + detailChecks + authPass;
console.log(`\n${totalActual}/${totalExpected} checks passed`);

server.close();
deleteProject(project.id);
closeDb();

if (totalActual !== totalExpected) {
  process.exit(1);
}
console.log('DASHBOARD SMOKE OK');
// Force clean exit — Hono server keep-alive connections can keep the event loop alive
// past server.close(), which would hang CI until the workflow timeout fires.
process.exit(0);
