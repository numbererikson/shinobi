import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerType } from '@hono/node-server';

import { closeDb } from '../lib/db.js';
import { applyPendingMigrations } from '../lib/migrations.js';
import { startDashboard } from './server.js';

// Regression: the Node adapter used to replace the global Request/Response
// with its own classes, after which `fetch()` results failed `instanceof
// Response` everywhere in the process and transformers.js never cached the
// downloaded embedding model.

const NativeRequest = globalThis.Request;
const NativeResponse = globalThis.Response;
let tmp: string;
let server: ServerType;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-globals-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  process.env.SHINOBI_CONFIG_DIR = tmp;
  applyPendingMigrations();
  server = await startDashboard({ port: 0, host: '127.0.0.1', auth: { enabled: false, token: null }, mcp: false });
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.SHINOBI_CONFIG_DIR;
});

describe('dashboard server', () => {
  it('keeps the standard global Request and Response', async () => {
    expect(globalThis.Request).toBe(NativeRequest);
    expect(globalThis.Response).toBe(NativeResponse);
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res).toBeInstanceOf(Response);
    expect(res.ok).toBe(true);
  });
});
