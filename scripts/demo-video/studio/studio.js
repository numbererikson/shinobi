// Shinobi demo video: scenes drawn on a 1920x1080 canvas from real screenshots of a demo server,
// recorded by MediaRecorder (H.264 MP4). ?lang=hr|en chooses the captions; run.mjs serves the
// screenshots under img/ and what the demo server answered in facts.json.
'use strict';
const W = 1920, H = 1080, FPS = 30;
const LANG = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'hr';
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const F = "'Segoe UI', system-ui, sans-serif";
const M = "'Cascadia Mono', Consolas, monospace";
// The dashboard's default theme (Shinobi, the green terminal HUD).
const C = { bg0: '#010603', bg1: '#06140d', text: '#e4ffef', muted: '#8fbfa2', dim: '#5d8a70', accent: '#39ff88', warm: '#ffb020',
  red: '#ff4d6d', green: '#b6ff3b', card: '#06140d', card2: '#0a1d13', line: '#1f5236', user: '#0d3b24' };

let TXT = null; // built by buildText() from facts.json once it is loaded

// facts.json is written by run.mjs: what the demo server answered while recording, and the counts in stats.json.
function buildText(f) {
  const hr = LANG === 'hr';
  const num = (n) => n.toLocaleString(hr ? 'hr-HR' : 'en-GB');
  const de = f.deadEnd;
  const dep = de.dependency ? `  ·  ${de.dependency}` : '';
  const score = f.score[LANG].toFixed(2);
  const trainingHr = { recovery: 'Dan oporavka', gate: 'Dan provjere snage' }[f.training.type] ?? 'Današnji trening';
  const trainingEn = { recovery: 'Recovery day', gate: 'Gate day: a strength test' }[f.training.type] ?? "Today's training";
  const due = new Date(f.reminder.due);
  const part = (locale, opts) => new Intl.DateTimeFormat(locale, { ...opts, timeZone: f.timeZone }).format(due).replace(/\.$/, '');
  const time = (locale) => part(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const dueHr = `${part('hr-HR', { weekday: 'long' })} ${part('hr-HR', { day: 'numeric' })}. ${part('hr-HR', { month: 'numeric' })}. u ${time('hr-HR')}`;
  const dueEn = `${part('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} at ${time('en-GB')}`;
  const s = f.stats;
  const common = { deTitle: de.attempted, deReason: de.failure };
  if (hr) return { ...common,
    intro1: 'Jedan mozak za vaše AI agente.', intro2: 'Jedan razgovor za sve vaše alate.',
    s1: 'Agent krene ponoviti staru grešku. Shinobi ga zaustavi.',
    s1sub: 'Zapis je na engleskom, pitanje na hrvatskom: Shinobi traži po smislu.',
    query: f.query.hr,
    tried: de.neverRetry ? 'VEĆ POKUŠANO · NIKAD PONOVNO' : 'VEĆ POKUŠANO', meta: `${de.files[0]}${dep}  ·  podudaranje po smislu ${score.replace('.', ',')}`,
    reply: 'Neću to ponavljati. PDF ide u red poslova, kako kaže odluka projekta.',
    s0: 'Danas: što agenti rade, projekt u fokusu i zadnja slijepa ulica.',
    s2: 'Svaki neuspjeli pokušaj ostaje zapisan: što, zašto i koje datoteke.',
    s3: 'Zadaci i odluke koje dijele sve sesije i svi vaši uređaji.',
    s4: 'Agent na kraju sesije predloži što je naučio. Sljedeća sesija to provjeri u kodu.',
    s5: 'Agent pita, vi odgovorite s mobitela.', s5a: 'request_approval', s5b: 'Čeka vaš odgovor…', s5c: 'Odobreno. Agent nastavlja.',
    s6: 'Jedan razgovor za sve alate. Za svaki alat jedan plugin.',
    s6label: 'Primjer razgovora s Claudeom · odgovori su stvarni, iz demo servera',
    u1: 'Što danas treniram?', a1: `${trainingHr}: ${f.training.exercises} vježbi.`,
    u2: 'Podsjeti me u subotu u 9 da produžim domenu.', a2: `Dogovoreno: ${dueHr}.`,
    tools: `${f.plugins} plugina · ${f.pluginTools} alata`,
    s7: 'Trebate novi alat? Agent napiše plugin, a vi ga instalirate kad vidite kod.',
    s8: 'Iz autorove svakodnevne upotrebe', n1: num(s.projects), l1: 'projekta', n2: num(s.tasks), l2: 'zadataka',
    n3: `${num(s.auditDone)} / ${num(s.auditTasks)}`, l3: 'zadatka jedne revizije zatvorili su agenti',
    out1: 'Open source · MIT · na vašem računalu ili serveru', url: 'shinobi-apps.hr/shinobi',
  };
  return { ...common,
    intro1: 'One brain for your AI agents.', intro2: 'One conversation for every tool.',
    s1: 'Your agent is about to repeat an old mistake. Shinobi stops it.',
    s1sub: 'Worded differently? Shinobi searches by meaning, in any language.',
    query: f.query.en,
    tried: de.neverRetry ? 'ALREADY TRIED · NEVER RETRY' : 'ALREADY TRIED', meta: `${de.files[0]}${dep}  ·  match by meaning ${score}`,
    reply: 'Not repeating that. Rendering goes to the worker queue, as the project decided.',
    s0: 'Today: what your agents are doing, the project in focus, the last dead end.',
    s2: 'Every failed approach stays on record: what, why, and which files.',
    s3: 'Tasks and decisions shared by every session and every device you use.',
    s4: 'At the end of a session the agent proposes what it learned. The next session checks it against the code.',
    s5: 'Your agent asks. You answer from your phone.', s5a: 'request_approval', s5b: 'Waiting for your answer…', s5c: 'Approved. The agent carries on.',
    s6: 'One conversation for every tool. One plugin per tool.',
    s6label: 'Example conversation with Claude · real answers from a demo server',
    u1: 'What am I training today?', a1: `${trainingEn}: ${f.training.exercises} exercises.`,
    u2: 'Remind me on Saturday at 9 to renew the domain.', a2: `Done: ${dueEn}.`,
    tools: `${f.plugins} plugins · ${f.pluginTools} tools`,
    s7: 'Need a new tool? Your agent writes the plugin. You install it after reading the code.',
    s8: "From the author's daily use", n1: num(s.projects), l1: 'projects', n2: num(s.tasks), l2: 'tasks',
    n3: `${num(s.auditDone)} / ${num(s.auditTasks)}`, l3: 'tasks of one audit closed by agents',
    out1: 'Open source · MIT · on your computer or your server', url: 'shinobi-apps.com/shinobi',
  };
}

// ---------- helpers ----------
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const prog = (t, a, b) => clamp((t - a) / (b - a));
const eio = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const eo = t => 1 - Math.pow(1 - t, 3);
const lerp = (a, b, t) => a + (b - a) * t;
const lerpRect = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });

const IMG = {};
const NAMES = ['today', 'dead-ends-tall', 'board', 'learned', 'plugins', 'app-the-system', 'phone-approval-pending', 'phone-approval-answered'];
window.__ready = fetch('facts.json').then(r => r.json()).then(f => { TXT = buildText(f); })
  .then(() => Promise.all(NAMES.map(n => new Promise((res, rej) => { const i = new Image(); i.onload = () => { IMG[n] = i; res(); }; i.onerror = rej; i.src = 'img/' + n + '.png'; }))))
  .then(() => document.fonts.ready).then(() => true);

function wrap(text, maxW) {
  const words = text.split(' '); const lines = []; let line = '';
  for (const w of words) { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t; }
  if (line) lines.push(line); return lines;
}
function text(str, x, y, font, color, align = 'left', alpha = 1) {
  ctx.save(); ctx.globalAlpha *= alpha; ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'alphabetic'; ctx.fillText(str, x, y); ctx.restore();
}
function rrect(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

function background(t) {
  const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, C.bg0); g.addColorStop(1, C.bg1);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const gx = W * (0.75 + 0.08 * Math.sin(t * 0.15)), gy = H * (0.2 + 0.05 * Math.cos(t * 0.12));
  const rg = ctx.createRadialGradient(gx, gy, 0, gx, gy, 900); rg.addColorStop(0, 'rgba(57,255,136,0.14)'); rg.addColorStop(1, 'rgba(57,255,136,0)');
  ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(143,191,162,0.07)';
  for (let y = 30; y < H; y += 60) for (let x = 30 + ((y / 60) % 2) * 30; x < W; x += 60) { ctx.beginPath(); ctx.arc(x, y, 1.6, 0, Math.PI * 2); ctx.fill(); }
}

function caption(title, tl, sub) {
  const a = eo(prog(tl, 0.05, 0.6)); const dy = (1 - a) * 24;
  ctx.save(); ctx.globalAlpha *= a;
  ctx.fillStyle = C.accent; rrect(120, 74 + dy, 8, 56, 4); ctx.fill();
  ctx.font = `700 50px ${F}`; const lines = wrap(title, 1660);
  lines.forEach((l, i) => text(l, 150, 118 + dy + i * 62, `700 50px ${F}`, C.text));
  if (sub) text(sub, 150, 118 + dy + lines.length * 62 + 4, `400 30px ${F}`, C.muted);
  ctx.restore();
}

// A browser-like window showing part (view) of a screenshot.
const WIN = { x: 260, y: 252, w: 1400, h: 788 };
function windowFrame(img, view, path, hl, hlAlpha) {
  const { x, y, w, h } = WIN;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 60; ctx.shadowOffsetY = 24;
  ctx.fillStyle = '#020a06'; rrect(x, y - 42, w, h + 42, 18); ctx.fill();
  ctx.restore();
  ctx.save(); rrect(x, y - 42, w, h + 42, 18); ctx.clip();
  ctx.fillStyle = '#0a1d13'; ctx.fillRect(x, y - 42, w, 42);
  ['#ef6a6a', '#f5b947', '#5fd08a'].forEach((c, i) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x + 26 + i * 22, y - 21, 6.5, 0, Math.PI * 2); ctx.fill(); });
  ctx.fillStyle = '#020a06'; rrect(x + 110, y - 33, 560, 24, 12); ctx.fill();
  text('shinobi.example.com' + path, x + 126, y - 15, `400 17px ${F}`, C.dim);
  ctx.drawImage(img, view.x, view.y, view.w, view.h, x, y, w, h);
  ctx.restore();
  ctx.save(); ctx.strokeStyle = 'rgba(57,255,136,0.22)'; ctx.lineWidth = 1.5; rrect(x, y - 42, w, h + 42, 18); ctx.stroke(); ctx.restore();
  if (hl && hlAlpha > 0) {
    const sx = w / view.w, sy = h / view.h;
    const r = { x: x + (hl.x - view.x) * sx, y: y + (hl.y - view.y) * sy, w: hl.w * sx, h: hl.h * sy };
    ctx.save(); ctx.globalAlpha *= hlAlpha; ctx.strokeStyle = C.warm; ctx.lineWidth = 4; ctx.shadowColor = C.warm; ctx.shadowBlur = 22;
    rrect(r.x - 6, r.y - 6, r.w + 12, r.h + 12, 12); ctx.stroke(); ctx.restore();
  }
  return (px, py) => ({ x: x + (px - view.x) * (w / view.w), y: y + (py - view.y) * (h / view.h) });
}

function cursor(x, y, press) {
  if (press > 0) { ctx.save(); ctx.globalAlpha = (1 - press) * 0.7; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, 14 + press * 46, 0, Math.PI * 2); ctx.stroke(); ctx.restore(); }
  ctx.save(); ctx.translate(x, y); ctx.scale(1.5, 1.5);
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 22); ctx.lineTo(6, 17); ctx.lineTo(10, 26); ctx.lineTo(14, 24); ctx.lineTo(10, 15); ctx.lineTo(17, 15); ctx.closePath();
  ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#020a06'; ctx.lineWidth = 1.6; ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 8; ctx.fill(); ctx.stroke(); ctx.restore();
}

function typed(str, tl, start, dur) { const n = Math.round(str.length * clamp((tl - start) / dur)); return str.slice(0, n); }

// ---------- scenes ----------
const SCENES = [];
let at = 0;
function scene(dur, draw) { SCENES.push({ start: at, end: at + dur, draw }); at += dur - 0.5; }

// 0: intro
scene(4.0, (tl) => {
  const a = eo(prog(tl, 0.1, 0.9));
  ctx.save(); ctx.shadowColor = 'rgba(57,255,136,0.55)'; ctx.shadowBlur = 40;
  text('Shinobi', W / 2, 470 + (1 - a) * 30, `800 150px ${F}`, C.text, 'center', a); ctx.restore();
  text(TXT.intro1, W / 2, 590, `500 48px ${F}`, C.muted, 'center', eo(prog(tl, 0.8, 1.5)));
  text(TXT.intro2, W / 2, 660, `600 48px ${F}`, C.accent, 'center', eo(prog(tl, 1.5, 2.2)));
});

// 0b: Today, the start page
scene(5.4, (tl) => {
  caption(TXT.s0, tl);
  const k = eio(prog(tl, 0.5, 4.8));
  const view = lerpRect({ x: 0, y: 0, w: 1920, h: 1080 }, { x: 0, y: 90, w: 1700, h: 956 }, k);
  windowFrame(IMG.today, view, '/', { x: 48, y: 505, w: 900, h: 400 }, eo(prog(tl, 3.4, 4.0)));
});

// 1: the agent about to repeat a failure
scene(10.6, (tl) => {
  caption(TXT.s1, tl, TXT.s1sub);
  const x = 200, y = 260, w = 1520, h = 740;
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 50; ctx.fillStyle = '#03100a'; rrect(x, y, w, h, 20); ctx.fill(); ctx.restore();
  ctx.save(); ctx.strokeStyle = 'rgba(57,255,136,0.22)'; ctx.lineWidth = 1.5; rrect(x, y, w, h, 20); ctx.stroke(); ctx.restore();
  text('agent', x + 36, y + 48, `600 22px ${M}`, C.dim);
  ctx.font = `400 30px ${M}`;
  const q = typed(TXT.query, tl, 0.7, 2.3);
  const qLines = wrap('› ' + q, w - 90);
  qLines.forEach((l, i) => text(l, x + 36, y + 110 + i * 44, `400 30px ${M}`, C.text));
  const yCall = y + 110 + qLines.length * 44 + 30;
  if (tl > 3.3) {
    const dots = tl < 4.2 ? '.'.repeat(1 + Math.floor((tl * 4) % 3)) : '';
    text('● shinobi · check_dead_ends' + dots, x + 36, yCall, `600 28px ${M}`, C.accent, 'left', eo(prog(tl, 3.3, 3.6)));
  }
  if (tl > 4.2) {
    const a = eo(prog(tl, 4.2, 4.8)); const cy = yCall + 30 + (1 - a) * 20;
    ctx.save(); ctx.globalAlpha *= a;
    ctx.fillStyle = 'rgba(239,106,106,0.10)'; rrect(x + 36, cy, w - 72, 250, 14); ctx.fill();
    ctx.strokeStyle = C.red; ctx.lineWidth = 2.5; rrect(x + 36, cy, w - 72, 250, 14); ctx.stroke();
    text(TXT.tried, x + 66, cy + 48, `700 24px ${F}`, C.red);
    text(TXT.deTitle, x + 66, cy + 104, `700 38px ${F}`, C.text);
    text(TXT.deReason, x + 66, cy + 158, `400 30px ${F}`, C.muted);
    text(TXT.meta, x + 66, cy + 212, `400 24px ${M}`, C.dim);
    ctx.restore();
    if (tl > 6.9) {
      const r = typed(TXT.reply, tl, 6.9, 1.8);
      ctx.font = `400 30px ${M}`;
      wrap('› ' + r, w - 90).forEach((l, i) => text(l, x + 36, cy + 320 + i * 44, `400 30px ${M}`, C.green));
    }
  }
});

// 2: dead ends page
scene(4.8, (tl) => {
  caption(TXT.s2, tl);
  const k = eio(prog(tl, 0.6, 3.4));
  const view = lerpRect({ x: 0, y: 0, w: 1920, h: 1080 }, { x: 24, y: 820, w: 1700, h: 956 }, k);
  windowFrame(IMG['dead-ends-tall'], view, '/projects/1/dead-ends', { x: 40, y: 1226, w: 1668, h: 122 }, eo(prog(tl, 3.2, 3.8)));
});

// 3: board
scene(4.6, (tl) => {
  caption(TXT.s3, tl);
  const k = eio(prog(tl, 0.5, 3.4));
  const view = lerpRect({ x: 0, y: 0, w: 1920, h: 1080 }, { x: 400, y: 270, w: 1440, h: 810 }, k);
  windowFrame(IMG.board, view, '/projects/1', { x: 668, y: 655, w: 585, h: 330 }, eo(prog(tl, 3.1, 3.7)));
});

// 4: learned
scene(5.2, (tl) => {
  caption(TXT.s4, tl);
  const k = eio(prog(tl, 0.6, 3.6));
  const view = lerpRect({ x: 0, y: 0, w: 1920, h: 1080 }, { x: 0, y: 110, w: 1300, h: 731 }, k);
  windowFrame(IMG.learned, view, '/learned', { x: 48, y: 332, w: 1152, h: 220 }, eo(prog(tl, 3.4, 4.0)));
});

// 5: approval on the phone
scene(6.2, (tl) => {
  caption(TXT.s5, tl);
  const sw = 372, sh = sw * 1688 / 780, px = 1180, py = 232;
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 60; ctx.fillStyle = '#05070d'; rrect(px - 16, py - 16, sw + 32, sh + 32, 56); ctx.fill(); ctx.restore();
  ctx.save(); ctx.strokeStyle = '#2b3856'; ctx.lineWidth = 3; rrect(px - 16, py - 16, sw + 32, sh + 32, 56); ctx.stroke(); ctx.restore();
  ctx.save(); rrect(px, py, sw, sh, 42); ctx.clip();
  const sTap = 3.0, swap = prog(tl, sTap + 0.25, sTap + 0.6);
  ctx.drawImage(IMG['phone-approval-pending'], px, py, sw, sh);
  if (swap > 0) { ctx.globalAlpha = swap; ctx.drawImage(IMG['phone-approval-answered'], px, py, sw, sh); }
  ctx.restore();
  // the agent's side
  const ax = 220, ay = 420;
  ctx.save(); ctx.globalAlpha *= eo(prog(tl, 0.5, 1.0));
  ctx.fillStyle = C.card; rrect(ax, ay, 760, 300, 18); ctx.fill(); ctx.strokeStyle = C.line; ctx.lineWidth = 1.5; rrect(ax, ay, 760, 300, 18); ctx.stroke();
  text('● shinobi · ' + TXT.s5a, ax + 34, ay + 60, `600 26px ${M}`, C.accent);
  text('Deploy the billing migration to production?', ax + 34, ay + 122, `600 30px ${F}`, C.text);
  const done = tl > sTap + 0.5;
  text(done ? '✓ ' + TXT.s5c : TXT.s5b, ax + 34, ay + 206, `600 30px ${F}`, done ? C.green : C.warm);
  ctx.restore();
  // finger tap on "Approve" (button centre at 76,263 CSS px = 152,526 image px)
  const bx = px + 152 * (sw / 780), by = py + 526 * (sh / 1688);
  const move = eio(prog(tl, 1.6, sTap));
  if (tl > 1.5 && tl < sTap + 0.7) cursor(lerp(px + sw + 60, bx, move), lerp(py + sh * 0.75, by, move), tl > sTap ? prog(tl, sTap, sTap + 0.5) : 0);
});

// 6: one conversation for every tool
scene(10.8, (tl) => {
  caption(TXT.s6, tl);
  const cx = 120, cy = 240, cw = 840, ch = 760;
  ctx.save(); ctx.globalAlpha *= eo(prog(tl, 0.2, 0.7));
  ctx.fillStyle = '#03100a'; rrect(cx, cy, cw, ch, 20); ctx.fill(); ctx.strokeStyle = 'rgba(57,255,136,0.22)'; ctx.lineWidth = 1.5; rrect(cx, cy, cw, ch, 20); ctx.stroke();
  text('Claude', cx + 32, cy + 50, `700 26px ${F}`, C.text); text('· Shinobi', cx + 128, cy + 50, `400 26px ${F}`, C.dim);
  ctx.restore();
  let y = cy + 100;
  const bubble = (str, who, start) => {
    if (tl < start) return;
    const a = eo(prog(tl, start, start + 0.4)); ctx.font = `400 28px ${F}`;
    const lines = wrap(str, 560); const bw = Math.max(...lines.map(l => ctx.measureText(l).width)) + 48, bh = lines.length * 40 + 30;
    const bx = who === 'user' ? cx + cw - 32 - bw : cx + 32;
    ctx.save(); ctx.globalAlpha *= a; ctx.fillStyle = who === 'user' ? C.user : C.card2; rrect(bx, y + (1 - a) * 14, bw, bh, 18); ctx.fill();
    lines.forEach((l, i) => text(l, bx + 24, y + 46 + i * 40 + (1 - a) * 14, `400 28px ${F}`, C.text)); ctx.restore();
    y += bh + 18;
  };
  const chip = (name, start) => {
    if (tl < start) return;
    const a = eo(prog(tl, start, start + 0.35)); ctx.font = `500 22px ${M}`; const w = ctx.measureText('⚙ ' + name).width + 36;
    ctx.save(); ctx.globalAlpha *= a; ctx.strokeStyle = C.accent; ctx.lineWidth = 1.5; rrect(cx + 32, y, w, 40, 20); ctx.stroke();
    text('⚙ ' + name, cx + 50, y + 28, `500 22px ${M}`, C.accent); ctx.restore(); y += 56;
  };
  bubble(TXT.u1, 'user', 0.6); chip('plugin_fitness_today', 1.4); bubble(TXT.a1, 'bot', 2.0);
  bubble(TXT.u2, 'user', 3.6); chip('plugin_remember_remind', 4.4); bubble(TXT.a2, 'bot', 5.0);
  text(TXT.s6label, cx + 32, cy + ch - 28, `400 20px ${F}`, C.dim, 'left', eo(prog(tl, 0.5, 1.0)));
  // the plugin page and the tools
  const wx = 1000, wy = 282, ww = 800, wh = 450;
  ctx.save(); ctx.globalAlpha *= eo(prog(tl, 0.4, 1.0));
  ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 50; ctx.fillStyle = '#020a06'; rrect(wx, wy - 36, ww, wh + 36, 16); ctx.fill(); ctx.shadowBlur = 0;
  ctx.save(); rrect(wx, wy - 36, ww, wh + 36, 16); ctx.clip(); ctx.fillStyle = '#0a1d13'; ctx.fillRect(wx, wy - 36, ww, 36);
  ['#ef6a6a', '#f5b947', '#5fd08a'].forEach((c, i) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(wx + 22 + i * 19, wy - 18, 5.5, 0, Math.PI * 2); ctx.fill(); });
  const k = eio(prog(tl, 0.5, 9)); const v = lerpRect({ x: 0, y: 0, w: 1920, h: 1080 }, { x: 160, y: 0, w: 1760, h: 990 }, k);
  ctx.drawImage(IMG['app-the-system'], v.x, v.y, v.w, v.h, wx, wy, ww, wh); ctx.restore(); ctx.restore();
  const names = ['Music', 'AdGuard', 'The System', 'Remember', 'Minecraft'];
  let chx = wx, chy = wy + wh + 50;
  names.forEach((n, i) => {
    const a = eo(prog(tl, 6.2 + i * 0.25, 6.6 + i * 0.25)); if (a <= 0) return;
    ctx.font = `600 26px ${F}`; const w = ctx.measureText(n).width + 44;
    if (chx + w > wx + ww) { chx = wx; chy += 64; }
    ctx.save(); ctx.globalAlpha *= a; ctx.fillStyle = C.card2; rrect(chx, chy, w, 48, 24); ctx.fill(); ctx.strokeStyle = C.line; rrect(chx, chy, w, 48, 24); ctx.stroke();
    text(n, chx + 22, chy + 33, `600 26px ${F}`, C.text); ctx.restore(); chx += w + 14;
  });
  text(TXT.tools, wx, chy + 112, `700 40px ${F}`, C.warm, 'left', eo(prog(tl, 7.6, 8.2)));
});

// 7: a plugin the agent wrote
scene(5.0, (tl) => {
  caption(TXT.s7, tl);
  const k = eio(prog(tl, 0.5, 2.8));
  const view = lerpRect({ x: 0, y: 0, w: 1920, h: 1080 }, { x: 0, y: 140, w: 1420, h: 799 }, k);
  const map = windowFrame(IMG.plugins, view, '/plugins', { x: 78, y: 362, w: 1284, h: 262 }, eo(prog(tl, 2.6, 3.1)));
  const target = map(172, 579); const m = eio(prog(tl, 2.9, 4.1));
  if (tl > 2.8) cursor(lerp(target.x + 380, target.x, m), lerp(target.y + 240, target.y, m), 0);
});

// 8: proof from daily use
scene(5.2, (tl) => {
  caption(TXT.s8, tl);
  const items = [[TXT.n1, TXT.l1], [TXT.n2, TXT.l2], [TXT.n3, TXT.l3]];
  items.forEach(([n, l], i) => {
    const a = eo(prog(tl, 0.5 + i * 0.5, 1.1 + i * 0.5)); const x = 160 + i * 560, y = 380;
    ctx.save(); ctx.globalAlpha *= a; ctx.fillStyle = C.card; rrect(x, y + (1 - a) * 30, 520, 420, 24); ctx.fill(); ctx.strokeStyle = C.line; ctx.lineWidth = 1.5; rrect(x, y + (1 - a) * 30, 520, 420, 24); ctx.stroke();
    let size = 120; ctx.font = `800 ${size}px ${F}`;
    while (ctx.measureText(n).width > 432 && size > 40) { size -= 4; ctx.font = `800 ${size}px ${F}`; }
    text(n, x + 44, y + 190 + (1 - a) * 30, `800 ${size}px ${F}`, i === 2 ? C.warm : C.text);
    ctx.font = `500 32px ${F}`; wrap(l, 440).forEach((ln, j) => text(ln, x + 44, y + 270 + j * 44 + (1 - a) * 30, `500 32px ${F}`, C.muted));
    ctx.restore();
  });
});

// 9: outro
scene(5.0, (tl) => {
  const a = eo(prog(tl, 0.1, 0.8));
  ctx.save(); ctx.shadowColor = 'rgba(57,255,136,0.55)'; ctx.shadowBlur = 40; text('Shinobi', W / 2, 400, `800 130px ${F}`, C.text, 'center', a); ctx.restore();
  text(TXT.out1, W / 2, 490, `500 38px ${F}`, C.muted, 'center', eo(prog(tl, 0.6, 1.2)));
  const b = eo(prog(tl, 1.1, 1.7));
  ctx.save(); ctx.globalAlpha *= b; ctx.fillStyle = '#03100a'; rrect(W / 2 - 470, 560, 940, 92, 16); ctx.fill(); ctx.strokeStyle = C.line; ctx.lineWidth = 1.5; rrect(W / 2 - 470, 560, 940, 92, 16); ctx.stroke(); ctx.restore();
  text('npm install -g @shinobiapps/shinobi', W / 2, 620, `500 36px ${M}`, C.green, 'center', b);
  text(TXT.url, W / 2, 760, `700 46px ${F}`, C.accent, 'center', eo(prog(tl, 1.6, 2.2)));
});

const TOTAL = SCENES[SCENES.length - 1].end;
window.__total = TOTAL;

function frame(t) {
  ctx.globalAlpha = 1; background(t);
  for (const s of SCENES) {
    if (t < s.start || t > s.end) continue;
    const a = Math.min(prog(t, s.start, s.start + 0.5), 1 - prog(t, s.end - 0.5, s.end));
    const first = s === SCENES[0], last = s === SCENES[SCENES.length - 1];
    ctx.save(); ctx.globalAlpha = (first && t < 0.5) ? 1 : (last && t > s.end - 0.5) ? 1 : a;
    s.draw(t - s.start, s.end - s.start); ctx.restore();
  }
}
window.__frame = (t) => { frame(t); return canvas.toDataURL('image/png'); };

window.__fpsTest = async (seconds) => {
  let n = 0; const t0 = performance.now();
  await new Promise(res => { function loop(now) { frame(((now - t0) / 1000) % TOTAL); n++; if (now - t0 < seconds * 1000) requestAnimationFrame(loop); else res(); } requestAnimationFrame(loop); });
  return n / seconds;
};

window.__record = async (bitrate) => {
  const stream = canvas.captureStream(FPS);
  const rec = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.640028', videoBitsPerSecond: bitrate });
  const chunks = []; rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise(r => { rec.onstop = r; });
  frame(0); rec.start(1000);
  const t0 = performance.now();
  await new Promise(res => { function loop(now) { const t = (now - t0) / 1000; frame(Math.min(t, TOTAL)); if (t < TOTAL + 0.4) requestAnimationFrame(loop); else res(); } requestAnimationFrame(loop); });
  rec.stop(); await stopped;
  window.__blob = new Blob(chunks, { type: 'video/mp4' });
  return { size: window.__blob.size, type: rec.mimeType };
};
window.__chunk = async (i, size) => {
  const buf = new Uint8Array(await window.__blob.slice(i * size, (i + 1) * size).arrayBuffer());
  let s = ''; for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(k, k + 0x8000));
  return btoa(s);
};
