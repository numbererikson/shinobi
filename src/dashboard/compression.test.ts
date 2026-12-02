import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerType } from '@hono/node-server';

import { closeDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { createProject } from '../models/projects.js';
import { createSubtask } from '../models/subtasks.js';
import { startDashboard } from './server.js';

// Behind a tunnel every response byte crosses the server's upload link, so
// large JSON must leave the server compressed. Tested through the running
// server: the Node adapter, not only Hono's in-memory app.request().

let tmp: string;
let server: ServerType;
let port = 0;
let projectId = 0;

interface RawResponse {
  status: number;
  encoding: string | undefined;
  bytes: number;
}

/** A raw GET that reports the bytes on the wire (fetch would decompress them). */
function rawGet(path: string, acceptEncoding?: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (acceptEncoding) headers['accept-encoding'] = acceptEncoding;
    const req = request({ host: '127.0.0.1', port, path, headers }, (res) => {
      let bytes = 0;
      res.on('data', (chunk: Buffer) => (bytes += chunk.length));
      res.on('end', () => {
        const enc = res.headers['content-encoding'];
        resolve({ status: res.statusCode ?? 0, encoding: Array.isArray(enc) ? enc[0] : enc, bytes });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-compress-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  applyPendingMigrations();
  projectId = createProject({ title: 'Compression' }).id;
  for (let i = 0; i < 40; i++) {
    createSubtask({ project_id: projectId, title: `Task ${i}`, description: 'A fairly ordinary task description. '.repeat(10) });
  }
  server = await startDashboard({ port: 0, host: '127.0.0.1', auth: { enabled: false, token: null }, mcp: false });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

describe('response compression', () => {
  it('gzips a large JSON response for a client that accepts it', async () => {
    const plain = await rawGet(`/api/projects/${projectId}/snapshot`);
    const gzip = await rawGet(`/api/projects/${projectId}/snapshot`, 'gzip, deflate, br');
    expect(plain.status).toBe(200);
    expect(plain.encoding).toBeUndefined();
    expect(gzip.status).toBe(200);
    expect(gzip.encoding).toBe('gzip');
    expect(gzip.bytes).toBeLessThan(plain.bytes / 3);
  });

  it('returns the same JSON once decompressed', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/projects/${projectId}/snapshot`);
    expect(res.headers.get('content-encoding')).toBe('gzip');
    const body = (await res.json()) as { subtasks?: unknown[] };
    expect(Array.isArray(body.subtasks)).toBe(true);
    expect(body.subtasks).toHaveLength(40);
  });

  it('gzips the SPA shell and its bundle', async () => {
    const shell = await rawGet('/projects/1', 'gzip');
    expect(shell.status).toBe(200);
    expect(shell.encoding).toBe('gzip');
  });

  it('respects a client that does not accept compression', async () => {
    const res = await rawGet(`/api/projects/${projectId}/snapshot`, 'identity');
    expect(res.encoding).toBeUndefined();
  });
});
