import { needsSyncAttention, type TrayApp } from './interaction.js';
import type { Server } from 'node:http';
import { listenHost, listenPort } from '../src/server/index.js';
import { tick, type TickOptions, type TickResult } from '../src/core/worker.js';
import type { Repository } from '../src/db/repository.js';
import type { Adapter, App } from '../src/types.js';
import { t } from '../src/i18n.js';

export const workerInterval = 5 * 60_000;

// A timer can become overdue in sleep and fire before macOS restores networking.
export function scheduleSync(sync: () => void, online: () => boolean) {
  let timer: NodeJS.Timeout;
  let suspended = false;
  const recovery = 30_000;
  function schedule(delay: number) {
    clearTimeout(timer);
    const due = Date.now() + delay;
    timer = setTimeout(() => {
      if (suspended) return;
      if (Date.now() - due > recovery || !online()) return schedule(recovery);
      schedule(workerInterval);
      sync();
    }, delay);
  }
  function suspend() { suspended = true; clearTimeout(timer); }
  function resume() { suspended = false; schedule(recovery); }
  schedule(workerInterval);
  return { suspend, resume };
}

export async function listen(server: Server, preferred = listenPort): Promise<string> {
  function bind(port: number) {
    return new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => {
        server.off('listening', ready);
        reject(error);
      };
      const ready = () => {
        server.off('error', failed);
        resolve();
      };
      server.once('error', failed).once('listening', ready).listen(port, listenHost);
    });
  }
  try { await bind(preferred); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    await bind(0);
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing_local_address');
  return `http://${listenHost}:${address.port}/`;
}

export function summary(apps: TrayApp[], paused: boolean) {
  const count = (slot: App['slot']) => apps.filter(app => app.slot === slot).length;
  return t('runtime.summary', {
    occupied: count('OCCUPIED'), free: count('FREE'), rejected: count('REJECTED'),
    unchecked: apps.filter(needsSyncAttention).length,
    state: paused ? t('runtime.paused') : t('runtime.running'),
  });
}

export function externalLink(raw: unknown) {
  if (typeof raw !== 'string' || !/^https:\/\/(appstoreconnect\.apple\.com|play\.google\.com)\//i.test(raw)
      || /[\\\s\x00-\x1f]/.test(raw)) return;
  const url = URL.parse(raw);
  if (!url || !['https://appstoreconnect.apple.com', 'https://play.google.com'].includes(url.origin)) return;
  return url.href;
}

// Track dashboard jobs too: an HTTP client can disconnect before its tick finishes.
export function desktopWorker(repo: Repository, notify: TickOptions['notify'], adapter?: Adapter) {
  const active = new Set<Promise<TickResult>>();
  async function track(options: TickOptions) {
    const job = tick(repo, { ...options, notify }, adapter);
    active.add(job);
    try { return await job; }
    finally { active.delete(job); }
  }
  return {
    run: (options: TickOptions = {}) => track({ appId: options.appId, dryRun: true, syncOnly: true }),
    periodic: () => track({ periodic: true, allowAutoSubmit: true, syncOnly: !repo.apps().some(app => app.autoSubmit) }),
    drain: () => Promise.allSettled(active),
  };
}
