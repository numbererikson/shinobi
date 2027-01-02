// Invented demo data, written through Shinobi's own MCP tools. Nothing here is
// a real person, company or server.

const S1 = 'session-7c1e-demo', S2 = 'session-a94b-demo', S3 = 'session-e20d-demo';
const ids = (r) => (Array.isArray(r) ? r : r.tasks ?? r.created).map((t) => t.id);

/** Projects, tasks, decisions, dead ends, notes, a plan, what a session learned, a plugin proposal. Returns the main project's id. */
export async function seedDemo(tool) {
  await tool('update_conventions', { conventions: [
    '# Working rules (every project)', '',
    '- Reply in the language the user writes in.',
    '- Read the code before claiming anything about it.',
    '- Never commit or push without being asked.',
    '- Run the tests before every push.',
    '- Check dead ends before implementing a new approach.',
  ].join('\n') });

  const B = (await tool('create_project', {
    title: 'Billing service rewrite', workspace: 'api', status: 'in_progress', priority: 'high', target_path: 'services/billing/',
    description: 'Move invoicing, charges and refunds out of the monolith into a billing service. Zero downtime: both systems run side by side for 14 days, then cut over. Money is stored as integer cents.',
  })).id;
  const M = (await tool('create_project', { title: 'Mobile onboarding', workspace: 'mobile', status: 'in_progress', priority: 'medium',
    description: 'A shorter sign-up on the phone: three screens instead of seven, magic link instead of a password.' })).id;
  const D = (await tool('create_project', { title: 'Docs site refresh', workspace: 'web', status: 'todo', priority: 'low',
    description: 'New navigation, search and a getting-started path for the public docs.' })).id;

  const t = ids(await tool('bulk_create_tasks', { project_id: B, tasks: [
    { title: 'Map the current invoice flow', priority: 'high' },
    { title: 'Idempotency keys on /charge and /retry', priority: 'urgent' },
    { title: 'Render invoice PDFs in a worker queue', priority: 'high' },
    { title: 'Backfill old invoices in batches of 5,000', priority: 'medium' },
    { title: 'Run old and new billing side by side for 14 days', priority: 'high' },
    { title: 'Webhook handler with replay by event id', priority: 'high' },
    { title: 'Refund screen with a second approver above 1,000', priority: 'medium' },
    { title: 'Dunning emails for failed renewals', priority: 'medium' },
    { title: 'Cut-over runbook and rollback', priority: 'high' },
    { title: 'Load test /charge at three times the peak', priority: 'medium' },
  ] }));
  for (const [i, s, sha] of [[0, S1, 'f3a91c2'], [1, S1, '8d04b7e'], [2, S2, 'c51e9a0'], [3, S2, '2b7f6d1']]) {
    await tool('claim_task', { subtask_id: t[i], session_id: s });
    await tool('complete_task', { subtask_id: t[i], session_id: s, summary: 'Done and tested.' });
    await tool('link_commit', { commit_sha: sha, subtask_id: t[i], project_id: B, message: `feat(billing): task ${t[i]}` });
  }
  for (const [i, s] of [[4, S3], [5, S3], [6, S2]]) await tool('claim_task', { subtask_id: t[i], session_id: s });

  for (const [summary, rationale, kind, files] of [
    ['Invoices are rendered by a worker, never inside the request', 'Rendering inside the request tied p95 latency to PDF size; a queue keeps /charge fast and retries a failed render on its own.', 'architecture', ['src/invoices/worker.ts']],
    ['Money is stored as integer cents', 'Floats lost a cent on refunds of split payments; integers make every sum exact.', 'pattern', ['src/money.ts']],
    ['Old and new billing run side by side for 14 days before cut-over', 'Two full billing cycles show every difference while the old system is still the source of truth.', 'tradeoff', []],
    ['Webhook events are deduplicated by event id, not by payload hash', 'The provider re-sends the same event with a new timestamp; the id is the only stable key.', 'pattern', ['src/webhooks/handler.ts']],
  ]) await tool('log_decision', { project_id: B, summary, rationale, kind, files_touched: files, session_id: S1 });

  for (const [a, f, files, nr, deps] of [
    ['Render PDFs with headless Chrome inside the request', 'p95 went from 300 ms to 4 s and the pod was OOM-killed under load.', ['src/invoices/pdf.ts'], true, ['puppeteer@22.6.0']],
    ['Dual-write invoices to the old and the new table from the application', 'The two writes drifted on retries; reconciling them took longer than the migration it was meant to avoid.', ['src/invoices/repository.ts'], false, []],
    ['Backfill with one long transaction', 'Held a lock for 40 minutes and blocked checkout. Batches of 5,000 rows work.', ['scripts/backfill-invoices.ts'], false, []],
    ['Retry failed webhooks every second', 'The provider rate-limited the account for an hour. Exponential backoff with jitter works.', ['src/webhooks/retry.ts'], false, []],
  ]) await tool('log_dead_end', { project_id: B, attempted_approach: a, failure_reason: f, files_involved: files, never_retry: nr, dependencies: deps, session_id: S2 });

  await tool('add_note', { project_id: B, body: 'Finance wants the refund approval limit configurable per country before cut-over.', tags: ['refunds', 'waiting'], session_id: S2 });
  await tool('add_note', { project_id: B, body: 'Load test environment is free on Thursdays only.', tags: ['load-test'], session_id: S3 });
  await tool('save_plan', { project_id: B, session_id: S1, plan_md: [
    '# Billing service rewrite', '',
    '1. Map the current flow and freeze the invoice format.',
    '2. Build the service behind idempotency keys; render PDFs in a worker.',
    '3. Backfill history in batches, then run both systems side by side for 14 days.',
    '4. Cut over with a rollback that takes under five minutes.',
  ].join('\n') });
  await tool('update_context', { project_id: B, session_id: S1,
    conventions: 'Money in integer cents. Every endpoint that moves money takes an idempotency key.',
    test_patterns: 'npm test runs unit tests; npm run test:contract replays recorded provider webhooks.',
    deploy_notes: 'Deploys go through the canary for 30 minutes. Rollback: switch the billing flag back to the monolith.' });

  await tool('session_closeout', { project_id: B, session_id: S3, summary: 'Webhook handler replays events by id; side-by-side run started.',
    proposed_decisions: [
      { summary: 'Webhook events are processed in the order of the provider timestamp', rationale: 'Two events for one invoice can arrive out of order; processing by arrival time refunded before charging.', kind: 'pattern', files_touched: ['src/webhooks/handler.ts'] },
      { summary: 'The side-by-side report runs nightly, not on every charge', rationale: 'Comparing on every charge doubled database load during peak hours.', kind: 'tradeoff', files_touched: ['src/compare/report.ts'] },
    ],
    abandoned: [{ approach: 'Polling the provider API every minute instead of webhooks', reason: 'Missed events between polls and used most of the rate limit.', files_involved: ['src/webhooks/poller.ts'] }],
  });

  const m = ids(await tool('bulk_create_tasks', { project_id: M, tasks: [
    { title: 'Three-screen sign-up flow', priority: 'high' }, { title: 'Magic link sign-in', priority: 'high' },
    { title: 'Skip the tour for returning users', priority: 'low' }, { title: 'Track where people drop off', priority: 'medium' } ] }));
  await tool('claim_task', { subtask_id: m[0], session_id: S1 }); await tool('complete_task', { subtask_id: m[0], session_id: S1 });
  await tool('claim_task', { subtask_id: m[1], session_id: S2 });
  await tool('log_dead_end', { project_id: M, attempted_approach: 'Deep links that open the app straight from the magic link email', failure_reason: 'Half of the mail apps open links in their own browser, so the link never reached the app.', files_involved: ['app/auth/magic-link.ts'] });
  await tool('bulk_create_tasks', { project_id: D, tasks: [{ title: 'New navigation', priority: 'medium' }, { title: 'Search across all pages', priority: 'medium' }, { title: 'Getting started in ten minutes', priority: 'high' }] });

  await tool('notify', { kind: 'blocked', title: 'Billing service rewrite', body: 'Cut-over runbook waits for the ops team to confirm the rollback window.', project_id: B });
  await tool('notify', { kind: 'task_completed', title: 'Backfill finished', body: '1.2 million invoices moved in batches of 5,000, checkout never blocked.', project_id: B });

  await tool('propose_plugin', { name: 'done-this-week', title: 'Done this week',
    description: 'A tool that counts the tasks finished in the last 7 days across all projects.',
    code: [
      'export default function register(registry, api) {',
      '  registry.registerTool({',
      "    name: 'plugin_done_this_week',",
      "    description: 'Count the tasks finished in the last 7 days across all projects',",
      "    inputSchema: { type: 'object', properties: {}, additionalProperties: false },",
      '    handler: () => {',
      '      const since = Date.now() - 7 * 24 * 60 * 60 * 1000;',
      "      const done = api.listSubtasks({ status: 'done' }).filter((t) => Date.parse(t.updated_at + 'Z') >= since);",
      '      return { done_this_week: done.length };',
      '    },',
      '  });',
      '}',
    ].join('\n') });
  return B;
}

/** The next Saturday at 09:00 in the zone, as ISO with its offset. */
function nextSaturdayNine(timeZone) {
  const now = new Date();
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(now);
  const add = ((6 - ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday) + 7) % 7) || 7;
  const day = new Date(now.getTime() + add * 86400000);
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(day);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(day)
    .find((p) => p.type === 'timeZoneName').value.replace('GMT', '') || '+00:00';
  return `${ymd}T09:00:00${offset}`;
}

/** Invented data for the catalog plugins the video shows; returns what their tools answered. */
export async function seedPluginData(tool, timeZone) {
  await tool('plugin_fitness_setup', { name: 'Player1', age: 38, height_cm: 182, weight_kg: 84, training_days: ['mon', 'wed', 'fri'],
    quest_time: '07:00', timezone: timeZone, tower: true, chair: true, pushups: 25, pullups: 6, squats: 40, wall_sit: 60, dead_hang: 45, dips: 12 });
  const today = await tool('plugin_fitness_today', {});
  await tool('plugin_remember_save', { key: 'wifi guest password', value: 'in the drawer by the router', category: 'home' });
  const at = nextSaturdayNine(timeZone);
  await tool('plugin_remember_remind', { text: 'Renew the domain for the docs site', at });
  return { training: { type: today.type, exercises: today.exercises.length }, reminder: { due: at } };
}
