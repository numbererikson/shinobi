// Screenshots of the demo dashboard for the studio, at 1280x720 CSS px and
// scale 1.5 (1920x1080 images); the approval on a phone-sized view.
import { join } from 'node:path';
import { sleep } from './lib/cdp.mjs';

export async function shootAll({ chrome, base, tool, project, dir }) {
  const page = await chrome.newPage();
  // [file, page, height, scale]; dashboard-dead-ends is the README's picture (docs/img/).
  const shots = [
    ['today', '/', 720, 1.5],
    ['dead-ends-tall', `/projects/${project}/dead-ends`, 1240, 1.5],
    ['board', `/projects/${project}`, 720, 1.5],
    ['learned', '/learned', 720, 1.5],
    ['plugins', '/plugins', 720, 1.5],
    ['app-the-system', '/apps/the-system', 720, 1.5],
    ['dashboard-dead-ends', `/projects/${project}/dead-ends`, 720, 1],
  ];
  for (const [name, path, height, scale] of shots) {
    await page.viewport(1280, height, false, scale);
    await page.goto(base + path, 3000);
    await page.shot(join(dir, `${name}.png`));
  }

  // A real approval: the agent asks, the owner presses Approve on the phone view.
  const answered = tool('request_approval', { prompt: 'Deploy the billing migration to production?', options: ['Approve', 'Not yet'],
    project_id: project, session_id: 'session-e20d-demo', timeout_seconds: 200 });
  await sleep(1500);
  await page.viewport(390, 844, true, 2);
  await page.goto(`${base}/approvals`, 3000);
  await page.shot(join(dir, 'phone-approval-pending.png'));
  const at = await page.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Approve');
    if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!at) throw new Error('no Approve button on /approvals');
  await page.click(at.x, at.y);
  await sleep(2500);
  await page.shot(join(dir, 'phone-approval-answered.png'));
  const result = await answered;
  if (result.response_value !== 'Approve') throw new Error(`the approval came back as ${JSON.stringify(result)}`);
  if (page.problems.length) throw new Error(`the dashboard reported: ${page.problems.join('; ')}`);
}
