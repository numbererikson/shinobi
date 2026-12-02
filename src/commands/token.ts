// `shinobi token create <name>` / `list` / `revoke <id>`: agent tokens from the
// terminal of the machine that runs the server (the same list as Settings →
// Agent tokens). An agent token opens /mcp and the Claude Code hook only.

import { stdout } from 'node:process';
import { createAgentToken, listAgentTokens, revokeAgentToken } from '../models/agent_tokens.js';

export function tokenCreate(name: string): void {
  const { token, record } = createAgentToken(name);
  stdout.write(`Agent token #${record.id} for "${record.name}". It is shown this once:\n\n  ${token}\n\n`);
  stdout.write('Give it to that agent as its MCP token (Authorization: Bearer <token>). It works on /mcp and\n');
  stdout.write('the Claude Code hook only, and `shinobi token revoke ' + record.id + '` withdraws it.\n');
}

export function tokenList(): void {
  const tokens = listAgentTokens();
  if (tokens.length === 0) {
    stdout.write('No agent tokens. Create one with: shinobi token create <name>\n');
    return;
  }
  for (const t of tokens) {
    stdout.write(`#${String(t.id).padEnd(4)} ${t.name.padEnd(32)} created ${t.created_at}  last used ${t.last_used_at ?? 'never'}\n`);
  }
}

/** False when no token has that id. */
export function tokenRevoke(id: number): boolean {
  const name = listAgentTokens().find((t) => t.id === id)?.name;
  if (!revokeAgentToken(id)) return false;
  stdout.write(`Revoked agent token #${id}${name ? ` ("${name}")` : ''}. Anything still using it is refused from now on.\n`);
  return true;
}
