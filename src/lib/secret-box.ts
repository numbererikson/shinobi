import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir } from './config.js';

/**
 * Seals a secret a plugin's owner entered (a password, an API key) before it
 * goes into the database. `shinobi sync` pushes a snapshot of the whole
 * database to a git repository, so a secret stored readable there would stay
 * in that repository's history. The key lives in `<config dir>/secret.key`,
 * next to the dashboard token and outside the database, and is created on the
 * first seal. A database restored without its key reads every sealed value as
 * missing: the owner enters it again.
 *
 * AES-256-GCM; the context (the plugin and the setting) is bound in as
 * additional data, so a sealed value copied to another setting does not open.
 */

const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;

export function secretKeyPath(): string {
  return join(configDir(), 'secret.key');
}

function readKey(): Buffer | null {
  const path = secretKeyPath();
  if (!existsSync(path)) return null;
  const key = Buffer.from(readFileSync(path, 'utf-8').trim(), 'base64');
  if (key.length !== KEY_BYTES) throw new Error(`${path} does not hold a ${KEY_BYTES}-byte key`);
  return key;
}

function keyForSealing(): Buffer {
  const existing = readKey();
  if (existing) return existing;
  const path = secretKeyPath();
  mkdirSync(configDir(), { recursive: true });
  try {
    // wx: a key another process wrote a moment ago is never replaced.
    writeFileSync(path, `${randomBytes(KEY_BYTES).toString('base64')}\n`, { encoding: 'utf-8', flag: 'wx', mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows filesystems often reject chmod; the file is still in the user's config dir.
  }
  const key = readKey();
  if (!key) throw new Error(`could not create ${path}`);
  return key;
}

export function sealSecret(plain: string, context: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyForSealing(), iv);
  cipher.setAAD(Buffer.from(context, 'utf-8'));
  const body = Buffer.concat([cipher.update(plain, 'utf-8'), cipher.final()]);
  return [VERSION, iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}

/** The secret, or null when there is no key, another key sealed it, or it was sealed for another context. */
export function openSecret(sealed: string, context: string): string | null {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== VERSION || iv === undefined || tag === undefined || body === undefined) return null;
  const key = readKey();
  if (!key) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(context, 'utf-8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf-8');
  } catch {
    return null;
  }
}
