# Configuration

Shinobi is configured with environment variables. This page lists every
variable the code reads, with its default.

## Where settings come from

There are two sources:

- **The process environment**: variables set by your shell, your service
  manager, or Docker (`shinobi.env` in the Compose setup).
- **The settings file** `<config dir>/.env` (`~/.shinobi/.env`, or
  `/data/.env` in the Docker image): one `NAME=value` per line. The
  dashboard's **Settings** page edits this file; `shinobi init` creates it
  with two commented examples and never overwrites it.

When a `shinobi` command starts, it reads the settings file and takes from it
every variable that is **not** already set in the process environment. So for
most settings the process environment wins and the file fills the gaps, and a
change needs a restart.

Some settings are read from the settings file **first**, at the moment they
are used, and from the process environment only when the file does not have
them. A change to these on the Settings page applies without a restart:

| Group | Variables read from the file first |
|---|---|
| Backup and morning brief | `SHINOBI_BACKUP_CRON`, `SHINOBI_BACKUP_MAX_AGE_HOURS`, `SHINOBI_BRIEF_CRON`, `SHINOBI_BRIEF_TITLE`, `SHINOBI_TIMEZONE` |
| GitHub | `SHINOBI_GITHUB_WEBHOOK_SECRET`, `SHINOBI_GITHUB_TOKEN` |
| Push notifications | `SHINOBI_VAPID_PUBLIC_KEY`, `SHINOBI_VAPID_PRIVATE_KEY`, `SHINOBI_VAPID_SUBJECT` |
| Weekly digest | `SHINOBI_DIGEST_AUTO`, `SHINOBI_TELEGRAM_BOT_TOKEN`, `SHINOBI_TELEGRAM_CHAT_ID` |
| Telemetry | `SHINOBI_TELEMETRY` (read once per process), `SHINOBI_TELEMETRY_ENDPOINT` |
| Embedding auto-detection | `SHINOBI_OLLAMA_URL`, `SHINOBI_EMBED_API_KEY`, `OPENAI_API_KEY`, `VOYAGE_API_KEY` (only for deciding what `auto` picks) |

`SHINOBI_CONFIG_DIR` decides where the settings file is, so set it in the
process environment, not in the file.

The Settings page accepts only the variables it knows, one line per value,
and for a setting with fixed choices only those choices. A secret is shown
masked (`***` and its last four characters); the masked text is not accepted
back as a value. Each save writes the file in one step, readable by its owner
only, and keeps the previous version in `<config dir>/.env.backups/` (the
last 10).

## Storage

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_CONFIG_DIR` | `~/.shinobi` | The config directory: `config.json` (sync setup), `.env`, `dashboard-token`, and by default the database, `plugins/` and `models/`. The Docker image sets `/data`. |
| `SHINOBI_DB_PATH` | `<config dir>/shinobi.db` | The SQLite database file. The directory is created if missing. |
| `SHINOBI_MIGRATIONS_DIR` | `<package>/migrations` | Where the SQL migrations are read from. For development. |
| `SHINOBI_DIGESTS_DIR` | `<config dir>/digests` | Where `shinobi digest` and the automatic weekly digest write their Markdown files. |
| `SHINOBI_RUN_AS` | — | An account Shinobi switches to when it starts as root: it first hands the directories above to that account (never a system directory or the one with Shinobi's code), then becomes it, before anything else runs. Nothing happens when Shinobi does not start as root. The Docker image sets `shinobi` (uid 10001). Read from the environment only, not from the settings file. |

## Server

Used by `shinobi dashboard` and `shinobi serve`.

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_DASHBOARD_PORT` | `8765` | HTTP port (`serve --port` overrides). |
| `SHINOBI_DASHBOARD_HOST` | `127.0.0.1` | Bind address (`serve --host` overrides). |
| `SHINOBI_MCP_HTTP` | off | `on` makes `shinobi dashboard` behave like `shinobi serve`: it adds `/mcp`, loads plugins and runs their schedules and the morning brief. |
| `SHINOBI_DASHBOARD_TOKEN` | none | The dashboard token, the owner's credential. Setting it switches authentication on. A value shorter than 16 characters logs a warning at start-up. Agent tokens are not set here: they are created in the dashboard or with `shinobi token create` (see "Credentials"). |
| `SHINOBI_DASHBOARD_AUTH` | automatic | `on` forces authentication on, `off` forces it off. See below before using `off`. |
| `SHINOBI_OAUTH` | on | `off` removes the OAuth endpoints. OAuth exists only where `/mcp` is served and authentication is on. |
| `SHINOBI_PUBLIC_URL` | taken from the request | The public address of this server, for example `https://shinobi.example.com`. Used in the OAuth metadata, as the default push contact, and as one of the addresses the server accepts as its own (see "Requests from other origins"). |
| `SHINOBI_MCP_RATE_LIMIT` | `240` | Requests per minute and client on `/mcp` and `/mcp/home`. |
| `SHINOBI_AUTH_RATE_LIMIT` | `10` | Per minute and client: wrong tokens on any path, and requests to the OAuth registration, consent and token endpoints. |

## Authentication

### When it is on

In this order:

1. `SHINOBI_DASHBOARD_AUTH=off`: off.
2. `SHINOBI_DASHBOARD_AUTH=on`, or `SHINOBI_DASHBOARD_TOKEN` is set: on.
3. Otherwise: off when the bind address is `127.0.0.1`, `localhost` or
   `::1`, on for any other address.

The dashboard token is the value of `SHINOBI_DASHBOARD_TOKEN`. When
authentication is on without that variable, a random token is generated once
and stored in `<config dir>/dashboard-token` (readable by its owner only on
POSIX systems). The start-up log says where the token comes from and never
prints it.

### Credentials

With authentication on, a request is accepted with one of three kinds of
credential:

| Credential | Created | Accepted on |
|---|---|---|
| **Dashboard token** | `SHINOBI_DASHBOARD_TOKEN`, or generated into `<config dir>/dashboard-token` | every path: the dashboard and its API, `/mcp`, `/mcp/home`, the Claude Code hook. The only credential the sign-in page takes. |
| **Agent token** | **Settings & modules → Agent tokens**, or `shinobi token create <name>` on the machine that runs the server | `/mcp`, `/mcp/home` and `POST /api/hooks/claude-code`. Every other path answers `403`. |
| **OAuth access token** | by an app you approve on the consent page ([remote-mcp.md](remote-mcp.md#connect-clients)) | `/mcp` and `/mcp/home` |

An **agent token** is meant for one device or agent:

- Its value starts with `shinobi_agent_` and is shown once, when it is
  created. The database keeps only its SHA-256 hash, so a backup or a sync
  snapshot holds no usable token.
- It is sent like the dashboard token: `Authorization: Bearer <token>` or
  `X-Shinobi-Token: <token>`.
- It cannot sign in to the dashboard, read or change settings, install
  plugins, restart the server, or create another agent token.
- `shinobi token list` shows the tokens with their number, name, creation
  time and last use (the last use is written at most every five minutes).
  `shinobi token revoke <id>`, or **Revoke** in the dashboard, withdraws one
  without affecting the others.
- There can be at most 100, and a name has at most 80 characters.
- A value that looks like an agent token but is not a known one counts as a
  wrong token for the limit below.

The dashboard token stays the owner's credential: use it in the browser and
for scripts that call the dashboard API, and give agents agent tokens.

### Local mode (authentication off on loopback)

The server answers only requests whose `Host` is `localhost`, `127.0.0.1` or
`::1` and that did not pass through a proxy or tunnel (no `X-Forwarded-For`,
`CF-Connecting-IP` and similar headers). Everything else gets `403` with a
message that says to set `SHINOBI_DASHBOARD_TOKEN`. To reach Shinobi through
a tunnel or reverse proxy, set a token first.

### With authentication on

Every request needs one of:

1. `Authorization: Bearer <token>`
2. `X-Shinobi-Token: <token>`
3. the session cookie a browser gets from the sign-in page

where `<token>` is the dashboard token, or on the paths listed under
"Credentials" an agent token or an OAuth access token. A token is never
accepted in a URL. Without a credential a browser gets
the sign-in page and returns to the page it asked for after signing in; other
clients get `401`. The session cookie is signed with the token and does not
contain it. One cookie is valid for 30 days, also on the server side, and a
device that keeps using the dashboard gets a new one once a day, so only a
device left unused for 30 days asks for the token again. Changing the token
ends every session, the renewed ones included. **Sign out** in the sidebar
(`POST /auth/signout`) ends the session on that device.

Wrong tokens are counted per client on every path: after
`SHINOBI_AUTH_RATE_LIMIT` (10) in a minute, further wrong attempts from that
client get `429` until the minute is over. A correct token keeps working.

These paths answer without a token:

| Path | Why |
|---|---|
| `/health` | uptime checks; returns `{"ok":true,"version":"…"}` |
| `/auth/signin`, `/auth/signout` | the sign-in form |
| `/api/github/webhook` | GitHub cannot send the token; every delivery must carry a valid signature ([github-integration.md](github-integration.md)) |
| `/manifest.webmanifest`, `/icon-192.png`, `/icon-192.svg`, `/icon-512.png`, `/apple-touch-icon.png` | browsers fetch them without cookies when the dashboard is installed as an app |
| `/.well-known/oauth-*`, `/oauth/*` | the OAuth flow, only when OAuth is on |
| `POST /api/push/shown/<token>` | a device confirms a notification it showed. The one-time token in the address is the credential: it travelled inside the encrypted push, so only that device has it. At most 120 requests a minute per client. |

Requests to the paths that need no token are limited in size: 16 KB for the
sign-in form, 64 KB for the OAuth endpoints, 5 MB for the webhook, 1 KB for
a push confirmation.

OAuth access tokens (the Claude app's connector) are accepted on `/mcp` and
`/mcp/home` only. See [remote-mcp.md](remote-mcp.md#connect-clients).

### `SHINOBI_DASHBOARD_AUTH=off`

For a server where another layer authenticates every request, for example
Cloudflare Access on **all** paths. Shinobi then trusts every request it
receives, including proxied ones and `/mcp`. Do not combine it with paths
that bypass that layer.

### Requests from other origins

In every mode, a state-changing request (anything but `GET`, `HEAD`,
`OPTIONS`) that a browser sends from another website is refused with `403`.
Shinobi compares the request's `Origin` with the addresses it was called as:
the `Host` header, `X-Forwarded-Host`, and `SHINOBI_PUBLIC_URL`. Two
exceptions: with authentication on, a request that carries
`Authorization: Bearer` or `X-Shinobi-Token` is not checked this way (a
website cannot add those headers for you), and the OAuth registration and
token endpoints are called across origins by design.

A reverse proxy that replaces `Host` with the upstream address therefore
makes the dashboard's own saves fail with `403` "cross-origin request
refused". Forward the original `Host` header (nginx:
`proxy_set_header Host $host;`) or set
`SHINOBI_PUBLIC_URL=https://shinobi.example.com`. A cloudflared tunnel and
Caddy forward it by default.

### Rate limits and the client address

Limits are counted per client address. Behind a tunnel or proxy the address
is taken from `CF-Connecting-IP`, otherwise from `X-Forwarded-For`, read
from the right past private addresses to the first public one. These headers
are used only when the connection itself comes from the same host or a
private network; a client that connects directly from a public address is
counted by that address.

### Response headers

Every response carries a Content-Security-Policy (scripts only from this
server, no framing, no content from other sites) and `X-Frame-Options`,
`Referrer-Policy`, `Strict-Transport-Security`, `Cross-Origin-Resource-Policy`
and `Cross-Origin-Opener-Policy`.

## Plugins

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_PLUGINS_DIR` | `<config dir>/plugins` | The one directory plugins are loaded from: every `.js` and `.mjs` file in it. |
| `SHINOBI_PLUGIN_CATALOG_URL` | the `catalog.json` of `numbererikson/shinobi-plugin-example` on GitHub | The catalog shown on the dashboard's Plugins page: a JSON file that names, for each plugin, its address and optionally a version and the SHA-256 of the file. Must be `https://` (plain `http://` for `localhost` only) and at most 1 MB. Format: [plugin-development.md](plugin-development.md#publishing-your-own-catalog). |
| `SHINOBI_SUPERVISED` | unset | `1` tells Shinobi that something restarts it after it exits, which enables **Restart now** on the Plugins page outside Docker. Inside a Docker container it is enabled without this. |

Plugins are loaded by `shinobi mcp` and `shinobi serve`. See
[plugins.md](plugins.md).

## Push notifications

Devices subscribe under **Push notifications** in the dashboard.

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_VAPID_PUBLIC_KEY`, `SHINOBI_VAPID_PRIVATE_KEY` | generated | The push signing keys. Generated on first use and written to the settings file. Changing them invalidates every subscription. |
| `SHINOBI_VAPID_SUBJECT` | `SHINOBI_PUBLIC_URL` when it is `https://`, else the project's GitHub address | The contact the push service sees: a `mailto:` address or an `https://` URL. |

Every notification is sent with urgency `high` and a lifetime of 6 hours at
the push service. For each one the server records three numbers, which the
dashboard's Inbox shows: how many devices were subscribed, for how many the
push service accepted it, and how many devices confirmed showing it (the
dashboard's worker on the device confirms with a one-time token that came
inside the push). A device that accepted three or more notifications in a
row over more than six hours without confirming one is reported as not
receiving: on the Push notifications page, by `system_status`, in the
morning brief and at the start of a Claude Code session. A subscription has
to name the `https://` address of a push service, and the API never returns
a subscription's keys. A failed send records the push service's
status (for example `403 BadJwtToken`; `404` and `410` mean the subscription
is gone and it is removed). It shows under the device on the Push
notifications page and in the log. What to check when a notification does
not arrive: [remote-mcp.md](remote-mcp.md#a-notification-did-not-arrive).

## Schedules

Run by the server process. `SHINOBI_TIMEZONE` applies to the backup and the
brief.

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_TIMEZONE` | the server's zone | IANA zone, for example `Europe/Berlin`. A Docker container runs in UTC unless `TZ` is set. |
| `SHINOBI_BACKUP_CRON` | `17 3 * * *` | When to run `sync push` (only when sync is configured). Five cron fields; `off` disables. |
| `SHINOBI_BACKUP_MAX_AGE_HOURS` | `26` | No successful push for this long sends a push notification. |
| `SHINOBI_BRIEF_CRON` | `45 7 * * *` | When to push the morning brief (only where `/mcp` is served, because the brief includes plugin sections). `off` disables. When devices are subscribed and none accepted the brief, it is sent again after 2, 10, 30 and 90 minutes, then given up for that day. When the server was not running at the scheduled minute, the brief is sent once it runs again, up to 6 hours late. |
| `SHINOBI_BRIEF_TITLE` | `Morning brief` | Title of that notification. |
| `SHINOBI_DIGEST_AUTO` | `off` | `on` writes the weekly digest every Sunday at 18:00 server time. |
| `SHINOBI_TELEGRAM_BOT_TOKEN`, `SHINOBI_TELEGRAM_CHAT_ID` | none | With both set, the automatic digest and `shinobi digest --telegram` also send the digest through that Telegram bot. |

Backups: [remote-mcp.md](remote-mcp.md#backups-and-restore).

## Search by meaning (embeddings)

Search by meaning works out of the box with the built-in provider (`local`,
an optional dependency npm installs with Shinobi). Without any provider
Shinobi uses word search. Details: [embedding-providers.md](embedding-providers.md).

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_EMBED_PROVIDER` | `auto` | `auto` (the first available of ollama → local → voyage → openai), `local`, `ollama`, `openai`, `voyage`, `none`. |
| `SHINOBI_EMBED_MODEL` | `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (local), `nomic-embed-text` (ollama), `text-embedding-3-small` (openai), `voyage-3-lite` (voyage) | Model name. |
| `SHINOBI_EMBED_DIMS` | `384` (local), `768` (ollama), `1536` (openai), `512` (voyage) | Vector size of a custom model. |
| `SHINOBI_EMBED_API_KEY` | `OPENAI_API_KEY` or `VOYAGE_API_KEY` | Key for the `openai` or `voyage` provider. |
| `SHINOBI_MODELS_DIR` | `<config dir>/models` | Where the built-in model is downloaded. |
| `SHINOBI_OLLAMA_URL` | `http://localhost:11434` | Address of the Ollama server. |

## Language model (optional)

Used by `extract_decisions`, `compress_session_summary`, the project summary
that `session_closeout` refreshes, and decision extraction from voice notes.
Without a provider, `session_closeout` stores the summary the agent wrote.

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_LLM_PROVIDER` | `auto` | `groq`, `openai`, `ollama`, `none`. `auto` picks `groq` when `GROQ_API_KEY` is set, else `openai` when `OPENAI_API_KEY` is set, else none. |
| `SHINOBI_LLM_API_KEY` | `GROQ_API_KEY` or `OPENAI_API_KEY` | Key for the chosen provider. |
| `SHINOBI_LLM_MODEL` | `llama-3.3-70b-versatile` (groq), `gpt-4o-mini` (openai), `llama3.1:8b` (ollama) | Model name. |
| `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` | API address for `groq`. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | API address for `openai`. |

The `ollama` provider uses the Ollama server at `SHINOBI_OLLAMA_URL`
(default `http://localhost:11434`), the same variable the embedding provider
uses. Give Ollama's own address; the `/v1` of its OpenAI-compatible API is
added where it is needed.

## Voice notes (optional)

The Voice capture page transcribes recordings through a Whisper API.

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_TRANSCRIPTION_PROVIDER` | `auto` | `groq`, `openai`, `none`. `auto` picks by which of `GROQ_API_KEY`, `OPENAI_API_KEY` is set. |
| `SHINOBI_TRANSCRIPTION_API_KEY` | `GROQ_API_KEY` or `OPENAI_API_KEY` | Key for the chosen provider. |
| `SHINOBI_TRANSCRIPTION_MODEL` | `whisper-large-v3` (groq), `whisper-1` (openai) | Model name. |

## GitHub

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_GITHUB_WEBHOOK_SECRET` | none | The webhook's shared secret. Without it `/api/github/webhook` answers `503`. |
| `SHINOBI_GITHUB_TOKEN` | none | A token with read access to repository contents, needed only to read `package.json` / `composer.json` of private repositories. |

See [github-integration.md](github-integration.md).

## Usage statistics (off by default)

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_TELEMETRY` | `off` | `on` records two kinds of events in the local database: an MCP tool was called (tool name, success or failure) and the dashboard answered a request (the shape of its path and the HTTP status: every number, id or long segment is stored as `:id`, so `/projects/12/notes` becomes `/projects/:id/notes`). No titles, text or file contents. |
| `SHINOBI_TELEMETRY_ENDPOINT` | none | An address of your choice that accepts the events as JSON. |

Nothing is sent by itself. With an endpoint set, **Flush unsent** on the
dashboard's Telemetry page sends the recorded events there. Events are
deleted after 90 days.

## Dispatch and swarm

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_WORKER_CMD` | unset | The command `shinobi dispatch` and `shinobi swarm` run for each task, through the shell. Unset: a dry run that only logs. |

The command receives the task in `SHINOBI_TASK_ID`, `SHINOBI_TASK_TITLE` and
`SHINOBI_TASK_PROMPT`, for example `claude -p "$SHINOBI_TASK_PROMPT"`. Exit
code 0 completes the task; anything else hands it back as blocked.

## Claude Code hook

Read by `claude-plugin/hooks/shinobi-hook.mjs` on the machine where Claude
Code runs, not by the server ([claude-code-hooks.md](claude-code-hooks.md)):

| Variable | Default | Purpose |
|---|---|---|
| `SHINOBI_MCP_URL` | `http://127.0.0.1:8765` | Address of the Shinobi server, with or without `/mcp`. The plugin's own setting takes precedence. |
| `SHINOBI_MCP_TOKEN` | none | The token for that server, sent as a request header: an agent token (the dashboard token works too). The plugin's own setting takes precedence. |

## Sync

Sync has no environment variables. `shinobi sync init <path> [branch]` writes
this to `<config dir>/config.json`, and `sync push` / `sync pull` update it:

```json
{
  "sync": {
    "repo_path": "/path/to/local/clone",
    "branch": "main",
    "last_push_at": "2026-05-23T16:30:00.000Z",
    "last_pull_at": null,
    "last_error": null,
    "last_error_at": null
  }
}
```

`shinobi init` does not overwrite this file.
