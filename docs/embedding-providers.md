# Embedding providers

Shinobi embeds decisions, dead ends, notes and subtasks so it can search them
by meaning: `check_dead_ends` finds a past failure even when it was written in
other words (or another language), and `recall` finds related history.
Without a provider everything still works on SQLite FTS5 word search.

## Choosing a provider

`SHINOBI_EMBED_PROVIDER` picks one:

| Value | What runs | Cost | Leaves the machine |
|---|---|---|---|
| `auto` *(default)* | the first available of: ollama → local → voyage → openai | — | — |
| `local` | a small multilingual model inside Shinobi (built in) | free | no (one model download) |
| `ollama` | your Ollama server (`nomic-embed-text` by default) | free | no |
| `voyage` | Voyage AI, `VOYAGE_API_KEY` | free tier | yes |
| `openai` | OpenAI, `OPENAI_API_KEY` | paid (cents) | yes |
| `none` | nothing; word search only | free | no |

`auto` prefers what stays on your machine: an Ollama you set up on purpose,
then the built-in model, and an API only when neither is there.

## Built in (`local`)

Runs `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (more than 50
languages, 384 dimensions) with
[transformers.js](https://github.com/huggingface/transformers.js) on the CPU,
inside the Shinobi process.

- **Installed** as an optional dependency (`@huggingface/transformers`). npm
  installs it with Shinobi; where it cannot (an unusual platform), Shinobi
  runs on word search and `shinobi embed status` says so. The Docker image
  includes it, trimmed to the image's own CPU.
- **The model** (~120 MB) downloads from Hugging Face on first use into
  `<config dir>/models` (Docker: `/data/models`, so it survives upgrades).
  Override with `SHINOBI_MODELS_DIR`.
- **Cost of running it**: ~3 s to load, ~15 ms per text, ~450 MB of memory
  while loaded. Each process that embeds loads its own copy, so a laptop with
  several stdio sessions holds several. Where that matters, point the
  sessions at one remote Shinobi, use `ollama`, or `none`.

## Different words, same meaning

Scores depend on the model, so each provider brings its own cut-offs
(`check_dead_ends` match / `recall` / the Claude Code hook's warning on a
prompt): the built-in model 0.47 / 0.35 / 0.57, the others 0.55 / 0.45 /
0.65. Pass `score_threshold` to override the first two. The built-in ones
were measured on a real collection of dead ends written in two languages: a
planned approach that repeats a dead end scored 0.51–0.71, same-topic
queries with no real match up to 0.45.

Dead ends are embedded from the **approach** only: `check_dead_ends` compares
a planned approach with tried ones, and a long failure reason dilutes the
vector until it resembles everything. The failure reason stays searchable by
words. Each kind of row has a recipe version (`embedding_provider` reads e.g.
`local:…#v2` for dead ends); changing how a kind is embedded bumps it, and the
backfill redoes those rows on the next start.

## Ranking dead ends

`check_dead_ends` (and the dead-end warnings in `next_task`,
`agent_bootstrap` and `file_context`) collects candidates by meaning, by
words and by touched files, then scores each as a weighted sum of signals:

| Signal | Value | Weight |
|---|---|---|
| `semantic` | how far above the model's cut-off (0–1) | 0.6 |
| `fulltext` | FTS5 rank, 1 for the best down to 0.5 | 0.25 |
| `files` | 1 when it touched one of the given files | 0.3 |
| `recency` | 1 today, ~0.37 after a year | 0.05 |

Every match carries its `score` and `signals`, so a match found several ways
ranks first and the agent can see why it matched. Recency alone never makes a
match, and matches below 35 % of the best score are dropped: long entries on
the same general topic sit just above the cut-off for many queries and would
only crowd a strong match. The response's `mode` is `hybrid` (meaning + words + files) or
`fulltext` (no provider). The Claude Code hooks and the plugin API keep the
synchronous word + file lookup.

## Keeping embeddings complete

A stored vector records the model that made it (`embedding_provider` is
`<provider>:<model>`, e.g. `local:Xenova/paraphrase-multilingual-MiniLM-L12-v2`),
and search only compares vectors from the same model.

- **On start-up**, servers embed every row the current model has not seen:
  rows from before semantic search was on, and rows made by a previous
  provider or model. So switching provider or model needs only a restart.
  The dashboard / `serve` also loads the model right away, so the first
  search is fast; a stdio session (one process per agent session) loads it
  only when there is something to backfill, or at its first search. A lock
  file (`<config dir>/embed-backfill.lock`) keeps parallel processes from
  backfilling twice.
- **By hand**:

  ```sh
  shinobi embed status     # provider, model, and how many rows it covers
  shinobi embed backfill   # embed what is missing now
  ```

- **Failures are non-fatal**: when embedding a row fails (model download
  interrupted, Ollama down, API rate limit), the row is still written and
  stays un-embedded. A backfill stops after 5 failures in a row, and the
  server tries the whole maintenance again every 15 minutes until every row
  is embedded, so no restart is needed.
- **Downloads cannot hang**: the built-in provider gives up on a model
  download that sends no data for 60 seconds (the partial file is removed),
  then fails fast for 10 minutes before the next try, instead of downloading
  again for every row.

Tool results and dashboard responses never include the vector itself, only
`embedding_provider` and `embedding_dims`.

## Inspecting detection

```sh
curl http://127.0.0.1:8765/api/embedding/detect
```

returns what `auto` would pick (Ollama reachability and models, whether the
built-in package is installed, which API keys are present) without loading
anything. The server also logs the result when it first resolves a provider:

```
embedding auto-detect:
  ollama: reachable=false has_nomic=false (http://localhost:11434)
  local (built in): installed, model Xenova/paraphrase-multilingual-MiniLM-L12-v2
  voyage api key: absent
  openai api key: absent
  → selected: local
```

## Ollama

```sh
curl -fsSL https://ollama.com/install.sh | sh   # macOS/Linux; Windows: ollama.com/download
ollama pull nomic-embed-text
```

Restart Shinobi; `auto` picks Ollama when it is reachable and has
`nomic-embed-text`. `nomic-embed-text` is English-first; for other languages
pull a multilingual model and set `SHINOBI_EMBED_MODEL` (and
`SHINOBI_EMBED_DIMS`).

## Custom model / dimensions

```ini
SHINOBI_EMBED_MODEL=Xenova/multilingual-e5-small   # local (any transformers.js feature-extraction model)
SHINOBI_EMBED_MODEL=nomic-embed-text:v1.5          # ollama
SHINOBI_EMBED_MODEL=voyage-3                       # voyage
SHINOBI_EMBED_MODEL=text-embedding-3-large         # openai
SHINOBI_EMBED_DIMS=768                             # vector size of a custom model
SHINOBI_OLLAMA_URL=http://other-host:11434         # remote Ollama
```

A different model re-embeds existing rows in the background on the next
start. Its score cut-offs stay those of its provider; pass `score_threshold`
if the model spreads its scores differently.

## Restarts

A change to these settings takes effect when the process restarts (a new
session for a stdio client, a restart for `shinobi serve` or
`shinobi dashboard`). Each process resolves its provider once and keeps it:
detection probes the network and the built-in model holds memory, so neither
repeats per call.
