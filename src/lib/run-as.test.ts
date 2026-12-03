import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  dataDirectories,
  findAccount,
  handOver,
  refusalFor,
  runAsConfiguredAccount,
  switchTo,
  type Account,
  type OwnershipFs,
  type ProcessIdentity,
} from './run-as.js';

const PASSWD = [
  'root:x:0:0:root:/root:/bin/bash',
  'node:x:1000:1000::/home/node:/bin/bash',
  'shinobi:x:10001:10001::/home/shinobi:/usr/sbin/nologin',
  '',
].join('\n');
const SHINOBI: Account = { name: 'shinobi', uid: 10001, gid: 10001, home: '/home/shinobi' };
/** The environment the Docker image sets. */
const IMAGE_ENV = {
  SHINOBI_RUN_AS: 'shinobi',
  SHINOBI_CONFIG_DIR: '/data',
  SHINOBI_DB_PATH: '/data/shinobi.db',
  SHINOBI_PLUGINS_DIR: '/data/plugins',
};

interface FakeEntry {
  uid: number;
  gid: number;
  kind: 'dir' | 'file' | 'link';
  readOnly?: boolean;
}

/** A file system in memory. `events` is shared with fakeProcess to check the order of things. */
function fakeFs(entries: Record<string, FakeEntry>, events: string[] = []): OwnershipFs & { entries: Record<string, FakeEntry> } {
  return {
    entries,
    lstat(path) {
      const entry = entries[path];
      if (!entry) throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${path}'`), { code: 'ENOENT' });
      return { uid: entry.uid, gid: entry.gid, isDirectory: () => entry.kind === 'dir', isSymbolicLink: () => entry.kind === 'link' };
    },
    lchown(path, uid, gid) {
      const entry = entries[path]!;
      if (entry.readOnly) throw Object.assign(new Error(`EROFS: read-only file system, lchown '${path}'`), { code: 'EROFS' });
      entry.uid = uid;
      entry.gid = gid;
      events.push(`lchown ${path}`);
    },
    readdir(path) {
      const prefix = `${path === '/' ? '' : path}/`;
      return Object.keys(entries)
        .filter((p) => p.startsWith(prefix) && p.length > prefix.length && !p.slice(prefix.length).includes('/'))
        .map((p) => p.slice(prefix.length));
    },
  };
}

function fakeProcess(startUid: number, events: string[] = [], opts: { setuidSticks?: boolean } = {}): ProcessIdentity {
  let uid = startUid;
  return {
    getuid: () => uid,
    geteuid: () => uid,
    setgroups: (groups) => void events.push(`setgroups ${groups.join(',')}`),
    setgid: (id) => void events.push(`setgid ${id}`),
    setuid: (id) => {
      events.push(`setuid ${id}`);
      if (opts.setuidSticks !== false) uid = id;
    },
  };
}

/** A volume as an image before 0.20.0 left it: everything is root's. */
function rootVolume(): Record<string, FakeEntry> {
  return {
    '/data': { uid: 0, gid: 0, kind: 'dir' },
    '/data/shinobi.db': { uid: 0, gid: 0, kind: 'file' },
    '/data/shinobi.db-wal': { uid: 0, gid: 0, kind: 'file' },
    '/data/git-credentials': { uid: 0, gid: 0, kind: 'file' },
    '/data/plugins': { uid: 0, gid: 0, kind: 'dir' },
    '/data/plugins/shinobi-plugin-remember.mjs': { uid: 0, gid: 0, kind: 'file' },
    '/data/sync': { uid: 0, gid: 0, kind: 'dir' },
    '/data/sync/.git': { uid: 0, gid: 0, kind: 'dir' },
    '/data/sync/.git/config': { uid: 0, gid: 0, kind: 'file' },
  };
}

describe('findAccount', () => {
  it('reads name, ids and home from /etc/passwd', () => {
    expect(findAccount(PASSWD, 'shinobi')).toEqual(SHINOBI);
    expect(findAccount(PASSWD.replace(/\n/g, '\r\n'), 'node')).toEqual({ name: 'node', uid: 1000, gid: 1000, home: '/home/node' });
  });

  it('is null for an account that is not there or a line it cannot read', () => {
    expect(findAccount(PASSWD, 'nobody')).toBeNull();
    expect(findAccount(PASSWD, 'shin')).toBeNull();
    expect(findAccount('shinobi:x:abc:10001::/home/shinobi:/bin/sh', 'shinobi')).toBeNull();
    expect(findAccount('shinobi:x:10001', 'shinobi')).toBeNull();
  });
});

describe('dataDirectories', () => {
  it('is /data alone in the image: the database and plugins are inside it', () => {
    expect(dataDirectories(IMAGE_ENV, SHINOBI, '/app')).toEqual(['/data']);
  });

  it('lists each directory the environment names, relative ones from the working directory', () => {
    expect(
      dataDirectories({ SHINOBI_CONFIG_DIR: '/data', SHINOBI_DB_PATH: '/db/brain.db', SHINOBI_MODELS_DIR: 'models' }, SHINOBI, '/srv/shinobi'),
    ).toEqual(['/data', '/db', '/srv/shinobi/models']);
  });

  it("is the account's default config directory when none is named", () => {
    expect(dataDirectories({ SHINOBI_RUN_AS: 'shinobi' }, SHINOBI, '/app')).toEqual(['/home/shinobi/.shinobi']);
  });
});

describe('refusalFor', () => {
  it('refuses the system and its directories', () => {
    for (const dir of ['/', '/etc', '/home', '/root', '/tmp', '/var', '/usr/local/share', '/proc/1', '/sys/fs']) {
      expect(refusalFor(dir), dir).toMatch(/system directory/);
    }
  });

  it("refuses a directory that holds Shinobi's own code", () => {
    expect(refusalFor('/app', '/app')).toMatch(/own code/);
    expect(refusalFor('/opt/shinobi', '/opt/shinobi/app')).toMatch(/own code/);
  });

  it('allows a data directory', () => {
    for (const dir of ['/data', '/home/shinobi/.shinobi', '/var/lib/shinobi', '/app/data']) {
      expect(refusalFor(dir, '/app'), dir).toBeNull();
    }
  });
});

describe('handOver', () => {
  it("gives every entry of a root volume to the account, and nothing that is the account's already", () => {
    const fs = fakeFs(rootVolume());
    expect(handOver(['/data'], SHINOBI, fs)).toEqual({ changed: 9, failed: 0, failures: [] });
    expect(Object.values(fs.entries).every((e) => e.uid === 10001 && e.gid === 10001)).toBe(true);

    expect(handOver(['/data'], SHINOBI, fs)).toEqual({ changed: 0, failed: 0, failures: [] });
  });

  it('changes a link itself and never follows it out of the data directory', () => {
    const fs = fakeFs({
      '/data': { uid: 10001, gid: 10001, kind: 'dir' },
      '/data/etc-link': { uid: 0, gid: 0, kind: 'link' },
      // What following the link would reach.
      '/data/etc-link/passwd': { uid: 0, gid: 0, kind: 'file' },
    });
    expect(handOver(['/data'], SHINOBI, fs).changed).toBe(1);
    expect(fs.entries['/data/etc-link']?.uid).toBe(10001);
    expect(fs.entries['/data/etc-link/passwd']?.uid).toBe(0);
  });

  it('carries on past what cannot change hands and reports it', () => {
    const entries = rootVolume();
    entries['/data/plugins'] = { uid: 0, gid: 0, kind: 'dir', readOnly: true };
    const result = handOver(['/data'], SHINOBI, fakeFs(entries));
    expect(result.changed).toBe(8);
    expect(result.failed).toBe(1);
    expect(result.failures[0]).toEqual({ path: '/data/plugins', error: "EROFS: read-only file system, lchown '/data/plugins'" });
    expect(entries['/data/plugins/shinobi-plugin-remember.mjs']?.uid).toBe(10001);
  });

  it('skips a directory that does not exist yet', () => {
    expect(handOver(['/data/models'], SHINOBI, fakeFs({}))).toEqual({ changed: 0, failed: 0, failures: [] });
  });
});

describe('switchTo', () => {
  it('drops the supplementary groups, then the group, then the user, and takes over the home', () => {
    const events: string[] = [];
    const env: NodeJS.ProcessEnv = { HOME: '/root', USER: 'root' };
    switchTo(SHINOBI, fakeProcess(0, events), env);
    expect(events).toEqual(['setgroups 10001', 'setgid 10001', 'setuid 10001']);
    expect(env).toEqual({ HOME: '/home/shinobi', USER: 'shinobi', LOGNAME: 'shinobi' });
  });

  it('throws when the process is still root afterwards', () => {
    expect(() => switchTo(SHINOBI, fakeProcess(0, [], { setuidSticks: false }), {})).toThrow(/still running as uid 0/);
  });

  it('throws on a platform that cannot switch users', () => {
    expect(() => switchTo(SHINOBI, { getuid: () => 0 }, {})).toThrow(/cannot switch users/);
  });
});

describe('runAsConfiguredAccount', () => {
  const options = (entries: Record<string, FakeEntry>, proc: ProcessIdentity, env: NodeJS.ProcessEnv, events: string[] = []) => ({
    env,
    proc,
    fs: fakeFs(entries, events),
    readPasswd: () => PASSWD,
    cwd: '/app',
    codeDir: '/app',
  });

  it('hands a root volume over first, then becomes the account', () => {
    const events: string[] = [];
    const entries = rootVolume();
    const env: NodeJS.ProcessEnv = { ...IMAGE_ENV, HOME: '/root' };
    const outcome = runAsConfiguredAccount(options(entries, fakeProcess(0, events), env, events));
    expect(outcome).toMatchObject({ switched: true, account: SHINOBI, dirs: ['/data'], handOver: { changed: 9, failed: 0 } });
    // Every hand-over before the switch: afterwards the account could not change what root owns.
    expect(events.indexOf('setgroups 10001')).toBe(events.length - 3);
    expect(events.slice(0, -3).every((e) => e.startsWith('lchown '))).toBe(true);
    expect(env['HOME']).toBe('/home/shinobi');
  });

  it('does nothing without SHINOBI_RUN_AS, on a platform without user ids, or when not started as root', () => {
    const events: string[] = [];
    const entries = rootVolume();
    expect(runAsConfiguredAccount(options(entries, fakeProcess(0, events), { ...IMAGE_ENV, SHINOBI_RUN_AS: '' }, events))).toEqual({
      switched: false,
      reason: 'not configured',
    });
    expect(runAsConfiguredAccount(options(entries, {}, IMAGE_ENV, events))).toEqual({ switched: false, reason: 'no user ids' });
    // `docker exec --user shinobi`, or `docker run --user 10001:10001`.
    expect(runAsConfiguredAccount(options(entries, fakeProcess(10001, events), IMAGE_ENV, events))).toEqual({ switched: false, reason: 'not root' });
    expect(events).toEqual([]);
    expect(entries['/data']?.uid).toBe(0);
  });

  it('refuses, changing nothing, an account that is missing or is root, and a data directory of the system or the code', () => {
    const cases: Array<[NodeJS.ProcessEnv, RegExp]> = [
      [{ ...IMAGE_ENV, SHINOBI_RUN_AS: 'nobody' }, /not an account/],
      [{ ...IMAGE_ENV, SHINOBI_RUN_AS: 'root' }, /which is root/],
      [{ ...IMAGE_ENV, SHINOBI_DB_PATH: '/shinobi.db' }, /will not hand \/ to shinobi: it is a system directory/],
      [{ ...IMAGE_ENV, SHINOBI_PLUGINS_DIR: '/app' }, /will not hand \/app to shinobi: it holds Shinobi's own code/],
    ];
    for (const [env, error] of cases) {
      const events: string[] = [];
      expect(() => runAsConfiguredAccount(options(rootVolume(), fakeProcess(0, events), env, events))).toThrow(error);
      expect(events).toEqual([]);
    }
  });
});

describe('the switch runs before any other module of Shinobi', () => {
  const source = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
  const specifiers = (code: string): string[] =>
    [...code.matchAll(/^import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]!);

  it('cli.ts imports the startup module first', () => {
    expect(specifiers(source('../cli.ts'))[0]).toBe('./lib/run-as-startup.js');
  });

  it('the startup module and run-as.ts import nothing of Shinobi that could open a file first', () => {
    expect(specifiers(source('./run-as-startup.ts')).filter((s) => !s.startsWith('node:'))).toEqual(['./run-as.js']);
    expect(specifiers(source('./run-as.ts')).filter((s) => !s.startsWith('node:'))).toEqual([]);
  });
});
