// Claude Code hooks → Shinobi rules and dead ends, without relying on the agent to ask.
//
// The Claude Code plugin (or a hook in the user settings) pipes each hook's
// JSON input to POST /api/hooks/claude-code (see docs/claude-code-hooks.md).
// We answer with Claude Code's hook JSON, adding context only when there is
// something to say:
//   - SessionStart: the user's global working rules (get_conventions), a
//     device that is sent notifications but shows none of them, and the plugins
//     the user wished for on the Plugins page;
//   - UserPromptSubmit: dead ends matching the task the user just described;
//   - PostToolUse (Edit/Write/MultiEdit/NotebookEdit): dead ends recorded for
//     the file just changed, once per file per session.
// Nothing relevant → empty answer, so the agent sees nothing. Every warning is
// logged as activity `dead_end_hook`, which is how usefulness gets measured.

import { recordActivity } from '../../models/activity.js';
import { checkDeadEnds, type DeadEnd } from '../../models/dead_ends.js';
import { deadEndsToWarnOf } from '../dead-ends/find.js';
import { getGlobalConventions } from '../../models/global_context.js';
import { listPluginWishes } from '../../models/plugin_wishes.js';
import { normalizeFilePath } from '../../lib/paths.js';
import { describeSilentDevice, silentDevices } from '../push/silent.js';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SEEN_TTL_MS = 12 * 60 * 60 * 1000;
const SEEN_MAX = 5000;
const seen = new Map<string, number>();

export interface ClaudeCodeHookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: { file_path?: string; notebook_path?: string };
}

export interface ClaudeCodeHookOutput {
  hookSpecificOutput: { hookEventName: string; additionalContext: string };
}

/** True the first time this session sees this key (bounded, time-limited memory). */
function firstTime(key: string, now = Date.now()): boolean {
  const at = seen.get(key);
  if (at !== undefined && now - at < SEEN_TTL_MS) return false;
  if (seen.size >= SEEN_MAX) {
    for (const [k, t] of seen) if (now - t >= SEEN_TTL_MS || seen.size >= SEEN_MAX) seen.delete(k);
  }
  seen.set(key, now);
  return true;
}

export function resetHookMemory(): void {
  seen.clear();
}

/**
 * What the user actually typed: automated text the harness injects into the
 * prompt (system reminders, background-task and PR notifications, a
 * subagent's report, a local command's output) is dropped, because its
 * boilerplate matches unrelated dead ends.
 */
export function userText(prompt: string): string {
  if (/\[SYSTEM NOTIFICATION\b/.test(prompt)) return '';
  return prompt
    .replace(/<(system-reminder|task-notification|wake|event|agent-message|local-command-stdout|local-command-stderr)\b[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<\/?[a-z][\w-]*(?:\s[^>]*)?>/gi, ' ')
    .trim();
}

/**
 * Stricter than filePathsMatch: a bare file name stored on a dead end
 * (`README.md`) only matches that exact path, not every README in every folder.
 */
function sameFile(stored: string, file: string): boolean {
  const a = normalizeFilePath(stored).toLowerCase();
  const b = file.toLowerCase();
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.includes('/') && longer.endsWith(`/${shorter}`);
}

function relativeTo(cwd: string | undefined, file: string): string {
  if (cwd && file.startsWith(cwd.endsWith('/') ? cwd : `${cwd}/`)) return file.slice(cwd.length).replace(/^\/+/, '');
  return file;
}

export function formatDeadEnds(intro: string, items: DeadEnd[]): string {
  const lines = items.map((d) => {
    const flag = `${d.never_retry ? ' [never retry]' : ''}${d.stale_at ? ` [may no longer apply: ${d.stale_reason ?? 'a dependency changed'}]` : ''}`;
    const files = d.files_involved?.length ? ` (files: ${d.files_involved.slice(0, 3).join(', ')})` : '';
    return `- dead end #${d.id}${flag}: tried "${d.attempted_approach}" — failed because: ${d.failure_reason}${files}`;
  });
  return [
    `Shinobi: ${intro}`,
    ...lines,
    'Do not repeat these unless you know what is different now. If one no longer applies, mark it with update_dead_end (obsolete + reason). ' +
      'Otherwise tell Shinobi once whether the warning was useful: update_dead_end with helped true (it changes what you do) or false (it does not fit this task).',
  ].join('\n');
}

export async function handleClaudeCodeHook(input: ClaudeCodeHookInput): Promise<ClaudeCodeHookOutput | null> {
  const event = input.hook_event_name ?? '';
  const session = input.session_id ?? 'unknown';

  if (event === 'SessionStart') {
    const parts: string[] = [];
    const { conventions } = getGlobalConventions();
    if (conventions) {
      parts.push(`Shinobi: the user's working rules for every project (follow them unless this repository's own instructions say otherwise):\n\n${conventions}`);
    }
    // A device that stopped receiving cannot be told by a notification. The
    // owner is at a keyboard now: say it here, once per incident and half day.
    const silent = silentDevices().filter((s) => firstTime(`silent-device:${s.id}:${s.unconfirmed_since ?? ''}`));
    if (silent.length > 0) {
      parts.push(
        ['Shinobi: notifications are not reaching a device. Tell the user in your next reply:', ...silent.map((s) => `- ${describeSilentDevice(s)}`)].join('\n'),
      );
    }
    // Once per wish and half day: the owner opens many sessions, for other work.
    const wishes = listPluginWishes().filter((w) => firstTime(`plugin-wish:${w.id}`));
    if (wishes.length > 0) {
      parts.push(
        [
          'Shinobi: on its Plugins page the user wished for a new plugin. Do what they ask for in this session first; then offer, in one sentence, to make it (propose_plugin, with the wish_id):',
          ...wishes.map((w) => `- wish #${w.id}: ${w.wish.replace(/\s+/g, ' ')}`),
        ].join('\n'),
      );
    }
    if (parts.length === 0) return null;
    return { hookSpecificOutput: { hookEventName: event, additionalContext: parts.join('\n\n') } };
  }

  let items: DeadEnd[] = [];
  let intro = '';
  let subject = '';

  if (event === 'UserPromptSubmit' && typeof input.prompt === 'string') {
    const text = userText(input.prompt);
    if (!text) return null;
    items = (await deadEndsToWarnOf(text)).filter((d) => firstTime(`${session}:${d.id}`));
    intro = 'past failures that look related to this task:';
    subject = text.slice(0, 120);
  } else if (event === 'PostToolUse' && EDIT_TOOLS.has(input.tool_name ?? '')) {
    const raw = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
    if (!raw) return null;
    const file = normalizeFilePath(relativeTo(input.cwd, raw));
    if (!file || !firstTime(`${session}:file:${file}`)) return null;
    items = checkDeadEnds({ approach: '', files: [file], limit: 10, confirmedOnly: true })
      .filter((d) => d.files_involved?.some((stored) => sameFile(stored, file)))
      .slice(0, 3)
      .filter((d) => firstTime(`${session}:${d.id}`));
    intro = `past failures recorded for ${file}:`;
    subject = file;
  } else {
    return null;
  }

  if (items.length === 0) return null;
  try {
    for (const d of items) {
      recordActivity({
        project_id: d.project_id,
        session_id: session,
        action_type: 'dead_end_hook',
        action_details: `[${event}] #${d.id} ← ${subject}`.slice(0, 300),
        entity_type: 'dead_end',
        entity_id: d.id,
      });
    }
  } catch {
    /* measurement must never break the hook */
  }
  return { hookSpecificOutput: { hookEventName: event, additionalContext: formatDeadEnds(intro, items) } };
}
