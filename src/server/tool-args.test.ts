import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { closeDb, getDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { createPushActions } from '../models/plugin_push_actions.js';
import { DEVELOPMENT, setModuleEnabled } from '../services/modules.js';
import { runPluginPushAction } from '../services/plugins/notify.js';
import { registerPluginPage, resetPluginPages, runPluginPageAction } from '../services/plugins/pages.js';
import { recordPlugin, resetPluginState } from '../services/plugins/state.js';
import { buildMcpServer } from './mcp.js';
import { allTools, getTool, registerBuiltins } from './tools/index.js';
import { appendTool } from './tools/registry.js';

// One rule for every way a tool is reached: an MCP call, a button on a plugin
// page, a button on a notification. None of them may hand a handler arguments
// its inputSchema does not describe.

const PLUGIN = 'user/blocker';
const TOOL = 'plugin_blocker_pause';
let tmp: string;
let client: Client;
/** What the plugin tool's handler was called with. */
let received: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-tool-args-'));
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_EMBED_PROVIDER = 'none';
  applyPendingMigrations();
  registerBuiltins();

  recordPlugin({ name: PLUGIN, source: 'user', module_path: 'file:///blocker.mjs', tools_registered: [TOOL], pages_registered: [], schedules_registered: [], error: null });
  appendTool({
    name: TOOL,
    description: 'Pause blocking for a while.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['minutes'],
      properties: { minutes: { type: 'integer', minimum: 1, maximum: 1440 }, target: { type: 'string', maxLength: 40 } },
    },
    handler: (args) => {
      received.push(args);
      return { paused: args['minutes'] };
    },
  });
  registerPluginPage(PLUGIN, { id: 'blocker', title: 'Blocker', render: () => [] });

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await buildMcpServer({ name: 'shinobi', version: 'test' }).connect(serverSide);
  client = new Client({ name: 'test', version: '1' });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client.close();
  resetPluginPages();
  resetPluginState();
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_EMBED_PROVIDER;
  delete process.env.SHINOBI_CONFIG_DIR;
});

afterEach(() => {
  received = [];
});

async function call(name: string, args: unknown): Promise<{ isError: boolean; text: string }> {
  const result = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: result.isError === true, text: result.content[0]?.text ?? '' };
}

describe('the MCP handshake', () => {
  const instructionsOf = async (opts?: Parameters<typeof buildMcpServer>[1]): Promise<string | undefined> => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await buildMcpServer({ name: 'shinobi', version: 'test' }, opts).connect(serverSide);
    const visitor = new Client({ name: 'visitor', version: '1' });
    await visitor.connect(clientSide);
    const text = visitor.getInstructions();
    await visitor.close();
    return text;
  };

  it('tells the agent how to work with the development tools, where it has them', async () => {
    const text = (await instructionsOf())!;
    for (const tool of ['list_projects', 'agent_bootstrap', 'check_dead_ends', 'claim_task', 'complete_task', 'log_decision', 'log_dead_end', 'session_closeout', 'propose_plugin']) {
      expect(text).toContain(tool);
      expect(getTool(tool), tool).toBeDefined();
    }
    // What the session taught goes to the user through these closeout fields.
    const closeout = getTool('session_closeout')!.inputSchema as { properties: Record<string, unknown> };
    for (const field of ['proposed_decisions', 'abandoned']) {
      expect(text).toContain(field);
      expect(closeout.properties[field], field).toBeDefined();
    }
    expect(text.length).toBeLessThan(1500); // it is in front of the agent all the time
    expect(await instructionsOf({ excludeModules: [DEVELOPMENT] })).toBeUndefined();
    setModuleEnabled(DEVELOPMENT, false);
    expect(await instructionsOf()).toBeUndefined();
    setModuleEnabled(DEVELOPMENT, true);
  });
});

describe('an MCP call', () => {
  it('refuses arguments outside the schema before the handler runs', async () => {
    const before = (getDb().prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }).n;
    expect(await call('create_project', { title: 'Docs', priorty: 'high' })).toEqual({
      isError: true,
      text: expect.stringMatching(/^Invalid arguments for create_project: unknown argument 'priorty' \(this tool takes: title, /),
    });
    expect((await call('create_project', { title: 'Docs', priority: 'asap' })).text).toMatch(/argument 'priority' must be one of: low, medium, high, urgent/);
    expect((await call('create_project', {})).text).toMatch(/argument 'title' is required/);
    expect((getDb().prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }).n).toBe(before);

    expect((await call(TOOL, { minutes: 100000 })).text).toBe(`Invalid arguments for ${TOOL}: argument 'minutes' must be at most 1440 (got 100000)`);
    expect(received).toEqual([]);
  });

  it('reads a number sent as text and ignores null for an optional argument', async () => {
    const created = await call('create_project', { title: 'Docs', description: null, due_date: null });
    expect(created.isError).toBe(false);
    const id = (JSON.parse(created.text) as { id: number }).id;

    const task = await call('create_task', { title: 'Write the guide', project_id: String(id), description: 'first draft', due_date: '2030-01-01' });
    expect(task.isError).toBe(false);
    const made = JSON.parse(task.text) as { id: number; project_id: number };
    expect(made.project_id).toBe(id);

    // null leaves a field alone; an empty string clears the ones that may be empty.
    const untouched = JSON.parse((await call('update_subtask', { subtask_id: made.id, description: null, due_date: null })).text) as { description: string | null; due_date: string | null };
    expect(untouched).toMatchObject({ description: 'first draft', due_date: '2030-01-01' });
    const cleared = JSON.parse((await call('update_subtask', { subtask_id: made.id, description: '', due_date: '' })).text) as { description: string | null; due_date: string | null };
    expect(cleared).toMatchObject({ description: null, due_date: null });

    expect(await call(TOOL, { minutes: '30', target: null })).toEqual({ isError: false, text: JSON.stringify({ paused: 30 }, null, 2) });
    expect(received).toEqual([{ minutes: 30 }]);
  });
});

describe('a button on a plugin page', () => {
  it('goes through the same check', async () => {
    const refused = await runPluginPageAction('blocker', TOOL, { minutes: 0 });
    expect(refused).toMatchObject({ status: 'failed', error: "invalid arguments: argument 'minutes' must be at least 1 (got 0)" });
    expect(await runPluginPageAction('blocker', TOOL, { minutes: 5, everyone: true })).toMatchObject({ status: 'failed', error: expect.stringMatching(/unknown argument 'everyone'/) });
    expect(received).toEqual([]);

    // A form field arrives as text.
    expect(await runPluginPageAction('blocker', TOOL, { minutes: '45' })).toMatchObject({ status: 'ok', result: { paused: 45 } });
    expect(received).toEqual([{ minutes: 45 }]);
  });
});

describe('a button on a notification', () => {
  it('goes through the same check', async () => {
    // One press per notification, so the two buttons belong to two notifications.
    createPushActions('n-bad', PLUGIN, [{ token: 'tok-bad', tool: TOOL, args: { minutes: 99999 } }], 60);
    createPushActions('n-good', PLUGIN, [{ token: 'tok-good', tool: TOOL, args: { minutes: 15 } }], 60);
    expect(await runPluginPushAction('tok-bad')).toEqual({ status: 'failed', error: "invalid arguments: argument 'minutes' must be at most 1440 (got 99999)" });
    expect(received).toEqual([]);
    expect(await runPluginPushAction('tok-good')).toEqual({ status: 'ok', result: { paused: 15 } });
  });
});

describe('built-in tools state a schema the check can enforce', () => {
  const builtins = () => allTools().filter((t) => !t.name.startsWith('plugin_'));

  it('every tool takes an object, names its arguments and refuses the rest', () => {
    expect(builtins().length).toBeGreaterThan(30);
    for (const tool of builtins()) {
      const schema = tool.inputSchema as { type?: unknown; properties?: unknown; additionalProperties?: unknown; required?: unknown };
      expect(schema.type, tool.name).toBe('object');
      expect(typeof schema.properties, tool.name).toBe('object');
      expect(schema.additionalProperties, tool.name).toBe(false);
      for (const name of (schema.required as string[] | undefined) ?? []) {
        expect(Object.keys(schema.properties as object), `${tool.name} requires '${name}'`).toContain(name);
      }
    }
  });

  it('every argument a handler reads is one a tool of its file declares', async () => {
    // A handler that reads an argument no schema in its file declares could
    // never receive it: the check drops such a call first.
    const dir = join(dirname(fileURLToPath(import.meta.url)), 'tools');
    const READS = /(?:get|require)(?:String|Number|Boolean|NumberArray|StringArray|Object)\(args, '([a-z_]+)'|args\['([a-z_]+)'\]/g;
    const isTool = (v: unknown): v is { inputSchema: { properties?: Record<string, unknown> } } =>
      typeof v === 'object' && v !== null && 'inputSchema' in v && 'handler' in v;
    const problems: string[] = [];
    let filesWithTools = 0;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const exported = Object.values((await import(`./tools/${file.replace(/\.ts$/, '')}.ts`)) as Record<string, unknown>);
      const tools = exported.flatMap((v) => (Array.isArray(v) ? v.filter(isTool) : []));
      if (tools.length === 0) continue;
      filesWithTools++;
      const declared = new Set(tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {})));
      for (const m of readFileSync(join(dir, file), 'utf8').matchAll(READS)) {
        const name = m[1] ?? m[2]!;
        if (!declared.has(name)) problems.push(`${file}: reads '${name}' but declares no such argument`);
      }
    }
    expect(filesWithTools).toBeGreaterThan(10);
    expect(problems).toEqual([]);
  });

  it('is what tools/list shows', async () => {
    const listed = (await client.listTools()).tools.find((t) => t.name === 'create_project');
    expect(listed?.inputSchema).toEqual(getTool('create_project')?.inputSchema);
  });
});
