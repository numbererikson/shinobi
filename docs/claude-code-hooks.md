# Claude Code plugin and hooks: rules and dead ends without asking

`agent_bootstrap` and `check_dead_ends` only help when the agent remembers to
call them. With the Shinobi hooks, Claude Code adds them to the agent's
context by itself:

| When | What the agent gets |
| --- | --- |
| A session starts, resumes or is compacted (`SessionStart`) | Your working rules for every project (`update_conventions`, or **Conventions** in the dashboard). Also, when a device of yours is sent notifications and confirms showing none, a note that asks the agent to tell you, and the plugins you wished for on the dashboard's **Plugins** page, for the agent to offer to make (each at most once in 12 hours). Nothing when there is none of these. |
| You send a prompt (`UserPromptSubmit`) | Up to three dead ends that mean nearly the same as the prompt: a closer match than `check_dead_ends` asks for ([cut-offs](embedding-providers.md)). Without an embedding model: those whose approach shares at least two significant words with it, and one in four of its words for longer prompts. Text the harness injects (system reminders, task and PR notifications, a subagent's report, a local command's output) is ignored. |
| The agent edits a file (`PostToolUse` on Edit/Write/MultiEdit/NotebookEdit) | Dead ends recorded for that file. A bare name such as `README.md` on a dead end matches only that path, not every README. |

Behaviour:

- **Silent by default.** Nothing is added when nothing matches.
- **No repeats.** Each dead end appears at most once per session, and each
  file is checked once per session.
- **Never in the way.** The hook never blocks the agent. If Shinobi is down
  or the token is wrong, it exits quietly after at most 3 s.
- **Obsolete ones drop out.** Dead ends marked obsolete (`update_dead_end`)
  are skipped, and so are suggestions nobody has confirmed yet (they show in
  `check_dead_ends`; see [github-integration.md](github-integration.md#suggested-dead-ends)).
  A dead end flagged as possibly outdated (a recorded dependency changed) is
  shown with that note.
- **Measured.** Every dead-end warning is logged as activity `dead_end_hook`
  in the project timeline, and asks the agent to say once whether it was
  useful (`update_dead_end` with `helped`). The project's **Dead ends** page
  shows the last 30 days: how many warnings, how many called useful.
- **A device that stopped receiving is reported here.** A phone that no
  longer gets notifications cannot be told by a notification. When a device
  accepted three or more notifications over more than six hours and
  confirmed showing none, the next session start says so (which device,
  since when, what to do), once per incident and at most every 12 hours.
  See [remote-mcp.md](remote-mcp.md#how-far-a-notification-gets).

## What the hook sends

The hook is a small Node script that runs on the machine where Claude Code
runs. For each event it sends one request to your Shinobi server with:

- the event name (`SessionStart`, `UserPromptSubmit` or `PostToolUse`);
- the session id and the working directory;
- for `UserPromptSubmit`: the prompt you typed;
- for `PostToolUse`: the tool name and the **path** of the edited file.

Nothing else from Claude Code's hook input leaves the machine: no file
contents, no tool output, no transcript. The token is sent in a request
header. An agent token is enough: the hook's address
(`POST /api/hooks/claude-code`) and the MCP endpoints are exactly what an
agent token opens.

## Requirements

- A Shinobi server reachable over HTTP: your own server
  ([remote-mcp.md](remote-mcp.md)), or `shinobi serve` on this machine.
  `shinobi dashboard` is not enough for the plugin, because it has no `/mcp`
  endpoint.
- Node on `PATH` (the hook runs `node`). It works the same on Windows, macOS
  and Linux.

## Install the plugin (recommended)

The plugin brings the MCP server and the hooks in one install, for every
project on the machine:

```
/plugin install shinobi --marketplace numbererikson/shinobi
```

This one-line form needs Claude Code 2.1.275 or newer. On older versions:

```
/plugin marketplace add numbererikson/shinobi
/plugin install shinobi@shinobi
```

Claude Code asks for two settings (change them later under `/plugin`):

- **Shinobi server URL**, without `/mcp` and without a trailing slash:
  `http://127.0.0.1:8765` for a local `shinobi serve`, or your server, for
  example `https://shinobi.example.com`.
- **The token** (the setting is labelled "Token"): an **agent
  token** created for this machine. Create it in the dashboard under
  **Settings & modules → Agent tokens**, or with `shinobi token create <name>`
  on the machine that runs the server
  ([remote-mcp.md](remote-mcp.md#create-agent-tokens)). It starts with
  `shinobi_agent_`, is shown once, and opens the MCP endpoints and the hook
  only. The dashboard token is accepted too, but it also administers the
  server, and an agent does not need that. Leave the setting empty for a
  local server on `127.0.0.1` without a token. The plugin declares it as a
  sensitive setting.

Restart Claude Code. If Shinobi was already added by hand (`claude mcp add`
or a `.mcp.json`) with the same URL, Claude Code keeps that server and skips
the plugin's, so the tools appear once; the hooks come from the plugin either
way. A project whose `.mcp.json` starts Shinobi over stdio (written by
`shinobi init`) has a second server configured: delete that file. A hook you
set up by hand earlier should be removed from `~/.claude/settings.json`, or
your rules arrive twice at session start.

The plugin lives in [`claude-plugin/`](../claude-plugin); the repository
root is its marketplace (`.claude-plugin/marketplace.json`). Update it under
`/plugin`.

## Without the plugin

Put the hook in your **user** settings (`~/.claude/settings.json`) so it runs
in every project:

1. Save [`claude-plugin/hooks/shinobi-hook.mjs`](../claude-plugin/hooks/shinobi-hook.mjs)
   as `~/.claude/hooks/shinobi-hook.mjs`. The file is in this repository, not
   in the npm package.
2. Set two variables in the environment Claude Code starts from (your shell
   profile, or the `env` block of `~/.claude/settings.json`):
   `SHINOBI_MCP_URL` (for example `https://shinobi.example.com`; a trailing
   `/mcp` is accepted) and `SHINOBI_MCP_TOKEN` (an agent token; the
   dashboard token works too, an OAuth connector token does not). Without a
   URL the script calls `http://127.0.0.1:8765`.
3. Merge this into `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "node \"$HOME/.claude/hooks/shinobi-hook.mjs\"", "timeout": 5 }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "node \"$HOME/.claude/hooks/shinobi-hook.mjs\"", "timeout": 5 }] }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit|NotebookEdit",
        "hooks": [{ "type": "command", "command": "node \"$HOME/.claude/hooks/shinobi-hook.mjs\"", "timeout": 5 }]
      }
    ]
  }
}
```

If `$HOME` is not expanded in your shell, write the full path of the file
instead (for example `C:/Users/you/.claude/hooks/shinobi-hook.mjs`).

Check it from any project:

```bash
echo '{"hook_event_name":"UserPromptSubmit","session_id":"check","prompt":"words from one of your dead ends"}' | node ~/.claude/hooks/shinobi-hook.mjs
```

It prints the matching dead ends, or nothing when none match or the server
cannot be reached.

## Claude Code cloud sessions

A cloud session does not see plugins installed on your computer. Commit the
hooks to the repository's `.claude/settings.json` and set `SHINOBI_MCP_URL`
and `SHINOBI_MCP_TOKEN` (an agent token created for that environment) in the
cloud environment. Start each command with
`[ "$CLAUDE_CODE_REMOTE" = true ] || exit 0;` so that on a computer with the
plugin they stay silent instead of running twice. This repository does that:

```json
{ "type": "command", "command": "[ \"$CLAUDE_CODE_REMOTE\" = true ] || exit 0; node \"$CLAUDE_PROJECT_DIR\"/claude-plugin/hooks/shinobi-hook.mjs", "timeout": 5 }
```

## Behind Cloudflare Access

The hook cannot answer a Cloudflare login. If Cloudflare Access is in front
of your server, add `api/hooks/claude-code` to the paths that bypass it
([cloudflare-access.md](cloudflare-access.md)); the path still needs an
agent token or the dashboard token. Without the bypass the hooks do nothing,
silently.

## The endpoint

The hook calls `POST /api/hooks/claude-code`. The server answers with
`hookSpecificOutput.additionalContext`, or `204` when there is nothing to
say.

## When a dead end stops applying

A dependency gets upgraded or the upstream bug is fixed: mark the dead end
obsolete instead of deleting it, so the history stays.

```
update_dead_end { "id": 42, "obsolete": true, "reason": "fixed in node 22" }
```

`check_dead_ends` and the hooks then skip it. To see obsolete ones anyway,
call `check_dead_ends` with `include_obsolete: true`. `obsolete: false` makes
a dead end active again.

A warning that does not fit the task at hand is a different matter: the dead
end still applies, so it stays. `helped: false` only counts it.
