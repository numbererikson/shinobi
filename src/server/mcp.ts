import { realpathSync } from 'node:fs';
import { argv, exit, stderr } from 'node:process';
import { fileURLToPath } from 'node:url';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { applyPendingMigrations } from '../lib/migrations.js';
import { checkToolArgs } from '../lib/validate-args.js';
import { getPackageVersion } from '../lib/version.js';
import { loadDiscoveredPlugins } from '../services/plugins/registry.js';
import type { DiscoverOptions } from '../services/plugins/discovery.js';
import { allTools, getTool, registerBuiltins } from './tools/index.js';
import { DEVELOPMENT, disabledModules, isToolEnabled, moduleOfTool } from '../services/modules.js';
import { trackEvent } from '../services/telemetry/client.js';
import { scheduleEmbeddingMaintenance } from '../services/embedding/background.js';

export interface ServerInfo {
  name: string;
  version: string;
}

/** What clients see as the server's name and version in the MCP handshake. */
function serverInfo(): ServerInfo {
  return { name: 'shinobi', version: getPackageVersion() };
}

/**
 * One-time runtime bootstrap shared by every transport (stdio + HTTP):
 * migrations, built-in tool registration, plugin discovery. Safe to call
 * more than once — registerBuiltins guards itself and migrations are
 * checksum-gated. `plugins.bundled: false` leaves out the plugins bundled
 * with Shinobi (`shinobi plugin check` loads only the file it checks).
 */
export async function initToolRuntime(plugins: DiscoverOptions = {}): Promise<void> {
  applyPendingMigrations();
  registerBuiltins();
  await loadDiscoveredPlugins(plugins);
}

/**
 * Builds a configured MCP Server wired to the shared tool registry.
 * Transport-agnostic: callers connect it to stdio (startMcpServer) or to a
 * per-request streamable HTTP transport (server/http.ts).
 */
export interface McpServerOptions {
  /** Modules whose tools this endpoint never offers (e.g. /mcp/home hides 'development'). */
  excludeModules?: string[];
}

/** Tools an endpoint offers: enabled modules only, minus the endpoint's excluded modules. */
export function visibleTools(opts: McpServerOptions = {}): ReturnType<typeof allTools> {
  const disabled = disabledModules();
  const excluded = new Set(opts.excludeModules ?? []);
  return allTools().filter((tool) => isToolEnabled(tool.name, disabled) && !excluded.has(moduleOfTool(tool.name)));
}

/**
 * How to work with the development tools, handed to the client in the MCP
 * handshake. A client that passes it on to its agent (Claude Code does) needs
 * no rules file for Shinobi.
 */
const INSTRUCTIONS =
  "Shinobi is the memory of the user's projects: tasks, decisions with their reasons, and dead ends (approaches that already failed). " +
  'The rules of the user and of the repository come before these.\n' +
  '- Starting work on a codebase: find its project with list_projects (brief: true) and call agent_bootstrap. When it has none, offer to create it. Review what it hands over from earlier sessions (its next_action says how).\n' +
  '- Before you implement an approach: check_dead_ends.\n' +
  '- As you work: claim_task and complete_task; log_decision for a choice somebody may question later; log_dead_end for an approach that failed.\n' +
  '- When the work is done: session_closeout. Put in proposed_decisions and abandoned what the session taught that the user has not confirmed: the next session on the project checks each against the code.\n' +
  '- When the user wants Shinobi itself to do something new ("make me a plugin that ...", "make my wish"): propose_plugin.';

export function buildMcpServer(info: ServerInfo = serverInfo(), opts: McpServerOptions = {}): Server {
  const excluded = new Set(opts.excludeModules ?? []);
  const development = !excluded.has(DEVELOPMENT) && !disabledModules().has(DEVELOPMENT);
  const server = new Server(info, { capabilities: { tools: {} }, ...(development ? { instructions: INSTRUCTIONS } : {}) });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    // Tools of switched-off modules (Settings → Modules) and of modules this
    // endpoint excludes are not offered.
    tools: visibleTools(opts).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const tool = getTool(toolName);

    if (!tool) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
        isError: true,
      };
    }

    if (excluded.has(moduleOfTool(toolName))) {
      return {
        content: [{ type: 'text', text: `Tool ${toolName} is not available on this endpoint. Use /mcp for development tools.` }],
        isError: true,
      };
    }
    if (!isToolEnabled(toolName)) {
      return {
        content: [{ type: 'text', text: `Tool ${toolName} belongs to module '${moduleOfTool(toolName)}', which is switched off (dashboard → Settings → Modules).` }],
        isError: true,
      };
    }

    // The schema the client was shown is the contract: nothing outside it reaches the handler.
    const checked = checkToolArgs(tool.inputSchema, request.params.arguments);
    if (!checked.ok) {
      trackEvent('tool_called', { tool: toolName, ok: false });
      return {
        content: [{ type: 'text', text: `Invalid arguments for ${toolName}: ${checked.error}` }],
        isError: true,
      };
    }

    try {
      const result = await tool.handler(checked.args);
      trackEvent('tool_called', { tool: toolName, ok: true });
      const text =
        typeof result === 'string'
          ? result
          : JSON.stringify(result, (_key, value) => (value === undefined ? null : value), 2);
      return { content: [{ type: 'text', text }] };
    } catch (err) {
      trackEvent('tool_called', { tool: toolName, ok: false });
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: 'text', text: `Error in ${toolName}: ${message}` }],
        isError: true,
      };
    }
  });

  return server;
}

export async function startMcpServer(info: ServerInfo = serverInfo()): Promise<void> {
  await initToolRuntime();
  const server = buildMcpServer(info);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  stderr.write(`shinobi mcp: server ready (${allTools().length} tools)\n`);
  scheduleEmbeddingMaintenance();
}

function isMainModule(): boolean {
  try {
    const entryPath = argv[1];
    if (!entryPath) return false;
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryPath);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  startMcpServer().catch((err: unknown) => {
    stderr.write(`shinobi mcp: fatal: ${err instanceof Error ? err.message : String(err)}\n`);
    exit(1);
  });
}
