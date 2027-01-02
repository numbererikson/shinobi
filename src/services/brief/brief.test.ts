import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../../lib/migrations.js';
import { closeDb } from '../../lib/db.js';
import { createApi } from '../plugins/api.js';
import { createInProcessRegistry } from '../plugins/registry.js';
import { ensureModulePositions, setModuleEnabled } from '../modules.js';
import { deletePluginState, getPluginState } from '../../models/plugin_state.js';
import { createDraft } from '../../models/decision_drafts.js';
import { logDeadEnd, markDeadEndStale, suggestDeadEnd } from '../../models/dead_ends.js';
import { createProject } from '../../models/projects.js';
import type { SafePushResult } from '../push/web-push.js';
import { BRIEF_RETRY_AFTER_MINUTES, briefCron, composeBrief, DEFAULT_BRIEF_CRON, latestBriefSlot, registerBriefSection, resetBriefSections, runBriefTick, sectionLines, type BriefRun } from './brief.js';

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-brief-'));
  process.env.SHINOBI_CONFIG_DIR = tmp;
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
});

afterAll(() => {
  resetBriefSections();
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

beforeEach(() => resetBriefSections());

describe('sectionLines', () => {
  it('accepts a string or an array, trims, drops junk and caps', () => {
    expect(sectionLines(' a \n\n b ')).toEqual(['a', 'b']);
    expect(sectionLines(['x', 3, null, 'y'])).toEqual(['x', 'y']);
    expect(sectionLines(null)).toEqual([]);
    expect(sectionLines({ text: 'no' })).toEqual([]);
    expect(sectionLines(Array.from({ length: 10 }, (_, i) => `l${i}`))).toHaveLength(6);
    expect(sectionLines('x'.repeat(500))[0]).toHaveLength(200);
  });
});

describe('composeBrief', () => {
  it('starts with the problems, then plugin sections in order, skipping switched-off modules and failed renders', async () => {
    const api = createApi();
    registerBriefSection('user/b', { id: 'later', render: () => '🔔 Today: dentist 09:00' }, api);
    registerBriefSection('user/a', { id: 'first', render: () => ['👨‍👧 Kids: quiet day'] }, api);
    // The sections follow the places of their modules (as the sidebar): a was installed before b.
    ensureModulePositions(['user/a', 'user/b']);
    registerBriefSection('user/c', { id: 'off', render: () => 'hidden' }, api);
    registerBriefSection('user/d', { id: 'broken', render: () => { throw new Error('boom'); } }, api);
    registerBriefSection('user/e', { id: 'empty', render: () => null }, api);
    setModuleEnabled('user/c', false);

    const brief = await composeBrief(new Date('2026-11-24T06:45:00Z'));
    const lines = brief.body.split('\n');
    // No push device in a fresh DB is always a problem (a freshly booted CI host may add one more).
    expect(lines[0]).toMatch(/^⚠️ \d+ problems?$/);
    expect(lines).toContain('• No device is subscribed to push notifications.');
    expect(lines.indexOf('👨‍👧 Kids: quiet day')).toBeLessThan(lines.indexOf('🔔 Today: dentist 09:00'));
    expect(brief.body).not.toContain('hidden');
    expect(brief.body).toContain('(D: not available)');
    expect(brief.title).toBe('Morning brief');
    expect(brief.ok).toBe(false);
    setModuleEnabled('user/c', true);
  });

  it('leaves out what waits for the next session to review: the owner has nothing to do about it', async () => {
    const project = createProject({ title: 'Brief learning' });
    createDraft({ project_id: project.id, summary: 'One worker per queue', rationale: 'jobs ran twice', source: 'closeout' });
    suggestDeadEnd({ project_id: project.id, attempted_approach: 'Row locks', failure_reason: 'SQLite has none', source: 'closeout' });
    const old = logDeadEnd({ project_id: project.id, attempted_approach: 'The old driver', failure_reason: 'crashes' });
    markDeadEndStale(old.id, 'Changed since this was recorded: driver ^2.0.0 → ^3.0.0 (abc).', []);
    const body = (await composeBrief()).body;
    expect(body).not.toContain('🧭');
    expect(body).not.toMatch(/keep or forget/);
    expect(body).not.toContain('♻️');
    expect(body).not.toMatch(/may no longer apply/);
  });

  it('rejects bad section definitions', () => {
    const api = createApi();
    expect(() => registerBriefSection('p', { id: 'Bad Id', render: () => '' }, api)).toThrow(/must match/);
    registerBriefSection('p', { id: 'ok', render: () => '' }, api);
    expect(() => registerBriefSection('p', { id: 'ok', render: () => '' }, api)).toThrow(/duplicate/);
  });

  it('the in-process registry collects brief sections for plugin tests', async () => {
    const { registry, briefs } = createInProcessRegistry('rem');
    registry.brief({ id: 'today', render: () => 'x' });
    expect([...briefs.keys()]).toEqual(['today']);
    expect(() => registry.brief({ id: 'today', render: () => 'y' })).toThrow(/duplicate/);
  });
});

describe('briefCron', () => {
  it('defaults to 07:45, can be switched off and ignores garbage', () => {
    expect(briefCron(undefined)?.expression).toBe(DEFAULT_BRIEF_CRON);
    expect(briefCron('off')).toBeNull();
    expect(briefCron('nope')).toBeNull();
  });
});

describe('brief scheduler: one brief per scheduled time, whatever happens around it', () => {
  const at = (iso: string) => new Date(iso);
  const result = (succeeded: number, total: number, error: string | null = null): SafePushResult => ({ total, succeeded, failed: total - succeeded, pruned_endpoints: [], error });
  let sent: string[] = [];
  const sender = (...deliveries: SafePushResult[]) => async (now: Date = new Date()) => {
    sent.push(now.toISOString().slice(0, 16));
    const delivery = deliveries.length > 1 ? deliveries.shift()! : deliveries[0]!;
    return { brief: { title: 'Morning brief', body: 'x', ok: true }, delivery };
  };

  beforeEach(() => {
    sent = [];
    deletePluginState('core/brief', 'run');
    process.env.SHINOBI_BRIEF_CRON = '45 7 * * *';
    process.env.SHINOBI_TIMEZONE = 'UTC';
  });
  afterAll(() => {
    delete process.env.SHINOBI_BRIEF_CRON;
    delete process.env.SHINOBI_TIMEZONE;
  });

  it('finds the latest scheduled minute within the look-back window', () => {
    const cron = briefCron('45 7 * * *')!;
    expect(latestBriefSlot(cron, at('2026-03-10T07:45:20Z'), 'UTC')?.toISOString()).toBe('2026-03-10T07:45:00.000Z');
    expect(latestBriefSlot(cron, at('2026-03-10T09:22:00Z'), 'UTC')?.toISOString()).toBe('2026-03-10T07:45:00.000Z');
    expect(latestBriefSlot(cron, at('2026-03-10T14:00:00Z'), 'UTC')).toBeNull(); // more than six hours ago
    expect(latestBriefSlot(cron, at('2026-03-10T07:44:59Z'), 'UTC')).toBeNull();
  });

  it('sends once at its time, not again that day, and again the next day', async () => {
    const send = sender(result(1, 1));
    expect(await runBriefTick(at('2026-03-10T07:44:30Z'), send)).toBe('idle');
    expect(await runBriefTick(at('2026-03-10T07:45:05Z'), send)).toBe('sent');
    expect(await runBriefTick(at('2026-03-10T07:45:35Z'), send)).toBe('idle');
    expect(await runBriefTick(at('2026-03-10T09:00:00Z'), send)).toBe('idle');
    expect(await runBriefTick(at('2026-03-11T07:45:05Z'), send)).toBe('sent');
    expect(sent).toEqual(['2026-03-10T07:45', '2026-03-11T07:45']);
  });

  it('a brief the server slept through is sent when it is back, once', async () => {
    const send = sender(result(1, 1));
    // Down at 07:45, restarted at 09:22: nothing was recorded for today's slot.
    expect(await runBriefTick(at('2026-03-10T09:22:10Z'), send)).toBe('sent');
    expect(await runBriefTick(at('2026-03-10T09:22:40Z'), send)).toBe('idle');
    expect(sent).toEqual(['2026-03-10T09:22']);
    expect(getPluginState<BriefRun>('core/brief', 'run')).toMatchObject({ slot: '2026-03-10T07:45', delivered: true, attempts: 1 });
  });

  it('a push that reached no device is tried again after growing pauses, then given up', async () => {
    const send = sender(result(0, 1));
    expect(await runBriefTick(at('2026-03-10T07:45:00Z'), send)).toBe('not-delivered');
    expect(await runBriefTick(at('2026-03-10T07:46:00Z'), send)).toBe('waiting');
    let t = Date.parse('2026-03-10T07:45:00Z');
    for (const pause of BRIEF_RETRY_AFTER_MINUTES) {
      t += pause * 60_000;
      expect(await runBriefTick(new Date(t - 30_000), send)).toBe('waiting');
      expect(await runBriefTick(new Date(t), send)).toBe('not-delivered');
    }
    expect(sent).toHaveLength(1 + BRIEF_RETRY_AFTER_MINUTES.length);
    expect(await runBriefTick(new Date(t + 60 * 60_000), send)).toBe('idle'); // given up for today
    expect(sent).toHaveLength(1 + BRIEF_RETRY_AFTER_MINUTES.length);
  });

  it('a retry that gets through ends the retries; a sender that throws counts as a try', async () => {
    const failing = async (): Promise<never> => {
      sent.push('threw');
      throw new Error('network down');
    };
    expect(await runBriefTick(at('2026-03-10T07:45:00Z'), failing)).toBe('not-delivered');
    expect(await runBriefTick(at('2026-03-10T07:46:00Z'), failing)).toBe('waiting');
    const send = sender(result(1, 1));
    expect(await runBriefTick(at('2026-03-10T07:47:00Z'), send)).toBe('sent');
    expect(await runBriefTick(at('2026-03-10T07:57:00Z'), send)).toBe('idle');
    expect(sent).toEqual(['threw', '2026-03-10T07:47']);
  });

  it('with no subscribed device there is nothing to repeat', async () => {
    const send = sender(result(0, 0));
    expect(await runBriefTick(at('2026-03-10T07:45:00Z'), send)).toBe('sent');
    expect(await runBriefTick(at('2026-03-10T07:55:00Z'), send)).toBe('idle');
    expect(sent).toHaveLength(1);
  });

  it('switched off means never', async () => {
    process.env.SHINOBI_BRIEF_CRON = 'off';
    expect(await runBriefTick(at('2026-03-10T07:45:00Z'), sender(result(1, 1)))).toBe('idle');
    expect(sent).toEqual([]);
  });
});
