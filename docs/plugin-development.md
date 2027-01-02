# Writing a Shinobi plugin

A plugin is a single `.js` or `.mjs` file that adds MCP tools, dashboard pages, scheduled jobs and notifications without modifying the Shinobi source. It runs inside the Shinobi process. It reads Shinobi's own data through the read-only `ShinobiApi` facade and keeps its own state in the per-plugin `registry.state` store. Nothing isolates a plugin from the rest of the process, so treat plugin code like any other code you run on that machine.

Installing and managing plugins: [plugins.md](plugins.md).

## Quick start

Create a file in the plugins directory, `~/.shinobi/plugins/` (`<config dir>/plugins`, or wherever `SHINOBI_PLUGINS_DIR` points):

```js
// ~/.shinobi/plugins/hello-world.js
export default function register(registry, api) {
  registry.registerTool({
    name: 'plugin_hello_world',
    description: 'Echo a friendly message',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    handler: (args) => ({ greeting: `Hello, ${args.name}!` }),
  });
}
```

Start a new session in your MCP client (or restart `shinobi serve`) and `mcp__shinobi__plugin_hello_world` is available. Plugins are loaded when `shinobi mcp` or `shinobi serve` starts; `shinobi dashboard` alone does not load them.

While developing, keep the file in your own repository and point `SHINOBI_PLUGINS_DIR` at that folder: every `.js` and `.mjs` file directly in it is loaded. Shinobi never loads plugins from the working directory or from `node_modules`.

## Trying a plugin

```sh
shinobi plugin check hello-world.mjs --call plugin_hello_world name=Ada
```

loads the file into a throwaway Shinobi (an empty database, none of your
settings, none of the [plugins bundled with Shinobi](#plugins-bundled-with-shinobi))
and prints what it adds: tools and their arguments, themes, pages as the
dashboard would draw them, schedules, the morning brief, the Today tile,
notifications it sent. Everything that is wrong is listed at the end, and the exit code is 1.

| Option | What it does |
| --- | --- |
| `--set <setting>=<value>` | Enters one of the plugin's [settings](#settings-registryregistersettings), as the owner would on the Plugins page. A secret is not printed. |
| `--call <tool> [name=value ...]` | Runs a tool. Values are text; the tool's schema turns them into numbers and so on. |
| `--run <schedule>` | Runs a schedule now. |

All three can be repeated and run in the order given; pages are drawn after them.
Without Shinobi installed: `npx -y @shinobiapps/shinobi plugin check …`.

## Naming

Plugin tools MUST match `/^plugin_[a-z][a-z0-9_]*$/`. Names without the `plugin_` prefix are rejected at registration time.

## The input schema is enforced

The `inputSchema` you register is what every MCP client is shown, and Shinobi checks the arguments of each call against it **before** your handler runs. That holds whoever calls the tool: an MCP client, a button or form on your plugin's page, a button on a notification. A call that does not fit is answered with an error that names the argument, and the handler is not called. The handler receives the checked arguments.

So write the schema you mean:

- Declare every argument under `properties`, with its `type`.
- List the arguments that must be present in `required`.
- Set `additionalProperties: false`. A misspelled or made-up argument is then refused with a message that lists the arguments the tool takes. Without it, an argument you did not declare is passed to the handler unchecked.

These keywords are checked: `type`, `enum`, `const`, `required`, `properties`, `additionalProperties`, `items`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `pattern`, `minItems`, `maxItems`. A schema, or a part of one, that uses `anyOf`, `oneOf`, `allOf`, `not`, `if` or `$ref` is passed through unchecked: validate such arguments in the handler.

Callers are language models and HTML forms, so a few spellings are accepted and converted before the handler sees them:

| Sent | Schema asks for | Handler receives |
| --- | --- | --- |
| `"5"`, `"2.5"` | `number` or `integer` | `5`, `2.5` |
| `"true"`, `"false"` | `boolean` | `true`, `false` |
| `5` | `string` | `"5"` |
| `'["a","b"]'`, `'{"x":1}'` (JSON as text) | `array` or `object` | the parsed list or object |
| `null` for an argument that is not in `required` | anything | nothing: the key is left out, as if not given |

To accept `null` as a real value, name it in the type (`type: ['string', 'null']`). An argument called `__proto__` is never accepted.

Errors read like this (at most five problems are listed per call):

```
Invalid arguments for plugin_hello_world: argument 'name' is required
Invalid arguments for plugin_hello_world: unknown argument 'nmae' (this tool takes: name)
Invalid arguments for plugin_counter_set: argument 'value' must be a whole number (got "many")
```

From a page button or a notification button the same message starts with `invalid arguments:`. In tests, `createInProcessRegistry(...).call(name, args)` checks arguments the same way, so a test sees what a client would.

## The `api` facade

The second argument to `register` and to every handler call (when you pass it through) is a read-only facade. Available methods:

```ts
listProjects(opts?: { includeArchived?: boolean; status?: Status }): Project[]
getProject(id: number): Project | null
projectsMatchingTargetPath(filePath: string): Project[]

listSubtasks(opts?: { projectId?: number; status?: Status; sessionId?: string }): Subtask[]
getSubtask(id: number): Subtask | null
searchSubtasks(query: string, projectId?: number, limit?: number): Subtask[]

searchDecisions(query: string, projectId?: number, limit?: number): Decision[]
listDecisions(opts?: ListDecisionsOptions): Decision[]

checkDeadEnds(input: { approach: string; files?: string[]; projectId?: number; limit?: number }): DeadEnd[]
listDeadEnds(opts?: { projectId?: number; limit?: number }): DeadEnd[]

searchNotes(query: string, projectId?: number, limit?: number): Note[]
listNotes(opts?: { projectId?: number; limit?: number }): Note[]

getContext(projectId: number): Context | null
listActivity(opts?: ListActivityOptions): ActivityRow[]

getProjectSnapshot(projectId: number): {
  project: Project | null;
  subtasks: Subtask[];
  recent_decisions: Decision[];
  recent_dead_ends: DeadEnd[];
  context: Context | null;
}
```

The `api` facade is read-only over Shinobi's own entities (projects, tasks, decisions, …). To change those, return a description of what to write and have the LLM call a built-in tool. To persist your **own** plugin state, use `registry.state` (below).

## Persistent plugin state (`registry.state`)

The `registry` passed to `register` carries a durable key/value store scoped to
your plugin's name — one plugin can never read or write another's keys. State is
JSON-serializable and lives in Shinobi's SQLite database, so it inherits the
automatic pre-migration backup and `shinobi sync` replication and works behind
the stateless remote `/mcp` endpoint.

```ts
interface PluginStateStore {
  get<T>(key: string): T | null;            // null if absent or unparseable
  set(key: string, value: unknown): void;   // JSON-serialized
  delete(key: string): void;
  update<T>(key: string, mutator: (current: T | null) => T): T; // atomic
}
```

Prefer `update` for read-modify-write so concurrent async handlers cannot
clobber each other — it runs the mutator inside a single SQLite transaction:

```js
export default function register(registry) {
  registry.registerTool({
    name: 'plugin_counter_bump',
    description: 'Increment a persistent counter',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => {
      const next = registry.state.update('count', (cur) => (cur ?? 0) + 1);
      return { count: next };
    },
  });
}
```

A corrupt or absent value reads back as `null`, so a damaged blob degrades to
"no state" instead of crashing the host. A full reference plugin built on this
store lives in the `shinobi-plugin-example` repository.

### Testing a plugin in-process

`createInProcessRegistry(pluginName, api?, { send? })` (from
`src/services/plugins/registry.ts`) gives you a registry that collects tools,
pages and schedules locally and exposes real, scoped `registry.state`, plus
helpers — handy for unit tests and smoke harnesses without touching the global
MCP tool registry:

- `call(name, args)` runs a tool.
- `runSchedule(id)` fires a schedule now.
- `saveSettings(values)` enters settings as the owner would on the Plugins page.
- `send` replaces web push delivery, so a test can capture what `notify` sent;
  `runPushAction(token)` then presses one of its buttons by token.
- `registry.themes` offers only the plugin's own themes; the selected theme
  is stored in the test's database as on a server.
- `renderTile()` renders the plugin's Today tile as the dashboard would, or `null`.

## Settings (`registry.registerSettings`)

What a plugin needs to reach the thing it drives (an address, an account, a
password, an API key) is a setting of that plugin. Declare the settings while
registering; the owner enters them on the dashboard's **Plugins** page (the
sliders button next to the plugin), and the plugin reads them when a tool runs:

```js
export default function register(registry) {
  registry.registerSettings([
    { key: 'url', label: 'Address', kind: 'url', required: true, placeholder: 'http://192.0.2.10:3000' },
    { key: 'user', label: 'User', default: 'admin' },
    { key: 'password', label: 'Password', secret: true, required: true },
  ]);
  registry.registerTool({
    name: 'plugin_gate_status',
    description: 'Is the gate open?',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => {
      const url = registry.settings.require('url');
      const auth = `${registry.settings.get('user')}:${registry.settings.require('password')}`;
      const res = await fetch(`${url}/status`, { headers: { Authorization: `Basic ${btoa(auth)}` } });
      return await res.json();
    },
  });
}
```

| Field | Meaning |
| --- | --- |
| `key` | What the plugin reads it by: lowercase letters, digits and `_`. |
| `label`, `description`, `placeholder` | What the form shows. |
| `kind` | `text` (default), `url` (http or https), `number`, `boolean`, `select` with `options: [{ value, label }]`. |
| `secret` | A password or a key (text or url only): stored sealed, never shown or sent back once saved. |
| `required` | The plugin cannot work without it; the Plugins page marks the plugin "needs settings". |
| `default` | Used while nothing is entered (not for a secret). |

- `registry.settings.get(key)` returns what the owner entered, else the
  default, else `null`. `registry.settings.require(key)` throws instead of
  returning `null`, with a message that tells the user where to enter the
  value; a tool can let that error reach the agent as it is.
- Read the settings in the handler, not once in `register`: a value saved on
  the Plugins page applies to the next call, without a restart.
- A plugin only reads its settings; only the owner changes them, from the
  dashboard (an agent token cannot). Values are checked against the
  declaration when they are saved: a wrong address or a number that is not
  one is refused with the setting's label.
- They belong to the plugin: removing the plugin deletes them, and they never
  go into Shinobi's own settings file. A secret is sealed with the key in
  `<config dir>/secret.key`, so the database and a `shinobi sync` snapshot of
  it do not hold it readable; a database restored without that key asks for
  the secret again.
- `registerSettings` may be called once. A plugin written for older hosts
  checks `typeof registry.registerSettings` first.

Do not read passwords and keys from `process.env`: that is Shinobi's own
configuration, and the owner would have to set it on the server and restart.

## Dashboard pages (`registry.registerPage`)

A plugin can add a page to the dashboard. It shows up in the dock at the
bottom of every page, at `/apps/<id>`. The page is **data, not code**: `render()` returns a
list of blocks and the dashboard draws them. Plugins never ship UI code, so a
page cannot run script in the dashboard, and a single-file plugin stays a
single file.

A plugin does not choose its place: the apps come in the order their
plugins were installed, until the owner sets another with the arrows on
Settings → Modules (`order` is no longer read). A plugin with several pages
lists them in the order it registers them.

```js
export default function register(registry) {
  registry.registerTool({ name: 'plugin_music_control', /* … */ });

  if (typeof registry.registerPage === 'function') {   // hosts older than 0.4.0 lack it
    registry.registerPage({
      id: 'music',            // /apps/music — lowercase, digits, dashes; unique across plugins
      title: 'Music',
      icon: 'music',          // music | shield | dumbbell | swords | home | chart | list | package | palette
      render: async () => ({
        refreshSeconds: 5,    // optional auto-refresh while the page is open (min 2)
        blocks: [
          { type: 'stats', items: [{ label: 'Now playing', value: 'Kashmir', hint: 'Led Zeppelin' }] },
          { type: 'actions', buttons: [
            { label: 'Next', tool: 'plugin_music_control', args: { action: 'next' }, variant: 'primary' },
          ] },
        ],
      }),
    });
  }
}
```

`render` may return the blocks array directly, or `{ blocks, refreshSeconds }`.

| Block | Fields |
| --- | --- |
| `heading` | `text` |
| `text` | `text`, `tone?` |
| `stats` | `items: [{ label, value, hint?, tone? }]` |
| `table` | `columns: string[]`, `rows: string[][]`, `empty?` |
| `list` | `items: [{ title, subtitle?, badge?, tone? }]`, `empty?` |
| `progress` | `label`, `value`, `max`, `hint?` |
| `actions` | `buttons: [{ label, tool, args?, confirm?, variant? }]` |
| `input` | `tool`, `arg`, `button`, `label?`, `placeholder?`, `args?`, `maxLength?` (≤ 2000, default 500): a text field whose submit calls `tool` with `{ ...args, [arg]: <typed text> }` |
| `chart` | `labels: string[]` (≤ 90), `series: [{ name, values }]` (≤ 4; one number per label, `null` = gap), `kind?` (`line` default, or `bar`), `title?`, `unit?` |
| `figure` | `svg` (a complete `<svg>…</svg>` document, ≤ 100 kB), `alt?`, `title?`, `caption?`, `bullets?: string[]` (≤ 8), `size?` (`sm`, `md` default, `lg`), `collapsed?` (needs `title`; click to open) — 0.13.0+; `video?` (a YouTube link, below) — 0.14.0+ |
| `form` | `tool`, `fields` (≤ 30), `button?` (default `Save`), `title?`, `args?`: one submit calls `tool` with `{ ...args, <name>: <value>, … }` — 0.13.0+ |
| `divider` | — |

`tone` is one of `default`, `muted`, `ok`, `warn`, `error`. Button `variant`
is `default`, `primary` or `danger`. A button with `confirm` asks first.

**Figures.** The SVG is drawn as an image (`<img>` from a data URI), so CSS or
SMIL animation inside it plays, but nothing in it can run script or load a
resource. Make it self-contained: no `<script>`, event handlers
(`onload=`…), `<foreignObject>`, `<image>`, or `href`/`url()` pointing outside
the document (`#id` references are fine). A figure that breaks these rules is
dropped, not repaired. The `xmlns` attribute is added if missing. Respect
`@media (prefers-reduced-motion: reduce)` inside the SVG if it animates.

`video` adds a "Watch video" link under the figure that opens in a new tab,
for a how-to when a drawing is not enough. Only `https://` URLs on
`www.youtube.com`, `youtube.com`, `m.youtube.com` or `youtu.be` (no
credentials, no port) are kept; any other value is dropped, so a page cannot
link to an arbitrary site. A search URL
(`https://www.youtube.com/results?search_query=…`) never goes stale the way a
single video can.

**Form fields.** Each field is `{ name, label, kind, value?, placeholder?, hint?, required? }`
plus, per kind:

| `kind` | Extra fields | Sent as |
| --- | --- | --- |
| `text`, `textarea` | `maxLength?` (≤ 2000) | string (trimmed) |
| `number` | `min?`, `max?`, `step?`, `unit?` | number |
| `slider` | `min?` (0), `max?` (10), `step?`, `unit?` | number |
| `select` | `options: [{ value, label }]` or plain strings | string |
| `toggle` | `placeholder?` (the checkbox text) | boolean |

`name` must be a plain identifier and unique in the form. Empty optional
fields are left out of the call; the submit button stays disabled while a
`required` field is empty. Validate the values in the tool anyway — the form
is a convenience, not a guarantee. `value` sets the initial value; when a
re-render sends different values the form shows them.

**Colours.** A page has no colours of its own: every page is drawn in the
dashboard's theme, which the owner chooses ([Dashboard themes](#dashboard-themes-registryregisterthemes)).
The `theme` field of earlier hosts is no longer read; a plugin that still
passes it keeps working.

**Rules the host enforces:**
- Everything is plain text, with lengths and counts capped. Unknown block types
  and malformed fields are dropped.
- A button may only call a tool registered by **the same plugin**. Buttons
  aimed at core tools or at other plugins' tools are removed. The action
  endpoint refuses them too.
- `render` and button tools time out after 10 s. A `render` that throws shows
  its error message on the page instead of breaking the dashboard.
- After a button press the page is re-rendered, so the new state shows at once.

Pages are served by the process that loads plugins and has a dashboard:
`shinobi serve` (the Docker image runs it), or `shinobi dashboard` with
`SHINOBI_MCP_HTTP=on`. The endpoints are
`GET /api/plugin-pages`, `GET /api/plugin-pages/:id` and
`POST /api/plugin-pages/:id/action` (`{ tool, args }`), all behind dashboard
auth. The in-process test registry (`createInProcessRegistry`) collects pages
in a `pages` map, so a plugin's `render` can be unit-tested.

## Scheduled jobs (`registry.schedule`)

A plugin can run code on a cron schedule — a morning summary, a reminder check
every minute, a nightly sync. Nothing needs to be asked of Claude for it to
happen.

```js
export default function register(registry) {
  if (typeof registry.schedule === 'function') {   // hosts older than 0.7.0 lack it
    registry.schedule({
      id: 'morning-brief',       // unique within the plugin: lowercase, digits, - and _
      cron: '0 8 * * 1-5',       // minute hour day-of-month month day-of-week
      timezone: 'Europe/Berlin', // optional IANA zone; defaults to the host's
      run: async (api) => {
        const open = api.listSubtasks({ status: 'todo' }).length;
        await registry.notify({ title: 'Good morning', body: `${open} open tasks` });
      },
    });
  }
}
```

The cron fields accept `*`, numbers, ranges `a-b`, steps `*/n` and `a-b/n`, and
comma lists. Day-of-week is 0–7, where 0 and 7 are both Sunday. When both
day-of-month and day-of-week are restricted, either one matching is enough.

**Rules the host enforces:**
- Schedules tick only in the long-lived process: `shinobi serve` (the Docker
  image runs it), or `shinobi dashboard` with `SHINOBI_MCP_HTTP=on`. A stdio MCP session loads the
  plugin and registers the schedule, but never runs it, so opening ten
  sessions does not run a job ten times.
- Each minute slot runs **at most once**: it is claimed in the database before
  `run` starts, which also holds across a restart within the same minute.
- Missed slots are not replayed. If the host was down at 08:00, the 08:00 run
  is skipped. A job that must not miss anything (e.g. reminders) should tick
  often and compare stored due times with "now" rather than rely on one slot.
- `run` times out after 50 s. A throwing `run` is logged and recorded; it never
  stops other schedules.
- A Docker container runs in UTC unless you set `TZ`. Pass `timezone` so
  `0 8 * * *` means 08:00 where you are.

## Push notifications (`registry.notify`)

A plugin can push a notification to every device subscribed under **Push
notifications** in the dashboard.
Up to two buttons can call the plugin's own tools when pressed — no need to
open the dashboard.

```js
const result = await registry.notify({
  title: 'Call the bank',
  body: 'Reminder from 09:00',
  url: '/apps/reminders',          // optional: opened when the notification is tapped
  tag: 'reminder-17',              // optional: same tag replaces the previous one
  actions: [                       // optional, at most 2
    { label: 'Done', tool: 'plugin_reminders_done', args: { id: 17 } },
    { label: 'Snooze 1h', tool: 'plugin_reminders_snooze', args: { id: 17, minutes: 60 } },
  ],
});
// result: { total, succeeded, failed, pruned_endpoints, error }
```

**Rules the host enforces:**
- A button may only call a tool registered by **the same plugin**; anything
  else throws at `notify` time.
- Each button carries an unguessable one-time token. The device sends back
  only the token (`POST /api/plugin-actions/:token`, behind dashboard auth),
  and the server runs the mapped tool with its stored `args`.
- Pressing one button retires every button of that notification, so "Done"
  and "Snooze" on one reminder can never both run. Buttons expire after 7 days.
- `title` is capped at 120 characters, `body` at 1000, button labels at 40.
  `url` must be a same-origin path starting with `/`.
- Delivery failures never throw; they are reported in `result`. Invalid input
  throws.
- `notify` works from any process — a tool handler in a stdio session or a
  schedule in the dashboard.

## Morning brief (`registry.brief`)

Every morning the server pushes one short brief: problems from
`system_status`, then each plugin's section, then backups and stalled
projects. A plugin adds its own lines:

```js
if (typeof registry.brief === 'function') {
  registry.brief({
    id: 'today',
    render: () => {
      const due = todaysReminders();
      return due.length ? `🔔 Today: ${due.map((r) => `${r.time} ${r.text}`).join(', ')}` : null;
    },
  });
}
```

- `render` returns a string (newlines allowed) or an array of lines. Return
  `null` or `''` to stay out of today's brief.
- Plain text only: at most 6 lines per section, 200 characters per line. A
  render that throws or takes longer than 5 s shows as "(Name: not available)".
- A switched-off module drops out of the brief.
- The brief is not the Today screen: a plugin that wants a tile there
  registers one with `registry.tile` (below).
- The time is `SHINOBI_BRIEF_CRON` (default `45 7 * * *`, `off` disables) in
  `SHINOBI_TIMEZONE`. The `morning_brief` tool previews it, and pushes it now
  with `send: true`.
- In tests, `createInProcessRegistry(...).briefs` holds the registered sections.

## A tile on the Today screen (`registry.tile`)

The dashboard's start page, Today, shows one tile per plugin that registered
one, in the owner's order of the apps. The tile is data, like a page: the
dashboard draws it in the theme's look.

```js
if (typeof registry.tile === 'function') {
  registry.tile({
    render: async () => {
      const s = await stats();
      if (!s) return null; // not configured: no tile
      return {
        value: s.blocked.toLocaleString('en'), // the big figure
        unit: 'blocked',
        caption: 'last 24 h',                   // small, top right
        lines: [`${s.percent}% of ${s.total.toLocaleString('en')} requests`],
        bars: s.blockedPerHour,                 // a small bar chart, the last bar highlighted
        tone: s.paused ? 'warn' : undefined,    // colours the figure: ok | warn | danger
      };
    },
  });
}
```

- Fields: `value` (at most 24 characters), `unit`, `caption` (40 each),
  `lines` (4 lines of 120), `bars` (48 non-negative numbers),
  `progress: { value, max }` (ten segments), `tone`. Anything longer is cut,
  anything else is dropped; a tile with nothing to draw is not shown.
- `render` runs each time Today opens, every plugin's at once, with a 3 s
  timeout. A tile that throws, runs late or returns `null` is not shown; a
  switched-off module shows none. Keep it to what the plugin already has or
  one quick call.
- One tile per plugin: a second `registry.tile` throws. The tile links to the
  plugin's first page.
- `GET /api/today/tiles` returns `{ tiles: [{ plugin, module, page, icon, tile }] }`.
- In tests, `createInProcessRegistry(...).renderTile()` renders the tile as
  Today would (cut to size), or `null`.

## Dashboard themes (`registry.registerThemes`)

The dashboard's colours are a theme: sixteen colours, one for each colour
the dashboard draws with. A theme is data, never CSS. Plugins offer themes,
the owner picks one (the bundled Themes plugin, or
`PUT /api/themes/selected`), and every page follows it.

```js
if (typeof registry.registerThemes === 'function') {   // hosts older than 0.27.0 lack it
  registry.registerThemes(() => [
    {
      id: 'midnight',            // lowercase letters, digits, dashes; starts with a letter; ≤ 40
      name: 'Midnight',          // ≤ 40 characters
      description: 'Indigo and violet',   // optional, ≤ 200
      tokens: {
        bg: '#03040a', panel: '#0a0d1a', 'panel-2': '#101428',
        border: '#1d2340', 'border-2': '#2c3560',
        text: '#eef0ff', 'text-muted': '#a0a8d0', 'text-subtle': '#a0a8d0', 'text-dim': '#4a5280',
        accent: '#8ea2ff', 'accent-2': '#c08cff', 'accent-3': '#6fd6ff',
        success: '#5ee6a0', warning: '#ffb020', danger: '#ff4d6d', orange: '#ff9a5c',
      },
    },
  ]);
}
```

| Token | Used for |
| --- | --- |
| `bg` | page background, the darkest colour |
| `panel`, `panel-2` | cards, and raised parts of a card (hover, inputs) |
| `border`, `border-2` | lines, and stronger lines (focused fields) |
| `text` | main text, the lightest colour |
| `text-muted`, `text-subtle` | secondary text |
| `text-dim` | hints, disabled text |
| `accent`, `accent-2`, `accent-3` | the theme colour (links, the active item, glow) and the two next to it in gradients |
| `success`, `warning`, `danger`, `orange` | states, and chart colours |

**Every theme is checked** before it is offered (`registry.themes.check`
runs the same check):

- all sixteen tokens are there, each written `#rrggbb` (tokens the host does
  not know are dropped);
- it is dark: `bg` darker than `text` (light themes are not supported);
- contrast (WCAG relative luminance): `text` at least 7:1 on `bg`, `panel`
  and `panel-2`; `text-muted` and `text-subtle` at least 4.5:1 on those
  three; `accent`, `success`, `warning` and `danger` at least 3:1 on `bg`
  and `panel`.

A failed check names the token, the background and the ratio, e.g.
`theme 'dim': text #8c8c8c on bg #010603 has a contrast of 6.07:1, it needs at
least 7:1 (make text lighter or bg darker)`.

**Rules the host enforces:**
- The provider is called each time the themes are listed, so a theme the
  plugin saved a moment ago is offered at once. One provider per plugin:
  calling `registerThemes` twice throws.
- A provider that throws, does not return a list or takes longer than 3 s is
  skipped; an invalid theme is left out. Both are logged once, never shown
  as an error on the dashboard. `shinobi plugin check` lists them as problems.
- An id offered by two plugins is kept from the one that comes first in the
  module order.
- A switched-off module offers no themes.

**`registry.themes`** is the dashboard's theme, for tools:

| Member | What it does |
| --- | --- |
| `selected()` | The id the owner chose last, or `null`. Not checked against what is offered now. |
| `select(id)` | Makes `id` the dashboard's theme (async). Refuses an id no loaded, switched-on plugin offers, with the ids that are. |
| `list()` | `{ selected, themes }`, the same as `GET /api/themes` (async). |
| `check(def)` | Checks a theme as the host will: returns it cleaned up (colours lowercase), or throws the error above. |

The choice is stored in Shinobi's database, so the dashboard and every MCP
process see the same one. While the chosen theme is not offered (its plugin
is off or removed), the dashboard shows `shinobi`, and its built-in colours
when no plugin offers themes at all.

## Plugins bundled with Shinobi

A few plugins ship inside the Shinobi package, in `bundled-plugins/` (next
to `dist/` and `migrations/`; in the Docker image `/app/bundled-plugins`).
Today that is the Themes plugin ([plugins.md](plugins.md#the-themes-plugin)).
They are part of Shinobi and are trusted like its code:

- They load with the owner's plugins, under the name `bundled/<file name>`
  (`bundled/shinobi-plugin-themes`), with `source: 'bundled'` in
  `GET /api/plugins`. They are written like any other plugin.
- They count as installed first: on a new server they come first among the
  apps. A server that already placed its apps puts a newly bundled plugin
  after them; the arrows on Settings → Modules move it.
- They cannot be removed from the Plugins page (`DELETE /api/plugins/files/:file`
  answers 400 with the reason), but each is a module the owner can switch off.
- A file in the plugins directory with the name of a bundled plugin is not
  loaded: the bundled one is, and the Plugins page shows the file with the
  reason. Installing a file under such a name is refused.

## Modules

Every plugin is a module that the owner can switch off under **Settings &
modules → Modules**. When it is off, the plugin's tools are left out of `tools/list` and
calls to them fail with a clear message, and its pages leave the dock. Its
schedules stop firing, `notify` sends nothing (`result.error` is
`'module disabled'`), and buttons on notifications it already sent are refused.
Its themes are no longer offered. The plugin is still loaded and its
`registry.state` is kept. A plugin needs no code for this.

## Async handlers

Handlers may be async. Throw on invalid input; the MCP server catches and returns `isError: true` to the client.

```js
export default function register(registry, api) {
  registry.registerTool({
    name: 'plugin_fetch_stuff',
    description: 'Fetch from an external API',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    handler: async (args) => {
      const r = await fetch(args.url);
      if (!r.ok) throw new Error(`http ${r.status}`);
      return await r.json();
    },
  });
}
```

## One file

A plugin is loaded as one ES module file. If your source is split over
several files or uses npm packages, bundle it into a single `.mjs` before
installing it (any bundler that outputs an ES module works). Node's built-in
modules and the global `fetch` are available without bundling.

## Publishing your own catalog

A catalog lets people install and update your plugins from the dashboard's
Plugins page, with a version and a hash for each file. It is one JSON
document, served over `https://`, at most 1 MB:

```json
{
  "plugins": [
    {
      "id": "echo",
      "name": "Echo",
      "description": "Echoes its input back.",
      "url": "https://example.com/plugins/shinobi-plugin-echo.mjs",
      "version": "1.1.0",
      "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | Shown on the Plugins page. |
| `url` | yes | Where the single `.mjs` or `.js` file is served, over `https://`. The file name at the end of the address becomes the plugin's file name (letters, digits, `.`, `_`, `-`). |
| `id` | no | A stable identifier; the file name when left out. |
| `description` | no | One line shown under the name. |
| `version` | no | Up to 40 characters: letters, digits, `.`, `+`, `-`. Shown as the offered version, and in an update as `1.0.0 → 1.1.0`. |
| `sha256` | no | 64 hexadecimal characters: the SHA-256 of the exact bytes `url` serves. |

An entry without `name` or `url`, or with an address Shinobi would not
install from, is left out of the list. A `version` or `sha256` that does not
have the form above is treated as not given.

With `sha256`, Shinobi installs the file only when the download has exactly
that hash, and it offers an update when the hash in the catalog differs from
the hash of the installed file, without downloading anything. Without it,
the file is installed as served and an update is found by downloading and
comparing.

**Hash the bytes that are served, not your working copy.** A checkout on
Windows can hold the file with CRLF line endings while the address serves
LF, and the two have different hashes. Keep plugin files with LF line
endings (in git: a `.gitattributes` line such as `*.mjs text eol=lf`) and
take the hash from the published address:

```sh
curl -fsSL https://example.com/plugins/shinobi-plugin-echo.mjs | sha256sum
```

To release a new version, publish the file, then put its `version` and
`sha256` into the catalog. Until both are in place (and until the hosting's
cache has caught up), an install is refused with "does not match the
catalog", and nothing is written on the server that tried.

A server uses your catalog when its `SHINOBI_PLUGIN_CATALOG_URL` is set to
the catalog's address. A server reads one catalog.

## Verifying a plugin loaded

With `shinobi serve` running, open **Plugins** in the dashboard: under
**Loaded at last startup** every plugin found is listed with its registered
tools and any load error. **Settings & modules → Modules** switches each
plugin on or off. In a stdio session the process writes load errors to its
standard error, and the plugin's tools appear in the client's tool list.

## Failure modes

- **No default export** — the plugin file loads but contributes nothing; Dashboard → Plugins shows `error: "no default/register export"`.
- **Throwing register** — the plugin's tools are not registered; the throw is captured to `error`.
- **Name collision** — registration throws synchronously; shown in Dashboard → Plugins.
- **A schema that says less than you mean** — accepted at registration; only what the schema states is checked at call time (see "The input schema is enforced").

Plugins do not impede built-in tool availability — a broken plugin leaves the built-ins intact.
