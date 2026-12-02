import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The Claude Code plugin (claude-plugin/) ships from this repository: its
// version follows the package, and everything its manifests point at exists.

const root = resolve(__dirname, '..', '..');
const json = <T>(path: string): T => JSON.parse(readFileSync(join(root, path), 'utf8')) as T;

describe('Claude Code plugin', () => {
  it('has the package version, so a release updates the plugin too', () => {
    const pkg = json<{ version: string }>('package.json');
    const plugin = json<{ name: string; version: string }>('claude-plugin/.claude-plugin/plugin.json');
    expect(plugin.name).toBe('shinobi');
    expect(plugin.version).toBe(pkg.version);
  });

  it('server.json (the MCP Registry entry) carries the package version in both places', () => {
    const pkg = json<{ version: string; mcpName: string }>('package.json');
    const server = json<{ name: string; version: string; packages: Array<{ identifier: string; version: string }> }>('server.json');
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.packages.map((p) => p.version)).toEqual([pkg.version]);
  });
  it('is listed in the marketplace at the repository root', () => {
    const market = json<{ plugins: Array<{ name: string; source: string }> }>('.claude-plugin/marketplace.json');
    const entry = market.plugins.find((p) => p.name === 'shinobi');
    expect(entry?.source).toBe('./claude-plugin');
    expect(existsSync(join(root, 'claude-plugin', '.claude-plugin', 'plugin.json'))).toBe(true);
  });

  it('runs one hook script that exists, for the three events the server answers', () => {
    const hooks = json<{ hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> }>('claude-plugin/hooks/hooks.json');
    expect(Object.keys(hooks.hooks).sort()).toEqual(['PostToolUse', 'SessionStart', 'UserPromptSubmit']);
    for (const groups of Object.values(hooks.hooks)) {
      for (const h of groups.flatMap((g) => g.hooks)) {
        // Node, not a shell script: the same command works under sh, Git Bash and PowerShell.
        expect(h.command).toBe('node "${CLAUDE_PLUGIN_ROOT}/hooks/shinobi-hook.mjs"');
      }
    }
    expect(existsSync(join(root, 'claude-plugin', 'hooks', 'shinobi-hook.mjs'))).toBe(true);
  });

  it('the hook sends only what the server uses: never file contents, tool output or the transcript', async () => {
    const hook = (await import(pathToFileURL(join(root, 'claude-plugin', 'hooks', 'shinobi-hook.mjs')).href)) as {
      buildPayload: (input: unknown) => Record<string, unknown> | null;
      resolveServer: (env: Record<string, string | undefined>) => { url: string; token: string };
    };
    const common = { session_id: 's1', cwd: '/work/app', transcript_path: '/home/u/.claude/transcript.jsonl', permission_mode: 'default' };

    expect(hook.buildPayload({ ...common, hook_event_name: 'SessionStart', source: 'startup' })).toEqual({ hook_event_name: 'SessionStart', session_id: 's1', cwd: '/work/app' });
    expect(hook.buildPayload({ ...common, hook_event_name: 'UserPromptSubmit', prompt: 'add a cache' })).toEqual({
      hook_event_name: 'UserPromptSubmit',
      session_id: 's1',
      cwd: '/work/app',
      prompt: 'add a cache',
    });
    const edit = hook.buildPayload({
      ...common,
      hook_event_name: 'PostToolUse',
      tool_name: 'Write',
      tool_input: { file_path: '/work/app/.env', content: 'API_KEY=secret-value' },
      tool_response: { filePath: '/work/app/.env', success: true },
    });
    expect(edit).toEqual({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/work/app', tool_name: 'Write', tool_input: { file_path: '/work/app/.env' } });
    expect(JSON.stringify(edit)).not.toContain('secret-value');
    expect(JSON.stringify(edit)).not.toContain('transcript');

    // Nothing to ask: no request is made at all.
    expect(hook.buildPayload({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } })).toBeNull();
    expect(hook.buildPayload({ ...common, hook_event_name: 'Stop' })).toBeNull();
    expect(hook.buildPayload('not an object')).toBeNull();

    // The same setting works with or without /mcp and a trailing slash.
    for (const url of ['https://shinobi.example.com', 'https://shinobi.example.com/', 'https://shinobi.example.com/mcp', 'https://shinobi.example.com/mcp/']) {
      expect(hook.resolveServer({ CLAUDE_PLUGIN_OPTION_SERVER_URL: url, CLAUDE_PLUGIN_OPTION_TOKEN: ' t ' })).toEqual({ url: 'https://shinobi.example.com', token: 't' });
    }
    expect(hook.resolveServer({ SHINOBI_MCP_URL: 'http://127.0.0.1:8765/mcp' })).toEqual({ url: 'http://127.0.0.1:8765', token: '' });
    expect(hook.resolveServer({})).toEqual({ url: 'http://127.0.0.1:8765', token: '' });
  });

  it("this repository's own hooks run only in cloud sessions, so with the plugin they do not run twice", () => {
    const repo = json<{ hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> }>('.claude/settings.json');
    const commands = Object.values(repo.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.command)));
    expect(commands).toHaveLength(3);
    for (const c of commands) {
      expect(c.startsWith('[ "$CLAUDE_CODE_REMOTE" = true ] || exit 0; ')).toBe(true);
      expect(c).toContain('claude-plugin/hooks/shinobi-hook.mjs');
    }
  });

  it('takes the MCP server URL and token from the plugin settings', () => {
    const mcp = json<{ mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }> }>('claude-plugin/.mcp.json');
    expect(mcp.mcpServers['shinobi']).toEqual({
      type: 'http',
      url: '${user_config.server_url}/mcp',
      headers: { Authorization: 'Bearer ${user_config.token}' },
    });
  });
});
