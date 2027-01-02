# Contributing to Shinobi

Pull requests are welcome from anyone. There is no CLA.

## Set up

Node 22 or newer.

```sh
git clone https://github.com/numbererikson/shinobi
cd shinobi
npm install        # also installs the dashboard's dependencies and builds dist/
npm link           # makes this checkout the `shinobi` command
```

Run from source, without building:

```sh
npm run dev -- --help        # any CLI command: npm run dev -- <command>
npm run dashboard            # the dashboard on http://127.0.0.1:8765
npm run dev:spa              # in a second terminal: the web app with hot reload
```

`npm run dev:spa` starts Vite, which serves the web app and forwards `/api`
to the dashboard on port 8765. After a backend change, restart
`npm run dashboard`. `npm run build` compiles the backend (`tsc`) and builds
the web app into `dist/`.

To try your checkout from an MCP client, run `shinobi init` in a test
project after `npm link`: the `.mcp.json` it writes points at this
checkout's `dist/cli.js`, so rebuild after changes.

Use a separate database while developing, so tests and experiments do not
touch your own:

```sh
SHINOBI_CONFIG_DIR=/tmp/shinobi-dev npm run dashboard
```

## Repository layout

```
src/                 backend (TypeScript): CLI, MCP server and tools, dashboard API, models, services
dashboard-spa/       the dashboard web app (React, Vite, Tailwind)
claude-plugin/       the Claude Code plugin (MCP entry + hook script)
migrations/          SQL migrations, NNNN_<intent>.sql, forward-only
scripts/             smoke tests and build helpers
docs/                user documentation
```

More detail: [docs/architecture.md](docs/architecture.md).

## Tests

```sh
npm test               # build, unit tests, and the four smoke tests
npm run test:vitest    # unit tests only
npm run test:watch     # unit tests, re-run on change
```

- Unit tests use [vitest](https://vitest.dev) and live next to the code as
  `*.test.ts`. A test that uses the database or the settings sets
  `SHINOBI_CONFIG_DIR` and `SHINOBI_DB_PATH` to a temporary folder of its own.
  Every test file also runs with a home folder of its own
  (`src/__tests__/isolated-home.ts`), where `~/.shinobi` is a file: a test that
  forgets fails instead of opening your own database.
- The smoke tests (`npm run smoke:tools`, `smoke:mcp`, `smoke:mcp-http`,
  `smoke:dashboard`) run the real program. Each run works in its own
  throwaway directory (`scripts/smoke-env.ts`): your own Shinobi database
  and settings are never opened.
- `npm run check:private` fails when a tracked file holds something that
  should not be public: an e-mail address, a personal home folder, a real
  host name, a credential. Examples use invented values. To run it before
  every commit: `git config core.hooksPath scripts/hooks`.
- Add or adjust tests with every behaviour change, and run `npm test` before
  you push.

CI runs the same on every pull request and on `main`, on Node 22 and Node 24
(workflow `test`). Pull requests and pushes to `main` that touch the
`Dockerfile`, `.dockerignore`, the package manifests or the embedding code
also build the Docker image and run it (`docker-build`): the CLI starts, the
container reports healthy, the built-in embedding model loads. The same
workflow can be started by hand. `main` requires a passing `test`.

## What fits

- Bug fixes, with a regression test where it makes sense.
- New MCP tools that fit the product: tasks, decisions, dead ends,
  approvals. Open an issue first to agree on the schema.
- Documentation: corrections, clarifications, examples.
- Dashboard: accessibility, mobile, empty states.
- Performance and cross-platform fixes.
- Plugins live in their own repositories, not here
  ([docs/plugin-development.md](docs/plugin-development.md)).

## What usually does not get merged

- **New runtime dependencies.** The backend depends on
  `@modelcontextprotocol/sdk`, `hono`, `@hono/node-server`, `better-sqlite3`
  and `web-push`, plus the optional `@huggingface/transformers`. A pull
  request that adds one needs a good reason.
- **Schema changes without a path for existing databases.** Migrations are
  forward-only: add columns and fill them, do not drop.
- **Changed behaviour of existing MCP tools.** Agents depend on them. New
  tools are welcome; renaming or changing existing ones needs a discussion
  first.
- **Dashboard redesigns.** Small improvements yes; a new look is an issue
  first.

## Code standards

- TypeScript strict. Types on all function signatures. No `any`: use
  `unknown` and narrow.
- Functions and modules, not classes.
- SQL is always parameterized (`?`). String interpolation only for fixed
  query structure, never for values.
- Validate input where it enters (a request, a tool call), then trust
  internal callers.
- Comments explain why, not what.
- File paths stored in the database go through `src/lib/paths.ts`.

## Migrations

- One logical change per file, named `NNNN_<intent>.sql` (four digits).
- Never edit a migration that has been released: its checksum is recorded in
  every database, and a changed file is reported as a mismatch. Add a new
  file instead.
- `npm run migrate` applies pending migrations to the database of the
  current config directory.
- The checksum is taken of the file with LF line endings, so a Windows
  checkout (CRLF), a Linux one and the npm package agree on it. Line endings
  never cause a mismatch.
- `npm run migrate:resync-checksums` updates the recorded checksums of your
  **local** database to the files on disk. It is for the case where the text
  of a migration file was edited without changing what it does (a comment,
  whitespace), never for a real change.

## Pull requests

1. Branch from `main`.
2. Make the change, with tests. Run `npm test`.
3. Update the documentation the change affects (`README.md`, `docs/`), and
   for a change users will notice add a line under `## [Unreleased]` in
   `CHANGELOG.md`.
4. Open the pull request: an imperative title under 70 characters, and a
   paragraph on what changed and why. Link the issue it fixes.

Small pull requests get reviewed faster. We aim to answer within five
business days.

Releases are made by the maintainer: publishing a GitHub Release creates the
version tag, and the `release` workflow then tests that commit, builds the
Docker image and runs it (it has to start, report healthy and answer an MCP
call), and only then publishes the npm package, the Docker image and the MCP
Registry entry.

## Security

Do not report vulnerabilities in public issues. See
[SECURITY.md](SECURITY.md).

## Questions and conduct

Ask in [GitHub Discussions](https://github.com/numbererikson/shinobi/discussions);
use issues for bugs and feature requests. Be kind: disagreement about
technical direction is fine, personal attacks are not. The full text is in
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
