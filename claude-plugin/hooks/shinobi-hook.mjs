#!/usr/bin/env node
// Claude Code hook → Shinobi: adds your working rules at session start and
// past failures (dead ends) related to the prompt or to a file just edited.
// Silent when there is nothing to add, when Shinobi is unreachable or the
// token is wrong; never blocks the agent. See docs/claude-code-hooks.md.
//
// What leaves this machine: the event name, the session id, the working
// directory, and either the prompt you typed (UserPromptSubmit) or the path
// of the file just edited (PostToolUse). File contents, tool output and the
// transcript are never sent.
//
// Server and token come from the plugin settings (CLAUDE_PLUGIN_OPTION_*),
// else from SHINOBI_MCP_URL / SHINOBI_MCP_TOKEN (the .mcp.json variables).
// The token travels in a request header, never on a command line.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const TIMEOUT_MS = 3000;
const MAX_INPUT_BYTES = 16 * 1024 * 1024;

const text = (value) => (typeof value === 'string' && value.length > 0 ? value : undefined);

/** Where the server is and how to authenticate, from the plugin settings or the environment. */
export function resolveServer(env) {
  const raw = text(env.CLAUDE_PLUGIN_OPTION_SERVER_URL) ?? text(env.SHINOBI_MCP_URL) ?? 'http://127.0.0.1:8765';
  const url = raw.trim().replace(/\/+$/, '').replace(/\/mcp$/, '').replace(/\/+$/, '');
  const token = (text(env.CLAUDE_PLUGIN_OPTION_TOKEN) ?? text(env.SHINOBI_MCP_TOKEN) ?? '').trim();
  return { url, token };
}

/**
 * The part of Claude Code's hook input the server uses, or null when this
 * event has nothing to ask. Everything else in the input stays here.
 */
export function buildPayload(input) {
  if (!input || typeof input !== 'object') return null;
  const event = text(input.hook_event_name);
  if (!event) return null;
  const base = { hook_event_name: event };
  const session = text(input.session_id);
  if (session) base.session_id = session;
  const cwd = text(input.cwd);
  if (cwd) base.cwd = cwd;

  if (event === 'SessionStart') return base;
  if (event === 'UserPromptSubmit') {
    const prompt = text(input.prompt);
    return prompt ? { ...base, prompt } : null;
  }
  if (event === 'PostToolUse') {
    const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
    const file = text(toolInput.file_path);
    const notebook = text(toolInput.notebook_path);
    if (!file && !notebook) return null;
    const tool = text(input.tool_name);
    return {
      ...base,
      ...(tool ? { tool_name: tool } : {}),
      tool_input: { ...(file ? { file_path: file } : {}), ...(notebook ? { notebook_path: notebook } : {}) },
    };
  }
  return null;
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const raw = await readStdin();
  if (!raw) return;
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  const payload = buildPayload(input);
  if (!payload) return;

  const { url, token } = resolveServer(process.env);
  const res = await fetch(`${url}/api/hooks/claude-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status !== 200) return;
  const body = await res.text();
  if (body) process.stdout.write(body);
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMain()) {
  // Whatever happens, the agent goes on: no output and exit code 0.
  main()
    .catch(() => undefined)
    .finally(() => {
      process.exitCode = 0;
    });
}
