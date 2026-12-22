import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export type AscCredentialSource = 'env' | 'shipq' | 'blitz' | 'none';
export interface AscCredentials {
  source: Exclude<AscCredentialSource, 'none'>;
  keyId: string;
  issuer: string;
  keyPath: string;
}
export type AscCredentialResolution = AscCredentials | { source: 'none' };
type Env = NodeJS.ProcessEnv;

const present = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const keyIdOf = (disk: Record<string, unknown>) => disk.key_id ?? disk.keyId ?? disk.ASC_KEY_ID;
const issuerOf = (disk: Record<string, unknown>) => disk.issuer_id ?? disk.issuerId ?? disk.ASC_ISSUER_ID;

async function missing(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return true;
    throw error;
  }
}

function expandKeyPath(raw: string, base: string, home: string): string {
  const expanded = raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(base, expanded);
}

async function diskCredentials(path: string, source: 'shipq' | 'blitz', home: string): Promise<AscCredentials | undefined> {
  if (await missing(path)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    if (source === 'shipq') throw new Error('ASC_SHIPQ_CREDENTIALS_INVALID');
    return undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (source === 'shipq') throw new Error('ASC_SHIPQ_CREDENTIALS_INVALID');
    return undefined;
  }
  const disk = value as Record<string, unknown>;
  const keyId = keyIdOf(disk);
  const issuer = issuerOf(disk);
  if (!present(keyId) || !/^[A-Za-z0-9]+$/.test(keyId) || !present(issuer)) {
    if (source === 'shipq') throw new Error('ASC_SHIPQ_CREDENTIALS_INCOMPLETE');
    return undefined;
  }
  const explicit = disk.key_path ?? disk.keyPath;
  if (explicit !== undefined && !present(explicit)) {
    if (source === 'shipq') throw new Error('ASC_SHIPQ_CREDENTIALS_INCOMPLETE');
    return undefined;
  }
  const keyPath = present(explicit)
    ? expandKeyPath(explicit.trim(), dirname(path), home)
    : join(home, '.appstoreconnect', 'private_keys', `AuthKey_${keyId}.p8`);
  return { source, keyId, issuer, keyPath };
}

export async function resolveAscCredentials(env: Env, home = env.HOME || homedir()): Promise<AscCredentialResolution> {
  const keyId = env.ASC_KEY_ID;
  const issuer = env.ASC_ISSUER_ID;
  const keyPath = env.ASC_KEY_FILEPATH;
  if (present(keyId) || present(issuer) || present(keyPath)) {
    if (!(present(keyId) && present(issuer) && present(keyPath))) throw new Error('ASC_PARTIAL_CREDENTIALS');
    return { source: 'env', keyId, issuer, keyPath: expandKeyPath(keyPath.trim(), process.cwd(), home) };
  }
  const shipq = await diskCredentials(join(home, '.config', 'shipq', 'asc-credentials.json'), 'shipq', home);
  if (shipq) return shipq;
  const blitz = await diskCredentials(join(home, '.blitz', 'asc-credentials.json'), 'blitz', home);
  return blitz ?? { source: 'none' };
}
