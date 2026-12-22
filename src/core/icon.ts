import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { App } from '../types.js';

const limit = 2 * 1024 * 1024;
const ignore = /^(?:\.|node_modules$|Pods$|build$|dist$|vendor$|DerivedData$|target$|Library$|coverage$|release$)/i;
const densities = ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi', 'mdpi', 'ldpi'];

async function readPng(path: string) {
  if (await realpath(path) !== path) return;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || stat.size < 33 || await realpath(path) !== path) return;
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== stat.size || bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452') return;
    const size = bytes.readUInt32BE(16);
    if (size && size <= 4096 && size === bytes.readUInt32BE(20)) return { bytes, size };
  } finally { await file.close(); }
}

export async function appIcon({ repoPath, platform }: Pick<App, 'repoPath' | 'platform'>) {
  if (!isAbsolute(repoPath) || repoPath.split(sep).includes('..') || resolve(repoPath) === sep) return;
  const root = await realpath(repoPath).catch(() => undefined);
  if (!root || !(await lstat(repoPath).catch(() => undefined))?.isDirectory()) return;
  const android = platform === 'android';
  const pending = [{ path: root, depth: 0 }];
  const candidates: { path: string; rank: number }[] = [];
  for (let i = 0; i < pending.length && i < 3000; i++) {
    const { path, depth } = pending[i]!;
    if (await realpath(path).catch(() => undefined) !== path) continue;
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory() && depth < 12 && !ignore.test(entry.name) && pending.length < 3000) {
        if (android && entry.name === 'res') {
          densities.forEach((density, rank) => candidates.push({ path: join(child, 'mipmap-' + density, 'ic_launcher.png'), rank }));
        } else if (!android || !['assets', 'java', 'kotlin'].includes(entry.name)) {
          pending.push({ path: child, depth: depth + 1 });
        }
      } else if (!android && entry.isFile() && path.endsWith('/AppIcon.appiconset') && /\.png$/i.test(entry.name)) {
        candidates.push({ path: child, rank: /1024/.test(entry.name) ? 0 : 1 });
      }
    }
  }
  const score = (c: typeof candidates[number]) => c.rank +
    (/watch|\/wear\/|widget|extension/i.test(c.path.slice(root.length)) ? 100 : 0) +
    (android && !c.path.includes('/app/src/main/res/') ? 10 : 0) +
    (!android && /dark|tinted/i.test(c.path.slice(root.length)) ? 5 : 0);
  let best: Awaited<ReturnType<typeof readPng>>;
  let rank = Infinity;
  for (const candidate of candidates.sort((a, b) => score(a) - score(b)).slice(0, 128)) {
    if (score(candidate) > rank) break;
    const png = await readPng(candidate.path).catch(() => undefined);
    if (png && (!best || png.size > best.size)) {
      best = png;
      rank = score(candidate);
      if (android || png.size === 1024) break;
    }
  }
  return best?.bytes;
}
