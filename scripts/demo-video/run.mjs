#!/usr/bin/env node
// Record the Shinobi demo video (Croatian and English) from a throwaway
// Shinobi with invented data. See README.md in this folder.
//
//   node scripts/demo-video/run.mjs --out <dir> [--langs hr,en] [--port 18765] [--models <dir>] [--keep]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep } from './lib/cdp.mjs';
import { mcpClient } from './lib/mcp.mjs';
import { seedDemo, seedPluginData } from './seed.mjs';
import { shootAll } from './shoot.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const TIME_ZONE = 'Europe/Berlin';
const QUERIES = {
  hr: 'Generiraj PDF račune u pregledniku bez sučelja dok korisnik čeka odgovor',
  en: 'Generate invoice PDFs with a headless browser while the customer waits for the response',
};
const DEAD_END = 'Render PDFs with headless Chrome inside the request';

function args() {
  const a = process.argv.slice(2);
  const get = (name, fallback) => { const i = a.indexOf(`--${name}`); return i >= 0 ? a[i + 1] : fallback; };
  const out = get('out');
  if (!out) { console.error('usage: node scripts/demo-video/run.mjs --out <dir> [--langs hr,en] [--port 18765] [--models <dir>] [--keep]'); process.exit(2); }
  return {
    out: resolve(out),
    langs: get('langs', 'hr,en').split(','),
    port: Number(get('port', '18765')),
    models: resolve(get('models', join(tmpdir(), 'shinobi-demo-models'))),
    keep: a.includes('--keep'),
  };
}

const opt = args();
const cli = join(ROOT, 'dist', 'cli.js');
if (!existsSync(cli)) { console.error('dist/cli.js is missing: run `npm run build` first.'); process.exit(1); }
const work = mkdtempSync(join(tmpdir(), 'shinobi-demo-'));
const config = join(work, 'config');
const img = join(work, 'img');
mkdirSync(config); mkdirSync(img); mkdirSync(opt.out, { recursive: true });
const base = `http://127.0.0.1:${opt.port}`;
const log = (...m) => console.log('demo-video:', ...m);

// ---- the throwaway server: its own config dir, nothing from the user's Shinobi environment ----
let server = null;
let serverLog = null;
async function startServer() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SHINOBI_')));
  Object.assign(env, {
    SHINOBI_CONFIG_DIR: config, SHINOBI_DB_PATH: join(config, 'shinobi.db'), SHINOBI_MODELS_DIR: opt.models,
    SHINOBI_EMBED_PROVIDER: 'local', SHINOBI_BACKUP_CRON: 'off', SHINOBI_TIMEZONE: TIME_ZONE,
  });
  serverLog = openSync(join(work, 'server.log'), 'a');
  server = spawn(process.execPath, [cli, 'serve', '--port', String(opt.port)], { env, stdio: ['ignore', serverLog, serverLog] });
  for (let i = 0; i < 150; i++) {
    try { if ((await (await fetch(`${base}/health`)).json()).ok) return; } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error(`the demo server did not start (see ${join(work, 'server.log')})`);
}
async function stopServer() {
  if (!server) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
  server = null;
  closeSync(serverLog);
}

let chrome = null;
let studio = null;
try {
  await startServer();
  const { rpc, tool } = mcpClient(`${base}/mcp`);
  log('seeding invented data');
  const project = await seedDemo(tool);

  log('installing the catalog plugins');
  const { plugins: catalog } = await (await fetch(`${base}/api/plugins/catalog`)).json();
  for (const p of catalog) {
    const r = await (await fetch(`${base}/api/plugins/install-url`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: p.url }) })).json();
    if (!r.ok) throw new Error(`installing ${p.name}: ${r.error}`);
  }
  await stopServer();
  await startServer();
  const loaded = (await (await fetch(`${base}/api/plugins`)).json()).loaded;
  const broken = loaded.filter((p) => p.error);
  if (broken.length) throw new Error(`plugins failed to load: ${broken.map((p) => `${p.name}: ${p.error}`).join('; ')}`);
  const pluginTools = (await rpc('tools/list')).tools.filter((t) => t.name.startsWith('plugin_')).length;
  const pluginData = await seedPluginData(tool, TIME_ZONE);

  log(`searching the dead ends by meaning (the first run downloads the model to ${opt.models})`);
  const score = {};
  let deadEnd = null;
  for (const lang of Object.keys(QUERIES)) {
    for (let i = 0; i < 120 && score[lang] === undefined; i++) {
      const r = await tool('check_dead_ends', { approach: QUERIES[lang], project_id: project, limit: 3 });
      const m = (r.matches ?? []).find((x) => x.attempted_approach === DEAD_END && x.signals?.semantic !== undefined);
      if (m) { score[lang] = m.signals.semantic; deadEnd = m; } else await sleep(5000);
    }
    if (score[lang] === undefined) throw new Error(`check_dead_ends found no match by meaning for the ${lang} query`);
  }
  const dep = deadEnd.dependencies?.[0];
  const facts = {
    timeZone: TIME_ZONE, query: QUERIES, score,
    deadEnd: { attempted: deadEnd.attempted_approach, failure: deadEnd.failure_reason, files: deadEnd.files_involved,
      dependency: dep ? `${dep.name}@${dep.spec}` : null, neverRetry: !!deadEnd.never_retry },
    ...pluginData, plugins: catalog.length, pluginTools,
    stats: JSON.parse(readFileSync(join(HERE, 'stats.json'), 'utf8')),
  };
  writeFileSync(join(work, 'facts.json'), JSON.stringify(facts, null, 2));

  log('taking the screenshots');
  chrome = await launch(work);
  await shootAll({ chrome, base, tool, project, dir: img });
  copyFileSync(join(img, 'dashboard-dead-ends.png'), join(opt.out, 'dashboard-dead-ends.png'));

  // ---- the studio: same origin for the page, its screenshots and facts, so the canvas can be recorded ----
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.json': 'application/json' };
  studio = createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const file = p === '/facts.json' ? join(work, 'facts.json') : p.startsWith('/img/') ? join(img, p.slice(5)) : join(HERE, 'studio', p.slice(1) || 'studio.html');
    if (!file.startsWith(work) && !file.startsWith(join(HERE, 'studio'))) { res.writeHead(404); res.end(); return; }
    try { const body = readFileSync(file); res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }); res.end(body); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => studio.listen(0, '127.0.0.1', r));
  const studioUrl = `http://127.0.0.1:${studio.address().port}/studio.html`;

  for (const lang of opt.langs) {
    log(`recording ${lang} (real time, about a minute)`);
    const page = await chrome.newPage();
    await page.viewport(1920, 1080);
    await page.goto(`${studioUrl}?lang=${lang}`, 1500);
    await page.eval('window.__ready');
    const total = await page.eval('window.__total');
    const info = await page.eval('window.__record(2500000)');
    const CH = 512 * 1024, parts = [];
    for (let i = 0; i * CH < info.size; i++) parts.push(Buffer.from(await page.eval(`window.__chunk(${i}, ${CH})`), 'base64'));
    const video = join(opt.out, `demo-${lang}.mp4`);
    writeFileSync(video, Buffer.concat(parts));
    const poster = await page.eval("(() => { window.__frame(12.2); return document.getElementById('c').toDataURL('image/webp', 0.86); })()");
    writeFileSync(join(opt.out, `demo-poster-${lang}.webp`), Buffer.from(poster.split(',')[1], 'base64'));

    // The file must play and seek to its end.
    const check = await chrome.newPage();
    await check.goto(pathToFileURL(video).href, 2000);
    const duration = await check.eval(`(async () => { const v = document.querySelector('video'); if (!(v.readyState >= 1)) await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true })); return v.duration; })()`);
    if (!(Math.abs(duration - total) < 2)) throw new Error(`${video}: duration ${duration} s, expected about ${total.toFixed(1)} s`);
    log(`${video}: ${(info.size / 1e6).toFixed(1)} MB, ${duration.toFixed(1)} s`);
  }
  log(`done; facts used: ${JSON.stringify({ score, training: pluginData.training, pluginTools })}`);
} catch (err) {
  console.error('demo-video:', err.message);
  process.exitCode = 1;
} finally {
  if (studio) studio.close();
  if (chrome) await chrome.close();
  await stopServer();
  if (opt.keep) log(`kept ${work}`);
  else try { rmSync(work, { recursive: true, force: true }); } catch (err) { log(`could not remove ${work}: ${err.message}`); }
}
