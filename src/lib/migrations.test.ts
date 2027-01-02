import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { Database as DatabaseT } from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyPendingMigrations, migrationChecksum, migrationsDir } from './migrations.js';

const LF = 'CREATE TABLE things (\n  id INTEGER PRIMARY KEY\n);\n';
const CRLF = LF.replace(/\n/g, '\r\n');
const raw = (content: string) => createHash('sha256').update(content).digest('hex');

let dir: string;
let db: DatabaseT;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shinobi-migrations-'));
  db = new Database(':memory:');
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const stored = () => (db.prepare('SELECT checksum FROM schema_migrations WHERE filename = ?').get('0001_things.sql') as { checksum: string }).checksum;

describe('migration checksums do not depend on line endings', () => {
  it('gives a CRLF checkout and an LF one the same checksum', () => {
    expect(migrationChecksum(CRLF)).toBe(migrationChecksum(LF));
    expect(migrationChecksum(LF)).toBe(raw(LF));
  });

  it('applied from a CRLF file, then read as LF: still the same migration', () => {
    writeFileSync(join(dir, '0001_things.sql'), CRLF);
    expect(applyPendingMigrations(db, dir).applied).toEqual(['0001_things.sql']);
    expect(stored()).toBe(raw(LF));

    writeFileSync(join(dir, '0001_things.sql'), LF);
    const second = applyPendingMigrations(db, dir);
    expect(second.skipped).toEqual(['0001_things.sql']);
    expect(second.mismatched).toEqual([]);
  });

  it('accepts the CRLF checksum an earlier version stored', () => {
    writeFileSync(join(dir, '0001_things.sql'), LF);
    applyPendingMigrations(db, dir);
    db.prepare('UPDATE schema_migrations SET checksum = ? WHERE filename = ?').run(raw(CRLF), '0001_things.sql');
    expect(applyPendingMigrations(db, dir).mismatched).toEqual([]);
  });

  it('still reports a migration whose statements changed', () => {
    writeFileSync(join(dir, '0001_things.sql'), LF);
    applyPendingMigrations(db, dir);
    writeFileSync(join(dir, '0001_things.sql'), LF.replace('things', 'other_things'));
    expect(applyPendingMigrations(db, dir).mismatched).toEqual(['0001_things.sql']);
  });
});

describe('the shipped migrations', () => {
  it('drop subtasks.scope_warning_at, and an edit still moves updated_at', () => {
    const result = applyPendingMigrations(db, migrationsDir());
    expect(result.mismatched).toEqual([]);
    expect(result.applied).toContain('0028_drop_subtask_scope_warning.sql');

    const columns = (db.prepare('PRAGMA table_info(subtasks)').all() as { name: string }[]).map((c) => c.name);
    expect(columns).not.toContain('scope_warning_at');
    expect(columns).toContain('files_touched');

    const project = db.prepare("INSERT INTO projects (title) VALUES ('P')").run().lastInsertRowid;
    const task = db.prepare("INSERT INTO subtasks (project_id, title, updated_at) VALUES (?, 'T', '2000-01-01 00:00:00')").run(project).lastInsertRowid;
    db.prepare("UPDATE subtasks SET files_touched = '[\"a.ts\"]' WHERE id = ?").run(task);
    const row = db.prepare('SELECT updated_at FROM subtasks WHERE id = ?').get(task) as { updated_at: string };
    expect(row.updated_at).not.toBe('2000-01-01 00:00:00');
  });

  it('drop the columns only the removed language model wrote, and keep the drafts and summaries', () => {
    const files = readdirSync(migrationsDir()).filter((f) => f.endsWith('.sql')).sort();
    const before = files.filter((f) => f < '0029');
    const upTo = mkdtempSync(join(tmpdir(), 'shinobi-migrations-upto-'));
    try {
      for (const f of before) copyFileSync(join(migrationsDir(), f), join(upTo, f));
      applyPendingMigrations(db, upTo);
    } finally {
      rmSync(upTo, { recursive: true, force: true });
    }
    const project = db.prepare("INSERT INTO projects (title, recent_summary_md, recent_summary_provider) VALUES ('P', 'Last session', 'groq:llama')").run().lastInsertRowid;
    db.prepare("INSERT INTO decision_drafts (project_id, summary, rationale, source, extractor_model, source_text_hash) VALUES (?, 'S', 'R', 'closeout', 'groq:llama', 'abc')").run(project);

    const result = applyPendingMigrations(db, migrationsDir());
    expect(result.mismatched).toEqual([]);
    expect(result.applied).toContain('0029_drop_llm_columns.sql');

    const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    expect(columns('decision_drafts')).not.toContain('extractor_model');
    expect(columns('decision_drafts')).not.toContain('source_text_hash');
    expect(columns('projects')).not.toContain('recent_summary_provider');
    expect(db.prepare('SELECT summary, source FROM decision_drafts').get()).toEqual({ summary: 'S', source: 'closeout' });
    expect(db.prepare('SELECT recent_summary_md FROM projects WHERE id = ?').get(project)).toEqual({ recent_summary_md: 'Last session' });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('give modules a place for the owner\'s order of the apps, empty until it is set', () => {
    applyPendingMigrations(db, migrationsDir());
    const columns = (db.prepare('PRAGMA table_info(modules)').all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual(['id', 'enabled', 'updated_at', 'position']);
    db.prepare("INSERT INTO modules (id) VALUES ('user/a')").run();
    expect(db.prepare("SELECT enabled, position FROM modules WHERE id = 'user/a'").get()).toEqual({ enabled: 1, position: null });
  });

  it('drop notes.audio_path, and keep the notes and their word search', () => {
    const upTo = mkdtempSync(join(tmpdir(), 'shinobi-migrations-upto-'));
    try {
      for (const f of readdirSync(migrationsDir()).filter((n) => n.endsWith('.sql') && n < '0031')) copyFileSync(join(migrationsDir(), f), join(upTo, f));
      applyPendingMigrations(db, upTo);
    } finally {
      rmSync(upTo, { recursive: true, force: true });
    }
    db.prepare("INSERT INTO notes (body, audio_path) VALUES ('quokka migration note', '/voice/1.webm')").run();

    const result = applyPendingMigrations(db, migrationsDir());
    expect(result.mismatched).toEqual([]);
    expect(result.applied).toContain('0031_drop_note_audio_path.sql');
    expect((db.prepare('PRAGMA table_info(notes)').all() as { name: string }[]).map((c) => c.name)).not.toContain('audio_path');
    expect(db.prepare("SELECT rowid FROM notes_fts WHERE notes_fts MATCH 'quokka'").all()).toHaveLength(1);
    db.prepare("UPDATE notes SET body = 'wombat migration note'").run();
    expect(db.prepare("SELECT rowid FROM notes_fts WHERE notes_fts MATCH 'wombat'").all()).toHaveLength(1);
  });
});
