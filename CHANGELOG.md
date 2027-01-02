# Changelog

All notable changes to Shinobi will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.28.0] — 2027-01-02

### Added

- **Plugin tiles on Today.** A plugin can put a tile on the Today screen with
  `registry.tile()`: a figure and unit, a caption, a few lines, a small bar
  chart, a progress, drawn in the theme's look. Every tile renders at once
  with a 3 s timeout; one that fails, runs late or returns nothing is not
  shown, and a switched-off module shows none. `createInProcessRegistry`
  gains `renderTile()`. AdGuard, Music, Remember, The System and Minecraft
  have tiles.

### Changed

- **Today shows tiles, not brief sections.** The morning brief's text no
  longer appears on Today; only plugins that register a tile show one.
  `GET /api/today/tiles` returns `tile` instead of `lines`.

### Fixed

- **A new icon reaches browsers that kept the old one.** The icons and the
  web app manifest keep their names, so their URLs now carry a hash of their
  contents (`?v=…`): in the dashboard's page and its manifest at build time,
  and on the sign-in and connect pages. A browser that kept the old page
  icon fetches the new one at once instead of after a day.

## [0.27.2] — 2027-01-02

### Changed

- **A new icon.** The app icon (home screen, browser tab, the PNGs for
  Android and iPhone) is the green hexagon with 忍 from the new look, drawn
  as strokes so it looks the same on every device; the top bar's mark is the
  same drawing in the colours of the theme in use. The web app manifest and
  the page's theme colour are the new background (`#010603`), and the
  service worker's cache name moves on so devices drop the old icon. On an
  iPhone, a Shinobi already on the home screen keeps the old icon until it is
  removed and added again.
- **The sign-in and connect pages** use the new palette and icon instead of
  the old grey-blue.

## [0.27.1] — 2027-01-02

### Fixed

- **A long project name no longer widens the page on a phone.** The chips
  under the greeting on Today stay on one line and shorten a long name with
  an ellipsis (the whole name is in the tooltip), instead of pushing the
  page sideways.
- **The dock scrolls sideways.** When the apps do not fit the screen, the
  dock scrolls left and right with every app, Plugins and Settings included,
  and its edges fade where more apps are waiting; the open app is scrolled
  into view. The **⋯ All apps** button and its sheet are gone.

## [0.27.0] — 2027-01-02

### Added

- **A new look.** The dashboard is a heads-up display: windows with cut
  corners and glowing brackets, a green terminal palette, and fonts that ship
  with the app (Space Grotesk, Chakra Petch, JetBrains Mono), so it looks the
  same on every machine. The sidebar is gone: the sections of Development
  (Today, Projects, Sessions, Approvals, Learned, Conventions) are in the top
  bar with search, the inbox and a menu (push notifications, telemetry, sync,
  sign out), and every app is in the dock at the bottom, in your order. As
  many apps as the screen holds stay in the dock; the rest, and on a phone
  Plugins and Settings, open from **⋯ All apps**, with a search.
- **Today.** The start page shows what the agents are doing: a greeting and
  the working sessions as satellites of a glowing core, the project in focus
  with its running and next tasks, the live feed of its events, the last
  dead end, and one tile per app with what its plugin writes for the morning
  brief, in your order. The project list moved to **Projects** (`/projects`).
  New route `GET /api/today/tiles`.
- **Themes.** The dashboard's colours are a theme: sixteen colours, data and
  never CSS, checked for contrast before they are used. Choose one on
  Settings → Appearance; the choice is kept on the server (migration 0033),
  so every device shows it. Plugins offer themes with
  `registry.registerThemes()`; `registry.themes` reads, lists, checks and
  selects them. Routes `GET /api/themes` and `PUT /api/themes/selected`.
- **The Themes plugin comes with Shinobi.** It is bundled in the package
  (`bundled-plugins/`), on by default and switched off like any module; it
  cannot be removed from the Plugins page. Three themes are ready (Shinobi,
  the green default; Aurora, cyan and violet; Hologram, blue), and Claude
  makes new ones in conversation ("make me a theme in deep purple and
  gold") with its tools `plugin_themes_save` and `plugin_themes_use`.
  Describe a theme on its page and Claude makes it the next time you talk to
  it (`plugin_themes_wish`, `plugin_themes_wishes`; the wish also shows in
  the morning brief).

### Changed

- **A plugin no longer picks its place.** The apps in the dock, the module
  list and the plugin sections of the morning brief come in the order the
  plugins were installed (the install time the dashboard recorded, else the
  file's), until you set your own order with the arrows on Settings →
  Modules, which then stays until you change it. A plugin installed later
  comes last; a removed plugin loses its place, and installed again comes
  last. The `order` of `registerPage` and `brief` is no longer read.

### Removed

- **A page's own colour preset.** `registerPage` no longer takes `theme`
  (`'hologram'`): every page follows the theme you chose, and the blue
  hologram colours are the Hologram theme. A plugin that still passes
  `theme` keeps working; the field is ignored.

## [0.26.0] — 2027-01-02

### Added

- **You set the order of the apps.** The arrows next to each plugin on
  Settings → Modules move it up or down, and the sidebar follows. The order
  is kept per server (migration 0032 gives modules a place); Development
  stays first, a plugin you have not placed follows the placed ones in the
  order it asks for, and switching a module on or off keeps its place.
  Settings → Modules lists the plugins in the sidebar's order and under the
  sidebar's names ("AdGuard", "The System"), where it used to show names
  made from the file name ("Adguard", "Fitness") in the order the files
  loaded; the morning brief names a plugin the same way.

### Removed

- **OpenAI and Voyage for search by meaning.** They sent the text of your
  tasks, decisions and dead ends to a third party. Search by meaning runs on
  the built-in model or on your own Ollama; `SHINOBI_EMBED_PROVIDER` takes
  `auto`, `local`, `ollama` or `none`, and another value is reported and
  read as `auto` (a server that used OpenAI or Voyage re-embeds its rows in
  the background on the next start). `OPENAI_API_KEY`, `VOYAGE_API_KEY` and
  `SHINOBI_EMBED_API_KEY` are no longer read and are gone from the Settings
  page; you can delete them from your settings.
- **An unused helper** of the plugin settings (`getPluginSetting`).

## [0.25.0] — 2027-01-02

### Added

- **Plugins have settings of their own.** A plugin declares what it needs
  to reach the thing it drives (an address, an account, a password, an API
  key) with `registry.registerSettings`, and reads it when a tool runs with
  `registry.settings.get` / `require`. The owner enters the values on the
  dashboard's Plugins page (a sliders button per plugin, "needs settings"
  while a required one is missing); a saved value applies to the next call,
  without a restart. The settings are the plugin's: they never go into
  Shinobi's own settings file, only the owner can change them (an agent
  token cannot), and removing the plugin deletes them. A secret is stored
  sealed (AES-256-GCM, key in `<config dir>/secret.key`), so neither the
  database nor a `shinobi sync` snapshot holds it readable. Migration 0030
  adds the `plugin_settings` table. `shinobi plugin check` lists a plugin's
  settings and takes `--set <setting>=<value>`; the guide `propose_plugin`
  hands to agents now asks for settings instead of `process.env`.

### Changed

- **The README opens with both sides of Shinobi**: memory for agents, and one
  conversation for every tool through plugins. It links a 57-second demo,
  shows a real `check_dead_ends` answer, and names what it left out: parallel
  agents with findings chained per file, token cost and the weekly digest,
  the dashboard's sessions, Learned and Inbox pages and its install as a
  phone app, and the Claude app connecting over OAuth.

### Removed

- **`subtasks.scope_warning_at`**, a column of the initial schema that nothing
  ever wrote or read. Migration 0028 drops it and recreates the `updated_at`
  trigger on the same columns otherwise; task results no longer carry the
  field.
- **Shinobi's own language model.** The agent in your session reads, decides
  and summarises; Shinobi no longer calls Groq, OpenAI or Ollama for it.
  Gone are the `extract_decisions` and `compress_session_summary` tools, the
  dashboard's Voice capture page with its transcription and meeting upload
  (`/api/audio/transcribe`, `/api/voice/*`), and the LLM group on the
  Settings page. `session_closeout` now always stores the summary the agent
  wrote as the project's recent summary, and no longer returns
  `compressed_summary`, `summary_skip_reason` or `summary_fallback_persisted`;
  `agent_bootstrap`'s `recent_summary` no longer has a `provider`. Migration
  0029 drops the columns only that model wrote (`decision_drafts.extractor_model`,
  `decision_drafts.source_text_hash`, `projects.recent_summary_provider`).
  Search by meaning is unchanged. You can delete `SHINOBI_LLM_PROVIDER`,
  `SHINOBI_LLM_API_KEY`, `SHINOBI_LLM_MODEL`, `GROQ_API_KEY`, `GROQ_BASE_URL`,
  `OPENAI_BASE_URL` and `SHINOBI_TRANSCRIPTION_*` from your settings; keep
  `OPENAI_API_KEY` if the `openai` embedding provider uses it.
- **`notes.audio_path`**, left over from voice notes: Shinobi records no audio,
  so nothing filled it. `add_note` no longer takes `audio_path`, and
  migration 0031 drops the column.

### Fixed

- **The test suite never opens your own Shinobi.** Four test files fell back
  to `~/.shinobi` of whoever ran them: one opened that database, three read
  that settings file. Each now works in a folder of its own, and every test
  file runs with a home folder of its own in which `~/.shinobi` is a file,
  so a test that forgets fails instead of reaching your data.

## [0.24.2] — 2027-01-01

### Fixed

- **A device you use stays signed in to the dashboard.** The sign-in cookie
  lasted 30 days from the moment you signed in, however often the device
  was used, so every device that signed in on the same day asked for the
  token again on the same day. A signed-in device now gets a new cookie
  once a day; only a device left unused for 30 days asks again. Changing the
  dashboard token still signs every device out.

## [0.24.1] — 2026-12-22

### Changed

- **The morning brief no longer counts dead ends that may no longer apply.**
  `agent_bootstrap` already hands them to the next session on the project,
  which checks each against the code, so there is nothing for you to do
  about them.

## [0.24.0] — 2026-12-22

### Changed

- **The next session reviews what Shinobi learned, not you.** What an agent
  proposes at the end of a session (`proposed_decisions`, `abandoned`) and
  what GitHub suggests waits for the next session on that project:
  `agent_bootstrap` hands it over (`proposed_decisions`, new, next to
  `suggested_dead_ends`), and the agent checks each against the code, keeps
  what holds and forgets duplicates, trivia and what the code contradicts,
  with the reason on the project's Timeline. It asks you only about a choice
  the code cannot settle. No notification is sent after a session any more,
  and the sidebar and the morning brief no longer count what waits. The
  **Learned** page still lists it, with the day each item goes away, and
  Keep and Forget for when you want to decide yourself.
- **What nobody reviews goes away after 30 days**, proposed decisions too
  (before: only suggested dead ends; a proposed decision waited for ever).

### Added

- **`review_proposed_decision`** (list, keep, forget, each with its reason)
  for a session to review proposed decisions; `review_dead_end` takes the
  reason for dismissing a suggestion too.

## [0.23.0] — 2026-12-12

### Added

- **Make a wish on the Plugins page.** Write what Shinobi should be able to
  do, also from your phone, and it waits there for your agent: Claude Code
  with the Shinobi hooks offers to make it, and any other agent does when you
  paste the message next to the wish. The page explains in four steps how a
  wish becomes a plugin, and who makes it.
- **Shinobi learns by itself.** At the end of a session your agent proposes
  what it learned and you have not confirmed: decisions a later session
  should know about (`session_closeout(proposed_decisions)`, new) and
  approaches it gave up (`abandoned`). Your phone gets one notification for
  them. The new **Learned** page lists everything that waits, from every
  project and also from GitHub, with **Keep** and **Forget**, and explains
  in four steps how it works. The sidebar and the morning brief count what
  waits.

### Changed

- **Keep or Forget.** A suggested dead end on a project's Dead Ends tab is
  kept or forgotten, with the same buttons as on the Learned page (before:
  Confirm dead end, Dismiss).

### Fixed

- **A decision kept from a draft is found by meaning at once.** Approving a
  draft did not compute its embedding, so `recall` and the dead-end checks
  by meaning found it only after the server restarted.
- **Coloured labels show their colour.** A label meant to stand out (a
  pending approval, a suggested dead end, an approved or rejected draft,
  "this device") came out grey, or as light text on yellow.

## [0.22.0] — 2026-12-11

### Upgrade notes

- **iPhone: open the dashboard once after the upgrade.** That tells the
  server to send this iPhone its notifications the new way.

### Added

- **"Make me a plugin that …".** Your agent writes a plugin and proposes it
  (`propose_plugin`, 48 tools); you see on the Plugins page what it does, what
  it touches and the code, and install or dismiss it there. Nothing runs
  before that, what is installed is exactly the code that was shown, and an
  agent token cannot install.
- **`shinobi plugin check <file>`** tries a plugin in a throwaway Shinobi and
  lists what it adds and what is wrong with it.
- **A new project does not start empty.** `learn_from_history` turns the git
  history of a repository into dead ends: the agent looks for approaches
  that were tried and taken back, and each becomes a suggestion with its
  commit, for you to confirm or dismiss. `agent_bootstrap` proposes
  it once for a project without dead ends. The agent runs `git` itself, so it
  works with a remote server.
- **No rules file needed.** The MCP handshake tells the agent how to work with
  Shinobi (`instructions`); clients that pass it on, such as Claude Code, need
  nothing in `CLAUDE.md`.
- **Did the warning help?** A dead-end warning from the Claude Code hook
  asks the agent to say once whether it was useful: `update_dead_end` takes
  `helped` (true or false), and `obsolete` is no longer required next to it.
  The project's Dead ends page shows the last 30 days.

### Changed

- **Warnings on a prompt go by meaning.** The hook brought up any dead end
  that shared two words with the prompt, so ordinary chat set it off all the
  time. It now compares meanings, with a stricter cut-off than
  `check_dead_ends`. Measured on real messages that call for no warning: 29
  of 47 set one off before, none now. Without an embedding model it still
  goes by words.

### Fixed

- **`--help` behind a command starts nothing.** `shinobi dashboard --help`
  started the dashboard and migrated the database.
- **A one-word prompt no longer brings up dead ends.** When a prompt held a
  single significant word ("continue"), one shared word was enough.
- **Notifications on an iPhone do not wait for the app any more.** Some
  stayed unseen until the next one arrived or Shinobi was opened, and then
  all appeared at once: iOS keeps a web app's push in a queue until it
  starts the app's service worker. An iPhone or iPad with iOS 18.4 or newer
  now gets Declarative Web Push, which iOS shows by itself at once, and a
  tap opens its Inbox entry. Such a device does not report what it showed, so it is no
  longer counted as unconfirmed, and `system_status` has
  `devices_confirming` beside `devices_shown`.
- **Tapping a notification opens that notification.** On an iPhone the
  home-screen app may come up on its start page, whatever address a
  notification asks for (WebKit bug 263687). The service worker now also
  hands the address to the dashboard, which goes there by itself. The Inbox
  marks the entry that was tapped, and loads its list again when it was
  already open.
- **Test push waits for the devices.** The Push notifications page read the
  device list before a device could confirm the test, so "Last shown on the
  device" stayed old and the test counted as unconfirmed. It now waits up to
  15 seconds and says on how many devices the test was shown.

## [0.21.0] — 2026-12-03

### Added

- **A note or task without a project gets one on the Unfiled page.** Each
  row has a project picker (archived projects too) and a Move button; the
  row then leaves the page, and the count in the sidebar follows.
  `PATCH /api/notes/:id` and `PATCH /api/subtasks/:id` take `project_id`.
- **Agents find and file them too.** `list_notes` and `list_tasks` take
  `unfiled: true` and list only what belongs to no project. The new tool
  `update_note` gives a note a project or replaces its tags (46 tools);
  `update_subtask` already moves a task.

### Fixed

- **A dead end from `session_closeout` is tied only to the files given for
  it.** A dead end or an abandoned approach without its own
  `files_involved` took every file the session changed, so the dead-end hook
  brought it up while editing the very work that replaced it. Decisions
  still take the changed files: they explain that work.

## [0.20.0] — 2026-12-03

### Upgrade notes

- **The Docker image runs Shinobi as the account `shinobi` (uid 10001).**
  Upgrade as always (`docker compose pull && docker compose up -d`): the
  first start hands everything on the `shinobi-data` volume to that account,
  and `docker compose logs shinobi` says how many files changed hands.
- **Run commands in the container with `--user shinobi`**
  (`docker exec --user shinobi shinobi git -C /data/sync …`). Shinobi's own
  commands (`node dist/cli.js …`) switch by themselves. Anything else run as
  root writes files that stay root's until the next start: git refuses a
  repository of another account, and Shinobi cannot read a file only its
  owner may read (the git credentials, `remember.key`).
- **A host folder mounted at `/data`** (instead of a volume) is handed to
  uid 10001 as well. To keep it yours, start the container with
  `--user "$(id -u):$(id -g)"`.

### Security

- **The container no longer runs Shinobi as root.** It starts as root only
  so that Shinobi can hand `/data` to the account `shinobi` and switch to it
  before anything else runs: the server, plugins, git and CLI commands from
  `docker exec` run as that account, and the code in `/app` stays root's.
  The account is not the base image's `node` (uid 1000), which on many hosts
  is the first account and may be allowed to use Docker. `SHINOBI_RUN_AS`
  names the account. `docker-build` and the release check that the server
  is not root, also on a volume an older image left to root.

## [0.19.1] — 2026-12-02

### Upgrade notes

- **Behind Cloudflare or another CDN**, purge its copy of `/sw.js` once
  after this upgrade (or wait two hours). The copy it holds was stored
  before the server said otherwise, and until it is gone devices keep the
  previous service worker: notifications arrive, but are not confirmed as
  shown.

### Fixed

- **Sign out works behind a tunnel or reverse proxy.** A proxy forwards a
  POST without a body as a chunked request, and on the routes that limit the
  body size (sign-in, sign-out, OAuth, the GitHub webhook, the notification
  receipt) such a request ended in "Internal Server Error". Sign out did
  nothing, and a device's confirmation that it showed a notification never
  arrived, so 0.19.0 behind a tunnel reported every notification as
  unconfirmed.
- **A CDN in front of Shinobi no longer keeps what it must not.** Every
  response now says who may store it: nothing by default (API answers, the
  page, the service worker, the sign-in pages), the bundle only in the
  browser of the signed-in owner, the icons and the manifest publicly for a
  day. Without that, a CDN that caches by file extension went on serving the
  previous release's service worker for hours after an upgrade, and answered
  the dashboard's static files from its own copy without the sign-in.

### Changed

- The release workflow waits until npm serves the new version before it
  publishes the MCP Registry entry (the registry looks the version up).

## [0.19.0] — 2026-12-02

Hardening and a smaller surface: stricter request checks, a signed session
cookie with sign-out, one plugin directory, one release workflow, and the
features nobody used are gone.

### Upgrade notes

- **Sign in once more.** The browser session is a new signed cookie; existing
  sign-ins end with this upgrade.
- **A server without a token answers only on localhost.** If a tunnel or
  reverse proxy sits in front of a server that runs without
  `SHINOBI_DASHBOARD_TOKEN`, set one (or `SHINOBI_DASHBOARD_AUTH=off` when
  another layer authenticates): requests that arrive through a proxy are
  otherwise refused with a message saying so.
- **Behind a reverse proxy that replaces the `Host` header** (nginx
  `proxy_pass` without `proxy_set_header Host $host;`), forward the header
  or set `SHINOBI_PUBLIC_URL` to the public address; otherwise the
  dashboard's own changes are refused as cross-origin. Cloudflare Tunnel,
  Caddy and Tailscale forward it already.
- **Scripts that sent the token as a cookie** (`--cookie
  "shinobi_token=…"`) switch to `Authorization: Bearer …`.
- **Plugins are single files in one directory**: `SHINOBI_PLUGINS_DIR`,
  which now defaults to `<config dir>/plugins`. If you set
  `SHINOBI_CONFIG_DIR` without `SHINOBI_PLUGINS_DIR`, move your plugin files
  there (the Docker image already sets both).
- **The Claude Code plugin's hook runs on Node** (`node` on `PATH`).
- **Create an agent token for each agent** and put it into the MCP client
  configuration and the Claude Code plugin in place of the dashboard token.
  Recommended, not required: the dashboard token still works on `/mcp`.
- **An MCP client that sent an argument a tool does not declare** now gets
  an error naming it.
- **To clear a field with `update_project` or `update_subtask`**, send an
  empty string; `null` leaves the field as it is.
- **After the upgrade, open the dashboard once on each device that receives
  notifications**: from then on it confirms what it shows. Until it does,
  the Push page and `system_status` may report it as not confirming.
- **One entry from before the upgrade may stay in the device list** after a
  re-subscribe: remove it on the Push page.

### Added

- **Agent tokens.** Give each device or agent its own token: create it under
  Settings → Agent tokens or with `shinobi token create <name>` on the
  machine that runs the server (`shinobi token list`,
  `shinobi token revoke <id>`). A token starts with `shinobi_agent_`, is
  shown once and stored only as a hash. It works on `/mcp`, `/mcp/home` and
  the Claude Code hook and is refused everywhere else: it cannot sign in to
  the dashboard, change settings, install plugins, restart the server or
  create another token. Revoking one does not touch the others. The dashboard
  token stays the owner's credential for the browser and the dashboard API.
- **Tool arguments are checked against the tool's schema** before the tool
  runs, for built-in and plugin tools, whether the call comes from an MCP
  client, a button on a plugin page or a button on a notification. An
  argument the tool does not declare, a wrong type or a value out of range
  gets an error that names it (`Invalid arguments for create_task: argument
  'priority' must be one of: low, medium, high, urgent (got "soon")`). A
  number or a boolean sent as text is read as one, and `null` for an
  optional argument means "not given".
- **Plugin catalog with versions and hashes.** A catalog entry can name a
  version and the SHA-256 of its file. A plugin installed from the catalog
  must have exactly that hash, or nothing is installed. An update is offered
  when the catalog names a different one, and the Plugins page shows it as
  "1.0.0 → 1.1.0".
- **Unfiled page.** Notes and tasks that were saved without a project are
  listed on their own page; its link appears in the sidebar when there are
  any.
- **Devices confirm what they show.** A notification has three recorded
  steps: sent to every subscribed device, accepted by the device's push
  service, and shown, which the dashboard app on the device confirms with a
  one-time token that came inside the encrypted push. A push service keeps
  accepting for a subscription the browser dropped, so "accepted" alone does
  not show that a device still receives. Each Inbox entry reads "Sent to 2 of
  2 devices · shown on 2"; after ten minutes without a confirmation "· no
  device has confirmed showing it"; otherwise "Not accepted for any of 2
  devices" or "Not pushed: no device was subscribed". The Push page shows for
  each device when the push service last accepted a push, when the device
  last showed one and the latest failure, warns about a device that accepted
  three or more notifications over more than six hours and confirmed none,
  says when the browser you are looking at is not in the server's list, and
  "Test push" goes to every device. `system_status` reports for the last five
  pushes how many devices each was sent to, accepted for and shown on, when a
  push was last accepted and last shown, the state of the morning brief, and
  as problems a latest push that no device accepted and every device that
  confirms nothing. The morning brief carries those problems, and the Claude
  Code hook tells the agent at the start of a session, because a device that
  does not receive cannot be told by a notification.
- **A device that lost its subscription repairs itself or says so.** When
  the dashboard is opened on a device whose browser dropped its subscription
  while the permission to notify still stands, it subscribes again by itself
  and tells you. When it cannot (permission withdrawn, site data cleared, the
  server no longer has that browser's subscription), a bar at the top says
  "This device is not receiving Shinobi's notifications." with "Subscribe
  again" and "Not on this device". A browser that subscribes again replaces
  its earlier entry in the device list instead of leaving a stale one, also
  when the browser itself replaces its subscription in the background.
- **Real totals on project pages.** The lists a page loads are cut at 500
  rows; the totals it shows are counted on the server.

### Security

- **Requests are checked for where they come from.** A state-changing
  request from another web origin is refused unless it carries its own
  credential in a header, and a server that runs without authentication
  answers only requests made to a loopback host name that did not pass
  through a proxy. `/mcp` is covered by the same checks.
- **The session cookie is no longer the token.** Signing in sets a signed
  30-day session that expires on the server; **Sign out** is in the sidebar.
  Wrong tokens are counted per client on every path (10 a minute, then 429),
  and a token shorter than 16 characters is reported at start-up.
- **Response headers**: a Content-Security-Policy that allows only the
  dashboard's own scripts, no framing, `nosniff`, a same-origin referrer
  policy. The sign-in page no longer shows where the token file lives.
- **GitHub webhook**: a `/shinobi decision` comment, a `[SHI-N]` link and a
  dead-end suggestion are accepted only from people with write access to the
  repository (owner, member, collaborator); a Dependabot pull request that a
  person closes still becomes a suggestion. The signature is verified before
  the body is parsed, and evidence text is capped.
- **OAuth**: registrations nobody approved expire after a day and never
  stand in the way of a new client; the limit of 100 applies to approved apps.
- **Settings**: a value is one line, the mask of a secret is never accepted
  as its new value, enumerated settings are checked, and the file is written
  atomically and readable by its owner only (the last ten backups are kept).
- **Notifications** open dashboard pages only: `notify` takes a path, and
  the Inbox and the service worker ignore anything else.
- **Rate limiting** believes forwarding headers only from a local proxy and
  reads `X-Forwarded-For` from the right.
- Request bodies on unauthenticated endpoints are size-limited; the push
  subscription list no longer returns encryption keys.

### Changed

- **Plugins load from one directory you control.** Nothing is loaded from the
  `node_modules` of the folder an MCP client starts the server in. To develop
  a plugin, point `SHINOBI_PLUGINS_DIR` at its folder.
- **Claude Code hook**: a Node script that sends the server only what it
  uses (event, session, working directory, and the prompt or the edited
  file's path). File contents and tool output stay on your machine; the token
  travels in a header. It works the same under sh, Git Bash and PowerShell.
- **Dashboard**: the sidebar stays in place and fills the height, every page
  fits a phone screen, errors show a readable message instead of the raw
  request, an expired session leads to the sign-in page, workspace badges get
  their colour from the workspace name, and the Settings page keeps secrets
  out of its input fields. Dialogs keep the keyboard focus and close with
  Escape, every field has a label, a decision shows its full rationale,
  statuses read as words, and destructive actions ask first. The dashboard is
  type-checked as part of the build.
- **One release workflow** (`release.yml`): tests, then npm, then the Docker
  image and the MCP Registry entry, one after the other, so a release ships
  everything or nothing. npm is published through trusted publishing (no
  token; the provenance statement comes with it). Actions are pinned to
  commits and updated by Dependabot.
- **Nothing private in the repository**: `npm run check:private` (CI,
  `npm test`, and a pre-commit hook) fails on e-mail addresses, personal
  folders, real host names and credentials in any tracked file.
- The MCP handshake reports the real version. `npm run dashboard` starts the
  dashboard again. The npm package is half the size (no source maps).
- **Pushes are sent with high urgency**, so an idle phone does not hold them
  back, and the push service keeps one for 6 hours for a device that is
  offline.
- **The morning brief is retried and caught up.** When devices are
  subscribed and none accepted it, it is sent again after 2, 10, 30 and 90
  minutes; a brief whose minute passed while the server was not running is
  still sent, up to 6 hours late.
- **`update_project` and `update_subtask`**: an empty string clears a field
  that may be empty (description and due date; on a project also project
  type, target path and workspace), and `null` leaves the field as it is.
- **Plugin downloads** follow a redirect only to `https` (plain `http` only
  to this machine) and stop at 2 MB, a catalog at 1 MB.
- **OAuth**: a refresh token that is presented a second time revokes every
  token of that app, which then has to be connected again.
- **Migration checksums do not depend on line endings**: a Windows checkout,
  a Linux one and the npm package agree.
- **Newest-first lists keep a stable order** for entries created within the
  same second.
- **The Docker image is checked before a release ships.** A release builds
  the image and runs it (the CLI starts, the container reports healthy, an
  MCP call is answered) before the npm package or the image is published.
  The image has its own health check, so `docker ps` shows the health of a
  container started with plain `docker run` too.

### Fixed

- **`shinobi init` in a second project kept nothing of the sync set-up.**
  It now leaves an existing `config.json` and `.env` alone; `--force` rewrites
  only the MCP client files.
- A failed notification button (approval or plugin action) tells you instead
  of looking as if it had worked.
- The Voice page releases the microphone when you leave it.
- The web app manifest and icons load without a session, so the dashboard
  can be installed as an app on a server with sign-in.
- Usage events (only recorded when telemetry is switched on) are pruned
  after 90 days and keep only the shape of a path, never an id.
- Weekly digests are written under the config directory
  (`<config dir>/digests`), so in Docker they land on the data volume; the
  automatic digest also uses a Telegram bot token set in the environment.
- `SHINOBI_OLLAMA_URL` is Ollama's own address for the embeddings and for
  the LLM alike (the `/v1` suffix is added where it is needed).
- `npm test` never opens the developer's own database: each smoke run
  works in a throwaway directory.
- A notification that replaces an older one of the same kind (the next
  morning brief, a repeated reminder, a second test push) alerts again
  instead of replacing it silently.
- Notifications are delivered also when the browser gives the dashboard app
  no cache storage (a private window, full storage).
- The Push page shows the list of devices at once, and "Test push" works
  from a browser that cannot subscribe itself.

### Removed

- **npm plugin packages and the npm search in the dashboard.** Plugins are
  single files installed from the catalog or a URL.
- **Multi-user mode** (users, roles, magic links, project members,
  mentions): the routes existed without the rest of the feature.
- **The relay** (`relay-worker`, `SHINOBI_RELAY_*`, auto-pull): one server
  that every device talks to replaced syncing between machines.
- **The VS Code / Cursor extension**, which no longer matched the API.
- The unused `dotenv` and `ws` dependencies, the settings
  `SHINOBI_RECALL_MODE` and (from the Settings page) `SHINOBI_CONFIG_DIR`,
  the source-built VM guide with its auto-deploy script, internal planning
  documents under `docs/`, and the copy of the marketing site.

## [0.18.0] — 2026-12-02

Shinobi as a Claude Code plugin, your rules in every session, Node 24.

### Added

- **Claude Code plugin.** `/plugin install shinobi --marketplace
  numbererikson/shinobi` brings the MCP tools and the hooks to every project
  in one install; Claude Code asks for the server URL and the dashboard
  token and keeps the token in the system's credential store. Where Shinobi
  is already added by hand with the same URL, Claude Code keeps that server,
  so the tools appear once. See
  [docs/claude-code-hooks.md](docs/claude-code-hooks.md).
- **Conventions: your working rules for every project.** Write them once
  (**Conventions** in the dashboard, or `update_conventions`): every Claude
  Code session gets them at the start through the plugin's `SessionStart`
  hook, and `agent_bootstrap` returns them as `global_conventions` next to
  the project's own context. `get_conventions` reads them.

### Fixed

- **No CUDA download in CI, and a note for Linux installs.** On linux-x64
  `onnxruntime-node` downloads CUDA 12 libraries from NuGet in its install
  script; when that stalled, npm silently dropped the optional embedding
  package and the tests failed at random (also before `npm publish`). CI now
  sets `ONNXRUNTIME_NODE_INSTALL=skip` (Shinobi embeds on the CPU), the Node
  matrix reports every version instead of cancelling the rest, and
  [getting-started](docs/getting-started.md) shows the same switch for an npm
  install on Linux.
- **Upgrades really download only the app code.** 0.17.2 kept the
  `node_modules` layer stable within one build, but each release still
  rebuilt it: the release build kept its cache in GitHub's cache, which a
  build for a new tag cannot read, so every upgrade pulled ~85 MB of OS
  packages and dependencies again. The cache now lives in the registry
  (`shinobi:buildcache`), and every release reports what an upgrade from the
  previous one downloads, with a warning when anything below the app code
  changed. The release that brings this fix still downloads in full once;
  the ones after it download only the app code.
- **The dead-end hook ignores a subagent's report.** Text Claude Code puts
  into the prompt (`<agent-message>` from a subagent, a local command's
  output) no longer matches dead ends; only what you typed does.

### Changed

- **Node 24 in the Docker image; Node 22 or newer required.** The image runs
  on `node:24-slim` (Node 22 reaches end of life in April 2027), with
  `better-sqlite3` 12, which ships prebuilt binaries for Node 22, 24, 25
  and 26. An npm install needs Node 22+: Node 18 and 20 are past end of life
  and have no prebuilt `better-sqlite3`. CI tests on Node 22 and 24.
- **The hook is set up once, not per repository.** One script
  (`claude-plugin/hooks/shinobi-hook.sh`) serves the plugin and a manual
  setup in the user settings (`~/.claude/settings.json`), so it runs in every
  project. It takes the server URL from the plugin settings or
  `SHINOBI_MCP_URL`: the old script fell back to a local server, so on a
  laptop talking to a remote Shinobi it never fired. A repository setup
  remains for Claude Code on the web.

## [0.17.3] — 2026-12-01

Find anything by its number.

### Fixed

- **Search finds a task by its number.** Typing `1097` or `#1097` in the
  search box (Ctrl K) now lists that task, decision, dead end, note or
  project first; before, only text matches came back, so a bare id found
  nothing but notes that happened to mention it. Opening a task hit opens
  its detail panel, and one digit is enough to search an id.

### Changed

- **Done and Archived explain themselves.** The project list now says what
  separates the two closed buckets: a done project is still linked to its
  files (Claude sees its decisions and dead ends) and a new task reopens it;
  an archived one is put away by hand and drops out of file context, digests
  and project lists, while its decisions stay searchable.

## [0.17.2] — 2026-12-01

Faster dashboard behind a tunnel, smaller upgrades.

### Fixed

- **Upgrades download only the app code again.** Every release bumps the
  version in `package.json` and `package-lock.json`, which rebuilt the
  `node_modules` layer of the Docker image, so each upgrade downloaded all of
  it (~80 MB since the built-in embeddings). The image now installs
  dependencies from copies with the version blanked, so that layer only
  changes when a dependency does. `docker-build` checks it: a rebuild after a
  version bump must keep every layer below the app code.
- **Faster dashboard behind a tunnel.** The server sent every response
  uncompressed. A CDN in front (Cloudflare Tunnel) compresses only at its own
  edge, so a project snapshot, a plugin page full of SVG figures and the JS
  bundle crossed the server's upload link in full, and pages with many tasks
  took seconds. Responses are now gzipped (JSON, HTML, JS, CSS, SVG; never
  event streams): the JS bundle is 3.6× smaller, task and plugin JSON more.

## [0.17.1] — 2026-11-30

A readable app icon.

### Fixed

- **App icon on a dark home screen.** The icon was a black ninja on a near-black
  rounded square with transparent corners, which iOS fills with black: black
  on black. New opaque full-square icon (the platform rounds it) with a dark
  ninja on the dashboard blue and a light eye band, drawn as SVG and rendered
  to every PNG size. The service worker cache name moves to `shinobi-v2` so
  installed apps drop the cached old icons. On iPhone, remove the home-screen
  icon and add it again: iOS keeps the icon from when it was added.

## [0.17.0] — 2026-11-30

Dead ends know what they depend on and say when that changed.

### Added

- **Dead ends that may no longer apply.** A dead end records what it
  depends on (`dependencies: ["better-sqlite3@^11.0.0", "node@22"]` on
  `log_dead_end`, `session_closeout` dead ends and `review_dead_end`
  confirm). On a push to the default branch Shinobi reads the changed
  `package.json` / `composer.json` at the pushed commit; a recorded
  dependency with a different declared version, or a deleted
  `files_involved` file, flags the dead end (`stale_at`, `stale_reason`
  such as *better-sqlite3 ^11.0.0 → ^12.1.0*). Edits to its files are only
  counted (`files_changed`).
- Flagged dead ends keep warning at 0.7 of their weight; the hooks say *may
  no longer apply*. `review_dead_end` gains `still_applies` (clears the flag
  and moves the recorded versions forward) and `obsolete` (with a reason),
  and `list` returns them next to suggestions. The dashboard shows a "May no
  longer apply" section with both buttons, `agent_bootstrap` lists them and
  the morning brief counts them.
- `SHINOBI_GITHUB_TOKEN` (optional) lets Shinobi read manifests of private
  repositories.

## [0.16.0] — 2026-11-30

Shinobi suggests dead ends on its own: PRs closed without merging, reverts and abandoned approaches, for you to confirm or dismiss.

### Added

- **Suggested dead ends.** Shinobi notices likely failures on its own and
  records them as suggestions (`status: suggested`) with their evidence:
  - a PR closed without merging (by a person; bots closing their own PRs
    are skipped), withdrawn again if the PR is reopened;
  - a `Revert "…"` commit pushed to the default branch (new `push` event);
  - approaches an agent lists in `session_closeout(abandoned: [...])`.

  Suggestions show in `check_dead_ends` and the dead-end warnings right away
  at half weight, marked `suggested`; the Claude Code hooks keep to
  confirmed ones. Confirm (optionally with the reason) or dismiss them in the
  dashboard (project → Dead Ends, with a count on the tab) or with the new
  `review_dead_end` tool; `agent_bootstrap` lists them and the morning brief
  counts them. Unconfirmed suggestions expire after 30 days. A redelivered
  webhook never suggests the same PR or commit twice.
- **Repositories per project.** `update_project(repos: ["owner/name"])` maps
  GitHub repositories to a project (shown by `get_project`); the first PR
  tagged `[SHI-N]` from a repository maps it automatically.

### Fixed

- **The GitHub webhook works behind dashboard auth.** `/api/github/webhook`
  was behind the token check, which GitHub cannot pass, so with auth on (any
  remote install) every delivery got 401. It now skips the token and accepts
  only deliveries signed with the shared secret.

## [0.15.3] — 2026-11-30

Dead-end search tuned on a real brain: fewer false matches.

### Changed

- **Dead ends are embedded from the approach only, with cut-offs measured on
  a real brain.** With the failure reason in the vector, related and
  unrelated queries overlapped (0.37–0.68 against up to 0.47); approach-only
  vectors separate them (0.51–0.71 against up to 0.45). The built-in
  model's cut-offs are now 0.47 for dead ends and 0.35 for recall.
- **Embed recipes are versioned.** `embedding_provider` carries the recipe
  version once it moves past 1 (`local:…#v2` for dead ends), so changing how
  a kind of row is embedded re-embeds those rows on the next start.

## [0.15.2] — 2026-11-30

Embeddings recover by themselves, and dead-end results are tighter.

### Fixed

- **A model download that stalls no longer hangs every embedding.** The
  built-in provider gives transformers.js a `fetch` that gives up after 60 s
  without data (the library has no timeout; on one server a download
  stopped at 105 of 118 MB and every search waited forever). The partial
  file is removed and the provider retries after its cool-down.
- **Less noise in `check_dead_ends`.** Matches below 35 % of the best score
  are dropped. On the real brain a Croatian query found its English dead end
  (0.36) next to six long same-topic entries (0.03–0.13); now only the match
  remains. An unrelated query still returns nothing.
- **Maintenance retries by itself.** When the model cannot load or rows are
  still missing after a backfill, the server tries again every 15 minutes
  instead of waiting for the next restart.

## [0.15.1] — 2026-11-30

The built-in embeddings work inside the server.

### Fixed

- **Built-in embeddings in the server.** The dashboard / `serve` process could
  not load the model ("Unable to get model file path or buffer"): the HTTP
  adapter replaced the global `Response`, so transformers.js never cached the
  downloaded model. The server now keeps the standard globals.
- **A provider that is down no longer floods the log.** After a failed model
  load the built-in provider fails fast for 10 minutes instead of downloading
  again for every row, and a backfill stops after 5 failures in a row (the
  rest waits for the next start).
- `docker-build` now checks embeddings through the running server, as
  production uses it.

## [0.15.0] — 2026-11-30

Dead ends are found by meaning out of the box, also across languages.

### Added

- **Built-in embeddings (`SHINOBI_EMBED_PROVIDER=local`).** A small
  multilingual model (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`, 50+
  languages, 384 dimensions) runs inside Shinobi with transformers.js: no
  server, no API key, nothing leaves the machine. It is an optional
  dependency; the model (~120 MB) downloads on first use into
  `<config dir>/models` (`SHINOBI_MODELS_DIR`). `auto` now picks
  ollama → local → voyage → openai.
- **Ranked dead-end search.** `check_dead_ends` collects candidates by
  meaning, words and touched files and ranks them by a weighted sum of
  signals; each match carries `score` and `signals`, `mode` is `hybrid` or
  `fulltext`. `next_task`, `agent_bootstrap` and `file_context` use the same
  search for their dead-end warnings.
- **Backfill.** Servers (dashboard / `serve` and stdio) warm the model and
  embed rows the current model has not seen on start-up, guarded by a lock
  file; `shinobi embed status` and `shinobi embed backfill` do it by hand.
- **`docker-build` workflow.** Pull requests that can break the image build
  it and embed a text inside the container.

### Changed

- `embedding_provider` stores `<provider>:<model>`, and search compares only
  vectors from the current model. Existing rows are re-embedded once in the
  background after upgrading (with OpenAI/Voyage this costs a few cents).
- Score cut-offs come from the provider (built in: 0.30 for dead ends, 0.25
  for recall; others unchanged at 0.55 / 0.45).
- `recall` reports the provider as `<provider>:<model>`.

### Fixed

- Tool results and dashboard responses no longer include the raw embedding
  vector of decisions, dead ends, notes and subtasks.

## [0.14.0] — 2026-11-30

Plugin figures can link a YouTube how-to.

### Added

- **Plugin pages: `video` on the `figure` block.** A figure can carry a
  YouTube link, shown as a "Watch video" button that opens in a new tab.
  Only `https` links on YouTube hosts are kept; anything else is dropped on
  the server, so a plugin page still cannot link to an arbitrary site.

## [0.13.0] — 2026-11-27

Plugin pages can show animated drawings, collect a whole form at once, and
pick their own colour theme.

### Added

- **Plugin pages: `figure` block.** A plugin can show an SVG drawing or
  animation, with optional title, caption and bullet points, and fold it
  away (`collapsed`). The dashboard draws it as an image (`<img>` from a
  data URI), so the SVG can animate but never runs script or loads anything;
  SVGs with scripts, event handlers, `foreignObject`, embedded images or
  links outside the document are dropped on the server as well.
- **Plugin pages: `form` block.** Several fields (text, textarea, number,
  select, 0–10 slider, toggle) submit to one of the plugin's own tools in a
  single call, for questionnaires and settings.
- **Plugin pages: theme presets.** `registerPage({ theme: 'hologram' })`
  gives that page a dark blue palette with a cyan glow. The sidebar and other
  pages keep the default look; plugins still never ship CSS.
- Page icon `swords`.

### Changed

- The dashboard palette is defined as CSS variables, which is what lets a
  page switch preset. Default colours are unchanged; plugin charts follow
  the page palette.

## [0.12.1] — 2026-11-26

The dead-end hook stays quiet when nothing relevant matches.

### Fixed

- Dead-end hook: fewer unrelated warnings.
  - Notification text the harness injects into a prompt is ignored.
  - Words must match whole, or with a short ending (`serveru` matches `server`), instead of anywhere inside a longer word.
  - Longer prompts need more words in common.
  - A bare file name stored on a dead end no longer matches the same name in every folder.

## [0.12.0] — 2026-11-24

Dead ends reach the agent without it asking, can be retired with a reason, and the Docker base is pinned.

### Added

- **Claude Code hooks for dead ends.** `POST /api/hooks/claude-code` and
  `.claude/hooks/shinobi-dead-ends.sh` add relevant past failures to the
  agent's context automatically:
  - on each prompt, dead ends sharing at least two significant words with it;
  - after an edit, dead ends recorded for that file.

  The hook says nothing when nothing matches, repeats nothing within a
  session, never blocks and stays quiet when Shinobi is down. Every warning is
  logged as `dead_end_hook` activity for measuring.
  See `docs/claude-code-hooks.md`. This repository uses the hooks itself.
- **Obsolete dead ends.** The `update_dead_end` tool marks a dead end obsolete,
  with a reason, or active again. Obsolete ones keep their history but drop
  out of `check_dead_ends` (unless `include_obsolete`) and the hooks
  (migration `0019_dead_end_obsolete`).

### Fixed

- **Approvals accept only one answer.** Two answers sent at the same moment
  from two devices can no longer both be accepted, and an answer after
  `expires_at` is refused as expired.

### Changed

- **The Docker base image is pinned by digest.** Upstream rebuilds of
  `node:22-slim` changed every layer, so 0.11.1 was still a full pull.
  Dependabot proposes digest bumps monthly.

## [0.11.1] — 2026-11-24

### Added

- **Delete inbox messages:** a trash button on each message, and "Clear all"
  with a confirmation.

## [0.11.0] — 2026-11-23

Inbox for every notification, and much smaller upgrades from now on.

### Added

- **Inbox.** Every push the server sends is also kept in a new Inbox
  (System → Inbox, with an unread count). This covers the morning brief,
  backup alerts, reminders, approvals and tests. Tapping a notification on
  the phone opens its own entry, so a banner that vanished can still be read
  in full. The sender's link shows as "Open". The last 500 are kept
  (migration `0018_notifications`).

### Changed

- **Smaller upgrades.** The Docker image builds production dependencies in
  their own stage, keyed by the lockfile, and the publish workflow reuses
  the build cache. Layers that did not change (OS packages, `node_modules`)
  keep their digests, so `docker compose pull` downloads only the new app
  code. Slow connections no longer pull about 80 MB per release.

## [0.10.0] — 2026-11-23

A morning brief pushed by the server itself, with plugin sections.

### Added

- **Morning brief.** The server pushes one short message a day:
  - what `system_status` says needs attention;
  - each plugin's section;
  - backup status;
  - stalled projects.

  It runs at 07:45 by default: `SHINOBI_BRIEF_CRON` (`off` to disable),
  `SHINOBI_TIMEZONE` and `SHINOBI_BRIEF_TITLE` change it. Plugins add
  sections with `registry.brief({ id, order?, render })`, and a switched-off
  module drops out of the brief. The `morning_brief` tool (System group, also
  on `/mcp/home`) previews it, or sends it now with `send: true`.

### Fixed

- **`system_status` dates projects by their latest activity.** It uses the
  latest of the row update, the activity log and the last session closeout.
  Projects quiet for 30+ days are `dormant` instead of `stalled`, so a daily
  brief doesn't nag about parked work.

## [0.9.0] — 2026-11-23

Groundwork for home agents: a server health report and an always-on System group.

### Added

- **`system_status` tool.** It is the health report for a daily brief:
  - version, uptime, load, memory and free disk;
  - GitHub backup health;
  - the result of an external disk backup, read from
    `<config dir>/status/disk-backup.json`;
  - plugin load errors and push devices;
  - open projects, with stalled ones flagged.

  `problems` sums up what needs attention in plain sentences.

### Changed

- **`notify` and `system_status` form an always-on System group.** They are
  listed on `/mcp/home` and stay available when Development is switched off,
  so home agents can report and alert.
- **`notify` keeps up to 600 characters** of the body (was 160), enough for a
  short daily brief.

## [0.8.0] — 2026-11-22

Plugins install from the dashboard, Compose is the recommended setup,
the nightly backup is built in and alerts on failure, and tokens never
appear in URLs.

### Added

- **`chart` block for plugin pages.** Line or bar chart with ≤ 4 series and
  ≤ 90 points. It has hover tooltips, a legend, a "Show data" table, and a
  colour-blind-safe palette. It is drawn as plain SVG, with no new dependency.

- **Nightly backup and backup alerts.** With `shinobi sync` set up, the
  server pushes a snapshot every night (`SHINOBI_BACKUP_CRON`, default
  `17 3 * * *`, `off` to disable; `SHINOBI_TIMEZONE`). A failed push, or no
  good backup for 26 hours (`SHINOBI_BACKUP_MAX_AGE_HOURS`), sends a push
  notification at most once a day, and the Sync panel shows the error.

- **Manage plugins from the dashboard, no terminal.** Plugins now has a
  "Plugins on this server" section:
  - **Catalog:** one-click installs from a JSON catalog (`SHINOBI_PLUGIN_CATALOG_URL`).
  - **Install from URL:** https only, a single `.mjs`/`.js` file, max 2 MB,
    and it must look like a module.
  - **Check for updates:** compares the content hash with the source URL.
    **Update** and **Remove** buttons per plugin.
  - **Restart now:** in Docker the process exits and the restart policy
    brings it back with the new plugins loaded.

  Sources and hashes are kept in `<plugins dir>/.sources.json`. A banner
  shows when plugins changed since the last start.
- **`compose.yaml`.** The recommended way to run the image:
  - settings come from `shinobi.env`;
  - the `shinobi-data` volume has a fixed name, so existing `docker run`
    installs keep their data;
  - a health check is included, and the port is bound to `127.0.0.1`;
  - upgrade with `docker compose pull && docker compose up -d`;
  - an optional nightly auto-upgrade cron line is in `docs/remote-mcp.md`.
- **`/mcp/home` endpoint.** It is the same server without the Development
  module, so the Claude app and phone chats load only the home plugins (music,
  AdGuard, reminders, …) instead of ~85 tools. `/mcp` is unchanged. OAuth
  works on both endpoints, and `/mcp/home` has its own path-suffixed resource
  metadata.

### Fixed

- **A failed `git push` to the sync remote no longer counts as a backup.**
  `sync push` now exits non-zero and records the error instead of updating
  "last push". The next push also sends commits left behind by a failed one.
  Credentials in a remote URL are masked in the stored error.

### Security

- **No tokens in URLs.** `?token=` is no longer accepted anywhere, neither on
  the dashboard nor on `/mcp`, because a URL ends up in browser history and in
  proxy and tunnel logs.
  - Browsers sign in through a POST form (`/auth/signin`, rate-limited). It
    sets an HttpOnly cookie (Secure over HTTPS) for 30 days and returns to
    the page you opened.
  - MCP clients use OAuth (Claude app) or `Authorization: Bearer` (Claude Code).
  - Startup logs no longer print the token.

### Removed

- **`plugin_hello` tool.** Dashboard → Plugins already lists loaded plugins,
  their tools and load errors. 39 core tools remain.

### Changed

- **Push moved to System in the sidebar.** Plugins such as Remember send push
  notifications too, so the page stays reachable with Development switched off.

- **Relay and Telemetry hide from the sidebar until they are used.** Relay
  shows once `SHINOBI_RELAY_URL` is set; Telemetry once it is on or has events.
- **`docs/plugins.md` uses the current `register(registry, api)` API** and
  links to `plugin-development.md`.

### Docs

- **`docs/cloudflare-access.md`:** email login in front of the dashboard,
  once per device per month, with bypass paths for `/mcp`, OAuth, `/health`
  and the PWA manifest and icons.

## [0.7.2] — 2026-11-21

Push notifications reach iPhones, and a failed push tells you why.

### Fixed

- **Push to iPhone failed with 403.** Apple's push service rejects the old
  default VAPID subject `mailto:operator@shinobi.local`. The subject is now
  resolved on every start: `SHINOBI_VAPID_SUBJECT` (from `.env` or the
  environment), else `SHINOBI_PUBLIC_URL` when it is https, else the project
  URL. The old default, which earlier versions wrote into `.env`, is ignored,
  so existing installs heal on upgrade. Subscriptions keep working: the keys
  do not change.
- **Push errors say why.** A failed send now records the status and the push
  service's reason (e.g. `403 BadJwtToken`) instead of web-push's bare
  "Received unexpected response code". It shows on the Push page under each
  device and in the log.
- The "generated VAPID keypair" log line names the real `.env` path (e.g.
  `/data/.env` in Docker).

### Docs

- `docs/configuration.md`: new Push notifications section (VAPID keys,
  subject, `SHINOBI_PUBLIC_URL`, reading push errors) and the sign-in page for
  installed apps.

## [0.7.1] — 2026-11-21

The iPhone home-screen app is usable: the menu no longer hides under the status bar.

### Fixed

- **iPhone home-screen app: the menu was hidden under the status bar.** The
  app runs full-screen under the status bar and notch
  (`black-translucent` + `viewport-fit=cover`), but nothing reserved room for
  it, so the mobile top bar with ☰ sat under the clock and could not be
  tapped. The top bar, the slide-in menu and the page bottom now pad by the
  safe-area insets.

### Docs

- `docs/remote-access.md`: signing in to an installed app, subscribing a
  device to push, and the iOS limits (push only from the home-screen app, no
  notification buttons).

## [0.7.0] — 2026-11-21

Plugins that act on their own: schedules and push notifications.

### Added

- **Plugin schedules — `registry.schedule({ id, cron, timezone?, run })`.**
  Plugins can run code on a 5-field cron schedule, optionally in an IANA time
  zone (the Docker container runs UTC).
  - Schedules tick only in the long-lived dashboard process (Docker image, or
    `shinobi dashboard` with `SHINOBI_MCP_HTTP=on`), never in stdio sessions.
  - Each minute slot is claimed in the database before it runs, so it fires at
    most once, even across a restart. Missed slots are not replayed.
  - A switched-off module's schedules are skipped. Runs time out after 50 s.
  - New `plugin_schedule_runs` table (migration `0016`), pruned after 7 days.
- **Plugin push notifications — `registry.notify({ title, body, url?, tag?, actions? })`.**
  Plugins can push to every subscribed device, with up to two buttons that
  call the plugin's own tools.
  - Each button is an unguessable one-time token; the service worker sends
    only the token to the new `POST /api/plugin-actions/:token`.
  - Pressing one button retires its siblings. Buttons expire after 7 days.
  - New `plugin_push_actions` table (migration `0017`).
- `createInProcessRegistry` gains `schedules`, `runSchedule(id)`,
  `runPushAction(token)` and a `send` option for capturing notifications in
  tests.

### Changed

- Page buttons and notification buttons share one tool-ownership check
  (`services/plugins/invoke.ts`).

### Fixed

- **Signing in from an installed app (iPhone home screen).** The dashboard's
  "unauthorized" page now has a token field and a Sign in button. A home-screen
  app has no address bar for `?token=` and does not share Safari's cookies, so
  before this there was no way to sign in to it.

## [0.6.0] — 2026-11-21

Modules, and projects that close themselves.

### Added

- **Modules.** Development and every plugin are now independent modules,
  each switchable under **Settings → Modules**. Development covers projects,
  tasks, decisions, dead ends, notes, plans, recall and approvals.
  - A switched-off module's MCP tools leave `tools/list` and refuse calls with
    a clear message, and its dashboard pages disappear.
  - Nothing is deleted.
  - Everything is on by default, so a fresh install behaves as before.
  - The state lives in a new `modules` table (migration `0015`).
  - Endpoints: `GET /api/modules` and `POST /api/modules/toggle`.

### Changed

- **Sidebar by module.** The sidebar lists one entry per module: Development,
  plus each plugin with a page. The selected module's own navigation shows
  underneath; for Development that is sessions, voice, approvals, push, relay
  and open projects. Plugins, Settings and Telemetry move to a System section.
  With Development off, `/` lists the modules that are switched on.
- **Projects close themselves.** When a project's last task is done, the
  project switches to `done`. Adding, reopening or claiming a task switches it
  back to `in_progress`. Projects without tasks are left alone. Migration
  `0014` closes existing projects whose tasks are all done. The dashboard
  folds finished projects into a collapsible **Done** section, so the main
  list shows only open work.

## [0.5.0] — 2026-11-21

One-click Connect for the Claude app, text input on plugin pages, more tests.

### Added

- **OAuth for the remote `/mcp` endpoint (one-click "Connect" in the Claude
  app).** It implements the MCP authorization spec:
  - protected-resource and authorization-server metadata;
  - dynamic client registration;
  - authorization code + PKCE (S256);
  - one-hour access tokens with rotating 90-day refresh tokens.

  The owner approves a client once on a consent page with the dashboard
  token, or with one click when signed in to the dashboard; a CSRF value
  guards that path. Codes and tokens are stored hashed (migration `0013`).
  OAuth tokens only open `/mcp`. Connected apps are listed and revocable
  under **Settings → Connected apps**. The bearer and `?token=` flows are
  unchanged. Set `SHINOBI_OAUTH=off` to disable it, and `SHINOBI_PUBLIC_URL`
  to pin the public origin.
- **`input` block for plugin pages.** A text field with a submit button. It
  calls one of the plugin's own tools with the typed text as a named argument
  (`{ ...args, [arg]: text }`), e.g. a "say this on the speaker" box. The same
  host rules apply as for buttons: own tools only, a valid argument name, and
  length capped (≤ 2000, default 500).


### Tests

- Tool-layer coverage: argument validation helpers; project lifecycle through
  the MCP tools; `agent_bootstrap` task selection, claiming, ownership and
  stale-summary detection; `session_closeout` completing tasks, logging dead
  ends, creating follow-ups and persisting the agent summary as
  `recent_summary`; `file_context` annotations; `recall` in fulltext mode.
## [0.4.1] — 2026-11-21

### Added

- **`delete_note` tool.** Notes could be added and listed but not removed.
  `delete_note` permanently deletes one, and its full-text index entry with it.
  It records a `delete_note` activity and returns the deleted note, so a
  mistake can be re-added. The tool count is now 40.

## [0.4.0] — 2026-11-21

Plugins get their own dashboard pages.

### Added

- **Plugin dashboard pages (`registry.registerPage`).** A plugin can add a page
  to the sidebar under **Apps** (`/apps/<id>`). The page is described as data:
  `render()` returns blocks (heading, text, stats, table, list, progress,
  actions, divider) and the dashboard draws them, with optional auto-refresh.
  Buttons call the plugin's own tools and re-render the page. The host
  sanitises every block, keeps text plain and capped, drops buttons aimed at
  core or other plugins' tools, and times out `render` and actions after 10 s.
  New endpoints: `GET /api/plugin-pages`, `GET /api/plugin-pages/:id`,
  `POST /api/plugin-pages/:id/action`. `PluginInfo` gains `pages_registered`.
  See `docs/plugin-development.md` → *Dashboard pages*.

## [0.3.2] — 2026-11-10

Stateful plugins and safer restores. Ships the fixes merged since 0.3.1 in a
published image — the 0.3.1 image predates all of them.

### Added

- **Writable per-plugin state (`registry.state`).** Plugins get a durable,
  scoped key/value store (`get` / `set` / `delete` / atomic `update`) backed by
  a new `plugin_state` table (migration `0012`), so plugin data rides along
  with the pre-migration backup and `shinobi sync`. One plugin cannot read or
  write another's keys. Stateful plugins such as `shinobi-plugin-fitness`
  require this; on 0.3.1 their tools register but every call fails.

### Fixed

- **Docker: installed plugins now live on the `/data` volume.** The image sets
  `SHINOBI_PLUGINS_DIR=/data/plugins` and `SHINOBI_PLUGINS_NPM_DIR=/data/plugins-npm`;
  before, plugins resolved under `/root` and every container swap wiped them.
- **`sync pull` no longer loses the restore when a server is running.** It
  raw-copied the snapshot over the live database, so a server holding the DB
  open checkpointed its own WAL back over the copy — the restore vanished
  silently and the next `sync push` committed the old (often empty) database.
  Both the restore and the pre-restore backup now go through SQLite's online
  backup API, so every open connection sees the restored data. The recovery
  runbook gains a safe procedure for older images and for restoring an older
  snapshot from the sync repo's git history.

## [0.3.1] — 2026-06-15

Hardening of the autonomous loop, ahead of launch.

### Fixed

- **Dispatch circuit breaker is on by default.** A blocked task is handed back
  to the queue and is immediately the next ready task, so an unattended
  `dispatch`/`swarm` with a worker configured could re-run the same blocked task
  in a tight loop. `--max-failures` now defaults to **3** (pass `0` for
  unlimited), and a blocked task now triggers a linear backoff (2s, 4s, 6s…,
  capped at the poll interval) before retry. The swarm inherits this.
- Docs: corrected stale MCP tool count (37 → 39) in `architecture.md` and
  `getting-started.md`; `.gitignore` now excludes `shinobi swarm` worktrees.

## [0.3.0] — 2026-06-15

The autonomous-agents wave: the brain now does work, not just remembers it.
Mobile push (`notify`), the headless `dispatch` loop, parallel `swarm` over git
worktrees, and `ingest_findings` to turn an audit into a swarm-ready subtask
graph — finding → fix → done, while you sleep. (39 MCP tools.)

### Added

- **`ingest_findings` tool — audit/linter/review findings → a subtask graph.**
  Maps severity to priority (critical→urgent, high→high, …) and **chains findings
  on the same file** with `depends_on` so they run sequentially — agents never
  edit one file in parallel, so their branches don't conflict — while different
  files fan out across the swarm. Closes the autonomous loop: an AI review
  generates the work, the swarm fixes it, the dashboard reports done.
- **`shinobi swarm --agents N` — run the dispatch loop in parallel.** Spawns N
  dispatch agents, each in its own git worktree on its own branch (forked from
  HEAD, so their file edits never collide), all sharing one brain. Coordination
  is the task spine itself: a new **atomic `claimNextTask`** (select-and-claim in
  one `BEGIN IMMEDIATE` transaction) guarantees two agents can never grab the
  same task — the loser blocks, re-reads, and takes the next one. `--no-worktree`
  runs agents in the current directory; `--keep-worktrees` leaves the agent
  branches for review. Pitch: a flota that drains the backlog overnight, each
  task on its own branch for you to merge.
- **`dispatch --drain`** — process the ready backlog, then exit (vs `--once` =
  one cycle, or the default idle-poll). The mode the swarm uses to empty a queue
  and stop.
- **`shinobi dispatch` — the autonomous dispatch loop.** Pulls the next ready
  task, claims it, runs a worker against it, then completes it (+ "done" push)
  or hands it back to the queue and buzzes you (blocked). Drains the backlog,
  then idles until a new task appears — woken by a relay event (a peer sync
  auto-pulls a fresh DB) or the poll interval. The worker is your headless agent
  via `SHINOBI_WORKER_CMD` (e.g. `claude -p "$SHINOBI_TASK_PROMPT"`; the task is
  exposed as `$SHINOBI_TASK_ID` / `_TITLE` / `_PROMPT`, never string-interpolated
  into the shell); unset → a safe dry-run. Flags: `--once`, `--project N`,
  `--interval S`, `--max-failures N` (circuit-breaker against hot-looping on a
  blocked task). This is the "works while I sleep" engine.
- **`notify` tool — fire-and-forget mobile push.** Unlike `request_approval`
  (which blocks waiting for a tap), `notify` pushes a signal to every subscribed
  device and returns immediately. Kinds: `task_completed` ("done while you
  slept"), `blocked` ("I'm stuck, come look"), and `info`. Records to the
  activity timeline; delivery is best-effort and never throws into the caller's
  flow. First building block of the autonomous-agents wave (push → dispatch →
  swarm).
- **`complete_task` opt-in `notify` flag.** Pass `notify: true` to fire a
  "task done" push on completion (best-effort — a push failure never fails the
  completion). Defaults to `false` so interactive completes stay quiet; the
  headless dispatch loop opts in.

## [0.2.2] — 2026-06-13

Distribution + quality: published artifacts, registry/catalog manifests, first
unit tests, and the last cross-device consistency gap closed.

### Added

- **Docker Hub image.** A `docker-publish` workflow builds and pushes a
  multi-arch (amd64/arm64) image to `shinobiapps/shinobi` on every `v*` tag.
  Self-hosters can now `docker pull shinobiapps/shinobi:latest` instead of
  building from source — notably faster on tiny VMs. Deploy guide updated with
  the prebuilt-pull path. Requires `DOCKERHUB_USERNAME` + `DOCKERHUB_TOKEN`
  repo secrets.
- **MCP Registry manifest** (`server.json`) + `mcpName` in `package.json`, for
  publishing to the official Model Context Protocol registry via `mcp-publisher`.
- **Smithery manifest** (`smithery.yaml`) — local stdio install of the npm
  package for the Smithery catalog.
- **First unit tests** (vitest) for the core data layer: subtasks (nextTask
  dependency gating, circular-dep rejection, ordering, claim/complete, bulk,
  search), decisions (path normalization, cross-device lookup, status, search),
  dead-end search (FTS + file overlap, project scoping); plus `paths` and
  `rate-limit`. Wired into `npm test`.

### Fixed

- **Cross-device dead-end file matching.** `dead_ends.files_involved` is now
  normalized on write and matched via `filePathsMatch` (basename prefilter +
  suffix fallback), so a dead end logged on one machine surfaces from
  `check_dead_ends` on another — closing the last gap from the 0.2.1
  cross-device work.
- SECURITY.md supported-version line (v0.1.x → v0.2.x).

## [0.2.1] — 2026-06-12

Hardening + cross-device fixes found by dogfooding the remote brain from a
cloud session, plus pre-launch safety nets.

### Added

- **Rate limiting** on the public surface: `/mcp` (default 240 req/min per
  client, `SHINOBI_MCP_RATE_LIMIT`) and `/api/auth/magic-link` + `/api/auth/verify`
  (default 10 req/min, `SHINOBI_AUTH_RATE_LIMIT`). Keyed by
  `CF-Connecting-IP` / `X-Forwarded-For`, applied before auth so token
  guessing is cut early. (#12)
- **Pre-migration database backup.** Pending migrations now snapshot the DB
  file to `<db>.pre-migrate-<timestamp>` first (3 kept), so a failed
  forward-only migration is recoverable. Failure messages include the backup
  path. (#12)
- **`list_projects brief=true`** — token-light listing (truncated
  descriptions, no summary blobs) for agents scanning many projects. (#12)
- **Host-side auto-deploy** for the VM: `scripts/vm-autodeploy.sh`, a cron
  check-and-deploy with env carry-over, health check, and automatic rollback
  to the previous image. (#11)
- **Recovery runbook** (`docs/recovery-runbook.md`): tested restore paths for
  container/VM/database/Cloudflare failures, phone-only preflight checklist,
  and a drill. (#9)
- First **vitest unit suites** (`paths`, `rate-limit`), wired into `npm test`. (#9, #12)

### Fixed

- **Cross-device `files_touched` lookups.** Paths are normalized to
  repo-relative at write time and matched with a suffix fallback, so
  decisions logged on one machine (e.g. `c:\dev\...`) are found from
  any other (`/home/user/...`). Legacy absolute rows keep working without a
  backfill. (#9)
- **Stale project summaries.** `session_closeout` now persists the
  agent-authored summary as `recent_summary_md` (`agent:closeout`) when no
  server-side LLM is configured — an external LLM key is no longer required
  to keep the brain fresh. `agent_bootstrap` flags stale summaries
  (`summary_stale`) and closeout reports `summary_skip_reason`. (#10)
- **Magic-link token accumulation** — consumed/expired tokens are purged on
  each issuance. (#12)

## [0.2.0] — 2026-06-12

Remote MCP foundation — Shinobi becomes a cloud brain reachable from every
device, and repositions from "memory server" to **task spine + actively-searched
dead ends + approvals + one brain across laptop, cloud, and mobile**.

### Added

- **Remote HTTP `/mcp` endpoint.** Streamable HTTP transport, **stateless**
  (every POST is self-contained, so it runs behind a load balancer / tunnel
  with no sticky sessions), mounted on the existing Hono dashboard server
  behind the same bearer-token auth. `shinobi serve` now exposes dashboard +
  MCP in one process. (#1)
- **Docker container + GCP Always Free deploy guide.** `docs/deploy-gcp-free.md`
  walks an e2-micro (us-central1) from zero to a running container, including
  the 2 GB swapfile the build needs on 1 GB RAM. DB persistence fixed for
  containers via config-dir override so the SQLite store survives
  `docker rm` / rebuild. (#2)
- **Env-driven `.mcp.json` pattern for cloud sessions.** Repo `.mcp.json` now
  uses `${SHINOBI_MCP_URL}` / `${SHINOBI_MCP_TOKEN}` placeholders expanded from
  the environment, so claude.ai/code cloud sessions get zero-config remote MCP
  and **tokens never live in the repo**. (#6)
- **Cloudflare Tunnel setup.** Documented outbound-only exposure (zero open
  ports, free TLS, no static IP) publishing `shinobi.example.com` →
  local `/mcp` + dashboard.
- **`git` in the Docker image** so `shinobi sync push` (nightly backup to the
  private `shinobi-sync` repo) works inside the container. (#4)
- **Troubleshooting docs.** curl exit-55 on `sync push` (set
  `http.version HTTP/1.1` + `http.postBuffer`), and a getting-started guide
  with both local and remote onboarding paths. (#5, #8)

### Fixed

- **Dashboard re-login after token rotation.** A stale `shinobi_token` cookie
  shadowed a fresh `?token=` query param, so rotating the token locked you out
  until you cleared cookies. The query param now takes precedence. (#3)

### Changed

- **Repositioning.** Shinobi is no longer pitched as a local-first "memory
  layer." The wedge is the task spine, decisions that survive across devices,
  and dead ends that are **semantically searched before an agent implements a
  similar approach** — a differentiator no competitor ships. README,
  `package.json`, and roadmap updated to match.
- **Cloudflare zone min TLS pinned to 1.2.** The Anthropic egress gateway does
  not negotiate TLS 1.3; raising the zone minimum to 1.3 breaks **all** MCP
  calls from cloud sessions (`TLSV1_ALERT_PROTOCOL_VERSION` + 503). Documented
  as a hard runbook rule. (#7)

[0.3.0]: https://www.npmjs.com/package/@shinobiapps/shinobi/v/0.3.0
[0.2.2]: https://www.npmjs.com/package/@shinobiapps/shinobi/v/0.2.2
[0.2.1]: https://www.npmjs.com/package/@shinobiapps/shinobi/v/0.2.1
[0.2.0]: https://www.npmjs.com/package/@shinobiapps/shinobi/v/0.2.0

## [0.1.6] — 2026-06-04

Dashboard UX: kanban/list naming + clickable subtask cards.

### Changed

- **Renamed project tabs to match standard board/list nomenclature.**
  "Kanban" → "Board", "Subtasks" → "List". The two tabs were already
  showing the same project subtasks in different layouts (board grouped
  by status vs. flat sortable table); the old labels falsely implied a
  parent-child hierarchy ("Subtasks of what?"). URLs are unchanged so
  bookmarks and external links keep working.

### Added

- **Subtask detail drawer.** Clicking a card on the board or a row in
  the list opens a slide-in drawer on the right with the full title,
  description, status transitions, dependencies, files touched, and
  timestamps. ESC and backdrop click close. Inline status buttons on
  board cards still work (clicks inside them no longer open the drawer).

## [0.1.5] — 2026-06-04

Bugfix release: the `prepare` lifecycle script no longer recurses on Windows.

### Fixed

- **`prepare` script no longer loops on Windows when nested `npm`
  invocations can't find `node` on `cmd.exe`'s PATH.** The previous
  inline form was `node -e "...exists..." || (npm install --prefix
  dashboard-spa && npm run build)`; on Windows, each nested `npm` call
  spawned its own `cmd.exe`, and somewhere ~25 levels deep `node` fell
  off PATH and the whole tree retried in a loop. Replaced with
  `node scripts/prepare.mjs`, which does the dist-exists check directly
  via `fs.existsSync` and short-circuits via `SHINOBI_PREPARE_RUNNING`
  to break any future recursion. Only ever bit contributors cloning the
  repo on Windows when node wasn't on the system `cmd.exe` PATH — npm
  registry users were never affected (registry installs ship a prebuilt
  `dist/` and don't run `prepare`).

## [0.1.4] — 2026-06-04

Dashboard quality-of-life: project list now shows subtask completion at a glance.

### Added

- **Project progress bar in the dashboard table.** New "Progress" column
  renders a slim bar plus `done/total · %` text next to every project.
  Color tier: emerald when 100% done, accent when ≥ 50%, amber under 50%,
  em dash when the project has no subtasks. `role="progressbar"` with
  `aria-valuenow` for screen readers.
- **Backend exposes `subtasks_total` + `subtasks_done` on every project
  read path.** `listProjects`, `getProject`, and `projectsMatchingTargetPath`
  now LEFT JOIN a subtask aggregate subquery and surface both counts on
  the `Project` type. The `/api/projects` endpoint returns them without
  any extra round-trips.

### Why

The project list used to show only `project.status` (`todo` / `in_progress`
/ `done`), which is operator-set and frequently lags behind the real subtask
state — projects sat at "todo" while every subtask was already done. Users
had to drill into each project just to see whether work was actually
finished. The progress column closes that loop without changing the
operator-controlled status semantics.

## [0.1.3] — 2026-05-29

Pre-launch polish: multi-client MCP bootstrap.

### Added

- **`shinobi init` now configures Cursor in addition to Claude Code.**
  Writes `<workspace>/.cursor/mcp.json` alongside `<workspace>/.mcp.json`,
  both using the absolute-path form (`command: <node>`, `args: [<cli.js>,
  "mcp"]`) so they survive shell-less spawns on Windows.
- **`shinobi init --print-config`** emits the MCP server JSON snippet to
  stdout for clients that do not respect workspace MCP files (Cline,
  Continue.dev, Zed). Pipe / paste into the relevant config.
- **README "MCP client setup" section** with paste-ready file paths and
  config snippets for all five clients (Claude Code, Cursor, Cline,
  Continue.dev, Zed), plus the explicit warning that bare `shinobi`
  command does not work in MCP configs because clients spawn with
  `shell: false`.

### Why

The 0.1.2 init silently only helped Claude Code users. Cursor / Cline /
Continue / Zed users would install Shinobi, run `shinobi init`, restart
their client, see no `mcp__shinobi__*` tools, and conclude it was
broken. Caught during pre-launch audit.

## [0.1.2] — 2026-05-28

First publicly installable release.

(Note: `0.1.1` was published earlier the same day but shipped a stale
`dist/` that left an older hardcoded `/health` route alongside the
corrected one. Hono matched the hardcode first, so the endpoint always
returned `version: "0.1.0"`. `0.1.2` is the immediate hotfix and the
de-facto launch artifact. The launch announcement on Product Hunt /
Hacker News is scheduled for **2026-06-03**.)

### Added

- **MCP server** with 37 tools covering projects, subtasks, decisions,
  dead-ends, notes, plans, context, recall, history, git linking, workflow
  helpers (`agent_bootstrap`, `session_closeout`, `file_context`), extraction
  (LLM-powered decision drafts, session summaries), and approvals.
- **Local SQLite store** at `~/.shinobi/shinobi.db` with WAL mode, foreign
  keys, FTS5 virtual tables for fulltext search, optional embedding BLOBs
  for semantic recall.
- **Hono-served web dashboard** on `localhost:8765` with Kanban, decisions,
  dead-ends, notes, plans, context, timeline, analytics, drafts, sessions,
  voice capture, mobile push approvals, plugin marketplace, multi-agent
  relay status.
- **Command palette** in the dashboard — open with `Ctrl+K` / `Cmd+K` or
  the "Search..." button at the top of the sidebar. Searches across
  projects, tasks, decisions, dead ends, and notes; backed by
  `GET /api/recall` fanning out to the FTS5 search functions.
- **Workspace filter** on the Home page projects table. Appears whenever
  the loaded set spans more than one workspace; persisted to `localStorage`.
- **`shinobi --version` / `-v`** flag, reading the installed version
  from `package.json`. Help text lists all top-level options.
- **React + Vite + Tailwind SPA** for the dashboard with mobile-responsive
  layout and PWA manifest (installable on iOS / Android home screen).
- **Plugin system** discovering custom MCP tools from
  `~/.shinobi/plugins/*.js` and `@shinobi/plugin-*` npm packages.
- **Embedding providers** — OpenAI (text-embedding-3-small), Voyage
  (voyage-3-lite), Ollama (nomic-embed-text), BYO key. Falls back to FTS5
  when no provider configured.
- **Cross-machine sync** — git-based snapshot push/pull
  (`shinobi sync push` / `shinobi sync pull`).
- **Multi-agent realtime relay** — Cloudflare Worker + Durable Object
  broadcasting `sync-available` events across workspace members within
  ~1.5s.
- **Mobile push approvals** — `request_approval` MCP tool with Web Push
  notification + action buttons, agent unblocks on response.
- **Voice capture** — PWA records or accepts uploaded audio, transcribes
  via Whisper (default Groq `whisper-large-v3`, fallback OpenAI; BYO key),
  drafts decisions via LLM extractor for review.
- **GitHub integration** — `link_commit` MCP tool, webhook receiver for
  PR linking via `[SHI-N]` tags or `target_path` attribution.
- **Session cost tracking** — per-session input/output token tallies for
  Claude Code logs and Anthropic API call records.
- **Optional multi-user mode** — magic-link email auth, project members,
  mentions; dormant when zero users exist (single-user transparent loopback).
- **VS Code + Cursor extensions** — status bar widget, project picker,
  three sidebar views (tasks, recent decisions, dead-ends), six commands.
- **Forward-only SQL migrations** with checksum verification and adopt /
  dry-run / verify CLI flags.

### Fixed (relative to the broken 0.1.1 publish)

- `/health` endpoint returning hardcoded `"0.1.0"` instead of the
  installed version. Root cause: the 0.1.1 tarball shipped a stale
  `dist/` containing both an older hardcoded `/health` route and the
  corrected one — Hono matches the first match, so the hardcode won.
- Added `prepublishOnly` script that wipes `dist/` and runs a clean
  rebuild before every publish, so a stale-artifact publish cannot recur.

### Distribution

- `npm install -g @shinobiapps/shinobi` installs the CLI globally.
- `npm install -g github:numbererikson/shinobi` installs from `main`.
- MIT license.
- Node.js 18+ required; better-sqlite3 ships prebuilt binaries for
  Linux / macOS / Windows.

### Known limitations

- Hosted SaaS tier is on the roadmap (waitlist via Team / Pro CTAs on the
  marketing site) — not generally available at launch.
- Multi-user schema is wired (auth, members, mentions, subtask
  assignments) but UI affordances are minimal; team-mode polish is
  scheduled for v0.2.
- npm audit reports 5 moderate-severity advisories in the dev-dependency
  chain (esbuild via vite via vitest, dev server only — not in the
  shipped runtime). Tracked for v0.2 vite upgrade.

[0.1.2]: https://www.npmjs.com/package/@shinobiapps/shinobi/v/0.1.2
