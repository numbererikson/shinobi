import { readFileSync } from 'node:fs';
import { recordActivity } from '../../models/activity.js';
import { listPluginWishes } from '../../models/plugin_wishes.js';
import { proposePlugin, writtenCode } from '../../services/plugins/proposals.js';
import { sendPushSafe } from '../../services/push/web-push.js';
import { getNumber, getString } from './args.js';
import type { ShinobiTool } from './types.js';

/** The plugin developer guide: the same file people read. src/ and dist/ sit at the same depth below it. */
const GUIDE = new URL('../../../docs/plugin-development.md', import.meta.url);
/** How to host a catalog is of no use for writing one plugin. */
const NOT_NEEDED = /\n## Publishing your own catalog\n[\s\S]*?(?=\n## )/;

const STEPS = [
  'What the user wished for on the Plugins page and nobody has made yet is in `wishes` (left out when there is none). When they speak of their wish and there are several, ask which one; pass its id as wish_id together with the code.',
  'Ask the user first what is not clear: what it should do, when, what they want to see, and where. Do not guess at something they would notice.',
  'Read the guide and write the plugin as ONE .mjs file. What it has to remember goes into registry.state. A setting the user may want to change is a form on its page. What it needs to reach a service (an address, an account, a password, an API key) is never in the code: declare it with registry.registerSettings (secret: true for a password or a key), read it with registry.settings.require when a tool runs, and tell the user to enter it on the Plugins page.',
  'Keep it small and readable: the user looks at the code before installing it. Do only what was asked for.',
  'Try it: save it and run `npx -y @shinobiapps/shinobi plugin check <file>` (`shinobi plugin check <file>` where Shinobi is installed). It loads the plugin in a throwaway Shinobi and shows its tools, pages and errors; `--set <setting>=<value>` enters a setting and `--call <tool> name=value` runs a tool. Fix what it reports.',
  'Call propose_plugin with name, title, description and code. Nothing runs yet. Tell the user in a few plain sentences what it will do and what it touches, and that it waits on the Plugins page of the dashboard, where they install it and restart Shinobi.',
];

export const pluginTools: ShinobiTool[] = [
  {
    name: 'propose_plugin',
    description:
      'Give Shinobi a new ability the user asked for ("make me a plugin that ..."): a tool, a dashboard page, something that runs on a schedule, a notification. ' +
      'Call it without code first: you get the steps and the guide to writing a plugin (with name, also the current code of one written this way, to change it). ' +
      'Then call it with name, title, description and code: the user reads the code on the Plugins page and installs it there. Nothing runs before that.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short name in lowercase with dashes, e.g. "price-watch". The same name again replaces that plugin.' },
        title: { type: 'string', description: 'What the user sees, e.g. "Price watch"' },
        description: { type: 'string', description: 'What it does, in a sentence or two the user understands' },
        code: { type: 'string', description: 'The whole .mjs file' },
        wish_id: { type: 'integer', description: "The user's wish from the Plugins page that this plugin fulfils" },
        session_id: { type: 'string' },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const name = getString(args, 'name');
      const code = getString(args, 'code');
      if (!code) {
        const wishes = listPluginWishes();
        return {
          steps: STEPS,
          ...(wishes.length > 0 ? { wishes } : {}),
          ...(name ? { current_code: writtenCode(name) } : {}),
          guide: readFileSync(GUIDE, 'utf8').replace(/\r\n/g, '\n').replace(NOT_NEEDED, ''),
        };
      }
      const title = getString(args, 'title');
      const description = getString(args, 'description');
      if (!name || !title || !description) throw new Error('name, title and description are required next to code');
      const { proposal, updated } = await proposePlugin({ name, title, description, code, wishId: getNumber(args, 'wish_id') });
      recordActivity({
        session_id: getString(args, 'session_id') ?? null,
        action_type: 'plugin_proposed',
        action_details: `${proposal.file}: ${proposal.title}`,
      });
      // Once per plugin: an agent that corrects its proposal does not ring again.
      if (!updated) await sendPushSafe({ title: 'A plugin to look at', body: `${proposal.title}: ${proposal.description}`.slice(0, 300), tag: `plugin-${proposal.file}`, url: '/plugins' });
      return {
        proposed: { file: proposal.file, title: proposal.title, replaces_installed: proposal.replaces, replaced_waiting_proposal: updated },
        touches: proposal.notes.map((n) => n.text),
        next_action: 'It waits on the Plugins page of the dashboard (/plugins). Nothing runs until the user installs it there and restarts Shinobi. Tell them what it does and what it touches.',
      };
    },
  },
];
