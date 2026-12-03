// Shinobi never runs as root in its Docker image. The container starts as root
// only so that Shinobi can hand its data directory to the account
// SHINOBI_RUN_AS names (the image sets `shinobi`, uid 10001) and switch to it
// before any other code runs (run-as-startup.ts, imported first by cli.ts).
// Everything after that runs as that account: the server, its plugins, git for
// `shinobi sync`, and a CLI command started with a plain `docker exec`.
//
// The hand-over happens at every start as root: a volume written by an image
// older than 0.20.0 belongs to root, and a file written by a `docker exec`
// without `--user shinobi` too. Only what is not the account's already is
// changed. Links are changed themselves and never followed, so nothing outside
// the data directories changes hands.
//
// Outside the image, without SHINOBI_RUN_AS, or when the process does not
// start as root (`docker run --user …`, `docker exec --user shinobi`), nothing
// happens.
//
// Paths are POSIX paths: user ids exist only there.

import { posix } from 'node:path';

export interface Account {
  name: string;
  uid: number;
  gid: number;
  home: string;
}

/** The account `name` in the text of /etc/passwd, or null when it is not there. */
export function findAccount(passwd: string, name: string): Account | null {
  for (const raw of passwd.split('\n')) {
    const fields = raw.replace(/\r$/, '').split(':');
    if (fields.length < 7 || fields[0] !== name) continue;
    if (!/^\d+$/.test(fields[2] ?? '') || !/^\d+$/.test(fields[3] ?? '')) return null;
    return { name, uid: Number(fields[2]), gid: Number(fields[3]), home: fields[5] || '/' };
  }
  return null;
}

/**
 * The directories Shinobi writes to, as the environment names them: the config
 * directory, the database's directory, plugins, models and digests. One inside
 * another is left out (the walk covers it). Without any of them set, the
 * account's own default config directory. Relative paths are taken from `cwd`,
 * as Shinobi itself takes them.
 */
export function dataDirectories(env: NodeJS.ProcessEnv, account: Account, cwd: string): string[] {
  const named = [
    env['SHINOBI_CONFIG_DIR'],
    env['SHINOBI_DB_PATH'] ? posix.dirname(env['SHINOBI_DB_PATH']) : undefined,
    env['SHINOBI_PLUGINS_DIR'],
    env['SHINOBI_MODELS_DIR'],
    env['SHINOBI_DIGESTS_DIR'],
  ].filter((dir): dir is string => typeof dir === 'string' && dir.length > 0);
  const chosen = named.length > 0 ? named : [posix.join(account.home, '.shinobi')];
  const dirs = [...new Set(chosen.map((dir) => posix.resolve(cwd, dir)))];
  return dirs.filter((dir) => !dirs.some((other) => other !== dir && isInside(dir, other))).sort();
}

function isInside(path: string, parent: string): boolean {
  return parent === '/' || path.startsWith(`${parent}/`);
}

/** Never handed over, whatever the environment says: the system's own directories. */
const SYSTEM_DIRECTORIES = new Set([
  '/', '/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib32', '/lib64', '/libx32', '/media', '/mnt',
  '/opt', '/proc', '/root', '/run', '/sbin', '/srv', '/sys', '/tmp', '/usr', '/var',
]);
/** …and nothing inside these. */
const SYSTEM_TREES = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc', '/sbin', '/sys', '/usr'];

/**
 * Why `dir` must not be handed over, or null when it may: a system directory,
 * or a directory that holds Shinobi's own code (`codeDir`), which stays root's
 * so the account cannot change what it runs.
 */
export function refusalFor(dir: string, codeDir?: string): string | null {
  if (SYSTEM_DIRECTORIES.has(dir) || SYSTEM_TREES.some((tree) => isInside(dir, tree))) return 'it is a system directory';
  if (codeDir !== undefined && (codeDir === dir || isInside(codeDir, dir))) return "it holds Shinobi's own code";
  return null;
}

/** What the hand-over needs from the file system (node:fs in production). */
export interface OwnershipFs {
  lstat(path: string): { uid: number; gid: number; isDirectory(): boolean; isSymbolicLink(): boolean };
  lchown(path: string, uid: number, gid: number): void;
  readdir(path: string): string[];
}

export interface HandOverResult {
  /** Files, directories and links that changed hands. */
  changed: number;
  /** How many could not be changed (a read-only mount, for example). */
  failed: number;
  /** The first few failures, for the log. */
  failures: Array<{ path: string; error: string }>;
}

const FAILURES_KEPT = 5;

/** Give every entry under `dirs` that is not the account's to the account. */
export function handOver(dirs: string[], account: Account, fs: OwnershipFs): HandOverResult {
  const result: HandOverResult = { changed: 0, failed: 0, failures: [] };
  const fail = (path: string, err: unknown): void => {
    result.failed++;
    if (result.failures.length < FAILURES_KEPT) {
      result.failures.push({ path, error: err instanceof Error ? err.message : String(err) });
    }
  };
  const visit = (path: string): void => {
    let entry: ReturnType<OwnershipFs['lstat']>;
    try {
      entry = fs.lstat(path);
    } catch (err) {
      // Not created yet, or gone since its directory was listed: nothing to hand over.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') fail(path, err);
      return;
    }
    if (entry.uid !== account.uid || entry.gid !== account.gid) {
      try {
        fs.lchown(path, account.uid, account.gid);
        result.changed++;
      } catch (err) {
        fail(path, err);
      }
    }
    if (!entry.isDirectory() || entry.isSymbolicLink()) return;
    let names: string[];
    try {
      names = fs.readdir(path);
    } catch (err) {
      fail(path, err);
      return;
    }
    for (const name of names) visit(posix.join(path, name));
  };
  for (const dir of dirs) visit(dir);
  return result;
}

/** What switching needs from the process (node:process in production). */
export interface ProcessIdentity {
  getuid?: () => number;
  geteuid?: () => number;
  setgroups?: (groups: number[]) => void;
  setgid?: (id: number) => void;
  setuid?: (id: number) => void;
}

/** Become `account` for good: supplementary groups first, then the group, then the user. */
export function switchTo(account: Account, proc: ProcessIdentity, env: NodeJS.ProcessEnv): void {
  const { setgroups, setgid, setuid, getuid, geteuid } = proc;
  if (!setgroups || !setgid || !setuid || !getuid || !geteuid) {
    throw new Error('this platform cannot switch users');
  }
  setgroups([account.gid]);
  setgid(account.gid);
  setuid(account.uid);
  if (getuid() !== account.uid || geteuid() !== account.uid) {
    throw new Error(`still running as uid ${geteuid()} after switching to ${account.uid}`);
  }
  env['HOME'] = account.home;
  env['USER'] = account.name;
  env['LOGNAME'] = account.name;
}

export interface RunAsOptions {
  env: NodeJS.ProcessEnv;
  proc: ProcessIdentity;
  fs: OwnershipFs;
  /** The text of /etc/passwd. */
  readPasswd: () => string;
  /** Where relative data paths start, as for Shinobi itself. */
  cwd: string;
  /** The directory that holds Shinobi's code: never handed over. */
  codeDir?: string;
}

export type RunAsOutcome =
  | { switched: false; reason: 'not configured' | 'no user ids' | 'not root' }
  | { switched: true; account: Account; dirs: string[]; handOver: HandOverResult };

/**
 * Started as root with SHINOBI_RUN_AS set: hand the data directories to that
 * account and become it. Throws when the account does not exist or is root, a
 * data directory is a system directory or holds the code, or the switch fails:
 * carrying on as root would be the very thing this prevents.
 */
export function runAsConfiguredAccount(options: RunAsOptions): RunAsOutcome {
  const name = (options.env['SHINOBI_RUN_AS'] ?? '').trim();
  if (name.length === 0) return { switched: false, reason: 'not configured' };
  const { getuid } = options.proc;
  if (!getuid) return { switched: false, reason: 'no user ids' };
  if (getuid() !== 0) return { switched: false, reason: 'not root' };

  const account = findAccount(options.readPasswd(), name);
  if (!account) throw new Error(`SHINOBI_RUN_AS names "${name}", which is not an account in /etc/passwd`);
  if (account.uid === 0) throw new Error(`SHINOBI_RUN_AS names "${name}", which is root`);

  const dirs = dataDirectories(options.env, account, options.cwd);
  for (const dir of dirs) {
    const refusal = refusalFor(dir, options.codeDir);
    if (refusal) throw new Error(`will not hand ${dir} to ${name}: ${refusal}. Check the SHINOBI_*_DIR and SHINOBI_DB_PATH variables`);
  }
  // Before switching: afterwards the account cannot take over what root owns.
  const result = handOver(dirs, account, options.fs);
  switchTo(account, options.proc, options.env);
  return { switched: true, account, dirs, handOver: result };
}
