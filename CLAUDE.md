# CLAUDE.md

Guidance for AI coding agents (Claude Code, Cursor, Cline, Zed, …) working in
this repository.

## What this is

Shinobi is an MCP server that gives AI coding agents a persistent, shared
brain: a task spine, decisions log, **actively-searched dead ends**, approvals,
and project context — reachable over stdio or remote streamable HTTP so one
brain serves every device (laptop, cloud session, mobile). Node + TypeScript,
SQLite (better-sqlite3), Hono dashboard, plugin system.

## Dogfooding — use Shinobi to build Shinobi

This project is developed *through* Shinobi. If the Shinobi MCP tools
(`mcp__shinobi__*`) are connected in your session:

- **Start** by calling `agent_bootstrap` for the relevant project to pull
  context, the latest plan, the next task, open decisions, and relevant dead
  ends. Engineering work lives in the **"Shinobi engine"** project; the next
  feature wave in **"Shinobi autonomous agents"**; launch work in **"Shinobi
  Launch v2"**.
- **Before implementing** a non-trivial approach, call `check_dead_ends` — we
  log failures so they aren't repeated. This is the product's core idea; honor
  it while building the product. The Shinobi plugin (or, in cloud sessions,
  this repo's `.claude/settings.json`) runs `claude-plugin/hooks/shinobi-hook.mjs`,
  which adds the user's global conventions at session start and related dead
  ends as you work (docs/claude-code-hooks.md); mark one that no longer
  applies with `update_dead_end`.
- **Record** durable decisions with `log_decision` and failures with
  `log_dead_end` as you go.
- **End** with `session_closeout` (summary, changed files, completed tasks).
  It refreshes the project summary even without a server-side LLM key. What
  the session taught that the user has not confirmed goes in
  `proposed_decisions` and `abandoned`: the next session on the project
  checks each against the code (`agent_bootstrap` hands it over;
  `review_proposed_decision`, `review_dead_end`), and what nobody reviews
  is gone after 30 days.

## Dev commands

```bash
npm run dev -- <cmd>   # run any CLI command from source (tsx src/cli.ts)
npm run dashboard      # the dashboard from source; SHINOBI_MCP_HTTP=on adds /mcp and plugins
npm run dev:spa        # the dashboard web app with hot reload (Vite, proxies /api to :8765)
npm run build          # tsc + build of the dashboard web app
npm test               # build + vitest + the smoke suite (run before pushing)
npm run test:vitest    # unit tests only
npm run smoke:tools    # exercise the tool registry directly
npm run migrate:resync-checksums   # local DB only: re-record checksums after a formatting-only change
```

Each smoke script works in its own throwaway directory
(`scripts/smoke-env.ts`): the developer's own database is never opened.

## Layout

- `src/cli.ts` — command dispatch (`init`, `mcp`, `dashboard`, `serve`,
  `migrate`, `sync`, `embed`, `token`, `cost`, `digest`, `dispatch`, `swarm`,
  `plugin`)
- `src/commands/` — one module per CLI command
- `src/server/` — MCP server: tool definitions (`server/tools/`) + stdio and
  HTTP (`server/http.ts`) transports
- `src/models/` — data layer, one module per entity; direct better-sqlite3,
  **parameterized queries only**, row/entity hydration split
- `src/services/` — embeddings, dead ends (ranking, suggestions, staleness),
  plugins, Claude Code hook, GitHub webhook, push, backup, brief, dispatch,
  extraction/summarizer
- `src/dashboard/` — Hono app (`server.ts`), token auth and sign-in
  (`auth.ts`, `session-cookie.ts`), local-only and cross-origin checks
  (`request-guard.ts`), response headers (`security-headers.ts`), OAuth
  (`oauth.ts`), the settings file (`settings-store.ts`)
- `src/lib/` — db, migrations, config, cron, fts, paths, rate-limit,
  validate-args (tool arguments are checked against each tool's `inputSchema`
  before its handler runs)
- `dashboard-spa/` — the dashboard web app (React, Vite, Tailwind)
- `claude-plugin/` — the Claude Code plugin: MCP entry + `hooks/shinobi-hook.mjs`;
  `.claude-plugin/marketplace.json` makes this repo its marketplace
- `migrations/` — forward-only `NNNN_name.sql`, checksum-validated at startup
- `bundled-plugins/` — plugins that ship with Shinobi (the Themes plugin):
  plain ESM, no dependencies, tested in `src/services/plugins/themes-plugin.test.ts`
- `scripts/` — smoke harnesses and build helpers
- `docs/` — user documentation; `docs/remote-mcp.md` is the one guide for
  running a server

## Conventions

- **TypeScript strict** (`noUnusedLocals`, `noImplicitReturns`, …). No `any`
  abuse. Functional modules, not classes.
- **SQL**: always parameterized (`?` placeholders). String interpolation only
  for static query structure (column lists), never for values.
- **Paths in `files_touched`** are normalized to repo-relative via
  `src/lib/paths.ts` so cross-device lookups match — reuse it, don't hand-roll.
- **Migrations** are forward-only and applied at startup; a pre-migration DB
  backup is taken automatically. Add a new numbered file, never edit an
  applied one (checksum mismatch will be flagged).
- **Tests alongside code**: add/adjust vitest unit tests and the relevant smoke
  harness for any behavior change. Run `npm test` before pushing.
- **Plugins** load only from `SHINOBI_PLUGINS_DIR` (default
  `<config dir>/plugins`) and from `bundled-plugins/` (shipped in the package,
  loaded as `bundled/<name>`, not removable), by `shinobi mcp` and
  `shinobi serve`. Never from the working directory.
- **Docs** describe how things work now and change with the code
  (`README.md`, `docs/`, `SECURITY.md`). Examples use `shinobi.example.com`
  and `you@example.com`, never a real server or person.
- **This repository is public: nothing personal goes into it.** No names of
  people, towns or addresses, no names of computers or devices, no home
  network addresses, no e-mail addresses, no host name of a real server,
  in code, tests, fixtures, comments, docs or commit messages. Use invented
  values (`Player1`, `/home/user`, `Europe/Berlin`). `npm run check:private`
  enforces this in CI, in `npm test` and before each commit (enable the hook
  once with `git config core.hooksPath scripts/hooks`). Do not work around a
  failure: replace the value.

## Release & deploy

- `main` is branch-protected (PR + passing `test`); keep it green. Merging
  deploys nothing.
- **Release**: a release PR bumps the version (`package.json`,
  `package-lock.json`, both places in `server.json`,
  `claude-plugin/.claude-plugin/plugin.json`) and moves `CHANGELOG.md`
  `[Unreleased]` to the new version. The maintainer then publishes the GitHub
  Release; its `v*` tag (must equal the `package.json` version) runs
  `.github/workflows/release.yml`: `test` (full suite on the tagged commit)
  and `image` (builds the image and runs it: the CLI starts, the container
  reports healthy, the server is not root, one MCP call is answered; it also
  signs in to Docker Hub, so a dead token stops the release there), then
  `npm` (trusted publishing:
  no token, the package's trusted publisher on npmjs.com names this
  repository and `release.yml`), then `docker` (Docker Hub image, `latest` +
  version, amd64 and arm64) and `mcp-registry` (`server.json` to the MCP
  Registry). Nothing is published when `test` or `image` fails, and the image
  is pushed only after npm. Agents never push tags or create releases
  themselves.
- A server is updated by pulling the new image after a release
  (`docker compose pull && docker compose up -d`, see `docs/remote-mcp.md`).
- The `test` workflow runs on the runner's Node (22 and 24) and does **not**
  build the Docker image. `docker-build` does, for pull requests and pushes
  to `main` touching the `Dockerfile`, `.dockerignore`, `package*.json` or
  `src/services/embedding/`, and when started by hand (amd64 only: it builds
  the image, checks that the container reports healthy, embeds a text inside
  it, and runs as the account `shinobi`, also on a volume an older image
  left to root). The image has its own `HEALTHCHECK`, the same probe
  `compose.yaml` uses. The arm64 image is first built at release by the
  `docker` job.
- **The container never runs Shinobi as root.** It starts as root only so
  that `src/lib/run-as.ts` (imported first by `cli.ts`) can hand `/data` to
  `SHINOBI_RUN_AS` (`shinobi`, uid 10001) and switch to it. Keep the startup
  module the first import of `cli.ts` and free of Shinobi imports
  (`run-as.test.ts` checks it); a command in docs runs with
  `docker exec --user shinobi`.

## Constraints (learned the hard way)

- **Cloudflare minimum TLS must stay at 1.2.** Anthropic's egress gateway
  negotiates 1.2; a 1.3 minimum kills every MCP call from cloud sessions.
- **Two independent brain copies** (Docker volume + `shinobi sync` git repo) —
  never reduce below two.
- The remote `/mcp` endpoint is **stateless** — keep it that way so it runs
  behind a tunnel / load balancer without sticky sessions.
