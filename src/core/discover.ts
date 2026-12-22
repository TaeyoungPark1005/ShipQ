import { constants } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { t } from '../i18n.js';

export interface DiscoveryCandidate {
  name: string;
  slug: string;
  repoPath: string;
  platform: 'ios' | 'macos' | 'android';
  bundleId?: string;
  packageName?: string;
  evidence: string[];
}

const sourceLimit = 512 * 1024;
const auxiliaryIdentifier = /(?:[._-](?:Test|Watch(?:KitApp|KitExtension)?|Intents?|Clip|Probe|Notify|Notification[-_]?Service|Share)(?:[._-]|$)|[._-][^.]*?(?:Tests|Extension|Widgets?)(?:[._-]|$))/i;

export class DiscoveryRootRequiredError extends Error {
  constructor() {
    super(`DISCOVERY_ROOT_REQUIRED: ${t('discover.rootRequired')}`);
    this.name = 'DiscoveryRootRequiredError';
  }
}

export class DiscoveryRootNotFoundError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`DISCOVERY_ROOT_NOT_FOUND: ${t('discover.rootNotFound', { path })}`);
    this.name = 'DiscoveryRootNotFoundError';
    this.path = path;
  }
}

export class DiscoveryRootUnreadableError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`DISCOVERY_ROOT_UNREADABLE: ${t('discover.rootUnreadable', { path })}`);
    this.name = 'DiscoveryRootUnreadableError';
    this.path = path;
  }
}

export interface DiscoveryRoot {
  path: string;
  explicit: boolean;
}

export function expandDiscoveryRoot(root: string, home = homedir()): string {
  const trimmed = root.trim();
  const expanded = trimmed === '~' ? home : trimmed.startsWith('~/') ? join(home, trimmed.slice(2)) : trimmed;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(expanded);
}

export function resolveDiscoveryRootEntries(input: {
  root?: string;
  env?: NodeJS.ProcessEnv;
  repoPaths?: readonly string[];
  home?: string;
} = {}): DiscoveryRoot[] {
  const explicit = input.root?.trim() || input.env?.SHIPQ_PROJECTS_ROOT?.trim();
  const home = input.home ?? input.env?.HOME ?? homedir();
  if (explicit) return [{ path: expandDiscoveryRoot(explicit, home), explicit: true }];
  const roots = [...new Set((input.repoPaths ?? [])
    .filter(path => typeof path === 'string' && path.trim())
    .map(path => dirname(resolve(expandDiscoveryRoot(path, home)))))];
  if (roots.length) return roots.map(path => ({ path, explicit: false }));
  throw new DiscoveryRootRequiredError();
}

export function resolveDiscoveryRoots(input: Parameters<typeof resolveDiscoveryRootEntries>[0] = {}): string[] {
  return resolveDiscoveryRootEntries(input).map(root => root.path);
}

/** Read local source files only. No build, Git, Fastlane, or network calls. */
async function rootMissing(path: string): Promise<boolean> {
  try {
    return !(await stat(path)).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return true;
    if (code === 'EACCES' || code === 'EPERM') throw new DiscoveryRootUnreadableError(path);
    throw error;
  }
}

async function rootEntries(root: DiscoveryRoot) {
  try {
    return await entries(root.path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') throw new DiscoveryRootUnreadableError(root.path);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      if (root.explicit) throw new DiscoveryRootNotFoundError(root.path);
      return undefined;
    }
    throw error;
  }
}

export async function discoverApps(roots: string | readonly string[] | readonly DiscoveryRoot[] | undefined): Promise<DiscoveryCandidate[]> {
  if (!roots || (Array.isArray(roots) && !roots.length)) throw new DiscoveryRootRequiredError();
  const requested: DiscoveryRoot[] = (typeof roots === 'string' ? [roots] : roots)
    .map(root => typeof root === 'string' ? { path: root, explicit: true } : root);
  const candidates: DiscoveryCandidate[] = [];
  let scanned = 0;
  for (const root of requested) {
    if (await rootMissing(root.path)) {
      if (root.explicit) throw new DiscoveryRootNotFoundError(root.path);
      continue;
    }
    const repos = await rootEntries(root);
    if (!repos) continue;
    scanned++;
    for (const repo of repos) {
      if (!repo.isDirectory() || repo.name.startsWith('.')) continue;
      const repoPath = join(root.path, repo.name);
      const evidence: Record<DiscoveryCandidate['platform'], Set<string>> = { ios: new Set(), macos: new Set(), android: new Set() };
      const ids: Record<DiscoveryCandidate['platform'], Set<string>> = { ios: new Set(), macos: new Set(), android: new Set() };
      const collect = (platform: DiscoveryCandidate['platform'], relative: string, identifier?: string): void => {
        evidence[platform].add(relative);
        if (identifier && !auxiliaryIdentifier.test(identifier) && /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(identifier)) ids[platform].add(identifier);
      };
      async function scan(relative: string, depth: number): Promise<void> {
        for (const item of await entries(join(repoPath, relative))) {
          if (item.name.startsWith('.') || item.isSymbolicLink()) continue;
          const path = join(relative, item.name);
          if (item.isDirectory() && item.name.endsWith('.xcodeproj')) {
            const file = join(path, 'project.pbxproj');
            const source = await readCandidate(join(repoPath, file));
            if (source !== undefined) {
              const platforms: DiscoveryCandidate['platform'][] = [];
              if (/SDKROOT\s*=\s*iphoneos|IPHONEOS_DEPLOYMENT_TARGET|SUPPORTED_PLATFORMS\s*=\s*"[^"]*iphoneos/.test(source)) platforms.push('ios');
              if (/SDKROOT\s*=\s*macosx|MACOSX_DEPLOYMENT_TARGET|SUPPORTED_PLATFORMS\s*=\s*"[^"]*macosx/.test(source)) platforms.push('macos');
              for (const platform of platforms) {
                collect(platform, file);
                for (const match of source.matchAll(/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([\w.-]+)"?\s*;/g)) {
                  collect(platform, file, match[1]);
                }
              }
            }
            continue;
          }
          if (item.isDirectory() && depth > 0 && !/^(node_modules|Pods|build|dist|vendor|Carthage|DerivedData|public|tests?)$/i.test(item.name)) {
            await scan(path, depth - 1);
            continue;
          }
          if (!item.isFile()) continue;
          const platformFolder = relative.split('/')[0];
          if (item.name.endsWith('.xcconfig') && (platformFolder === 'ios' || platformFolder === 'macos')) {
            const source = await readCandidate(join(repoPath, path));
            if (source !== undefined) {
              for (const match of source.matchAll(/^\s*PRODUCT_BUNDLE_IDENTIFIER\s*=\s*([\w.-]+)\s*(?:\/\/[^\r\n]*)?$/gm)) {
                collect(platformFolder, path, match[1]);
              }
            }
          }
          if (/^build\.gradle(?:\.kts)?$/.test(item.name)) {
            const source = await readCandidate(join(repoPath, path));
            if (source !== undefined) {
              for (const match of source.matchAll(/\bapplicationId\s*(?:=\s*|\(\s*)?["']([\w.-]+)["']/g)) {
                collect('android', path, match[1]);
              }
            }
          }
          if ((item.name === 'Appfile' || item.name === 'Fastfile') && basename(relative) === 'fastlane') {
            const source = await readCandidate(join(repoPath, path));
            if (source === undefined) continue;
            for (const match of source.matchAll(/^\s*(app_identifier|package_name)\s*\(?\s*["']([\w.-]+)["']/gm)) {
              collect(match[1] === 'package_name' ? 'android' : relative.split('/').includes('macos') ? 'macos' : 'ios', path, match[2]);
            }
          }
        }
      }
      await scan('', 3);
      for (const platform of ['ios', 'macos', 'android'] as const) {
        if (!evidence[platform].size) continue;
        const values = ids[platform].size ? [...ids[platform]].sort() : [undefined];
        const repoSlug = repo.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z0-9]+/, '') || 'app';
        for (const identifier of values) {
          const suffix = values.length > 1 && identifier
            ? '-' + identifier.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
            : '';
          candidates.push({
            name: repo.name,
            slug: repoSlug + '-' + platform + suffix,
            repoPath,
            platform,
            ...(identifier ? platform === 'android' ? { packageName: identifier } : { bundleId: identifier } : {}),
            evidence: [...evidence[platform]].sort(),
          });
        }
      }
    }
  }
  if (!scanned) throw new DiscoveryRootRequiredError();
  const unique = new Map<string, DiscoveryCandidate>();
  for (const candidate of candidates) {
    const key = [candidate.repoPath, candidate.platform, candidate.bundleId ?? candidate.packageName ?? '', candidate.slug].join('\0');
    if (!unique.has(key)) unique.set(key, candidate);
  }
  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name) || a.platform.localeCompare(b.platform));
}

async function entries(path: string) {
  return readdir(path, { withFileTypes: true });
}

async function readCandidate(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP') return undefined;
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > sourceLimit) return undefined;
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}
