# Cloudflare Access in front of the dashboard

The dashboard needs the dashboard token, and wrong tokens are rate limited.
Cloudflare Access adds a second step in front: a login handled by
Cloudflare. A request to the dashboard does not reach Shinobi until that
login has passed.

- You log in **once per device per month**, not on every visit.
- MCP clients keep working. `/mcp`, the OAuth endpoints, the Claude Code hook
  endpoint and `/health` bypass Access, because a program cannot answer a
  Cloudflare login. Those paths stay protected by Shinobi's own checks
  (agent tokens, the dashboard token, OAuth).
- Keep Shinobi's own authentication on. Do not set
  `SHINOBI_DASHBOARD_AUTH=off` with this setup: the bypassed paths would then
  have no protection at all.

It needs a Cloudflare Tunnel or a proxied DNS record for the host, for
example `shinobi.example.com` ([remote-mcp.md](remote-mcp.md#https-in-front)).
Cloudflare's Zero Trust Free plan covers it. Names in the Cloudflare
dashboard change over time; the steps are below.

## 1. Login method

Zero Trust → **Settings → Authentication → Login methods**. **One-time PIN**
is there by default: Cloudflare emails a code. To skip the code, add
**GitHub** or **Google** instead.

## 2. The dashboard application (login required)

Zero Trust → **Access → Applications → Add an application → Self-hosted**:

| Field | Value |
| --- | --- |
| Application name | `Shinobi dashboard` |
| Session duration | **1 month** |
| Public hostname | subdomain `shinobi`, domain `example.com`, path empty |

Policy: name `Owner`, action **Allow**, include **Emails** → your address,
for example `you@example.com`. Save.

## 3. The open paths (bypass)

Add a second **Self-hosted** application. Access uses the most specific path,
so these entries win over the dashboard application:

| Field | Value |
| --- | --- |
| Application name | `Shinobi API (bypass)` |
| Public hostnames | the same host, once per path below |

Paths:

```
mcp
mcp/*
oauth/*
.well-known/*
api/hooks/claude-code
health
manifest.webmanifest
icon-192.png
icon-512.png
icon-192.svg
apple-touch-icon.png
```

- `mcp`, `mcp/*`, `oauth/*`, `.well-known/*`: MCP clients, the Claude app's
  connector and its OAuth flow.
- `api/hooks/claude-code`: the Claude Code plugin's hooks
  ([claude-code-hooks.md](claude-code-hooks.md)). The path needs an agent
  token (or the dashboard token).
- `health`: uptime monitors.
- The manifest and icons: browsers fetch them without cookies when you add
  the dashboard to the home screen.
- `api/github/webhook`: add it too if you use the GitHub webhook
  ([github-integration.md](github-integration.md)).

Policy: name `Everyone`, action **Bypass**, include **Everyone**. Save.

Scripts that call other `/api/…` paths with the dashboard token are stopped
by Access like a browser would be. Add the paths they need to the bypass list, or give
them a Cloudflare service token.

## 4. Check it

1. In a private browser window, open `https://shinobi.example.com`. The
   Cloudflare login appears. After it, Shinobi's own sign-in appears (once
   per device, and again after 30 days without a visit).
2. Open `https://shinobi.example.com/health`. It shows `{"ok":true,…}` with
   no login.
3. In the Claude app, start a new chat and ask for something that uses
   Shinobi. If the connector asks to reconnect, press **Connect**. The
   consent page is on a bypassed path.
4. In Claude Code with the plugin, start a session in a project: your
   conventions arrive at session start (if you saved any).

## Phone app (home-screen dashboard) and push

- The installed app on iOS keeps its own cookies, separate from Safari. It
  shows the Cloudflare login once, then once a month.
- Push notifications are unaffected. They travel from the browser vendor's
  push service to the phone, not through Access. Tapping one opens the app,
  which is still signed in within the month.

## If something breaks

| Symptom | Cause |
| --- | --- |
| The Claude app says the connector failed or needs authorization again and again | A bypass path is missing. Check `mcp`, `mcp/*`, `oauth/*`, `.well-known/*`. |
| The Claude Code hooks add nothing (no conventions, no dead ends) | `api/hooks/claude-code` is not bypassed. The hook fails silently by design. |
| Home-screen icon is blank | The manifest or icons are not bypassed. |
| Login on every visit | Session duration is not set to 1 month on the dashboard application, or the browser blocks cookies. |
| Every MCP call from a Claude Code cloud session fails after a change in Cloudflare | Minimum TLS was raised above 1.2. Set it back to 1.2. |
