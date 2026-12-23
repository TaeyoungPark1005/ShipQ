import { catalogs } from '../i18n.js';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPlayCredentials } from '../adapters/play.js';
import { resolveAscCredentials, type AscCredentialSource } from './asc-credentials.js';
import type { App } from '../types.js';

type McpRuntime = { command: string; args: string[]; env: Record<string, string>; built?: boolean };
type Options = { env?: NodeJS.ProcessEnv; home?: string; projectRoot?: string; mcp?: McpRuntime };
const root = fileURLToPath(new URL('../../', import.meta.url));
const projectRoot = basename(root.replace(/\/$/, '')) === 'dist-electron' ? resolve(root, '..') : root;

async function file(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); } catch { return false; }
}
async function object(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 1024 * 1024) return;
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Missing, unreadable, or malformed credentials are not configured. */ }
}
const present = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
async function playKey(path: string): Promise<boolean> {
  const value = await object(path);
  return value?.type === 'service_account' && present(value.client_email) && present(value.private_key);
}

export interface PlayCredentialWarning {
  code: 'PLAY_SHARED_SERVICE_ACCOUNT';
  message: string;
  projectDomain?: string;
  consumers: string[];
  keyPaths: string[];
}

type CredentialUse = { consumer: string; keyPath: string; projectDomain?: string };
type PlaySource = 'env' | 'shipq' | 'config' | 'appfile' | 'app' | 'none';
const sharedPlayKeyPath = (home: string) => join(home, '.config', 'shipq', 'play-service-account.json');
const playSourceRank: Record<Exclude<PlaySource, 'none'>, number> = { env: 5, shipq: 4, app: 3, config: 2, appfile: 1 };

const SHARED_PLAY_ACCOUNT_MESSAGE: string = catalogs.ko['guidance.sharedPlayAccount'];

function canonicalConsumer(name: string): string {
  return name.toLowerCase().replace(/-android$/i, '');
}

function emailDomain(email: unknown): string | undefined {
  if (typeof email !== 'string') return;
  const parts = email.split('@');
  if (parts.length !== 2) return;
  const domain = parts[1]!.toLowerCase();
  return /^[a-z0-9](?:[a-z0-9.-]{0,178}[a-z0-9])?$/.test(domain) ? domain : undefined;
}

/** Read keys only to group local uses. The returned warnings never include client_email or private_key. */
export async function sharedPlayCredentialWarnings(apps: readonly App[], options: Pick<Options, 'env' | 'home'> = {}): Promise<PlayCredentialWarning[]> {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? homedir();
  const android = apps.filter(app => app.platform === 'android');
  const groups = new Map<string, CredentialUse[]>();
  const add = async (keyPath: string, consumer: string) => {
    const value = await object(keyPath);
    if (value?.type !== 'service_account' || !present(value.client_email) || !present(value.private_key)) return;
    const email = value.client_email.toLowerCase();
    const use = { consumer: canonicalConsumer(consumer), keyPath, projectDomain: emailDomain(value.client_email) };
    const list = groups.get(email) ?? [];
    if (!list.some(row => row.consumer === use.consumer && row.keyPath === use.keyPath)) list.push(use);
    groups.set(email, list);
  };

  const explicit = env.GOOGLE_PLAY_JSON_KEY || env.GOOGLE_APPLICATION_CREDENTIALS || env.PLAY_SERVICE_ACCOUNT_FILE;
  const appAssignedKeyPaths = new Set<string>();
  if (explicit) {
    for (const app of android) await add(explicit, app.slug);
  } else {
    for (const app of android) {
      try {
        const keyPath = await findPlayCredentials(app, { HOME: home });
        if (app.playKeyPath?.trim()) appAssignedKeyPaths.add(keyPath);
        await add(keyPath, app.slug);
      } catch { /* An app without a readable key is reported by the configured flag instead. */ }
    }
  }
  try {
    for (const entry of await readdir(join(home, '.config'), { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'shipq') continue;
      const keyPath = join(home, '.config', entry.name, 'play-service-account.json');
      if (!appAssignedKeyPaths.has(keyPath)) await add(keyPath, entry.name);
    }
  } catch { /* No readable config directory. */ }

  const warnings: PlayCredentialWarning[] = [];
  for (const allUses of groups.values()) {
    const uses = allUses.filter(use => use.keyPath !== sharedPlayKeyPath(home));
    const consumers = [...new Set(uses.map(use => use.consumer))].sort();
    if (consumers.length < 2) continue;
    const keyPaths = [...new Set(uses.map(use => use.keyPath))].sort();
    const projectDomain = uses.map(use => use.projectDomain).find(present);
    warnings.push({
      code: 'PLAY_SHARED_SERVICE_ACCOUNT', message: SHARED_PLAY_ACCOUNT_MESSAGE,
      ...(projectDomain ? { projectDomain } : {}), consumers, keyPaths,
    });
  }
  return warnings.sort((a, b) => a.consumers.join(',').localeCompare(b.consumers.join(',')));
}

/** Local inspection only. Never return credential contents. AUTH diagnostics may expose only the key path and email domain. */
export async function inspectSetup(apps: readonly App[], options: Options = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? homedir();
  let asc: { configured: boolean; source: AscCredentialSource } = { configured: false, source: 'none' };
  try {
    const resolved = await resolveAscCredentials(env, home);
    if (resolved.source !== 'none' && await file(resolved.keyPath)) asc = { configured: true, source: resolved.source };
  } catch { /* Partial or malformed credentials are reported as not configured. */ }
  const android = apps.filter(app => app.platform === 'android');
  let source: PlaySource = 'none';
  let detectedAppsCount = 0;
  const explicit = env.GOOGLE_PLAY_JSON_KEY || env.GOOGLE_APPLICATION_CREDENTIALS || env.PLAY_SERVICE_ACCOUNT_FILE;
  if (explicit) {
    if (await playKey(explicit)) { source = 'env'; detectedAppsCount = android.length; }
  } else {
    for (const app of android) {
      try {
        const path = await findPlayCredentials(app, { HOME: home });
        if (!await playKey(path)) continue;
        detectedAppsCount++;
        const kind: Exclude<PlaySource, 'none'> = path === sharedPlayKeyPath(home) ? 'shipq' : app.playKeyPath?.trim() ? 'app' : path.startsWith(join(home, '.config') + '/') ? 'config' : 'appfile';
        if (source === 'none' || playSourceRank[kind] > playSourceRank[source]) source = kind;
      } catch { /* No readable key for this app. */ }
    }
    if (source === 'none' || source === 'appfile') {
      try {
        for (const entry of await readdir(join(home, '.config'), { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const keyPath = join(home, '.config', entry.name, 'play-service-account.json');
          if (await playKey(keyPath)) {
            source = entry.name === 'shipq' ? 'shipq' : 'config'; break;
          }
        }
      } catch { /* No readable config directory. */ }
    }
  }
  const warnings = await sharedPlayCredentialWarnings(apps, { env, home });
  const runtime = options.mcp ?? {
    command: 'node',
    args: [join(options.projectRoot ?? projectRoot, 'dist', 'mcp', 'index.js')],
    env: {},
  };
  const scriptPath = runtime.args[0] ?? '';
  const shorten = (value: string) => value.startsWith(home + '/') ? '~/' + value.slice(home.length + 1) : value;
  const displayPath = shorten(scriptPath);
  const displayCommand = shorten(runtime.command);
  const blockedReason = runtime.command.includes('/AppTranslocation/') ? 'app-translocation'
    : runtime.command.startsWith('/Volumes/') ? 'removable-volume' : undefined;
  const built = runtime.built ?? (scriptPath ? await file(scriptPath) : false);
  return { asc, play: { configured: source !== 'none', source, detectedAppsCount,
      ...(warnings.length ? { warnings } : {}) },
    mcp: {
      command: runtime.command, args: runtime.args, env: runtime.env,
      scriptPath, displayPath, displayCommand,
      built, ready: built && !blockedReason,
      ...(blockedReason ? { blockedReason } : {}),
    }, fastlaneRequired: false as const };
}
