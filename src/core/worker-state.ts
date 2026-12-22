import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Repository } from '../db/repository.js';
import type { App } from '../types.js';

const memoryLocks = new WeakSet<Repository>();

export function writeEnabled(app: Pick<App, 'platform'>): boolean {
  return (app.platform === 'android' ? process.env.PLAY_WRITE_APPROVED : process.env.ASC_WRITE_APPROVED) === '1';
}

export function acquire(repo: Repository): (() => void) | undefined {
  if (repo.path === ':memory:') {
    if (memoryLocks.has(repo)) return undefined;
    memoryLocks.add(repo);
    return () => { memoryLocks.delete(repo); };
  }
  const path = `${repo.path}.lock`;
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
    throw error;
  }
  try {
    writeFileSync(fd, `${process.pid}\n`);
  } catch (error) {
    unlinkSync(path);
    throw error;
  } finally {
    closeSync(fd);
  }
  return () => { unlinkSync(path); };
}

interface LockStatus {
  held: boolean;
  pid: number | null;
  alive: boolean | null;
  ageSeconds: number | null;
}
export function lockStatus(repo: Repository): LockStatus {
  const empty = { held: false, pid: null, alive: null, ageSeconds: null };
  if (repo.path === ':memory:') return memoryLocks.has(repo)
    ? { held: true, pid: process.pid, alive: true, ageSeconds: null } : empty;
  const path = `${repo.path}.lock`;
  try {
    const ageSeconds = Math.max(0, Math.floor((Date.now() - statSync(path).mtimeMs) / 1000));
    const raw = readFileSync(path, 'utf8').trim();
    const pid = Number(raw);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(pid) || pid > 0x7fffffff) {
      return { ...empty, held: true, ageSeconds };
    }
    let alive: boolean | null = true;
    try { process.kill(pid, 0); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      alive = code === 'ESRCH' ? false : code === 'EPERM' ? true : null;
    }
    return { held: true, pid, alive, ageSeconds };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? empty : { ...empty, held: true };
  }
}
