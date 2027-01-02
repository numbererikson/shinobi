# Plugins

A plugin is a single `.js` or `.mjs` file that adds MCP tools, dashboard
pages, scheduled jobs and notifications to Shinobi. This page is about
installing and managing plugins; writing one is in
[plugin-development.md](plugin-development.md).

> A plugin runs inside the Shinobi process with full access to the database
> and to everything that process can reach. Install only code you trust.

## Where plugins live

One directory: `<config dir>/plugins` (`~/.shinobi/plugins`, or
`/data/plugins` in the Docker image). `SHINOBI_PLUGINS_DIR` points it
somewhere else. Every `.js` and `.mjs` file in that directory is a plugin;
subdirectories and other files are ignored. Nothing is loaded from the
project an MCP client starts Shinobi in.

A few plugins come with Shinobi itself (`bundled-plugins/` in the package)
and are on from the start: today the [Themes plugin](#the-themes-plugin).
They are updated with Shinobi, cannot be removed from the Plugins page, and
can be switched off in **Settings & modules → Modules** like any other. A
file in the plugins directory with the name of a bundled plugin is not
loaded; the Plugins page says so.

## The Themes plugin

The dashboard's colours come from a theme, and the Themes plugin (**Themes** in
the dock) is where you choose one:

- **Ready themes**, always there: **Shinobi** (green terminal HUD, the
  default), **Aurora** (cyan and violet) and **Hologram** (glowing blue).
  Press **Use …** next to one.
- **Themes Claude makes for you.** Ask in any chat with Shinobi connected:

  > Make me a Shinobi theme: deep ocean blue with coral accents.

  Claude designs the sixteen colours, saves the theme and switches the
  dashboard to it (tools `plugin_themes_save`, `plugin_themes_use`). Shinobi
  checks every theme before it is offered: it must be dark, and text must
  stay readable on its backgrounds, so a theme cannot leave the dashboard
  unreadable. Ask Claude to change or delete one the same way; the ready
  themes cannot be changed or deleted.
- **The wish box.** Not in a chat? Write what you want under **Describe a
  theme you want** on the Themes page. The wish shows in the morning brief
  until it is made, and Claude makes it the next time
  you talk to it (say "make my theme wish").

Other plugins can offer themes too ([plugin-development.md](plugin-development.md#dashboard-themes-registryregisterthemes));
they are listed on the same page. The choice is kept in Shinobi's database,
so every device shows the same theme. With the Themes plugin switched off,
the dashboard keeps its built-in Shinobi colours.

## When they are loaded

Plugins are loaded once, when a process that serves MCP tools starts:

| Process | Loads plugins |
|---|---|
| `shinobi mcp` (stdio; one per session of your MCP client) | yes: tools only. Pages need the dashboard, and schedules do not run here. |
| `shinobi serve` (and the Docker image) | yes: tools, pages, schedules, notifications |
| `shinobi dashboard` | no (unless `SHINOBI_MCP_HTTP=on`) |

After adding, changing or removing a file, start a new session in your MCP
client (stdio) or restart `shinobi serve`.

## Have your agent write one

Shinobi has no AI of its own: the plugin is written by the agent you use
with Shinobi, such as Claude Code. Tell it what you want, in your own words:

> Make me a Shinobi plugin that counts the glasses of water I drink and
> reminds me every two hours.

Not at the keyboard? Write it on the dashboard's **Plugins** page under
**Make a wish**. It waits there until you tell the agent: copy the message
next to the wish into a chat, or just write "Make my Shinobi wish". Claude
Code with the [Shinobi hooks](claude-code-hooks.md) brings it up by itself
when a session starts. The wish is gone from the page once the agent has
proposed a plugin for it.

The agent asks about what is unclear, writes the plugin, tries it, and
proposes it (the tool `propose_plugin`). You get a notification, and the
plugin waits at the top of the **Plugins** page under **Made for you**, with:

- what it does, and what it touches: where it goes online, whether it reads
  files or settings on the server, runs on a schedule, sends notifications;
- the whole code, to read;
- **Install** and **Dismiss**.

Nothing of it runs before you install it and restart Shinobi. What is
installed is exactly the code you were shown: if the agent changed it in the
meantime, the click is refused and the page shows the new one. Only the
dashboard's owner can install; an agent token cannot.

The list of what it touches is read from the code and can miss something
that is hidden on purpose. Install only what you asked for, and read the
code (or have somebody read it) when something on the list surprises you.

To change a plugin later, tell the agent: it reads the current code and
proposes a new version, which replaces the old one when you install it. A
plugin from the catalog, from a URL or copied in by hand is never replaced
this way.

## Install by hand

Copy the file into the plugins directory and restart as above.

## Install from the dashboard

Dashboard → **Plugins** → **Plugins on this server**:

- **Catalog**: a list of known plugins with an **Install** button each, and
  the version the catalog offers. The catalog is a JSON file; the default is
  `catalog.json` in the `numbererikson/shinobi-plugin-example` repository,
  and `SHINOBI_PLUGIN_CATALOG_URL` points at another one.
- **Install from URL**: paste a link to one `.mjs` or `.js` file.
- **Check for updates / Update / Remove** for each installed file. An update
  is shown with both versions, for example `1.0.0 → 1.1.0`. Removing a file
  keeps the data the plugin stored. A plugin bundled with Shinobi cannot be
  removed; switch it off instead.
- **Restart now**: appears after a change. In Docker, Shinobi exits and the
  container's restart policy starts it again with the plugins loaded.
  Elsewhere, restart it yourself (or set `SHINOBI_SUPERVISED=1` if your
  service manager restarts it).

Installing needs the dashboard token when authentication is on (an agent
token cannot install plugins).

### What is checked on install

- **The address.** `https://` only; plain `http://` is accepted for
  `localhost`. The same holds for every redirect on the way (at most five).
- **The size.** A plugin file is read up to 2 MB, a catalog up to 1 MB;
  anything larger is refused.
- **The catalog's hash.** A catalog entry can name the SHA-256 of its file.
  A file installed from that address must have exactly that hash. If it does
  not, nothing is written and the install fails with "… does not match the
  catalog". Right after a plugin's release the address and the catalog can
  disagree for a few minutes; if it stays that way, do not install the file.
- **That it is a module.** A file without an `export` is refused.

For each installed file Shinobi records the address, the SHA-256 of what it
downloaded and, for a catalog plugin, the version (`.sources.json` in the
plugins directory).

A link that is not in the catalog has no version and no expected hash: the
file is installed as downloaded. The same happens when the catalog cannot be
read at that moment. During installs the catalog is read again at most once
a minute.

### How updates are found

- **A catalog plugin** (an entry that names a hash) has an update when the
  catalog names a different hash than the installed file has. Nothing is
  downloaded for the check.
- **Any other file installed from an address** is downloaded and compared
  with what was installed from that address.

None of this reviews the code: a plugin is not audited or sandboxed, and a
catalog is a list of addresses, not an endorsement.

## See what is loaded

- **Plugins** page → **Loaded at last startup**: every plugin the server
  process found, the tools it registered and any load error. Under
  `shinobi dashboard` this list is empty, because that process loads none.
- **Plugins** page → **Plugins on this server**: a plugin that declares
  settings (an address, an account, a password) has a sliders button that
  opens its form, and "needs settings" while a required one is missing. A
  saved value applies to the plugin's next call, without a restart. A
  secret is never shown again once saved. Removing the plugin deletes its
  settings; its data (plugin state) is kept.
- **Settings & modules** → **Modules**: the apps come in the order their
  plugins were installed (Development stays first; a plugin installed later
  comes last). The arrows next to a plugin set your own order, which stays
  until you change it; it also orders the plugin sections of the morning
  brief. Each loaded plugin is a module you
  can switch off. Its tools then leave the tool list, its pages leave the
  dock, its schedules stop and its notifications are not sent. Its data
  is kept.
- In an MCP client, a plugin's tools appear as `plugin_*`.

A plugin that fails to load does not affect the built-in tools.

## A minimal plugin

```js
// ~/.shinobi/plugins/echo.mjs
export default function register(registry, api) {
  registry.registerTool({
    name: 'plugin_echo',
    description: 'Echoes its input back.',
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string' } },
      required: ['message'],
      additionalProperties: false,
    },
    handler: (args) => ({ echoed: args.message }),
  });
}
```

Tool names must start with `plugin_`. The full interface (`registry.state`,
pages, schedules, notifications, the morning brief, themes) is in
[plugin-development.md](plugin-development.md).

## Sharing a plugin

Publish the single file at an `https://` address, for example a file in a
public git repository opened through its raw link. Others install it with
**Install from URL**.

To offer several plugins with versions and hashes, publish a catalog and
give people its address for `SHINOBI_PLUGIN_CATALOG_URL`:
[plugin-development.md](plugin-development.md#publishing-your-own-catalog).

## HTTP API

Used by the dashboard, behind the same authentication:

| Method | Path | Body | Purpose |
|---|---|---|---|
| GET | `/api/plugins` | | Plugins loaded by this process |
| GET | `/api/plugins/files` | | Files in the plugins directory with their version, whether a restart is needed |
| GET | `/api/plugins/catalog` | | The catalog: offered version and hash, what is installed, whether an update is available |
| POST | `/api/plugins/install-url` | `{ "url": "https://…" }` | Download and install one file; `400` with the reason when it is refused |
| GET | `/api/plugins/updates` | | For each installed file: is there an update, installed and available version |
| POST | `/api/plugins/update` | `{ "file": "name.mjs" }` | Download the file again from its address |
| DELETE | `/api/plugins/files/:file` | | Remove a file; `400` for a plugin bundled with Shinobi |
| POST | `/api/system/restart` | | Exit so the supervisor restarts the server (Docker, or `SHINOBI_SUPERVISED=1`) |
| GET | `/api/modules` | | Modules and whether each is on |
| POST | `/api/modules/toggle` | `{ "id": "…", "enabled": false }` | Switch a module on or off |
| GET | `/api/themes` | | `{ selected, themes: [{ id, name, description?, plugin, tokens }] }`: every theme the switched-on plugins offer, and the one the dashboard shows |
| PUT | `/api/themes/selected` | `{ "id": "aurora" }` | Choose the dashboard's theme; `400` when no plugin offers that id |
| GET | `/api/today/tiles` | | `{ tiles: [{ plugin, module, page, icon, tile }] }`: the Today tile of each plugin that registered one (`registry.tile`), rendered now, in module order |
