import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyPendingMigrations } from '../lib/migrations.js';
import { closeDb } from '../lib/db.js';
import { createProject } from './projects.js';
import { learnProjectRepo, normalizeRepo, projectForRepo, reposForProject, setProjectRepos } from './project_repos.js';

let tmp: string;
let a: number;
let b: number;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'shinobi-repos-'));
  process.env.SHINOBI_DB_PATH = join(tmp, 'test.db');
  applyPendingMigrations();
  a = createProject({ title: 'A' }).id;
  b = createProject({ title: 'B' }).id;
});

afterAll(() => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});

describe('project repos', () => {
  it('normalizes URLs and case', () => {
    expect(normalizeRepo('https://github.com/Numbererikson/Shinobi.git/')).toBe('numbererikson/shinobi');
    expect(normalizeRepo('git@github.com:o/r.git')).toBe('o/r');
  });

  it('sets, replaces and moves repositories between projects; rejects non-repos', () => {
    expect(setProjectRepos(a, ['o/one', 'https://github.com/O/Two'])).toEqual(['o/one', 'o/two']);
    expect(projectForRepo('O/One')).toBe(a);
    expect(setProjectRepos(b, ['o/two'])).toEqual(['o/two']);
    expect(reposForProject(a)).toEqual(['o/one']);
    expect(projectForRepo('o/two')).toBe(b);
    expect(() => setProjectRepos(a, ['not a repo'])).toThrow(/owner\/name/);
    expect(reposForProject(a)).toEqual(['o/one']);
  });

  it('learns a repository only while nothing maps it', () => {
    learnProjectRepo('o/three', a);
    expect(projectForRepo('o/three')).toBe(a);
    learnProjectRepo('o/three', b);
    expect(projectForRepo('o/three')).toBe(a);
    expect(projectForRepo('o/unknown')).toBeNull();
  });
});
