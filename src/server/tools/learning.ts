import { recordActivity } from '../../models/activity.js';
import { deadEndFromCommit, normalizeCommit } from '../../models/dead_ends.js';
import { getProject } from '../../models/projects.js';
import { recordSuggestion } from '../../services/dead-ends/suggest.js';
import { getString, requireNumber } from './args.js';
import type { ShinobiTool } from './types.js';

/** Each finding asks the user for a decision, so a run stays short. */
const MAX_FINDINGS = 15;

/** Commits whose message says that something was taken back. Read by `git log -E`, in any shell. */
const TAKEN_BACK = 'revert|roll(ed)? ?back|back(ed)? out|undo|undid|did ?n.?t work|did not work|does ?n.?t work|does not work|abandon|gave up|workaround';

const GUIDE = {
  commands: [
    `git log --no-merges -i -E --grep="${TAKEN_BACK}" --date=short --format="%H %ad %s" -n 80`,
    'git show <commit>',
  ],
  steps: [
    'Run the first command in the repository of this project. It lists commits whose message speaks of something taken back, newest first; most of them are not a dead end. When the messages are in another language, search for its words too. Not a git repository: stop here and say so.',
    'Look for an approach that was tried and then dropped or replaced because it did not work. Read the whole message of each candidate (git show), and the diff and the commits around it when the message does not say why.',
    'Keep one only when knowing it would stop somebody from trying the same thing again. Leave out: taste and wording, plain mistakes that were simply fixed, something taken back for a moment while testing, code that is gone together with everything around it.',
    'For each one write the approach as a person would propose it, so that it is recognised when it comes up again in other words, and the reason it failed. Take the reason from the history; when it is your own guess, say so in the reason.',
    `Call learn_from_history again with findings: the best ones first, at most ${MAX_FINDINGS}. Three good ones are better than fifteen weak ones; an empty list is a fine answer.`,
    'Show the user the list and ask which of them are true. review_dead_end confirms or dismisses each; the Dead ends page of the project does the same.',
  ],
};

interface Finding {
  commit: string;
  approach: string;
  reason: string;
  evidence: string | null;
  files: string[];
}

function readFindings(raw: unknown): Finding[] {
  if (!Array.isArray(raw)) throw new Error('findings must be an array');
  if (raw.length > MAX_FINDINGS) throw new Error(`findings: at most ${MAX_FINDINGS}; send the best ones`);
  return raw.map((item, i) => {
    const at = `findings[${i}]`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`${at} must be an object`);
    const o = item as Record<string, unknown>;
    const text = (name: string): string => (typeof o[name] === 'string' ? o[name].trim() : '');
    const commit = normalizeCommit(text('commit'));
    if (!commit) throw new Error(`${at}.commit must be a commit hash of 7 to 40 characters`);
    const approach = text('approach');
    const reason = text('reason');
    if (!approach) throw new Error(`${at}.approach is required`);
    if (!reason) throw new Error(`${at}.reason is required`);
    const files = Array.isArray(o['files_involved']) ? o['files_involved'].filter((f): f is string => typeof f === 'string' && f !== '') : [];
    return { commit, approach, reason, evidence: text('evidence') || null, files };
  });
}

export const learningTools: ShinobiTool[] = [
  {
    name: 'learn_from_history',
    description:
      'Fill the dead ends of a project from the git history of its repository, so that it does not start empty. Once per project, for one that has no dead ends yet. ' +
      'Call it with project_id alone for the steps: you run git yourself, because this server may be on another machine. ' +
      'Then call it with findings: each becomes a suggested dead end, reviewed against the code like every other suggestion.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'integer' },
        findings: {
          type: 'array',
          description: 'What the history shows; an empty list when it shows nothing. Leave it out to get the steps.',
          items: {
            type: 'object',
            properties: {
              commit: { type: 'string', description: 'Hash of the commit that took it back' },
              approach: { type: 'string', description: 'What was tried, in one sentence' },
              reason: { type: 'string', description: 'Why it failed' },
              evidence: { type: 'string', description: 'The words of the commit message that show it' },
              files_involved: { type: 'array', items: { type: 'string' }, description: 'The files it was tried in that still exist' },
            },
            required: ['commit', 'approach', 'reason'],
            additionalProperties: false,
          },
        },
        session_id: { type: 'string' },
      },
      required: ['project_id'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const projectId = requireNumber(args, 'project_id');
      const project = getProject(projectId);
      if (!project) throw new Error(`project not found: ${projectId}`);
      if (args['findings'] === undefined || args['findings'] === null) return { project: { id: project.id, title: project.title }, ...GUIDE };

      const findings = readFindings(args['findings']);
      const suggested: Array<{ id: number; attempted_approach: string }> = [];
      const alreadyKnown: Array<{ id: number; commit: string }> = [];
      for (const f of findings) {
        const known = deadEndFromCommit(projectId, f.commit);
        if (known) {
          alreadyKnown.push({ id: known.id, commit: f.commit });
          continue;
        }
        const { dead } = await recordSuggestion({
          project_id: projectId,
          attempted_approach: f.approach,
          failure_reason: f.reason,
          files_involved: f.files,
          source: 'git_history',
          source_ref: `git_history:${projectId}@${f.commit}`,
          evidence: `Commit ${f.commit}${f.evidence ? `:\n${f.evidence}` : ''}`,
          claude_session_id: getString(args, 'session_id') ?? null,
        });
        suggested.push({ id: dead.id, attempted_approach: dead.attempted_approach });
      }
      recordActivity({
        project_id: projectId,
        session_id: getString(args, 'session_id') ?? null,
        action_type: 'history_learned',
        action_details: `${suggested.length} suggested from the git history`,
        entity_type: 'project',
        entity_id: projectId,
      });
      return {
        suggested,
        already_known: alreadyKnown,
        next_action: suggested.length
          ? 'They already warn at half weight. Check each against the current code: review_dead_end confirm (with a better reason when you have one) or dismiss, with the reason. Ask the user only about one the code and the history cannot settle; what nobody reviews expires after 30 days.'
          : 'Nothing new was recorded, and Shinobi will not ask for this project again.',
      };
    },
  },
];
