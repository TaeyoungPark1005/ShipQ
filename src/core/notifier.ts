import { quietAt } from './preferences.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Repository } from '../db/repository.js';
import type { App, CelebrationSound, NotificationKind, NotificationMeta, Warning } from '../types.js';

const exec = promisify(execFile);
const VALID_SOUNDS = new Set<CelebrationSound>(['Glass', 'Hero', 'Funk', 'Ping', 'Purr']);
const script = [
  'on run argv',
  'display notification (item 1 of argv) with title "ShipQ"',
  'end run',
];
const soundScript = [
  'on run argv',
  'display notification (item 1 of argv) with title "ShipQ" sound name (item 2 of argv)',
  'end run',
];
type Hook = 'slack' | 'discord';
function validWebhook(hook: Hook, endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return false;
    return hook === 'slack'
      ? url.hostname === 'hooks.slack.com' && /^\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(url.pathname)
      : url.hostname === 'discord.com' && /^\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(url.pathname);
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}
// Desktop test notifications can use a synthetic app without repository state.
export type NativeNotify = (app: Omit<App, 'sync' | 'next' | 'approvedAt' | 'pendingReleaseHours'>, warn: Warning, message: string, meta?: NotificationMeta) => Promise<void>;

const nativeNotify: NativeNotify = async (_app, warn, message, meta) => {
  if (process.platform === 'darwin') {
    try {
      const sound = meta?.kind === 'approved' && meta.sound && VALID_SOUNDS.has(meta.sound) ? meta.sound : null;
      const args = sound
        ? [...soundScript.flatMap(line => ['-e', line]), '--', message, sound]
        : [...script.flatMap(line => ['-e', line]), '--', message];
      await exec('/usr/bin/osascript', args, { timeout: 5000 });
    } catch {
      warn('macos_notification_failed');
    }
  }
};

export async function notify(app: App, warn: Warning, message: string, configured: string | null,
  native: NativeNotify = nativeNotify, meta?: NotificationMeta): Promise<void> {
  const endpoints = new Map<string, Hook>();
  for (const [hook, endpoint] of [['slack', process.env.SHIPQ_SLACK_WEBHOOK_URL],
    ['discord', process.env.SHIPQ_DISCORD_WEBHOOK_URL]] as const) {
    if (!endpoint) continue;
    if (validWebhook(hook, endpoint)) endpoints.set(endpoint, hook);
    else warn(`${hook}_webhook_invalid`);
  }
  if (configured) {
    const url = URL.parse(configured);
    if (url?.protocol !== 'https:' || url.username || url.password) warn('webhook_invalid');
    else endpoints.set(configured, ['discord.com', 'discordapp.com'].includes(url.hostname) ? 'discord' : 'slack');
  }
  async function send(endpoint: string, hook: Hook) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(hook === 'slack' ? { text: message } : { content: message }),
        signal: AbortSignal.timeout(5000), redirect: 'error',
      });
      if (!response.ok) warn(`${hook}_notification_failed`);
    } catch {
      warn(`${hook}_notification_failed`);
    }
  }
  await Promise.all([
    Promise.resolve().then(() => native(app, warn, message, meta)).catch(() => warn('macos_notification_failed')),
    ...Array.from(endpoints, ([endpoint, hook]) => send(endpoint, hook)),
  ]);
}

export function announcer(repo: Repository, current: App, warn: Warning, nativeNotify?: NativeNotify) {
  const prefs = repo.notificationSettings();
  return (message: string, kind: NotificationKind = 'info') => {
    const approved = kind === 'approved';
    const enabled = kind === 'rejected' ? prefs.kinds.rejected
      : kind === 'stalled' ? prefs.kinds.stalled
      : kind === 'pending_release' ? prefs.kinds.pendingRelease
      : kind === 'sync_failing' ? prefs.kinds.syncFailing
      : kind.startsWith('auto_submit_') ? prefs.kinds.autoSubmit : true;
    if (!enabled) return Promise.resolve();
    const silent = (approved && !prefs.reviewApprovedMac) || (kind !== 'rejected' && quietAt(prefs.quietHours, repo.now()));
    const native = silent ? async () => {} : nativeNotify;
    const meta: NotificationMeta = {
      kind,
      appSlug: current.slug,
      version: current.version,
      sound: approved ? prefs.celebrationSound : 'none',
      effect: approved ? prefs.celebrationEffect : 'none',
    };
    repo.audit('notified', current.id, undefined, kind);
    return notify(current, warn, message, repo.webhookUrl(), native, meta);
  };
}
