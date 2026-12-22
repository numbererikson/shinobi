# GitHub integration

Shinobi can receive a repository's GitHub webhook and act on these events:

| GitHub event | What Shinobi does |
|---|---|
| **PR opened/edited** with `[SHI-N]` in title or body | Links the PR to subtask N, records `pr_opened` in the timeline, and remembers the repository for that project |
| **PR merged** | Sets the linked subtask to `done` and records it with the merge link |
| **PR closed without merging** (by a person, not a bot) | Suggests a dead end: the PR title as the approach, its body and link as evidence |
| **PR reopened** | Withdraws that suggestion if it is still waiting |
| **Push** to the default branch with a `Revert "…"` commit | Suggests a dead end per revert: the reverted commit's subject as the approach |
| **Push** to the default branch changing `package.json` / `composer.json` | Flags dead ends whose recorded dependency changed version as *may no longer apply* |
| **Push** to the default branch deleting or editing a dead end's file | Deleted: flags it as *may no longer apply*; edited: counts it (`files_changed`) |
| **PR comment** `/shinobi decision <kind>: <summary>` | Logs a decision on the project, linked to the subtask |

## Whose input counts

A valid signature proves that a delivery comes from GitHub. It says nothing
about who wrote the pull request or the comment, and on a public repository
anyone can write those. Text from GitHub ends up in front of your agents, so
Shinobi takes it only from people with write access to the repository:

- A pull request is processed only when GitHub reports its author's
  `author_association` as `OWNER`, `MEMBER` or `COLLABORATOR`. Only then does
  its `[SHI-N]` tag link it to a task, and only then can closing it suggest a
  dead end.
- A `/shinobi decision …` comment is logged only when the commenter has one
  of those associations.
- One exception: a pull request opened by Dependabot that a person closes
  without merging still becomes a suggestion.
- Pushes to the default branch need no such check: pushing there already
  requires write access.

Everything else is answered with `200` and ignored
(`ignored_untrusted_author` in the delivery's response).

## Suggested dead ends

A failure GitHub shows does not become a dead end on its own. It becomes a
**suggestion** (`status: suggested`) with its evidence. `agent_bootstrap`
hands the suggestions of a project to the next session there, which checks
each against the code and the git history and decides, with the reason:

- **Keep**: it really failed. The agent calls `review_dead_end(action:
  "confirm", id, failure_reason)`; on the dashboard it is Keep, on the
  Learned page (what waits from every project) or the project's Dead Ends
  tab. It is a dead end from then on, also for the Claude Code hooks.
- **Forget**: it was not a failure (superseded, done another way); it is
  deleted (`review_dead_end(action: "dismiss", id, reason)`, the reason
  goes to the project's timeline). Only suggestions can be dismissed; a
  confirmed dead end that stopped applying is marked obsolete with
  `update_dead_end`.

Until then a suggestion already shows in `check_dead_ends` (and the dead-end
warnings in `next_task` / `agent_bootstrap`) at half weight, marked
`suggested`; the hooks leave it out. Suggestions nobody reviews expire
after 30 days. Redelivered webhooks never suggest the same PR or commit
twice. Agents add their own: approaches listed in
`session_closeout(abandoned: [...])` become suggestions too, reviewed by the
next session the same way.

## Dead ends that may no longer apply

A dead end holds for some state of the world: "better-sqlite3 has no
prebuilt binary for Node 25" holds for better-sqlite3 11. Record what it
depends on with `log_dead_end(..., dependencies: ["better-sqlite3@^11.0.0",
"node@22"])` (also in `session_closeout` dead ends and when confirming a
suggestion); a version left out is taken from the next manifest seen.

On every push to the default branch Shinobi reads the changed manifests at
the pushed commit (npm `package.json` with its dependency kinds and
`engines.node` as `node`; Composer `composer.json` `require` / `require-dev`,
which hold `php` and `ext-*`) and compares the project's dead ends. A
different declared version flags the dead end with the change as the reason
(`stale_reason`: *better-sqlite3 ^11.0.0 → ^12.1.0*). So does deleting one of
its `files_involved`; editing one only counts (`files_changed`), since code
changes all the time.

A flagged dead end keeps warning in `check_dead_ends` at 0.7 of its weight,
and the Claude Code hooks say *may no longer apply*. Someone decides:

- **Still applies**: dashboard → Dead Ends, or `review_dead_end(action:
  "still_applies", id)`. The flag goes and the recorded versions move to the
  new ones, so the next change is measured from there.
- **Obsolete**: `review_dead_end(action: "obsolete", id, reason)` (or
  `update_dead_end`). It leaves the search; the history stays.

`agent_bootstrap` hands flagged dead ends to the next session on the project,
which checks each against the code.
Manifests of public repositories are read from raw.githubusercontent.com;
set `SHINOBI_GITHUB_TOKEN` (read access to contents) for private ones. GitHub
lists at most 20 commits per push event; files changed only in later commits
of a bigger push are not seen.

## Which project

A `[SHI-N]` tag in the PR decides it. Otherwise the repository's mapping: set
it with `update_project(project_id, repos: ["owner/name"])` (a repository
belongs to one project), or let Shinobi learn it from the first tagged PR.
Events from an unmapped repository are skipped (the delivery shows
`no project for owner/name`).

## Setup

### 1. Make Shinobi reachable from GitHub

GitHub must be able to send requests to
`https://<your address>/api/github/webhook`.

- **A server of your own** ([remote-mcp.md](remote-mcp.md)) already has a
  public address and a token. Nothing more to do.
- **A local Shinobi, for a quick try.** Without a token Shinobi answers only
  requests made on the machine itself, so a tunnel in front of it gets `403`.
  Set a token first, then start the tunnel:

  ```sh
  export SHINOBI_DASHBOARD_TOKEN="$(openssl rand -hex 24)"
  echo "$SHINOBI_DASHBOARD_TOKEN"                   # keep it: the dashboard asks for it
  shinobi dashboard
  cloudflared tunnel --url http://127.0.0.1:8765    # in another terminal
  ```

  Use the printed `https://….trycloudflare.com/api/github/webhook` as the
  payload URL. With the token set, everything except the open paths
  (`/health`, the webhook) needs the token, also on your own machine: the
  browser asks for it once. The quick-tunnel address changes on every start.

The webhook path needs no token (GitHub cannot send one). It accepts only
deliveries with a valid signature and bodies up to 5 MB.

### 2. Set the shared secret

Generate a random string:

```sh
openssl rand -hex 32
```

Set it as `SHINOBI_GITHUB_WEBHOOK_SECRET`: on the dashboard's **Settings**
page (GitHub), or as a line in the settings file `<config dir>/.env`; both
apply at once. In the Docker Compose setup you can also put it in
`shinobi.env` and run `docker compose up -d`.

Until a secret is set, the endpoint answers `503`.

### 3. Add the webhook on GitHub

Repository → Settings → Webhooks → Add webhook:

- **Payload URL**: `https://<your address>/api/github/webhook`
- **Content type**: `application/json`
- **Secret**: the string from step 2
- **Events**: select individual events:
  - Pull requests
  - Pushes
  - Issue comments
- **Active**: ✓

GitHub sends a `ping` on save. Shinobi answers `pong`, which shows as a green
check under the webhook's Recent Deliveries.

If Cloudflare Access is in front of the server, add `api/github/webhook` to
its bypass paths ([cloudflare-access.md](cloudflare-access.md)).

## Tag syntax

Any PR title or body containing `[SHI-42]` (case-insensitive) links to
subtask 42. Example PR title:

```
[SHI-42] feat: retry failed uploads
```

## Decision comment syntax

In a comment on a linked PR:

```
/shinobi decision architecture: Uploads go through a queue instead of
directly from the request. Trade-off: one more moving part, but a failed
upload no longer fails the request.
```

The first line becomes the decision's `summary`, the whole text its
`rationale` (up to 4000 characters). The decision is attached to the same
subtask and project as the PR. `<kind>` is one of `architecture`, `library`,
`pattern`, `tradeoff`, `workaround`, `other`; anything else is stored as
`other`.

## What it does not do

- Post comments back to GitHub. `SHINOBI_GITHUB_TOKEN` is used only to read
  manifests of private repositories.
- Create pull requests from subtasks.
- Follow force-pushed branches or rewritten commits.

## Inspecting linked PRs

```sh
curl http://127.0.0.1:8765/api/projects/1/pr-links
```

Returns the most recent 50 links of project 1, newest first, with `state`
(`open` / `closed` / `merged`) and timestamps. When authentication is on, add
`-H "Authorization: Bearer $SHINOBI_DASHBOARD_TOKEN"`: this is the dashboard
API, so it takes the dashboard token, not an agent token.

## Troubleshooting

Each delivery's response body (GitHub → webhook → Recent Deliveries) says
what Shinobi did with it.

- **401 invalid signature**: the secret on GitHub does not match
  `SHINOBI_GITHUB_WEBHOOK_SECRET`. Paste the same string in both places.
- **503 SHINOBI_GITHUB_WEBHOOK_SECRET not configured**: no secret is set on
  the server.
- **403**: the request came through a tunnel or proxy to a Shinobi without a
  token. See step 1.
- **`ignored_untrusted_author`**: the PR author or commenter has no write
  access to the repository (see "Whose input counts").
- **`no_tag` / `subtask_not_found`**: the PR has no `[SHI-N]` tag, or there
  is no subtask with that number.
- **`no_linked_pr`** on a decision comment: the PR was never linked with a
  `[SHI-N]` tag.
