# Security Policy

## Supported versions

Security fixes go into the latest release: the newest version of
`@shinobiapps/shinobi` on npm, the `shinobiapps/shinobi:latest` Docker image
and the Claude Code plugin from this repository. Older versions are not
patched; upgrade to get a fix.

## Reporting a vulnerability

Please do not open a public GitHub issue. Email:

```
contact@shinobi-apps.com
```

Include:

- what the problem is and what it allows
- steps to reproduce (a proof of concept if you have one)
- the version you tested (`shinobi --version`) and how it was running
  (stdio, `shinobi dashboard`, `shinobi serve`, Docker)

You can expect an acknowledgement within 5 business days, a status update
within 10 business days, and for a confirmed issue a fixed release within 30
days or an explanation of why it needs longer. If you want public credit
after the fix is released, say so and you will be listed in an
acknowledgements section of this file. Reporting anonymously is fine.

## Scope

In scope:

- the MCP server (stdio and HTTP), the dashboard and its HTTP API
- sign-in, the session cookie and the OAuth endpoints
- the GitHub webhook receiver
- loading and installing plugins
- the Claude Code plugin and its hook script (`claude-plugin/`)
- the npm package, the Docker image and the release workflow

Not in scope:

- vulnerabilities in third-party dependencies (report them to the
  dependency; they reach Shinobi through normal updates)
- what a third-party plugin does once you installed it
- attacks that need an account on the machine Shinobi runs on
- the behaviours listed under "By design" below
- bugs without a security impact: use a normal issue

## Threat model

Shinobi is built for **one owner**. It stores what agents and the owner
write (tasks, decisions, dead ends, notes, plans, plugin data) in one SQLite
database, and its settings, which can include tokens (GitHub, Telegram, push), in a file next to it.

### Local mode

- `shinobi mcp` (stdio) opens no network port. The MCP client starts it as
  your user.
- `shinobi dashboard` and `shinobi serve` bind to `127.0.0.1` and, without a
  token, need no sign-in. In this mode the server answers only requests
  addressed to `localhost`, `127.0.0.1` or `::1` that did not pass through a
  proxy or tunnel; everything else gets `403`. To reach it through a tunnel
  or proxy you have to set a token.
- Assumption: every program running as your user on that machine is trusted.
  On a machine other people log in to, set `SHINOBI_DASHBOARD_TOKEN` also
  for local use.

### Remote mode

There are no user accounts and no roles. There are three kinds of
credential, and they reach different things:

| Credential | Held by | Reaches |
| --- | --- | --- |
| Dashboard token | the owner | everything: the dashboard and its API (settings, plugin installs, restart, agent tokens, connected apps) and the MCP endpoints |
| Agent token | one device or agent each | `/mcp`, `/mcp/home` and the Claude Code hook; every other path answers `403` |
| OAuth access token | an app the owner approved (the Claude app) | `/mcp` and `/mcp/home` |

- **Dashboard token.** Whoever has it can read and change everything, change
  the settings and install plugins, which means running code on the server.
  It is the only credential the sign-in page accepts. Keep it for the
  browser and out of agent configurations.
- **Agent tokens.** One per device or agent, created in the dashboard or
  with `shinobi token create` on the server, shown once and stored only as a
  SHA-256 hash. An agent token cannot sign in to the dashboard, read or
  change settings, install plugins, restart the server or create another
  token, and each one is revoked on its own. A token that leaks from an
  agent's environment gives access to the MCP tools, not to the server's
  administration.
- **OAuth.** MCP apps can register themselves, as the MCP authorization
  specification requires. A registration gets access only after the owner
  approves it on the consent page with the dashboard token (or a signed-in
  browser). Access tokens last one hour, refresh tokens are replaced on
  every use, both are stored as hashes, and they are valid on `/mcp` and
  `/mcp/home` only. A refresh token that is presented a second time revokes
  every token of that app, which then has to be connected again. Approved
  apps are listed and revoked in the dashboard; unapproved registrations
  expire after a day.
- **TLS** is provided by what you put in front (a tunnel or a reverse
  proxy). Shinobi itself speaks HTTP and should be published on `127.0.0.1`
  or a private network only.
- **Sign-in.** Tokens are sent in a header (`Authorization: Bearer` or
  `X-Shinobi-Token`), never in a URL. A browser signs in through a form and
  gets a signed session cookie (`HttpOnly`, `SameSite=Lax`, `Secure` over
  HTTPS) that does not contain the token. One cookie expires on the server
  30 days after it was issued; a device in use gets a new one once a day,
  and every cookie stops working when the dashboard token changes. Wrong
  tokens of any kind are limited per client (10 a minute by default) on
  every path.
- **Paths without a token:** `/health`, the sign-in form, the web app
  manifest and icons, the OAuth endpoints (when OAuth is on),
  `/api/github/webhook`, which accepts only deliveries signed with the
  webhook secret, and `POST /api/push/shown/<token>` (next point). Requests
  to these are limited in size.
- **Push confirmations.** A device confirms a notification it showed with
  `POST /api/push/shown/<token>`, without a session. The token is the
  credential: a random one-time value that travelled inside the push, which
  is encrypted for that one device. The server stores only its SHA-256 hash,
  accepts it once, drops an unused one after a week and limits the path per
  client. The request can do one thing: mark that notification as shown on
  that device. It reads nothing and reaches no other data.
- **Push subscriptions.** A subscription must name the `https://` address of
  a push service, and the API never returns a subscription's keys.
- **Browsers.** A state-changing request sent by another website is refused
  in every mode. Responses carry a Content-Security-Policy that allows
  scripts only from the server itself and forbids framing.
- **Rate limits** count per client address. Forwarding headers
  (`CF-Connecting-IP`, `X-Forwarded-For`) are believed only when the
  connection comes from the same host or a private network.
- **`SHINOBI_DASHBOARD_AUTH=off`** removes Shinobi's own authentication for
  setups where another layer authenticates every request. Shinobi then
  trusts whatever reaches it.

### By design

These are properties of the tool, not vulnerabilities:

- **An MCP client can read and write everything.** Every connected client,
  whichever credential it uses, can call every tool of the endpoint it
  connects to: all projects, all history, deletion included. There is no
  per-project permission. The arguments of each call are checked against the
  tool's published input schema before the tool runs; that limits the shape
  of a call, not what a client may do.
- **Stored text reaches agents.** Decisions, dead ends, notes and plans are
  given to agents as context. Whoever can write to the database can
  influence what agents do. From GitHub, Shinobi takes such text only from
  people with write access to the repository, from pushes to the default
  branch and from Dependabot's own pull requests.
- **A plugin runs with full access.** A plugin is JavaScript loaded into the
  Shinobi process: it can use the database, the file system, the network and
  the environment of that process. Plugins are loaded from one directory
  (`SHINOBI_PLUGINS_DIR`) and from `bundled-plugins/` inside the Shinobi
  package, never from the directory a client starts the server in. Installing one from the dashboard needs the dashboard token and
  an `https://` address, also on every redirect. A catalog can name the
  SHA-256 of each file; a file from a catalog address is then installed only
  when it has exactly that hash. This ties what runs to what the catalog
  published. It is not a review: the code is not audited or sandboxed, and a
  catalog is a list of addresses, not an endorsement.
- **`dispatch` and `swarm` run a command you configure** for each task,
  with your user's rights.
- **Files are not encrypted.** The database, the settings file with API
  keys, the dashboard token file and, when backups are set up as documented,
  the git credentials file are ordinary files in the config directory,
  readable by their owner only where the operating system supports it. A
  `shinobi sync` snapshot contains the whole database: keep that repository
  private. Agent tokens and OAuth tokens are in the database as hashes only.
  A plugin's secret settings (a password, an API key) are in the database
  sealed with AES-256-GCM; the key is `<config dir>/secret.key`, which is not
  in the database or its sync snapshot. Whoever can read the config directory
  can open them, as they can read the settings file.

### The Docker image

- **Shinobi does not run as root.** It runs as the account `shinobi`
  (uid 10001). The container starts as root only so that Shinobi can hand
  its data directory `/data` to that account and switch to it before
  anything else runs: the server, its plugins, git for `shinobi sync` and a
  CLI command started with `docker exec` all run as `shinobi`. The code in
  `/app` stays root's, so the account cannot change what it runs. The
  account is not the base image's `node` (uid 1000), which on many hosts is
  the first account and may be allowed to use Docker.
- **A host folder mounted at `/data`** is handed to uid 10001 as well. To
  keep such a folder yours, start the container with `--user <uid>:<gid>`:
  Shinobi then runs as that account and changes no owner.
- The documented setup gives the container no extra privileges and mounts
  only its data volume.

### The Claude Code hook

The hook script runs on the machine where Claude Code runs and sends to your
Shinobi server only: the event name, the session id, the working directory,
and either the prompt you typed or the path of the file that was just
edited. File contents, tool output and the transcript are not sent. The
token travels in a request header, and an agent token is all the hook needs.

### Usage statistics

Off by default. When switched on, events are stored in the local database
and sent only to an address you configure, when you trigger it.
