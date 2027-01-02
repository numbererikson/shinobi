# Remote mode: one Shinobi for every device

By default Shinobi runs on one machine: the MCP client starts `shinobi mcp`
over stdio and the SQLite database lives in `~/.shinobi/`. Remote mode runs
the same tools over MCP **streamable HTTP** on a server you operate, so every
MCP client you use (Claude Code on a laptop, a Claude Code cloud session, the
Claude app on a phone, Cursor, …) works with one database.

```
laptop: Claude Code ────────────┐
                                ├──► https://shinobi.example.com/mcp ──► one SQLite database
phone: Claude app ──────────────┘         (token or OAuth)
```

This page covers the whole setup: [run the server](#run-the-server),
[put HTTPS in front](#https-in-front), [connect clients](#connect-clients),
[upgrade](#upgrade), [back up and restore](#backups-and-restore).

## How it works

`shinobi serve` starts the dashboard and the MCP endpoint `/mcp` in one
process on one port (8765). The endpoint is stateless: every request gets a
fresh MCP server over the shared tool registry, so it survives restarts and
needs no sticky sessions behind a proxy.

Authentication is on when `SHINOBI_DASHBOARD_TOKEN` is set, when
`SHINOBI_DASHBOARD_AUTH=on`, or when the server binds to anything other than
`127.0.0.1` / `localhost` / `::1`. There are three kinds of credential:

| Credential | Who uses it | What it opens |
| --- | --- | --- |
| **Dashboard token** | you, in the browser | everything: the dashboard, its API (settings, plugins, tokens) and the MCP endpoints |
| **Agent token** | one device or agent each: Claude Code, Cursor, a cloud session, the hook | `/mcp`, `/mcp/home` and the Claude Code hook, nothing else |
| **OAuth** | apps that connect by themselves (the Claude app) | `/mcp` and `/mcp/home`, after you approve the app once |

- The **dashboard token** is the value of `SHINOBI_DASHBOARD_TOKEN`. When
  that is not set and authentication is on, a token is generated once and
  stored in `<config dir>/dashboard-token`. The browser signs in with it once
  on the sign-in page and gets a signed session cookie that is renewed while
  the device uses it (after 30 days without a visit it asks again); the
  cookie does not contain the token. It can change settings and install
  plugins, so treat it like a password and keep it out of agent
  configurations.
- An **agent token** is what you put into an MCP client. You create one per
  device or agent and can revoke each without touching the others, see
  [Create agent tokens](#create-agent-tokens). The dashboard token is also
  accepted on `/mcp`, so existing configurations keep working, but an agent
  needs no more than an agent token.
- Tokens are sent as `Authorization: Bearer <token>` (or `X-Shinobi-Token`),
  never in a URL.

Without authentication (the local default) the server answers only requests
made to `localhost` on the same machine. A request that arrives through a
tunnel or a reverse proxy gets `403` with a message telling you to set
`SHINOBI_DASHBOARD_TOKEN`. **Set the token before you put anything in front
of Shinobi.**

Details: [configuration.md](configuration.md#authentication) and
[SECURITY.md](../SECURITY.md).

## Run the server

### Docker Compose (recommended)

On the server (any Linux machine with Docker; the image is built for amd64
and arm64):

```bash
mkdir ~/shinobi-server && cd ~/shinobi-server
curl -fsSLO https://raw.githubusercontent.com/numbererikson/shinobi/main/compose.yaml
umask 077 && echo "SHINOBI_DASHBOARD_TOKEN=$(openssl rand -hex 24)" > shinobi.env
docker compose up -d
docker compose ps        # STATUS shows (healthy) after about 20 s
curl http://127.0.0.1:8765/health   # {"ok":true,"version":"…"}
```

- The dashboard token is in `shinobi.env`; read it later with
  `grep TOKEN ~/shinobi-server/shinobi.env`. It is never printed in the logs.
- Add other settings to the same file, one `NAME=value` per line, for
  example `TZ=Europe/Berlin`. All variables:
  [configuration.md](configuration.md).
- [`compose.yaml`](../compose.yaml) publishes the port on `127.0.0.1` only.
  The server is not reachable from other machines until you put a tunnel or
  a reverse proxy in front (next section).
- The database, the plugins, the embedding model and the generated keys live
  on the Docker volume `shinobi-data` (mounted at `/data`, which is the
  config directory inside the image). Recreating or upgrading the container
  does not touch them. Removing the volume removes everything.
- Inside the container Shinobi runs as the account `shinobi` (uid 10001),
  not as root, and the volume belongs to that account. Run commands in the
  container as that account too: `docker exec --user shinobi shinobi …`.
  Shinobi's own commands (`node dist/cli.js …`) switch to it by themselves.
  Anything else run as root (git, a shell writing into `/data`) creates
  files that are root's until the next start of the container hands them
  over: git refuses to work in a repository of another account, and
  Shinobi cannot read a file only its owner may read.

### Without Compose

```bash
docker run -d --name shinobi --restart unless-stopped \
  -p 127.0.0.1:8765:8765 \
  -v shinobi-data:/data \
  --env-file shinobi.env \
  shinobiapps/shinobi:latest
```

The image carries its own health check (the same probe `compose.yaml` uses),
so `docker ps` shows `(healthy)` for a container started this way too.

A folder of the host instead of the volume (`-v /srv/shinobi:/data`) is
handed to uid 10001 when the container starts. To keep it owned by your own
account, add `--user "$(id -u):$(id -g)"`: Shinobi then runs as you and
changes no owner.

### Without Docker

Node 22 or newer:

```bash
npm install -g @shinobiapps/shinobi
mkdir -p ~/.shinobi && umask 077
echo "SHINOBI_DASHBOARD_TOKEN=$(openssl rand -hex 24)" >> ~/.shinobi/.env
shinobi serve
```

The token is now in the settings file `~/.shinobi/.env`, which Shinobi reads
at every start. `shinobi serve` binds to `127.0.0.1:8765` (`--host` and
`--port` change that). With the token set, authentication is on and a tunnel
or proxy on the same machine can forward to it. Keep the process running
with your service manager (systemd, pm2, …); the database is in
`~/.shinobi/` of the user that runs it.

## HTTPS in front

Clients on other devices need an `https://` address. Two common ways.

### Cloudflare Tunnel

A tunnel makes an outbound connection from your server to Cloudflare: no open
port, no static IP address. You need a Cloudflare account with a domain on
Cloudflare DNS; the Free plan is enough. Names in the Cloudflare dashboard
change over time, the steps are:

1. Cloudflare dashboard → **Zero Trust** → **Networks** → **Tunnels**
   (also shown as Connectors) → **Create a tunnel**, type **Cloudflared**,
   name it `shinobi`.
2. On "Install and run a connector" choose your server's operating system
   and run the shown commands on the server. They install `cloudflared` and
   register it as a service with the tunnel's token.
3. When the connector shows **Connected**, add a public hostname
   (published application route): subdomain `shinobi`, your domain, service
   type **HTTP**, URL `localhost:8765`.
4. From another device open `https://shinobi.example.com/health`. It answers
   `{"ok":true,…}` without a token. `https://shinobi.example.com/` shows the
   sign-in page.

> **Keep the minimum TLS version at 1.2** (Cloudflare → SSL/TLS → Edge
> Certificates → Minimum TLS Version). Claude Code cloud sessions reach your
> server through a gateway that negotiates TLS 1.2; with a minimum of 1.3
> every MCP call from them fails before it reaches Shinobi.

If the browser reports that the host name cannot be resolved, the route was
not saved (the tunnel shows no routes) or the domain is not active on
Cloudflare yet.

Cloudflare (like any CDN) keeps copies of files unless the server says
otherwise. Shinobi says it on every response: nothing is stored, except the
bundle (only in the browser of the signed-in owner) and the icons. A server
older than 0.19.1 did not, so Cloudflare may still hold the previous
service worker, `/sw.js`, for up to two hours after the upgrade to 0.19.1.
Purge that one address once (Cloudflare → Caching → Configuration → Purge
Cache → Custom Purge) or wait; until then devices keep the old worker.

To require a Cloudflare login before anyone even reaches the sign-in page,
add Cloudflare Access: [cloudflare-access.md](cloudflare-access.md).

### A reverse proxy

Any proxy that terminates TLS and forwards to `127.0.0.1:8765` works, for
example Caddy:

```
shinobi.example.com {
    reverse_proxy 127.0.0.1:8765
}
```

The proxy must pass three things on:

| Header | Shinobi uses it for |
| --- | --- |
| `Host` (the public host name) | recognising the dashboard's own requests |
| `X-Forwarded-Proto` | the `Secure` cookie flag and the addresses in the OAuth metadata |
| `X-Forwarded-For` | the client address for the rate limits |

A cloudflared tunnel and Caddy do this by default. nginx replaces `Host`
with the upstream address unless told otherwise:

```nginx
location / {
    proxy_pass http://127.0.0.1:8765;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Shinobi refuses a state-changing request whose `Origin` is not the address
the server was called as (the `Host` header, `X-Forwarded-Host`, or
`SHINOBI_PUBLIC_URL`). When the proxy rewrites `Host`, saving anything in
the dashboard answers `403` "cross-origin request refused". Either forward
`Host`, or set `SHINOBI_PUBLIC_URL=https://shinobi.example.com`; that
variable also fixes the addresses in the OAuth metadata when the proxy sends
no `X-Forwarded-Proto`.

The client address is taken from `CF-Connecting-IP` or `X-Forwarded-For`
only when the connection itself comes from the same host or a private
network, so run the proxy or tunnel on the same host (or private network) as
Shinobi.

### Slow pages behind a tunnel

Shinobi compresses its responses. If a page still takes seconds, compare a
request on the server with one through the tunnel:

```bash
docker compose exec -T shinobi node -e "const s=performance.now();fetch('http://127.0.0.1:8765/health').then(()=>console.log(Math.round(performance.now()-s)+' ms'))"
curl -s -o /dev/null -w "%{time_namelookup} dns, %{time_starttransfer} first byte\n" https://shinobi.example.com/health
```

When the server answers in milliseconds and the tunnel does not, the network
is the cause, usually lost UDP packets on a consumer router:

- `cloudflared` logs `datagram manager error: timeout`: run the tunnel over
  TCP with `cloudflared tunnel --protocol http2 run …`.
- DNS lookups that take exactly 5 s: use a resolver over TCP or TLS on the
  server, for example `DNSOverTLS=yes` in systemd-resolved.

## Connect clients

Two endpoints, same authentication:

| URL | Offers | Use it for |
| --- | --- | --- |
| `/mcp` | every enabled module: the development tools and your plugins | coding clients |
| `/mcp/home` | every enabled module **except** the development tools | a chat app that only uses your plugins |

### Create agent tokens

Give every device or agent its own token, so you can withdraw one without
touching the others.

- In the dashboard: **Settings & modules → Agent tokens**. Type a name (for
  example `Work laptop`) and create the token.
- Or in a terminal on the machine that runs the server. On a Docker install:

  ```bash
  docker exec --user shinobi shinobi node dist/cli.js token create "Work laptop"
  ```

  Without Docker: `shinobi token create "Work laptop"`.

The value starts with `shinobi_agent_` and is shown **once**. Only its
SHA-256 hash is stored, so it cannot be looked up later: copy it right away,
and if it gets lost, revoke it and create a new one.

`token list` (or the same Settings section) shows every token with its
number, name, creation time and when it was last used. `token revoke <id>`
(or **Revoke** in the dashboard) withdraws one:
whatever still uses it is refused from then on, the other tokens are not
affected. A server holds at most 100 agent tokens.

An agent token is accepted on `/mcp`, `/mcp/home` and the Claude Code hook
(`POST /api/hooks/claude-code`). Every other path answers `403`: it cannot
sign in to the dashboard, read or change settings, install plugins, restart
the server or create another token. Those need the dashboard token.

In the examples below, `YOUR_AGENT_TOKEN` is such a token.

### Claude Code

The plugin adds the MCP server and the hooks in one step
([claude-code-hooks.md](claude-code-hooks.md)):

```
/plugin install shinobi --marketplace numbererikson/shinobi
```

It asks for the server URL (`https://shinobi.example.com`, without `/mcp`)
and a token: enter an agent token created for that machine. That one-line
form needs Claude Code 2.1.275 or newer; on older versions run
`/plugin marketplace add numbererikson/shinobi` and then
`/plugin install shinobi@shinobi`.

To add only the MCP server:

```bash
claude mcp add --transport http shinobi https://shinobi.example.com/mcp \
  --header "Authorization: Bearer YOUR_AGENT_TOKEN"
```

In a Claude Code cloud session, add the same URL and header, with a token of
its own, in the environment's MCP server configuration. A `.mcp.json` that
is committed to a repository takes the address and the token from the
environment instead of containing them, as this repository's own does:

```json
{
  "mcpServers": {
    "shinobi": {
      "type": "http",
      "url": "${SHINOBI_MCP_URL:-http://127.0.0.1:8765/mcp}",
      "headers": { "Authorization": "Bearer ${SHINOBI_MCP_TOKEN:-}" }
    }
  }
}
```

Set `SHINOBI_MCP_URL` (ending in `/mcp`) and `SHINOBI_MCP_TOKEN` (an agent
token) where the session runs.

### Claude app (claude.ai, desktop, phone)

Settings → Connectors → **Add custom connector**. Enter only the URL,
`https://shinobi.example.com/mcp/home` (or `/mcp` if you also want the
development tools in that chat), no token and no headers, and press
**Connect**. Shinobi's consent page opens: enter the dashboard token (or
press **Allow** if that browser is signed in to the dashboard). An agent
token does not approve an app. The app then holds its own access token,
valid for one hour, with a refresh token that is replaced on every use. A
refresh token that is presented a second time revokes every token of that
app, and the app has to be connected again.

Connected apps are listed in the dashboard under **Settings & modules →
Connected apps**; each can be revoked there. A registration nobody approved
expires after a day. Up to 100 approved apps can be connected.

This follows the MCP authorization specification: `/mcp` answers `401` with
`WWW-Authenticate: Bearer resource_metadata=…`, the metadata is at
`/.well-known/oauth-protected-resource` and
`/.well-known/oauth-authorization-server`, clients register at
`/oauth/register` and use the authorization code flow with PKCE (S256).
Codes and tokens are stored as SHA-256 hashes. OAuth tokens are accepted on
`/mcp` and `/mcp/home` only, never on the dashboard API.
`SHINOBI_OAUTH=off` switches OAuth off; tokens then are the only way in.

### Cursor

`~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` in one project:

```json
{
  "mcpServers": {
    "shinobi": {
      "url": "https://shinobi.example.com/mcp",
      "headers": { "Authorization": "Bearer YOUR_AGENT_TOKEN" }
    }
  }
}
```

Do not commit a file that contains the token.

### Other clients

Any client that supports remote (streamable HTTP) MCP servers works: give it
the URL `https://shinobi.example.com/mcp` and the header
`Authorization: Bearer YOUR_AGENT_TOKEN`. The file and field names differ
per client (Cline, Continue.dev, Zed, …); see the client's own
documentation for remote servers.

### Check the connection

```bash
curl -s https://shinobi.example.com/health
curl -s https://shinobi.example.com/mcp \
  -H "Authorization: Bearer YOUR_AGENT_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

The first prints the version. The second prints the list of tools; a token
the server does not know gets `401`. In Claude Code, `/mcp` lists the server
and its tools; then ask the agent to call `list_projects`.

An agent token is refused on the dashboard API by design: the same token on
`https://shinobi.example.com/api/projects` answers `403`.

### Make every session start informed

Tools only help when the agent uses them. Add this to the project's
`CLAUDE.md` (or your client's rules file), or let the Claude Code plugin's
hooks do part of it:

```markdown
At the start of each session, call the shinobi `agent_bootstrap` tool for the
active project to load decisions, dead ends, context and open tasks. Before
implementing a new approach, call `check_dead_ends`. Log decisions and dead
ends as you go; call `session_closeout` before finishing.
```

## Upgrade

```bash
cd ~/shinobi-server && docker compose pull && docker compose up -d
```

Pending database migrations run when the new version starts. Before it
applies them, Shinobi copies the database file next to itself as
`shinobi.db.pre-migrate-<timestamp>` and keeps the last three copies.

At every start, Shinobi also hands whatever on the volume is not yet the
account `shinobi`'s to it. After an upgrade from an image older than 0.20.0,
which ran as root, that is everything; `docker compose logs shinobi` says how
many files changed hands.

Optional: upgrade every night at 04:17 (the container is recreated only when
the image changed):

```bash
( crontab -l 2>/dev/null; echo '17 4 * * * cd $HOME/shinobi-server && docker compose pull -q && docker compose up -d' ) | crontab -
```

Without Docker: `npm install -g @shinobiapps/shinobi@latest`, then restart
`shinobi serve`.

## Backups and restore

The Docker volume is one copy. `shinobi sync` keeps a second one in a git
repository: each push writes a consistent snapshot of the database to
`shinobi.db` in that repository, commits it and pushes it to the remote.

### Set it up

Create a private repository, for example `shinobi-sync`, and an access token
that can write to it (on GitHub: a fine-grained token for that one
repository, with *Contents: read and write*). Then, on the server (type the
token at the prompt; it is not echoed):

```bash
read -s -p "GitHub token: " PAT; echo
printf 'https://x-access-token:%s@github.com\n' "$PAT" \
  | docker exec -i --user shinobi shinobi sh -c 'umask 077 && cat > /data/git-credentials'
unset PAT
docker exec --user shinobi shinobi git -c credential.helper='store --file=/data/git-credentials' \
  clone https://github.com/YOUR_USER/shinobi-sync.git /data/sync
docker exec --user shinobi shinobi git -C /data/sync config credential.helper 'store --file=/data/git-credentials'
docker exec --user shinobi shinobi git -C /data/sync config user.name "shinobi-server"
docker exec --user shinobi shinobi git -C /data/sync config user.email "shinobi@localhost"
docker exec --user shinobi shinobi node dist/cli.js sync init /data/sync
docker exec --user shinobi shinobi node dist/cli.js sync push
docker exec --user shinobi shinobi git -C /data/sync remote get-url origin   # the plain address, no token in it
```

The token is kept in one file, `/data/git-credentials`, readable by its
owner only, and git reads it from there (git's credential store). It is not
part of the repository's address, so it does not appear in `git remote -v`,
in git's error messages or in a copy of the `sync` folder. The clone and the
credentials file live on the volume, so they survive upgrades.

If the repository was set up with the token inside its address
(`https://<token>@github.com/…`), move it out: run the `read`, `printf` and
`unset` lines above, then

```bash
docker exec --user shinobi shinobi git -C /data/sync remote set-url origin https://github.com/YOUR_USER/shinobi-sync.git
docker exec --user shinobi shinobi git -C /data/sync config credential.helper 'store --file=/data/git-credentials'
docker exec --user shinobi shinobi node dist/cli.js sync push
```

`sync init <path> [branch]` records the repository and branch (default
`main`) in `<config dir>/config.json`. Without Docker the commands are
`shinobi sync init <path>` and `shinobi sync push`, in a clone that your own
git credentials can push from.

### What runs by itself

Once sync is configured, the server process (`shinobi serve` or
`shinobi dashboard`):

- pushes a snapshot every night at 03:17. `SHINOBI_BACKUP_CRON` changes the
  time (five cron fields) and `off` disables it; `SHINOBI_TIMEZONE` (an IANA
  zone such as `Europe/Berlin`) sets the zone, otherwise the server's own;
- checks once an hour and sends a **push notification** to your subscribed
  devices when the last push failed (including a failed `git push` to the
  remote) or when there has been no good push for 26 hours
  (`SHINOBI_BACKUP_MAX_AGE_HOURS`), at most once a day while the problem
  lasts. The Sync panel in the dashboard's menu (top right) shows the last error.

A push with no remote configured commits locally only. A server that is down
cannot alert about itself: point an external uptime monitor at
`https://shinobi.example.com/health`, which answers `200` without a token.

### Restore the latest snapshot

On a new server, bring Shinobi up as in [Run the server](#run-the-server)
(with the same dashboard token), repeat the commands under "Set it up" up to
and including `sync init` (not `sync push`), then:

```bash
docker exec --user shinobi shinobi node dist/cli.js sync pull
docker restart shinobi
```

`sync pull` runs `git pull` in the repository, saves the current database as
`shinobi.db.bak-<timestamp>` next to it, and replaces its contents with the
snapshot. The restart applies migrations the snapshot does not have yet.
Whatever was written after the snapshot was taken is not in it. Agent tokens
and connected apps are part of the database (as hashes), so the ones that
existed at the time of the snapshot work again after the restore.

### Restore an older snapshot

Every push is a commit, so older states stay available. With the server
stopped:

```bash
docker compose stop shinobi
docker run --rm --user shinobi -v shinobi-data:/data --entrypoint sh shinobiapps/shinobi:latest \
  -c 'cd /data/sync && git log --format="%h %ad %s" --date=iso -10 -- shinobi.db'
docker run --rm --user shinobi -v shinobi-data:/data --entrypoint sh shinobiapps/shinobi:latest \
  -c 'cd /data/sync && git show <commit>:shinobi.db > /data/shinobi.db && rm -f /data/shinobi.db-wal /data/shinobi.db-shm'
docker compose start shinobi
docker exec --user shinobi shinobi node dist/cli.js sync push   # make it the latest snapshot again
```

Try a restore once before you depend on it: restore into a second volume
and a container on another port, never over the live volume.

### A copy on another machine

The same repository works from any machine: clone it, run
`shinobi sync init <path>` and `shinobi sync pull` there. There is no merge:
a pull replaces the whole local database with the snapshot, and a push
replaces the snapshot with the local database. Use it to move or copy a
database, not to write from two places.

## A private network instead of a public address

If all your devices are on one private network (a VPN or a mesh VPN such as
Tailscale or WireGuard), you can skip the public address: publish the port
on the server's private address by changing the port mapping in your copy of
`compose.yaml` from `127.0.0.1:8765:8765` to `<private address>:8765:8765`,
and connect clients to `http://<private address>:8765/mcp` with an agent
token.
Without Docker, `shinobi serve --host <private address>` does the same; a
bind that is not loopback switches authentication on by itself.

Browsers offer push notifications and an installable app only over HTTPS, so
those need the network's own HTTPS feature or one of the options above.

## The dashboard on your phone

Open `https://shinobi.example.com/` on the phone and sign in with the
dashboard token.

- **Home-screen app.** iOS: Share → Add to Home Screen. Android: menu →
  Install app. The installed app keeps its own cookies, so it asks for the
  token once more; it stays signed in while you use it.
- **Push notifications.** In the dashboard open **Push notifications** →
  **Subscribe this device**. Under **This device** the page says whether the
  browser you are looking at is in the server's list; when the browser
  cannot receive notifications it says what blocks it (no support, blocked
  permission, or a background worker that cannot run: a private window, full
  storage, blocked site data). Below is the list of all subscribed devices,
  with **Test push** above it: it sends a notification to every subscribed
  device, from any browser that is signed in, then waits up to 15 seconds
  and says on how many of them it was shown (an iPhone does not report it:
  look at its screen). On iOS (16.4 or newer)
  subscribing works only in the home-screen app, not in a Safari tab.
- **Inbox.** Every notification the server sends is also kept in the
  dashboard's **Inbox**, with how far it got (see
  [How far a notification gets](#how-far-a-notification-gets)). Tapping a
  notification opens its entry there, marked.
- **Approvals.** When an agent calls `request_approval`, subscribed devices
  get a notification. Where the platform supports notification buttons the
  answer can be tapped there; otherwise tapping the notification opens the
  dashboard. The tool waits up to `timeout_seconds` (default 300).
- **Learned.** What an agent proposes at the end of a session (decisions,
  approaches it gave up) waits for the next session on that project, which
  checks each against the code. The **Learned** page lists what waits from
  every project and when each goes away unless reviewed; Keep and Forget
  there let you decide yourself. It sends no notification.
- **Morning brief.** At 07:45 the server pushes a short summary: what needs
  attention, sections added by plugins, backup status. `SHINOBI_BRIEF_CRON`
  moves it (`off` disables), `SHINOBI_BRIEF_TITLE` renames it. When no
  device accepted it, it is sent again after 2, 10, 30 and 90 minutes; when
  the server was not running at that minute, it is sent once the server is
  back, up to 6 hours late. The `morning_brief` tool shows it on demand.
- **Sign out** is in the menu at the top right.

### How far a notification gets

A notification takes three steps, and each one is recorded:

1. **Sent** to every subscribed device.
2. **Accepted** by the device's push service (the service of the browser
   vendor that delivers to the device). A push service goes on accepting for
   a subscription the browser has dropped, so "accepted" alone does not show
   that a device still receives.
3. **Shown**: the dashboard's background worker on the device puts the
   notification on screen and confirms that to the server. For this, every
   push carries a one-time token inside its encrypted content, which only
   that device can read; the worker presents it once.

An iPhone or iPad (iOS 18.4 or newer) goes without the third step. iOS
starts the dashboard's background worker when it sees fit, and until then a
notification waits unseen, sometimes for hours. So Shinobi sends these
devices a [Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/)
message: iOS puts it on screen by itself and opens its Inbox entry when it
is tapped. Nothing reports back that it was shown. The server learns that a
device works this way when the dashboard is opened on it; until then it is
sent the classic kind.

Where you see it:

- **Inbox**, per notification: "Sent to 2 of 2 devices · shown on 2". When
  ten minutes have passed and no device has confirmed: "· no device has
  confirmed showing it". Neither is said about devices that show
  notifications by themselves: with only those, the line ends after "Sent
  to 1 of 1 device". When the push services refused it: "Not accepted
  for any of 2 devices". With no device subscribed: "Not pushed: no device
  was subscribed".
- **Push notifications** page, per device: when the push service last
  accepted a push, when the device last confirmed showing one ("Last shown
  on the device"; a device that shows notifications by itself says so
  instead), and the latest failure. A device that accepted the last
  three or more notifications over more than six hours and confirmed none is
  marked with a warning.
- **`system_status`**: for each of the last five pushes how many devices it
  was sent to, accepted for and shown on (`devices_confirming` says how many
  of them can confirm; with none, `devices_shown` is null); when a push was
  last accepted and last shown; and a problem line for every device that accepts and confirms
  nothing. The morning brief repeats those problem lines on your other
  devices, and the Claude Code hook tells the agent at the start of a
  session (once per incident, at most every 12 hours), so that you hear it
  at the keyboard: a device that does not receive cannot be told by a
  notification.

A device confirms through the dashboard app of this version: after upgrading
the server, open the dashboard once on each device.

Every notification is sent with urgency `high`, and the push service keeps
it for up to 6 hours for a device that is offline. A notification with the
same tag as one that is still on screen (the next morning brief, a repeated
reminder, a second test push) replaces the older one and alerts again; on an
iPhone both stay in the list.

### What the dashboard repairs by itself

Whenever the dashboard is opened on a device, on any page, it compares that
browser with the server's list, once per page load and in the background:

- **The browser dropped its subscription and may still notify.** The
  dashboard subscribes again by itself and says so in a short message.
- **It cannot be repaired without you**: the permission was withdrawn or
  blocked, the browser's site data was cleared, the server no longer has
  this browser's subscription, or subscribing again did not work. A bar at
  the top says "This device is not receiving Shinobi's notifications.", with
  the reason and two buttons: **Subscribe again**, and **Not on this
  device**, which stops the bar in that browser until it is subscribed again
  on purpose. (On the Push notifications page the same is shown under
  **This device**.)
- **A browser that subscribes again replaces its earlier entry** in the
  server's list instead of adding one. Each browser profile keeps a random
  device id and sends it with its subscription. When the browser itself
  replaces a subscription in the background, the dashboard's worker
  subscribes again and tells the server which address the new one replaces.

An entry made before 0.19.0 has no device id. One such entry may stay in the
list after a re-subscribe and has to be removed by hand once; the Push
notifications page marks it after three unconfirmed notifications.

### A notification did not arrive

Work through these in order:

0. **The phone's notification shade.** Pull it down and look. On a server
   older than 0.19.0, a notification that replaced an older one of the same
   kind did so without a sound.
1. **Inbox.** Find the notification and read how far it got:
   - not in the Inbox at all: the server did not send it;
   - "Not pushed: no device was subscribed": subscribe the device (step 2);
   - "Not accepted for any of M devices": the push services refused it; the
     Push notifications page shows the failure for each device;
   - "Sent to A of M devices · shown on S": it was on the screen of S
     devices. If your phone is one of them, the notification was there;
   - "· no device has confirmed showing it": accepted, and shown nowhere. Go
     on with step 2;
   - only "Sent to 1 of 1 device": the device shows notifications by itself
     and does not report it. Go on with step 5.
2. **Open the dashboard on the device that got nothing.** That alone repairs
   a dropped subscription, or brings up the bar "This device is not
   receiving Shinobi's notifications." with **Subscribe again**.
3. **Push notifications page on that device.** Under **This device** it says
   whether this browser or app is in the server's list and, if it cannot
   receive, what blocks it. In the list below, remove entries marked as not
   confirming that belong to an old install of the app.
4. **Test push** (above the device list; it works from any signed-in
   browser). It goes to every subscribed device. Then look at its Inbox
   entry: "shown on N" tells you which step it reached.
5. **The device itself.** When a notification is accepted and never shown
   although the device is subscribed, check the phone: notification
   permission for the browser or the installed app, focus or do-not-disturb
   modes, and battery optimisation for that app.

## Environment variables

Every variable, with defaults: [configuration.md](configuration.md). The
ones this page uses:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SHINOBI_DASHBOARD_TOKEN` | generated when needed | the dashboard token: the owner's credential for the browser and the dashboard API |
| `SHINOBI_DASHBOARD_HOST` | `127.0.0.1` | bind address (`serve --host` overrides; the Docker image binds `0.0.0.0` inside the container) |
| `SHINOBI_DASHBOARD_PORT` | `8765` | port (`serve --port` overrides) |
| `SHINOBI_PUBLIC_URL` | taken from the request | the public `https://` address, when the proxy does not pass it on |
| `SHINOBI_OAUTH` | on | `off` disables the OAuth endpoints |
| `SHINOBI_BACKUP_CRON` | `17 3 * * *` | nightly `sync push`; `off` disables |
| `SHINOBI_TIMEZONE` | the server's zone | zone for the backup and the morning brief |

## FAQ

**Does local mode still work?** Yes. `shinobi mcp` over stdio is the default
and is unchanged. Remote mode is the same program with another transport.

**Can several people share one server?** It is built for one owner with many
devices. There are no user accounts: every agent token can read and change
everything through the MCP tools, and the dashboard token administers the
server as well.

**Can I move a local database to the server?** Yes: `shinobi sync push` on
the machine that has it and `sync pull` on the server (see
[Backups and restore](#backups-and-restore)).
