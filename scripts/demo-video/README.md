# Demo video

`run.mjs` records the 57-second demo of Shinobi that the website shows, with
Croatian and English captions. It starts a throwaway Shinobi with invented
data, takes screenshots of the dashboard in headless Chrome, draws the scenes
on a 1920×1080 canvas and records them with the browser's own `MediaRecorder`
as H.264 MP4. No video tool (ffmpeg or other) is needed.

What the video shows as an answer is what the throwaway server answered
while recording: the `check_dead_ends` match and its score, the approval
answered on the phone view, and the two plugin answers in the conversation.
Everything else is invented: the projects, tasks, decisions and dead ends in
`seed.mjs`, the fitness profile `Player1`, the address `shinobi.example.com`
in the window frames.

## Run it

```bash
npm run build
node scripts/demo-video/run.mjs --out /path/to/output
```

| Option | Default | Meaning |
|---|---|---|
| `--out <dir>` | required | Where the videos and posters are written |
| `--langs hr,en` | `hr,en` | Which caption languages to record |
| `--port <n>` | `18765` | Port of the throwaway server |
| `--models <dir>` | `<temp>/shinobi-demo-models` | Where the embedding model is kept between runs (the first run downloads about 130 MB) |
| `--keep` | off | Keep the temporary folder (server log, database, screenshots, `facts.json`) |

It needs Node 22 or newer, a Chrome, Edge or Chromium whose `MediaRecorder`
writes MP4 (set `CHROME_PATH` if it is not found), and the internet for the
plugin catalog and the first model download. It ignores every `SHINOBI_*`
variable of your environment, so it never reaches your own Shinobi. Each
language records in real time, about a minute.

For each language it writes `demo-<lang>.mp4` and `demo-poster-<lang>.webp`
(the frame with the dead end, at 12.2 s), and checks that the video plays to
its full length. The website serves them as `/shinobi/video/demo-<lang>.mp4`
and `/shinobi/images/demo-poster-<lang>.webp`; the README shows the English
poster as `docs/img/demo-poster.webp`. It also writes
`dashboard-dead-ends.png`, the README's picture of the dashboard
(`docs/img/dashboard-dead-ends.png`), from the same demo data.

## Files

| File | What it does |
|---|---|
| `run.mjs` | Starts the server, seeds it, installs the catalog plugins, runs the searches, takes the screenshots, serves the studio and records |
| `seed.mjs` | The invented data, written through Shinobi's MCP tools; the plugins' demo data |
| `shoot.mjs` | The dashboard screenshots, including a real approval pressed on the phone view |
| `studio/` | The scenes and captions (`studio.js`), drawn from the screenshots and `facts.json` |
| `stats.json` | The counts in the "from the author's daily use" scene |
| `lib/` | A minimal Chrome DevTools client and MCP client |

## The counts

`stats.json` holds numbers from the author's own Shinobi, counted on the day in
`countedAt`; they are not read from the throwaway server. To update them,
count on your instance and edit the file: `projects` and `tasks` are the number
of projects and the sum of their tasks in `list_projects` with
`include_archived`, `auditTasks` and `auditDone` the tasks of one audit
project and how many of them are done. The website's Shinobi page shows the
same numbers and changes with them.
