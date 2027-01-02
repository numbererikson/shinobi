#!/usr/bin/env node
// First, before any other module runs: in the Docker image this hands the data
// directory to the account SHINOBI_RUN_AS names and becomes it (lib/run-as.ts).
import './lib/run-as-startup.js';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { argv, env, exit, stderr, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { readEnvFile } from './dashboard/settings-store.js';

// Hydrate process.env from ~/.shinobi/.env so that settings written via the
// dashboard Settings UI (or `shinobi sync init`) are visible to code paths
// that read process.env directly (dashboard host/port/auth,
// embedding factory, etc). Existing env vars win — caller-supplied env is
// always authoritative.
try {
  const parsed = readEnvFile();
  for (const [k, v] of Object.entries(parsed.values)) {
    if (env[k] === undefined) env[k] = v;
  }
} catch {
  // .env missing or unreadable on a fresh install — nothing to hydrate.
}

import { printInitSummary, printMcpConfig, runInit } from './commands/init.js';
import { costIngest } from './commands/cost.js';
import { runDigest } from './commands/digest.js';
import { runDispatch } from './commands/dispatch.js';
import { embedBackfill, embedStatus } from './commands/embed.js';
import { parsePluginCheck, pluginCheck } from './commands/plugin.js';
import { runSwarm } from './commands/swarm.js';
import { syncInit, syncPull, syncPush, syncStatus } from './commands/sync.js';
import { tokenCreate, tokenList, tokenRevoke } from './commands/token.js';
import { startDashboard } from './dashboard/server.js';
import { applyPendingMigrations } from './lib/migrations.js';
import { startMcpServer } from './server/mcp.js';

const COMMANDS = ['init', 'mcp', 'dashboard', 'serve', 'migrate', 'sync', 'embed', 'token', 'cost', 'digest', 'dispatch', 'swarm', 'plugin'] as const;
type Command = (typeof COMMANDS)[number];

function readVersion(): string {
  try {
    const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function printUsage(): void {
  stdout.write(`shinobi — task spine, decisions and searched dead ends for AI coding agents

Usage:
  shinobi <command> [options]

Commands:
  init                            Bootstrap ~/.shinobi/ and write MCP config (.mcp.json + .cursor/mcp.json)
  init --print-config             Print the MCP server JSON snippet to stdout (for Cline / Continue / Zed)
  mcp                             Run the MCP server over stdio (invoked by the MCP client)
  migrate                         Apply pending SQL migrations
  sync init <path> [branch]       Configure a local git repo as the cross-machine sync target
  sync push                       Snapshot the DB and commit it to the sync repo
  sync pull                       Restore the DB from the sync repo's snapshot
  sync status                     Show last push/pull timestamps and git status
  embed status                    Which embedding model semantic search uses and how many rows it covers
  embed backfill                  Embed rows the current model has not seen (servers also do this on start-up)
  dashboard                       Start the web dashboard on localhost (default port 8765)
  serve [--host H] [--port P]     Start the dashboard + MCP streamable HTTP endpoint (/mcp) in one process
                                  Non-loopback hosts get token auth automatically (see docs/remote-mcp.md)
  token create <name>             Create an agent token (for /mcp and the Claude Code hook only); shown once
  token list                      List agent tokens and when each was last used
  token revoke <id>               Withdraw an agent token
  plugin check <file> [--set <setting>=<value>] [--call <tool> [name=value ...]] [--run <schedule>]
                                  Try a plugin file in a throwaway Shinobi: what it adds, and what is wrong with it
  cost ingest [--since H]         Parse Claude Code transcripts under ~/.claude/projects/ and upsert per-session AI token cost (USD)
  cost ingest --source <dir>      Override transcript root (e.g. another machine's mirrored directory)
  digest [--workspace W] [--telegram]   Render weekly Markdown summary → <config dir>/digests/YYYY-WW.md
  digest --since YYYY-MM-DD --until YYYY-MM-DD   Custom window (otherwise last 7 days)
  dispatch [--project N] [--once|--drain]   Autonomous loop: pull next_task → run worker → complete/unblock → repeat
           [--interval S] [--max-failures N]    --once = one cycle; --drain = until backlog empty; else idle-poll (30s)
                                  --max-failures halts after N consecutive blocked tasks (default 3; 0 = unlimited)
                                  Worker command via SHINOBI_WORKER_CMD (e.g. 'claude -p "$SHINOBI_TASK_PROMPT"');
                                  unset → dry-run. Task exposed as $SHINOBI_TASK_ID/_TITLE/_PROMPT.
  swarm --agents N [--project N]        Run N dispatch loops in parallel, each in its own git worktree/branch,
        [--once|--drain] [--interval S]   all sharing one brain. Atomic claim guarantees no two agents take the
        [--max-failures N]              same task. --no-worktree runs in the current dir; --keep-worktrees
        [--no-worktree] [--keep-worktrees]   leaves agent branches for review instead of removing them.

Options:
  --version, -v                   Print the installed shinobi version and exit
  --help, -h                      Print this help and exit
  --force                         For \`init\`, overwrite an existing .mcp.json and .cursor/mcp.json
`);
}

async function runMigrate(): Promise<void> {
  const result = applyPendingMigrations();
  stdout.write(
    `applied=${result.applied.length} skipped=${result.skipped.length} mismatched=${result.mismatched.length}\n`,
  );
  if (result.applied.length > 0) {
    stdout.write(`  applied: ${result.applied.join(', ')}\n`);
  }
  if (result.mismatched.length > 0) {
    stderr.write(`CHECKSUM MISMATCH: ${result.mismatched.join(', ')}\n`);
    exit(2);
  }
}

async function dispatchInit(rest: string[]): Promise<void> {
  if (rest.includes('--print-config')) {
    printMcpConfig();
    return;
  }
  const force = rest.includes('--force');
  const result = runInit({ force });
  printInitSummary(result);
}

async function dispatchCost(rest: string[]): Promise<void> {
  const sub = rest[0];
  if (sub !== 'ingest') {
    stderr.write(`cost: unknown subcommand "${sub ?? ''}". Use: ingest [--since H] [--source DIR]\n`);
    exit(1);
    return;
  }
  const options: Parameters<typeof costIngest>[0] = {};
  for (let i = 1; i < rest.length; i++) {
    const v = rest[i];
    if (v === '--since' && rest[i + 1]) {
      options.sinceHours = Number(rest[++i]);
    } else if (v === '--source' && rest[i + 1]) {
      options.source = rest[++i];
    } else if (v === '--project' && rest[i + 1]) {
      options.projectFilter = rest[++i];
    } else if (v === '--quiet') {
      options.quiet = true;
    } else {
      stderr.write(`cost ingest: unknown option "${v}"\n`);
      exit(1);
      return;
    }
  }
  applyPendingMigrations();
  costIngest(options);
}

async function dispatchEmbed(rest: string[]): Promise<void> {
  const sub = rest[0];
  applyPendingMigrations();
  if (sub === 'status') {
    await embedStatus();
    return;
  }
  if (sub === 'backfill') {
    if (!(await embedBackfill())) exit(1);
    return;
  }
  stderr.write('embed: expected "status" or "backfill"\n');
  exit(1);
}

async function dispatchToken(rest: string[]): Promise<void> {
  const [sub, ...args] = rest;
  applyPendingMigrations();
  try {
    if (sub === 'create') {
      tokenCreate(args.join(' '));
      return;
    }
    if (sub === 'list' && args.length === 0) {
      tokenList();
      return;
    }
    if (sub === 'revoke' && args.length === 1 && /^\d+$/.test(args[0]!)) {
      if (!tokenRevoke(Number(args[0]))) {
        stderr.write(`token revoke: no agent token #${args[0]}\n`);
        exit(1);
      }
      return;
    }
  } catch (err) {
    stderr.write(`token ${sub}: ${err instanceof Error ? err.message : String(err)}\n`);
    exit(1);
    return;
  }
  stderr.write('token: expected "create <name>", "list" or "revoke <id>"\n');
  exit(1);
}

async function dispatchDigest(rest: string[]): Promise<void> {
  const options: Parameters<typeof runDigest>[0] = {};
  for (let i = 0; i < rest.length; i++) {
    const v = rest[i];
    if (v === '--workspace' && rest[i + 1]) options.workspace = rest[++i];
    else if (v === '--since' && rest[i + 1]) options.sinceIso = rest[++i];
    else if (v === '--until' && rest[i + 1]) options.untilIso = rest[++i];
    else if (v === '--out' && rest[i + 1]) options.out = rest[++i];
    else if (v === '--telegram') options.telegram = true;
    else if (v === '--no-write') options.noWrite = true;
    else if (v === '--quiet') options.quiet = true;
    else {
      stderr.write(`digest: unknown option "${v}"\n`);
      exit(1);
      return;
    }
  }
  applyPendingMigrations();
  await runDigest(options);
}

async function dispatchServe(rest: string[]): Promise<void> {
  const options: Parameters<typeof startDashboard>[0] = { mcp: true };
  for (let i = 0; i < rest.length; i++) {
    const v = rest[i];
    if (v === '--host' && rest[i + 1]) options.host = rest[++i];
    else if (v === '--port' && rest[i + 1]) options.port = Number(rest[++i]);
    else {
      stderr.write(`serve: unknown option "${v}"\n`);
      exit(1);
      return;
    }
  }
  applyPendingMigrations();
  await startDashboard(options);
}

async function dispatchDispatch(rest: string[]): Promise<void> {
  const options: Parameters<typeof runDispatch>[0] = {};
  for (let i = 0; i < rest.length; i++) {
    const v = rest[i];
    if (v === '--project' && rest[i + 1]) options.projectId = Number(rest[++i]);
    else if (v === '--once') options.once = true;
    else if (v === '--drain') options.drain = true;
    else if (v === '--interval' && rest[i + 1]) options.intervalMs = Number(rest[++i]) * 1000;
    else if (v === '--max-failures' && rest[i + 1]) options.maxFailures = Number(rest[++i]);
    else {
      stderr.write(`dispatch: unknown option "${v}"\n`);
      exit(1);
      return;
    }
  }
  const workerCmd = env['SHINOBI_WORKER_CMD'];
  if (workerCmd) options.workerCmd = workerCmd;
  applyPendingMigrations();
  await runDispatch(options);
}

async function dispatchSwarm(rest: string[]): Promise<void> {
  const options: Parameters<typeof runSwarm>[0] = { agents: 2 };
  for (let i = 0; i < rest.length; i++) {
    const v = rest[i];
    if (v === '--agents' && rest[i + 1]) options.agents = Number(rest[++i]);
    else if (v === '--project' && rest[i + 1]) options.projectId = Number(rest[++i]);
    else if (v === '--once') options.once = true;
    else if (v === '--drain') options.drain = true;
    else if (v === '--interval' && rest[i + 1]) options.intervalMs = Number(rest[++i]) * 1000;
    else if (v === '--max-failures' && rest[i + 1]) options.maxFailures = Number(rest[++i]);
    else if (v === '--no-worktree') options.useWorktrees = false;
    else if (v === '--keep-worktrees') options.keepWorktrees = true;
    else if (v === '--worktree-base' && rest[i + 1]) options.worktreeBase = rest[++i];
    else {
      stderr.write(`swarm: unknown option "${v}"\n`);
      exit(1);
      return;
    }
  }
  if (!Number.isInteger(options.agents) || options.agents < 1) {
    stderr.write('swarm: --agents must be a positive integer\n');
    exit(1);
    return;
  }
  applyPendingMigrations();
  await runSwarm(options);
}

async function dispatchSync(rest: string[]): Promise<void> {
  const sub = rest[0];
  if (!sub) {
    stderr.write('sync: missing subcommand. Use: init | push | pull | status\n');
    exit(1);
    return;
  }
  switch (sub) {
    case 'init': {
      const repoPath = rest[1];
      if (!repoPath) {
        stderr.write('sync init: missing <repo-path>\n');
        exit(1);
        return;
      }
      syncInit(repoPath, rest[2]);
      return;
    }
    case 'push':
      await syncPush();
      return;
    case 'pull':
      await syncPull();
      return;
    case 'status':
      syncStatus();
      return;
    default:
      stderr.write(`sync: unknown subcommand "${sub}"\n`);
      exit(1);
  }
}

async function dispatchPlugin(rest: string[]): Promise<void> {
  const [sub, ...args] = rest;
  const parsed = sub === 'check' ? parsePluginCheck(args) : ({ ok: false, error: 'expected "check <file>"' } as const);
  if (!parsed.ok) {
    stderr.write(`plugin: ${parsed.error}. Use: plugin check <file> [--set <setting>=<value>] [--call <tool> [name=value ...]] [--run <schedule>]\n`);
    exit(1);
    return;
  }
  // A plugin may leave timers or connections open: they end with the process.
  exit((await pluginCheck(parsed.file, parsed.steps)) ? 0 : 1);
}

async function main(): Promise<void> {
  const [, , rawCommand, ...rest] = argv;

  // Also behind a command: asking for help never starts anything.
  if (!rawCommand || rawCommand === '--help' || rawCommand === '-h' || rest.includes('--help') || rest.includes('-h')) {
    printUsage();
    return;
  }

  if (rawCommand === '--version' || rawCommand === '-v') {
    stdout.write(`shinobi ${readVersion()}\n`);
    return;
  }

  if (!COMMANDS.includes(rawCommand as Command)) {
    stderr.write(`shinobi: unknown command "${rawCommand}"\n\n`);
    printUsage();
    exit(1);
  }

  const command = rawCommand as Command;

  switch (command) {
    case 'init':
      await dispatchInit(rest);
      return;
    case 'mcp':
      await startMcpServer();
      return;
    case 'migrate':
      await runMigrate();
      return;
    case 'sync':
      await dispatchSync(rest);
      return;
    case 'embed':
      await dispatchEmbed(rest);
      return;
    case 'token':
      await dispatchToken(rest);
      return;
    case 'dashboard':
      applyPendingMigrations();
      await startDashboard();
      return;
    case 'serve':
      await dispatchServe(rest);
      return;
    case 'cost':
      await dispatchCost(rest);
      return;
    case 'digest':
      await dispatchDigest(rest);
      return;
    case 'dispatch':
      await dispatchDispatch(rest);
      return;
    case 'swarm':
      await dispatchSwarm(rest);
      return;
    case 'plugin':
      await dispatchPlugin(rest);
      return;
  }
}

main().catch((err: unknown) => {
  stderr.write(`shinobi: fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  exit(1);
});
