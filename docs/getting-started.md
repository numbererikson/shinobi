# Getting started with Shinobi (local)

From nothing to an agent that remembers your project, on one machine, in
about ten minutes. For one database shared by several devices, see
[remote mode](remote-mcp.md) afterwards.

## 1. Install

```bash
npm install -g @shinobiapps/shinobi
shinobi --version
```

Requirements: Node 22 or newer. `better-sqlite3` ships prebuilt binaries for
common platforms; where there is none, npm builds it and needs a C++
toolchain (on Windows:
[Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)).

On Linux x64, the runtime of the built-in embedding model
(`onnxruntime-node`) also downloads GPU libraries during install. Shinobi
runs the model on the CPU and never uses them; skipping the download is
faster, and a stalled download can otherwise drop the embedding package
without a message:

```bash
ONNXRUNTIME_NODE_INSTALL=skip npm install -g @shinobiapps/shinobi
```

## 2. Set up your project

In your project's root:

```bash
shinobi init
```

It prints what it did (your paths and the number of migrations will differ):

```
  shinobi initialized
  config dir:       /home/you/.shinobi
  database:         /home/you/.shinobi/shinobi.db
  migrations:       applied 22
  .env template:    written
  Claude Code:      wrote /path/to/project/.mcp.json
  Cursor:           wrote /path/to/project/.cursor/mcp.json
```

- `~/.shinobi/` holds the SQLite database and the settings. Running
  `shinobi init` again, in this or another project, leaves existing settings
  and data as they are.
- `.mcp.json` (Claude Code) and `.cursor/mcp.json` (Cursor) tell the client
  how to start Shinobi. They contain absolute paths for **this machine**:
  add both to `.gitignore` instead of committing them.
- For Cline, Continue.dev, Zed and other clients, print the entry and add it
  to the client's own configuration (README →
  [MCP client setup](../README.md#mcp-client-setup)):

  ```bash
  shinobi init --print-config
  ```

Restart your editor or MCP client.

## 3. Check that it works

- Claude Code: `/mcp` lists `shinobi` as connected, with its tools.
- Any client: ask the agent to "list my shinobi projects". It calls
  `list_projects` and answers that there are none yet.

If the server does not appear, run the command from `.mcp.json` yourself
(`"/path/to/node" "/path/to/dist/cli.js" mcp`): it prints
`shinobi mcp: server ready (48 tools)` when it starts correctly, or the
error. Stop it with Ctrl+C.

## 4. Tell the agent to use it

Memory only pays off if the agent reads it at the start and writes to it as
it works. Shinobi says so to the client when it connects, and Claude Code
passes that on to the agent: there is nothing to do. If your client does not,
or the agent forgets, add this to your project's `CLAUDE.md` (or your
client's rules file):

```markdown
At the start of each session, call the shinobi `agent_bootstrap` tool for the
active project to load decisions, dead ends, context and open tasks. Before
implementing a new approach, call `check_dead_ends`. Log decisions and dead
ends as you go; call `session_closeout` before finishing.
```

In Claude Code, the Shinobi plugin does part of this without instructions:
see step 8.

## 5. Your first project

Tell your agent:

> Create a Shinobi project for this repository and learn from its git
> history.

The agent looks through the commits for approaches that were tried and then
taken back, works out why, and checks each against the code as it is now. It
keeps the ones that hold, and from then on Shinobi warns before one of them is
tried again; it asks you only about one the code cannot settle. Behind it is
the tool `learn_from_history`: the agent runs `git` on your machine, so it
works with a remote Shinobi too. What no session reviews expires after 30
days.

For a piece of work, tell it something like:

> Create a shinobi project "Payments refactor" with subtasks for: extract
> the gateway interface, migrate the payment provider calls, add retry
> logic. Log the decision that we use a decimal library for money math,
> because floats caused rounding bugs.

From now on, in any later session, "work on the payments refactor through
shinobi" gives the agent the full picture: open tasks, decisions with their
reasons, and the approaches that already failed.

## 6. The daily loop

| Moment | What happens |
| --- | --- |
| Session start | `agent_bootstrap`: decisions, dead ends, context, open tasks, and what earlier sessions proposed, for this session to check against the code |
| Before a new approach | `check_dead_ends`: "we tried this, it failed because…" |
| An architectural choice is made | `log_decision` with the rationale |
| An approach failed | `log_dead_end` (optionally `never_retry`) |
| Session end | `session_closeout`: summary, changed files, completed tasks; what the session taught waits for the next session (the **Learned** page shows it) |

## 7. The dashboard

```bash
shinobi dashboard
```

Open <http://127.0.0.1:8765>: board, decisions, dead ends, notes, plans,
timeline, analytics. Started like this it needs no sign-in and answers only
requests made to `localhost` on this machine.

## 8. Claude Code: the plugin (optional)

The plugin adds hooks that put your working rules and related dead ends into
the agent's context by themselves. It connects over HTTP, so run the server
form of Shinobi instead of the dashboard, and keep it running:

```bash
shinobi serve
```

Then, in Claude Code:

```
/plugin install shinobi --marketplace numbererikson/shinobi
```

Server URL: `http://127.0.0.1:8765`. Token: empty. Delete the project's
`.mcp.json` from step 2 afterwards, so that one Shinobi server is configured,
not two. Details, older Claude Code versions and what the hooks send:
[claude-code-hooks.md](claude-code-hooks.md).

## 9. Where to go next

- **Search by meaning** works out of the box: the first search downloads a
  small model (about 120 MB) into `~/.shinobi/models`.
  `shinobi embed status` shows it. Other providers:
  [embedding-providers.md](embedding-providers.md).
- **Backups and a second machine**: `shinobi sync` keeps snapshots of the
  database in a private git repository
  ([remote-mcp.md](remote-mcp.md#backups-and-restore)).
- **One database for every device**, approvals and notifications on your
  phone: [remote-mcp.md](remote-mcp.md).
- **GitHub**: link pull requests to tasks and get dead-end suggestions from
  closed PRs and reverts: [github-integration.md](github-integration.md).
- **Plugins**: your own tools in one `.js` file:
  [plugins.md](plugins.md).
- **Settings**: [configuration.md](configuration.md).
- **Upgrading and uninstalling**: README →
  [Upgrade](../README.md#upgrade).
