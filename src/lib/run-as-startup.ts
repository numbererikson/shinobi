// The first module cli.ts imports, so it runs before any other module of
// Shinobi: started as root with SHINOBI_RUN_AS set (the Docker image), the
// process hands its data directories to that account and becomes it
// (run-as.ts). It imports nothing of Shinobi but run-as.ts, so no other module
// has opened a file by then; run-as.test.ts checks both.

import { lchownSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { runAsConfiguredAccount } from './run-as.js';

try {
  const outcome = runAsConfiguredAccount({
    env: process.env,
    proc: process,
    fs: {
      lstat: (path) => lstatSync(path),
      lchown: (path, uid, gid) => lchownSync(path, uid, gid),
      readdir: (path) => readdirSync(path),
    },
    readPasswd: () => readFileSync('/etc/passwd', 'utf-8'),
    cwd: process.cwd(),
    codeDir: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'),
  });
  if (outcome.switched) {
    const { account, dirs, handOver } = outcome;
    if (handOver.changed > 0) {
      process.stderr.write(`shinobi: handed ${handOver.changed} file(s) in ${dirs.join(', ')} to ${account.name} (uid ${account.uid})\n`);
    }
    if (handOver.failed > 0) {
      const first = handOver.failures.map((f) => `${f.path}: ${f.error}`).join('; ');
      process.stderr.write(`shinobi: ${handOver.failed} file(s) could not be handed to ${account.name}: ${first}\n`);
    }
  }
} catch (err) {
  process.stderr.write(
    `shinobi: cannot run as ${process.env['SHINOBI_RUN_AS']}: ${err instanceof Error ? err.message : String(err)}\n` +
      'A container can also start as that account directly (docker run --user <uid>:<gid>) with a data volume it can write.\n',
  );
  process.exit(1);
}
