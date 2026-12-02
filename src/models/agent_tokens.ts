import { createHash, randomBytes } from 'node:crypto';
import { getDb } from '../lib/db.js';

/**
 * Agent tokens: one per device or agent, for the MCP endpoints and the Claude
 * Code hook. See migrations/0023_agent_tokens.sql. The value is shown once at
 * creation; only its SHA-256 hash is kept, so a copy of the database (backup,
 * sync repository) holds no usable credential.
 */

export const AGENT_TOKEN_PREFIX = 'shinobi_agent_';
export const MAX_AGENT_TOKENS = 100;
const MAX_NAME = 80;

export interface AgentToken {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

function hash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function listAgentTokens(): AgentToken[] {
  return getDb().prepare<[], AgentToken>('SELECT id, name, created_at, last_used_at FROM agent_tokens ORDER BY created_at DESC, id DESC').all();
}

/** Creates a token and returns its value: the only time it is available. */
export function createAgentToken(rawName: string): { token: string; record: AgentToken } {
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (name.length === 0) throw new Error('a name is required (which device or agent is this token for?)');
  if (name.length > MAX_NAME) throw new Error(`the name is longer than ${MAX_NAME} characters`);
  const db = getDb();
  const count = (db.prepare('SELECT COUNT(*) AS n FROM agent_tokens').get() as { n: number }).n;
  if (count >= MAX_AGENT_TOKENS) throw new Error(`there are already ${MAX_AGENT_TOKENS} agent tokens; revoke the ones no longer used`);
  const token = `${AGENT_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const id = Number(db.prepare('INSERT INTO agent_tokens (name, token_hash) VALUES (?, ?)').run(name, hash(token)).lastInsertRowid);
  const record = db.prepare<[number], AgentToken>('SELECT id, name, created_at, last_used_at FROM agent_tokens WHERE id = ?').get(id);
  if (!record) throw new Error('createAgentToken: lookup after insert returned nothing');
  return { token, record };
}

export function revokeAgentToken(id: number): boolean {
  return getDb().prepare('DELETE FROM agent_tokens WHERE id = ?').run(id).changes > 0;
}

/** The token's record when `token` is a live agent token, else null. */
export function verifyAgentToken(token: string): AgentToken | null {
  if (!token.startsWith(AGENT_TOKEN_PREFIX)) return null;
  const db = getDb();
  const record = db.prepare<[string], AgentToken>('SELECT id, name, created_at, last_used_at FROM agent_tokens WHERE token_hash = ?').get(hash(token));
  if (!record) return null;
  // At most one write every five minutes per token, however chatty the agent.
  db.prepare("UPDATE agent_tokens SET last_used_at = datetime('now') WHERE id = ? AND (last_used_at IS NULL OR last_used_at < datetime('now', '-5 minutes'))").run(record.id);
  return record;
}
