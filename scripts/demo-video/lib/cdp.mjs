// Minimal Chrome DevTools Protocol client: one headless Chrome with its own
// profile and a random debugging port. Node 22+ (global WebSocket), no packages.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** CHROME_PATH, or the first Chrome / Edge / Chromium found in the usual places. */
export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('No Chrome found: set CHROME_PATH to a Chrome, Edge or Chromium binary.');
  return found;
}

export async function launch(workDir, extraArgs = []) {
  mkdirSync(workDir, { recursive: true });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const profile = join(workDir, `chrome-profile-${port}`);
  const proc = spawn(chromePath(), [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--autoplay-policy=no-user-gesture-required', ...extraArgs, 'about:blank',
  ], { stdio: 'ignore' });
  let version;
  for (let i = 0; i < 100 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(200); }
  }
  if (!version) { proc.kill(); throw new Error('Chrome did not start'); }
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else listeners.forEach((l) => l(m));
  });
  const send = (method, params = {}, sessionId) => new Promise((res) => {
    const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params, sessionId }));
  });

  async function newPage() {
    const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
    const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, p) => send(m, p, sessionId);
    await s('Page.enable'); await s('Runtime.enable'); await s('Network.enable');
    const problems = [];
    listeners.add((m) => {
      if (m.sessionId !== sessionId) return;
      // A confirm() or alert() would block the page, and Runtime.evaluate, for good: accept it.
      if (m.method === 'Page.javascriptDialogOpening') { s('Page.handleJavaScriptDialog', { accept: true }); return; }
      if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === 'Network.responseReceived' && m.params.response.status >= 400 && !m.params.response.url.endsWith('/favicon.ico')) problems.push(`HTTP ${m.params.response.status} ${m.params.response.url}`);
    });
    return {
      s, problems,
      async viewport(width, height, mobile = false, scale = 1) { await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile }); },
      async goto(url, wait = 2500) { await s('Page.navigate', { url }); await sleep(wait); },
      async eval(expr) {
        const r = await s('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
        return r.result.result.value;
      },
      async shot(file) { const r = await s('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(r.result.data, 'base64')); },
      async click(x, y) {
        await s('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
      },
    };
  }

  async function close() {
    try { await send('Browser.close'); } catch { /* already gone */ }
    proc.kill();
    await sleep(800);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold a file; the temp dir goes with the run */ }
  }
  return { newPage, close };
}
