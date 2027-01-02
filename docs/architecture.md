# Shinobi architecture

One Node program, one SQLite file. The same tool registry is served over
stdio (`shinobi mcp`) and over HTTP (`shinobi serve`), and the dashboard is a
web app on top of the same data.

## Source layout

```
shinobi/
├── src/
│   ├── cli.ts                    command dispatch; reads <config dir>/.env before anything else
│   ├── commands/                 init, sync, embed, token, cost, digest, dispatch, swarm, plugin
│   ├── lib/
│   │   ├── db.ts                 better-sqlite3 singleton: WAL, foreign keys, busy_timeout
│   │   ├── migrations.ts         apply pending migrations, sha256 checksums, backup before migrating
│   │   ├── config.ts             config directory and config.json (sync setup)
│   │   ├── validate-args.ts      tool arguments checked against the tool's input schema
│   │   ├── rate-limit.ts         per-client limits and how the client address is determined
│   │   ├── cron.ts               cron expressions for backups, the brief and plugin schedules
│   │   ├── paths.ts              repo-relative file paths, so lookups match across machines
│   │   └── fts.ts, json.ts, priority.ts, local-path.ts, version.ts
│   ├── models/                   one module per table; functions, no classes; parameterized SQL only
│   ├── server/
│   │   ├── mcp.ts                tool runtime (migrations, built-in tools, plugins) + stdio transport
│   │   ├── http.ts               /mcp and /mcp/home: streamable HTTP, a fresh server per request
│   │   └── tools/                the 45 built-in tools, one file per group; registry.ts holds the list
│   ├── dashboard/
│   │   ├── server.ts             Hono app: API routes, static files of the web app, start-up
│   │   ├── auth.ts               the dashboard token, agent tokens, the sign-in form, failed-attempt limit
│   │   ├── session-cookie.ts     the signed browser session, renewed while it is used
│   │   ├── request-guard.ts      local-only mode and the cross-origin check
│   │   ├── security-headers.ts   Content-Security-Policy and related headers
│   │   ├── oauth.ts              OAuth 2.1 endpoints for MCP apps
│   │   ├── settings-store.ts     reading and writing <config dir>/.env
│   │   └── recall.ts             search for the dashboard
│   └── services/
│       ├── embedding/            providers (local, ollama), detection, storage, backfill
│       ├── dead-ends/            ranking (find), suggestions, dependency and staleness checks
│       ├── plugins/              discovery, registry, read-only API, pages, schedules, notifications, settings, file installs
│       ├── hooks/claude-code.ts  answers the Claude Code hook
│       ├── github/webhook.ts     the GitHub webhook
│       ├── push/                 web push: VAPID keys, sending, devices that stopped confirming
│       ├── backup/watch.ts       nightly sync push and backup alerts
│       ├── brief/brief.ts        the morning brief
│       ├── dispatch/             the dispatch loop, workers, git worktrees for swarm
│       ├── modules.ts            switching the development tools and each plugin on or off
│       └── cost/, digest/, findings/, telemetry/
├── dashboard-spa/                the dashboard: React, Vite, Tailwind; built into dist/dashboard-spa
├── claude-plugin/                the Claude Code plugin: MCP server entry and hook script
├── .claude-plugin/               marketplace manifest that points at claude-plugin/
├── migrations/                   NNNN_name.sql, forward-only
├── scripts/                      smoke tests (tools, MCP stdio, MCP HTTP, dashboard), build helpers
├── Dockerfile, compose.yaml      the server image and how to run it
└── dist/                         build output (not in git)
```

Tests live next to the code as `*.test.ts` (vitest).

## Processes

| Command | Serves | Also runs |
|---|---|---|
| `shinobi mcp` | the tools over stdio; loads plugins (their tools) | embedding backfill when needed |
| `shinobi dashboard` | the dashboard and its API | nightly backup, backup alerts, weekly digest, embedding warm-up and backfill |
| `shinobi serve` | everything `dashboard` does, plus `/mcp` and `/mcp/home`; loads plugins (tools, pages) | plugin schedules, the morning brief |

Each process opens the database itself. SQLite in WAL mode lets a stdio
session and a server work on the same file at the same time.

## A tool call

```
MCP client ──stdio──▶ shinobi mcp                    MCP client ──HTTPS──▶ proxy ──▶ shinobi serve
                       │                                                            │
                       ├─ applyPendingMigrations()                                  ├─ (once, at start) same three steps
                       ├─ registerBuiltins()        47 tools                        │
                       ├─ loadDiscoveredPlugins()   files in the plugins directory  └─ POST /mcp → new Server + transport
                       │                                                                           per request (stateless)
                       └─ ListTools → tools of enabled modules
                          CallTool  → check the arguments against inputSchema → handler(args)
                                        ├─ model write (synchronous, in a transaction)
                                        ├─ embed the new row (asynchronous, when a provider is set)
                                        └─ record the activity
```

Tools belong to modules: the built-in development tools, three system tools
(`notify`, `system_status`, `morning_brief`) and one module per plugin. A
module that is switched off is left out of the tool list. `/mcp/home` leaves
out the development module.

The `inputSchema` a tool publishes is enforced: before a handler runs, its
arguments are checked against that schema (types, required and unknown
arguments, enums, ranges, lengths), for built-in and plugin tools alike. The
same check runs when a tool is started from a button on a plugin page or on
a notification, so there is one path into every handler. A call that does
not fit gets an error naming the argument. The rules, including the few
spellings that are converted (a number sent as text, `null` for an optional
argument), are in
[plugin-development.md](plugin-development.md#the-input-schema-is-enforced).

## An HTTP request

Every request to `shinobi dashboard` / `shinobi serve` passes, in this order:

1. response compression;
2. security headers (Content-Security-Policy and others);
3. the request guard: in local mode (no authentication) only requests
   addressed to localhost that did not come through a proxy; in every mode no
   state-changing request from another website;
4. body size limits on the paths that need no token;
5. the per-client rate limit on `/mcp`;
6. authentication, when it is on: the session cookie, or a token in
   `Authorization: Bearer` / `X-Shinobi-Token`: the dashboard token on any
   path, an agent token on the MCP endpoints and the Claude Code hook, an
   OAuth access token on the MCP endpoints;
7. the route: OAuth endpoints, MCP endpoints, the JSON API under `/api/`,
   static files, and for any other `GET` the web app's `index.html`.

The rules are described in [configuration.md](configuration.md#authentication).

## A push notification

A notification is kept in the Inbox first, then sent to every subscribed
device, and three things are recorded for it: how many devices it was sent
to, for how many the push service accepted it, and how many devices showed
it. The first two are known when the send returns. The third needs the
device: a push service answers "accepted" also for a subscription the
browser dropped long ago, so the server would never learn that a device
stopped receiving.

For that, each push carries a **receipt**: a random one-time token, created
per device before the send and stored only as a SHA-256 hash. It travels
inside the push, which is encrypted for that one device. The dashboard's
service worker puts the notification on screen and presents the token with
`POST /api/push/shown/<token>`. The server then removes the receipt, counts
the notification as shown and notes the time on the device's entry.

That one path works without a session and without a token of the usual
kinds. The receipt is the credential: only the device that could decrypt the
push has it, it works once, an unused one is dropped after a week, the path
is rate limited, and the only thing the request can do is mark that
notification as shown. A worker whose browser session has expired can still
confirm this way.

Receipts that stay accepted and unconfirmed are how a device that no longer
receives is found: three or more over more than six hours. It is then
reported where the owner looks otherwise (`system_status`, the morning
brief, the start of a Claude Code session), since a notification cannot
reach it. See
[remote-mcp.md](remote-mcp.md#how-far-a-notification-gets).

## Storage

SQLite through better-sqlite3: WAL mode, foreign keys on, `busy_timeout`
5000 ms. Migrations are forward-only and applied at start. Each applied file
is recorded with its sha256, taken of the file with LF line endings, so a
Windows checkout, a Linux one and the npm package agree on it. If an applied
file later changes, the mismatch is reported and `shinobi migrate` exits
with an error. Before pending
migrations run, the database file is copied to
`shinobi.db.pre-migrate-<timestamp>` (the last three are kept).

Full-text search uses FTS5 tables next to their base tables
(`subtasks_fts`, `decisions_fts`, `dead_ends_fts`, `notes_fts`), kept in step
by triggers.

Embeddings are BLOB columns (`embedding`, `embedding_provider`,
`embedding_dims`) on `decisions`, `dead_ends`, `notes` and `subtasks`.
`embedding_provider` holds `<provider>:<model>`; search compares only vectors
from the current model, and the start-up backfill re-embeds rows from any
other one, so switching provider or model never compares incompatible
vectors. The vector itself never appears in tool results or API responses.
See [embedding-providers.md](embedding-providers.md).

## Sync

`shinobi sync push` checkpoints the WAL, writes a snapshot with SQLite's
online backup, and runs `git add`, `commit` and `push` in the configured
repository. `shinobi sync pull` runs `git pull`, backs the current database
up next to itself and restores the snapshot, again through the backup API,
so a running server sees the restored data. There is no merge: the snapshot
replaces the database. See
[remote-mcp.md](remote-mcp.md#backups-and-restore).

## Plugins

A plugin is one ES module file in the plugins directory (or, for the few
that ship with Shinobi, in `bundled-plugins/`) that exports
`default` (or `register`), a function receiving `(registry, api)`. Through
`registry` it registers tools (named `plugin_*`), dashboard pages (described
as data, drawn by the dashboard), schedules, notifications, morning-brief
sections and dashboard themes (sixteen colours, checked for contrast), and
keeps its own state. `api` reads Shinobi's own data and cannot
change it. The plugin runs in the Shinobi process without isolation. See
[plugin-development.md](plugin-development.md).
