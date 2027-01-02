# Shinobi

[![Website](https://img.shields.io/badge/Website-shinobi--apps.com-c96442)](https://shinobi-apps.com/shinobi)
[![test](https://github.com/numbererikson/shinobi/actions/workflows/test.yml/badge.svg)](https://github.com/numbererikson/shinobi/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)](https://nodejs.org)

Shinobi is an MCP server that gives AI coding agents a memory that outlives
the session: tasks, decisions with their reasons, and **dead ends**, the
approaches that already failed. Before an agent starts on an approach,
Shinobi searches the dead ends by meaning (also when the earlier attempt was
described in other words or another language) and tells the agent what was
tried and why it failed. It can also ask you for approval on your phone and
wait for the answer.

It is also an MCP hub: a plugin turns a tool you use into tools of Claude's
own, so you run your music, your home network, your training or anything
else you write a plugin for from one conversation, by voice too. Your agent
can write the plugin; you install it after reading its code.

It works with any MCP client: Claude Code, Cursor, Cline, Continue.dev, Zed,
and, through a server of your own, the Claude app on the web and the phone.

By default Shinobi runs on your machine: the MCP client starts it over stdio
and everything is stored in one SQLite file in `~/.shinobi/`. To use the same
database from several devices, run `shinobi serve` on a server of your own
([remote mode](docs/remote-mcp.md)).

[![Shinobi in 62 seconds: the Today screen, an agent stopped before it repeats a failed approach, the dashboard, an approval from the phone, one conversation for every tool](docs/img/demo-poster.webp)](https://shinobi-apps.com/shinobi/)

▶ [Watch the 62-second demo](https://shinobi-apps.com/shinobi/) (invented
data; the search and plugin answers in it are real).

## The moment it exists for

An agent is about to "generate invoice PDFs with a headless browser while the
customer waits for the response". Before it starts, `check_dead_ends`
answers (shortened):

```json
{
  "verdict": "matches_found",
  "matches": [
    {
      "attempted_approach": "Render PDFs with headless Chrome inside the request",
      "failure_reason": "p95 went from 300 ms to 4 s and the pod was OOM-killed under load.",
      "files_involved": ["src/invoices/pdf.ts"],
      "dependencies": [{ "name": "puppeteer", "spec": "22.6.0" }],
      "never_retry": true,
      "signals": { "recency": 1, "semantic": 0.418 }
    }
  ]
}
```

The words differ from the record; the meaning matched. With the Claude Code
plugin the agent does not have to ask: related dead ends arrive with your
prompt when the match is close, and after an edit to a file a dead end
names. With the [GitHub webhook](docs/github-integration.md), when
`puppeteer` moves past 22.6.0 the record is flagged as possibly outdated
instead of blocking a fix that may now work.

![The dead ends of a project in the Shinobi dashboard: what was tried, why it failed, the files involved](docs/img/dashboard-dead-ends.png)

## What it does

- **Tasks.** Projects and subtasks an agent claims, completes or hands back,
  so work continues where the last session stopped.
- **Decisions.** Architectural choices with their rationale, so the next
  session does not reopen them.
- **Dead ends.** Each failed approach is recorded with the reason.
  `check_dead_ends` matches a planned approach against them by meaning, by
  words and by the files involved. With the
  [GitHub webhook](docs/github-integration.md), a pull request closed
  without merging or a revert becomes a suggested dead end that the next
  session checks, and a dead end whose recorded dependency (a package
  version, a file) changed is flagged as possibly outdated.
- **Learns by itself.** At the end of a session the agent proposes what it
  learned and you have not confirmed: decisions a later session should know
  about, and approaches it gave up. The next session on the project checks
  each against the code, keeps what holds and forgets the rest, with the
  reason on the project's timeline; it asks you only about a choice the code
  cannot settle. What nobody checks is gone after 30 days, so nothing
  unchecked becomes part of the memory. The dashboard's **Learned** page
  shows what waits.
- **Approvals.** `request_approval` sends a push notification to your phone
  and waits for the answer, up to a timeout (5 minutes by default).
- **Notifications you can trace.** Everything the server pushes is kept in
  the dashboard's Inbox with how far it got ("Sent to 2 of 2 devices · shown
  on 2"), and the Push notifications page shows each device and a test
  button. A device confirms what it puts on screen (an iPhone does not), so
  one that stops receiving is reported, and a browser that lost its
  subscription subscribes again by itself or says so when the dashboard is
  opened
  ([what to check when one does not arrive](docs/remote-mcp.md#a-notification-did-not-arrive)).
- **Plans and context.** Versioned plans; per-project conventions, test and
  deploy notes; rules of yours that apply to every project.
- **Recall.** Search over decisions, dead ends, notes and tasks: by meaning
  with the built-in embedding model or your own Ollama (nothing goes to a
  third party), by words (SQLite FTS5) without one.
- **Timeline.** Every write is recorded, and `link_commit` ties commits to
  tasks.
- **Dashboard.** A web UI for all of the above: a Today screen (what the
  agents are doing, the project in focus, the last dead end, a tile per app),
  board, decisions, dead ends, notes, plans, context, sessions, timeline,
  analytics, the Learned page and the Inbox. It installs as an app on a
  phone. Its colours are a theme: three come with the bundled Themes plugin,
  and Claude makes a new one when you ask ("make me a theme in purple and
  gold").
- **Parallel agents.** `shinobi dispatch` and `shinobi swarm` run workers on
  the task queue, each in its own git worktree. `ingest_findings` turns a list
  of audit or linter findings into tasks and chains those on the same file,
  so two agents never edit one file at once.
- **Costs and summaries.** `shinobi cost ingest` reads Claude Code transcripts
  and records the token cost per session; `shinobi digest` writes a weekly
  Markdown summary, also to Telegram.
- **Claude Code plugin.** Adds your rules at the start of every session and
  related dead ends as you prompt and edit, without the agent having to ask
  ([docs/claude-code-hooks.md](docs/claude-code-hooks.md)).
- **One conversation for every tool.** Plugins make Shinobi a hub: every MCP
  client, the Claude app included, sees a plugin's tools as its own, so you
  run many services from one conversation without their interfaces and
  sign-ins. The public catalog has plugins for music (MPD), AdGuard Home,
  reminders, bodyweight training and a Minecraft world; `/mcp/home` offers
  them without the development tools, for a phone.
- **Plugins.** A single `.js` file adds your own tools, dashboard pages,
  scheduled jobs and settings of its own, entered on the Plugins page with
  passwords stored sealed ([docs/plugins.md](docs/plugins.md)). You do not have to
  write it: tell your agent "make me a Shinobi plugin that …", look at what it
  wrote on the Plugins page, and install it there.

## Quick start

Requirements: Node.js 22 or newer. `better-sqlite3` ships prebuilt binaries
for common platforms; where there is none (some Windows setups) npm builds
it and needs a C++ toolchain
([Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)).

```bash
npm install -g @shinobiapps/shinobi
cd /path/to/your/project
shinobi init
```

`shinobi init`:

1. creates `~/.shinobi/` with the database (`shinobi.db`), `config.json` and
   a commented `.env`; it never overwrites the last two;
2. writes the MCP server entry for this project: `.mcp.json` (Claude Code)
   and `.cursor/mcp.json` (Cursor).

Restart the client. The `shinobi` server and its tools are now available in
that project.

> `.mcp.json` and `.cursor/mcp.json` contain absolute paths to Node and to
> Shinobi **on this machine**. Do not commit them: add both to the project's
> `.gitignore`.

Then tell the agent:

> Create a Shinobi project for this repository and learn from its git history.

It reads what was tried and taken back in the past and shows you a short list
of dead ends to confirm, so Shinobi does not start empty
([how](docs/getting-started.md#5-your-first-project)).

Shinobi tells the agent how to use it when the client connects. If yours
forgets, add this to the project's `CLAUDE.md` (or your client's rules file):

```markdown
At the start of each session, call the shinobi `agent_bootstrap` tool for the
active project to load decisions, dead ends, context and open tasks. Before
implementing a new approach, call `check_dead_ends`. Log decisions and dead
ends as you go; call `session_closeout` before finishing.
```

To see what the agent recorded, start the dashboard and open
<http://127.0.0.1:8765>:

```bash
shinobi dashboard
```

A longer walkthrough: [docs/getting-started.md](docs/getting-started.md).

### Verify it works

- `shinobi --version` prints the installed version.
- In Claude Code, `/mcp` lists `shinobi` as connected. In any client, ask the
  agent to "list my shinobi projects": it calls `list_projects`.
- `shinobi embed status` shows which embedding model search uses.

On Windows PowerShell, if script execution blocks `shinobi`, call
`shinobi.cmd`.

## Claude Code plugin

The plugin brings the MCP tools to every project and adds hooks: your working
rules at session start, related dead ends on each prompt and after each file
edit. It talks to Shinobi over HTTP, so a server has to be running.

Locally:

```bash
shinobi serve        # dashboard + /mcp on http://127.0.0.1:8765, keep it running
```

In Claude Code:

```
/plugin install shinobi --marketplace numbererikson/shinobi
```

When asked, enter the server URL `http://127.0.0.1:8765` and leave the token
empty. (That one-line install needs Claude Code 2.1.275 or newer. On older
versions: `/plugin marketplace add numbererikson/shinobi`, then
`/plugin install shinobi@shinobi`.)

- Use `shinobi serve`, not `shinobi dashboard`: only `serve` has the `/mcp`
  endpoint.
- `shinobi init` is not needed for this route. A project that still has the
  `.mcp.json` written by `shinobi init` has two Shinobi servers configured
  (stdio and HTTP); delete that file to keep one.
- With a server of your own, enter its address and an agent token created
  for this machine (see [below](#one-shinobi-for-several-devices)).

What the hooks send and how to set them up by hand:
[docs/claude-code-hooks.md](docs/claude-code-hooks.md).

## MCP client setup

Every client needs the same two values: the path to the Node binary and the
path to Shinobi's `dist/cli.js` with the argument `mcp`. Print them for this
machine:

```bash
shinobi init --print-config
```

```json
{
  "mcpServers": {
    "shinobi": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/dist/cli.js", "mcp"]
    }
  }
}
```

- **Claude Code**: `shinobi init` writes this as `<project>/.mcp.json`.
- **Cursor**: `shinobi init` writes `<project>/.cursor/mcp.json`. For every
  project, put the same content into `~/.cursor/mcp.json`.
- **Cline**: merge the `shinobi` entry into `mcpServers` in
  `cline_mcp_settings.json`
  (Windows: `%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\settings\`,
  macOS: `~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/`,
  Linux: `~/.config/Code/User/globalStorage/saoudrizwan.claude-dev/settings/`).
- **Continue.dev, Zed and others**: add a stdio MCP server with that command
  and those arguments. The configuration file and its exact shape depend on
  the client and its version; see the client's MCP documentation.

Use the absolute paths, not the bare `shinobi` command: many clients start
servers without a shell, where `PATH` lookups for npm's global commands fail.

For a server on another machine the configuration is a URL and a token
instead: [docs/remote-mcp.md](docs/remote-mcp.md#connect-clients).

## One Shinobi for several devices

`shinobi serve` runs the dashboard and the MCP endpoint `/mcp` (streamable
HTTP, stateless) in one process. On a server of your own, behind HTTPS and
with authentication on, every device connects to the same database:

```bash
claude mcp add --transport http shinobi https://shinobi.example.com/mcp \
  --header "Authorization: Bearer YOUR_AGENT_TOKEN"
```

Each device or agent gets its own **agent token**: create it in the
dashboard under Settings → Agent tokens, or with `shinobi token create <name>`
on the server. It is shown once, works on `/mcp` and the Claude Code hook
only, and can be revoked without touching the others. The dashboard token
stays yours: it signs the browser in and is the only credential that can
change settings or install plugins. The Claude app (web, desktop, phone)
connects to the same server through OAuth
([Claude app](docs/remote-mcp.md#claude-app-claudeai-desktop-phone)).

The full guide, with Docker Compose, a Cloudflare Tunnel, client
configuration, upgrades and backups: [docs/remote-mcp.md](docs/remote-mcp.md).

## CLI

```
shinobi <command> [options]

  init                          Create ~/.shinobi/ and write .mcp.json + .cursor/mcp.json here
  init --print-config           Print the MCP server entry instead of writing files
  init --force                  Overwrite an existing .mcp.json and .cursor/mcp.json
  mcp                           Run the MCP server over stdio (started by the MCP client)
  dashboard                     Start the web dashboard (http://127.0.0.1:8765)
  serve [--host H] [--port P]   Dashboard + MCP endpoint /mcp in one process
  migrate                       Apply pending database migrations
  sync init <path> [branch]     Use a local git repository for database snapshots
  sync push                     Write a snapshot, commit it and push it
  sync pull                     Replace the database with the repository's snapshot
  sync status                   Show the last push and pull and the repository state
  embed status                  Show the embedding model and how many rows it covers
  embed backfill                Embed the rows the current model has not seen
  token create <name>           Create an agent token (for /mcp and the Claude Code hook); shown once
  token list                    List agent tokens and when each was last used
  token revoke <id>             Withdraw an agent token
  cost ingest [--since H] [--source DIR]
                                Read Claude Code transcripts and record token cost per session
  digest [--workspace W] [--since D --until D] [--telegram]
                                Write a weekly Markdown summary
  dispatch [--project N] [--once|--drain] [--interval S] [--max-failures N]
                                Take the next task, run a worker on it, repeat
  swarm --agents N [--project N] [--once|--drain] [--no-worktree] [--keep-worktrees]
                                N dispatch loops, each in its own git worktree
  plugin check <file> [--set <setting>=<value>] [--call <tool> [name=value ...]] [--run <schedule>]
                                Try a plugin file without installing it

  --version, -v                 Print the version
  --help, -h                    Print all commands and options
```

`dispatch` and `swarm` run the command in `SHINOBI_WORKER_CMD` once per task,
for example `claude -p "$SHINOBI_TASK_PROMPT"`; the task is passed in
`SHINOBI_TASK_ID`, `SHINOBI_TASK_TITLE` and `SHINOBI_TASK_PROMPT`. Without
that variable they only print what they would run.

## MCP tools (47)

| Group | Tools |
|---|---|
| Projects | list_projects, get_project, create_project, update_project, archive_project, unarchive_project, delete_project |
| Tasks | list_tasks, get_task, create_task, bulk_create_tasks, update_subtask, delete_subtask, claim_task, complete_task, next_task |
| Decisions | log_decision, decisions_for_file, update_decision_status, review_proposed_decision |
| Dead ends | log_dead_end, check_dead_ends, update_dead_end, review_dead_end, learn_from_history |
| Notes | add_note, list_notes, update_note, delete_note |
| Plans | save_plan, get_plan |
| Context | get_context, update_context, get_conventions, update_conventions |
| Recall | recall |
| Timeline | history, link_commit |
| Workflow | agent_bootstrap, session_closeout, file_context |
| Approvals | request_approval |
| Findings | ingest_findings |
| Plugins | propose_plugin |
| System | notify, system_status, morning_brief |

The System tools are also offered on `/mcp/home`, the endpoint without the
development tools. Plugins add tools named `plugin_*`.

## Dashboard and authentication

- Started on `127.0.0.1` without a token, the dashboard needs no sign-in and
  answers only requests made to `localhost` on the same machine.
- With `SHINOBI_DASHBOARD_TOKEN` set, or when bound to another address, every
  request needs a credential. A browser signs in once on the sign-in page
  with the dashboard token (it stays signed in while the device uses it and
  asks again after 30 days without a visit; **Sign out** is in the menu at the top right).
  Scripts that call the dashboard API send it in a header:

```bash
curl -H "Authorization: Bearer $SHINOBI_DASHBOARD_TOKEN" http://127.0.0.1:8765/api/projects
curl -H "X-Shinobi-Token: $SHINOBI_DASHBOARD_TOKEN"      http://127.0.0.1:8765/api/projects
```

- MCP clients and the Claude Code hook use an agent token instead. It is
  refused (`403`) on the dashboard and its API.
- Notes and tasks that were saved without a project are listed on the
  **Unfiled** page (`/unfiled`), where each can be given a project; its link
  appears in the top bar when there are any. Agents list them with
  `list_notes` / `list_tasks` and `unfiled: true`, and file them with
  `update_note` / `update_subtask`.

`/health` answers without a token. A token is never accepted in a URL. The
full rules: [docs/configuration.md](docs/configuration.md#authentication).

## Configuration

Settings are environment variables. Shinobi also reads them from
`~/.shinobi/.env`, and the dashboard's Settings page edits that file. The
ones most people need:

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_CONFIG_DIR` | `~/.shinobi` | Where the database, `.env`, plugins and models live |
| `SHINOBI_DASHBOARD_PORT` | `8765` | Port of the dashboard and of `/mcp` |
| `SHINOBI_DASHBOARD_HOST` | `127.0.0.1` | Bind address |
| `SHINOBI_DASHBOARD_TOKEN` | none | Sets the dashboard token and switches authentication on |
| `SHINOBI_EMBED_PROVIDER` | `auto` | `auto`, `local`, `ollama` or `none` |

Every variable: [docs/configuration.md](docs/configuration.md).

## Plugins

A plugin is one `.js` or `.mjs` file in `~/.shinobi/plugins/`:

```js
// ~/.shinobi/plugins/count-open.js
export default function register(registry, api) {
  registry.registerTool({
    name: 'plugin_count_open',
    description: 'Count open decisions across all projects',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => {
      let total = 0;
      for (const p of api.listProjects()) {
        total += api.listDecisions({ projectId: p.id, status: 'open' }).length;
      }
      return { open_decisions: total };
    },
  });
}
```

Plugins are loaded when `shinobi mcp` or `shinobi serve` starts (not by
`shinobi dashboard`): start a new session in your MCP client, or restart
`serve`, and `plugin_count_open` is available. A plugin runs inside the
Shinobi process with full access to the database, so install only code you
trust. Installing from the dashboard: [docs/plugins.md](docs/plugins.md).
Writing one: [docs/plugin-development.md](docs/plugin-development.md).

## Backups and a second machine

`shinobi sync` keeps snapshots of the database in a git repository:

```bash
git clone git@github.com:you/shinobi-backup.git ~/shinobi-backup   # a private repository
shinobi sync init ~/shinobi-backup
shinobi sync push      # snapshot → commit → push
shinobi sync pull      # on another machine: replace the local database with the snapshot
```

There is no merge: a pull replaces the whole local database (the previous
one is kept next to it as `shinobi.db.bak-<timestamp>`). A running
`shinobi serve` or `shinobi dashboard` pushes a snapshot every night once
sync is configured. Details and restore:
[docs/remote-mcp.md](docs/remote-mcp.md#backups-and-restore).

## Upgrade

```bash
npm install -g @shinobiapps/shinobi@latest
```

Then restart what is running: the MCP client (it starts a new `shinobi mcp`
per session) and `shinobi serve` or `shinobi dashboard`. Database migrations
run at the next start; before applying them Shinobi copies the database to
`shinobi.db.pre-migrate-<timestamp>` and keeps the last three copies.

- If Node itself moved (a new version through a version manager, a different
  install location), run `shinobi init --force` in each project: it rewrites
  `.mcp.json` and `.cursor/mcp.json` with the new paths and leaves your
  settings and data as they are.
- The Claude Code plugin is updated in Claude Code, under `/plugin`.
- A Docker server: `docker compose pull && docker compose up -d`
  ([docs/remote-mcp.md](docs/remote-mcp.md#upgrade)).

What changed in each release: [CHANGELOG.md](CHANGELOG.md).

## Uninstall

```bash
npm uninstall -g @shinobiapps/shinobi
```

Delete `.mcp.json` and `.cursor/mcp.json` from your projects, and remove the
plugin in Claude Code under `/plugin`. Your data stays in `~/.shinobi/` until
you delete that folder. For a Docker server: `docker compose down`, then
`docker volume rm shinobi-data` to delete the data as well.

## How it is built

| Layer | Technology |
|---|---|
| Language | TypeScript (strict), Node 22+ (the Docker image runs Node 24) |
| MCP | `@modelcontextprotocol/sdk`, over stdio and streamable HTTP |
| Storage | SQLite through `better-sqlite3` (WAL), forward-only migrations with checksums |
| Dashboard | Hono server, React single-page app, same process as `/mcp` under `serve` |
| Search | SQLite FTS5; embeddings from a built-in multilingual model (transformers.js, optional dependency) or your own Ollama |

More: [docs/architecture.md](docs/architecture.md).

## Documentation

| Page | What it covers |
|---|---|
| [docs/getting-started.md](docs/getting-started.md) | First project on one machine, step by step |
| [docs/claude-code-hooks.md](docs/claude-code-hooks.md) | The Claude Code plugin and its hooks; what they send |
| [docs/remote-mcp.md](docs/remote-mcp.md) | A server of your own: Docker Compose, HTTPS, agent tokens, clients, upgrade, backups, notifications |
| [docs/cloudflare-access.md](docs/cloudflare-access.md) | An extra Cloudflare login in front of the dashboard |
| [docs/configuration.md](docs/configuration.md) | Every environment variable; authentication rules |
| [docs/embedding-providers.md](docs/embedding-providers.md) | Search by meaning: providers, ranking, backfill |
| [docs/github-integration.md](docs/github-integration.md) | The GitHub webhook: PR links, suggested dead ends, decisions from comments |
| [docs/plugins.md](docs/plugins.md) | Installing and managing plugins; what is checked on install |
| [docs/plugin-development.md](docs/plugin-development.md) | Writing a plugin: tools and their input schema, pages, schedules, notifications; publishing a catalog |
| [docs/architecture.md](docs/architecture.md) | Source layout and request flow |
| [SECURITY.md](SECURITY.md) | Threat model and how to report a vulnerability |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Issues and pull requests are welcome.
By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md). Please do not open
a public issue for it.

## License

MIT, see [LICENSE](LICENSE).
