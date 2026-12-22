import { APPROVED_STATES } from './review-states.js';
import { unlinkSync } from 'node:fs';
import { acquire, lockStatus, writeEnabled } from './worker-state.js';
export { lockStatus, writeEnabled } from './worker-state.js';
import type { Adapter, App, Preflight, QueueItem, Resolution, Slot, Snapshot, Warning } from '../types.js';
import { isStuck, RepositoryError, type Repository } from '../db/repository.js';
import { announcer, type NativeNotify } from './notifier.js';
import { syncInterval } from './preferences.js';
import { normalizeSyncError, syncErrorCode } from './sync-error.js';
import { observedOutcome } from './slot-policy.js';
import { t } from '../i18n.js';

export interface TickOptions {
  now?: () => number;
  periodic?: boolean;
  dryRun?: boolean;
  syncOnly?: boolean;
  appId?: number;
  notify?: NativeNotify;
  allowAutoSubmit?: boolean;
}
interface AppResult {
  appId: number;
  slot?: Slot;
  candidateId?: number;
  outcome: string;
}
export interface TickResult {
  mode: 'sync' | 'dry-run' | 'live';
  status: 'ok' | 'busy' | 'warning';
  apps: AppResult[];
  warnings: { appId?: number; code: string }[];
}

const safeCode = /^[a-zA-Z0-9_.:-]{1,80}$/;

async function resolveAdapter(app: App): Promise<Adapter> {
  return app.platform === 'android' ? (await import('../adapters/play.js')).play : (await import('../adapters/asc.js')).asc;
}
function validSnapshot(snapshot: Snapshot): boolean {
  return ['FREE','OCCUPIED','REJECTED','UNKNOWN'].includes(snapshot.slot) &&
    [snapshot.version, snapshot.build].every(value => value === undefined || typeof value === 'string') &&
    typeof snapshot.state === 'string' && safeCode.test(snapshot.state);
}

function recover(repo: Repository, automatic: boolean) {
  return repo.withLockRecovery(() => {
    const lock = lockStatus(repo);
    if (lock.alive !== false) {
      if (automatic) return [];
      throw new RepositoryError(409, lock.alive ? 'lock_holder_alive' : 'lock_not_recoverable');
    }
    const pending = repo.queue().filter(item => item.status === 'submitting');
    if (!automatic || !pending.length) {
      unlinkSync(`${repo.path}.lock`);
      repo.audit(automatic ? 'lock_auto_cleared' : 'lock_cleared', undefined, undefined, String(lock.pid));
    }
    return pending;
  });
}

export function clearLock(repo: Repository) {
  return { needsResolve: recover(repo, false).map(item => item.id) };
}

const thresholds: Record<string, number> = {
  AUTH: 1, NOT_FOUND: 1, UNEXPECTED: 3, RATE_LIMIT: 6, TIMEOUT: 6, SERVER: 6, NETWORK: Infinity,
};

function warning(repo: Repository, appId: number, result?: TickResult): Warning {
  return input => {
    let code = safeCode.test(input) ? input : 'unrecognized_adapter_warning';
    const playPrefix = 'PLAY_LIFECYCLE_UNAVAILABLE:';
    if (code === 'unrecognized_adapter_warning' && input.startsWith(playPrefix)) {
      const encoded = playPrefix + normalizeSyncError(input.slice(playPrefix.length));
      if (encoded.length <= 1600) code = encoded;
    }
    result?.warnings.push({ appId, code });
    repo.audit('worker_warning', appId, undefined, code);
  };
}

async function readSnapshot(app: App, warn: Warning, adapter?: Adapter) {
  let snapshot: Snapshot;
  let provider: Adapter | undefined;
  try {
    provider = adapter ?? await resolveAdapter(app);
    snapshot = await provider.syncApp(app, warn);
    if (!validSnapshot(snapshot)) throw new Error('invalid_snapshot');
    if (snapshot.error !== undefined) {
      snapshot = { slot: 'UNKNOWN', state: 'UNKNOWN', error: snapshot.error };
    }
  } catch {
    warn('provider_sync_failed');
    snapshot = { slot: 'UNKNOWN', state: 'UNKNOWN', error: 'UNEXPECTED' };
  }
  return { snapshot, provider };
}

async function refresh(repo: Repository, app: App, warn: Warning, read: Awaited<ReturnType<typeof readSnapshot>>, native?: NativeNotify, startedAt = repo.now()) {
  const { snapshot, provider } = read;
  const rejected = repo.recordSnapshot(app.id, snapshot);
  repo.recordSync(app.id, snapshot.error, startedAt);
  const current = repo.app(app.id);
  const announce = announcer(repo, current, warn, native);
  const prefs = repo.notificationSettings();
  const { error, failCount } = current.sync;
  const errorCode = syncErrorCode(error);
  if (prefs.kinds.syncFailing && errorCode && failCount >= thresholds[errorCode] && repo.markSyncAlerted(app.id)) {
    await announce(t('notify.syncFailing', { slug: app.slug, code: errorCode }), 'sync_failing');
  }
  const wasApproved = Boolean(app.storeState && APPROVED_STATES.has(app.storeState));
  const isApproved = APPROVED_STATES.has(snapshot.state);
  if (rejected) await announce(snapshot.state === 'DEVELOPER_REJECTED'
    ? t('notify.withdrawn', { slug: app.slug })
    : t('notify.rejected', { slug: app.slug }), 'rejected');
  if (app.slot === 'OCCUPIED' && !wasApproved && isApproved) {
    await announce(t('notify.approvedPending', { slug: app.slug }), 'approved');
  } else if (app.slot === 'OCCUPIED' && snapshot.slot === 'FREE' && !wasApproved) {
    await announce(t('notify.approvedFree', { slug: app.slug }), 'approved');
  }
  if (prefs.kinds.stalled && current.stalled && repo.markStall(app.id, prefs.stallRepeatHours)) {
    await announce(t('notify.stalled', { slug: app.slug, hours: current.reviewElapsedHours ?? 0 }), 'stalled');
  }
  if (prefs.kinds.pendingRelease && current.approvedAt && repo.markRelease(app.id, prefs.pendingReleaseHours)) {
    await announce(t('notify.pendingRelease', { slug: app.slug, hours: current.pendingReleaseHours ?? 0 }), 'pending_release');
  }
  if (snapshot.slot === 'UNKNOWN' && !error) warn('provider_slot_unknown');
  return { snapshot, provider, current, announce };
}

export async function resolveSubmission(repo: Repository, itemId: number, outcome: Resolution, adapter?: Adapter) {
  if (outcome !== 'not_submitted' && outcome !== 'complete') throw new RepositoryError(400, 'invalid_outcome');
  const item = repo.item(itemId);
  if (repo.active(item.appId)?.id !== item.id) throw new RepositoryError(409, 'queue_item_not_active');
  const release = acquire(repo);
  if (!release) throw new RepositoryError(409, 'worker_busy');
  try {
    const active = repo.active(item.appId);
    if (active?.id !== item.id) throw new RepositoryError(409, 'queue_item_not_active');
    const app = repo.app(item.appId);
    const warn = warning(repo, item.appId);
    const { snapshot } = await refresh(repo, app, warn, await readSnapshot(app, warn, adapter));
    if (snapshot.error !== undefined) throw new RepositoryError(409, 'store_state_unavailable');
    const evidence = observedOutcome(active, snapshot);
    if (outcome === 'not_submitted' && snapshot.slot === 'OCCUPIED' && active.version === snapshot.version &&
        (active.build === snapshot.artifactId || active.build === snapshot.build)) {
      // recordSnapshot has already reconciled any positive submission evidence.
      throw new RepositoryError(409, 'store_shows_submission');
    }
    if (evidence) return repo.resolveItem(active, evidence, outcome);
    if (outcome === 'complete' && (snapshot.slot !== 'FREE' || snapshot.version !== active.version)) {
      throw new RepositoryError(409, 'store_version_mismatch');
    }
    return repo.resolveItem(active, outcome === 'complete' ? 'complete' : 'cancelled', outcome);
  } finally {
    release();
  }
}

async function checkItem(repo: Repository, item: QueueItem, adapter?: Adapter) {
  if (item.status !== 'queued') throw new RepositoryError(409, 'queue_item_locked');
  const app = repo.app(item.appId);
  const provider = adapter ?? await resolveAdapter(app);
  let result: Preflight;
  try {
    result = await provider.preflight?.(app, item, warning(repo, app.id)) ?? { status: 'failed', code: 'preflight_unavailable' };
  } catch { result = { status: 'failed', code: 'UNEXPECTED' }; }
  if (result.code && !safeCode.test(result.code)) result = { status: 'failed', code: 'UNEXPECTED' };
  if (!repo.recordPreflight(app, item, result)) return { itemId: item.id, status: 'failed', code: 'state_changed' };
  return { itemId: item.id, ...result };
}

export async function checkQueue(repo: Repository, itemId?: number, adapter?: Adapter) {
  const items = itemId === undefined ? repo.queue().filter(item => item.status === 'queued') : [repo.item(itemId)];
  const checks = [];
  for (const item of items) checks.push(await checkItem(repo, item, adapter));
  return { checks };
}

async function readBatch(apps: App[], idleApple: Set<number>, adapter?: Adapter) {
  const reads: Awaited<ReturnType<typeof readSnapshot>>[] = [];
  const warnings = apps.map(() => [] as string[]);
  // Prioritize active apps so their quota headers can spare subsequent idle reads.
  const order = apps.map((app, index) => ({ index, idle: idleApple.has(app.id) }))
    .sort((a, b) => Number(a.idle) - Number(b.idle));
  let next = 0;
  async function consume() {
    while (next < apps.length) {
      const { index, idle } = order[next++];
      if (idle && (adapter ?? await resolveAdapter(apps[index])).deferIdleSync?.()) continue;
      reads[index] = await readSnapshot(apps[index], code => warnings[index].push(code), adapter);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, apps.length) }, consume));
  return { reads, warnings };
}

export async function tick(repo: Repository, options: TickOptions = {}, adapter?: Adapter): Promise<TickResult> {
  if (options.now && options.now !== repo.now) {
    return repo.withClock(options.now, () => tick(repo, { ...options, now: undefined }, adapter));
  }
  const automatic = options.allowAutoSubmit === true;
  const mode = options.syncOnly ? 'sync' : options.dryRun === false || (automatic && options.dryRun !== true) ? 'live' : 'dry-run';
  const result: TickResult = { mode, status: 'ok', apps: [], warnings: [] };
  const release = acquire(repo);
  if (!release) {
    if (lockStatus(repo).alive === false) {
      for (const item of recover(repo, true)) {
        if (!repo.markStuck(item)) continue;
        const app = repo.app(item.appId);
        await announcer(repo, app, warning(repo, app.id, result), options.notify)(
          t('notify.submissionInterrupted', { slug: app.slug }), 'submission_stuck');
      }
    }
    return { ...result, status: 'busy' };
  }
  try {
    const all = options.appId === undefined ? repo.apps() : [repo.app(options.appId)];
    const startedAt = repo.now();
    const idleApple = new Set<number>();
    const apps = options.periodic ? all.filter(app => {
      const queued = Boolean(repo.head(app.id) || repo.active(app.id));
      const interval = syncInterval(app.slot, app.autoSubmit, queued);
      if (app.platform !== 'android' && interval === 1_800_000) idleApple.add(app.id);
      return !app.sync.lastAt || startedAt - Date.parse(app.sync.lastAt) >= interval;
    }) : all;
    const { reads, warnings } = await readBatch(apps, idleApple, adapter);
    for (const [index, app] of apps.entries()) {
      if (!reads[index]) continue;
      const warn = warning(repo, app.id, result);
      warnings[index].forEach(warn);
      const row: AppResult = { appId: app.id, outcome: 'synced' };
      result.apps.push(row);
      const { snapshot, provider, current, announce } = await refresh(repo, app, warn, reads[index], options.notify, startedAt);
      row.slot = snapshot.slot;
      const active = repo.active(app.id);
      // This tick holds the exclusive lock, so a pre-existing submitting row was abandoned.
      if (active && isStuck(active, current.slot, false) && repo.markStuck(active)) {
        await announce(t('notify.submissionCheck', { slug: app.slug }), 'submission_stuck');
      }
      if (!provider || snapshot.error !== undefined) {
        row.outcome = 'sync_failed';
        if (!result.warnings.some(entry => entry.appId === app.id)) warn('provider_sync_failed');
        continue;
      }
      if (options.periodic && provider.preflight) {
        const head = repo.head(app.id);
        if (head && (!head.preflightAt || repo.now() - Date.parse(head.preflightAt) >= 6 * 3_600_000)) {
          await checkItem(repo, head, provider);
        }
      }
      if (mode === 'sync' || (automatic && !current.autoSubmit)) continue;
      if (repo.isPaused() || repo.app(app.id).paused) { row.outcome = 'paused'; continue; }
      if (snapshot.slot !== 'FREE') { row.outcome = 'slot_unavailable'; continue; }
      if (repo.active(app.id)) { row.outcome = 'existing_submission'; continue; }
      const candidate = repo.candidate(app.id, automatic);
      if (!candidate) { row.outcome = 'empty'; continue; }
      row.candidateId = candidate.id;
      if (mode === 'dry-run') { row.outcome = 'would_submit'; continue; }
      if (!adapter && !writeEnabled(app)) { warn('write_approval_missing'); row.outcome = 'write_disabled'; continue; }
      if (!repo.claim(app, candidate, automatic)) { row.outcome = 'state_changed'; continue; }
      let writeBoundaryPassed = false;
      const guard = () => {
        if (!repo.canWrite(app.id, candidate.id, automatic) || (!adapter && !writeEnabled(app))) throw new Error('write_blocked');
        writeBoundaryPassed = true;
      };
      let confirmed: Snapshot;
      let outcome: 'submitted' | 'complete' | undefined;
      try {
        confirmed = await provider.submitVersion(app, candidate, true, warn, guard);
        const evidence = observedOutcome(candidate, confirmed);
        if (!writeBoundaryPassed || !validSnapshot(confirmed) || (evidence !== 'submitted' && evidence !== 'complete')) {
          throw new Error('unconfirmed_submission');
        }
        outcome = evidence;
      } catch {
        repo.finish(candidate, writeBoundaryPassed ? 'uncertain' : 'queued');
        warn(writeBoundaryPassed ? 'provider_submit_uncertain' : 'provider_submit_preflight_failed');
        row.outcome = writeBoundaryPassed ? 'uncertain' : 'preflight_failed';
        if (writeBoundaryPassed && repo.markStuck(candidate)) {
          await announce(t('notify.submissionCheck', { slug: app.slug }), 'submission_stuck');
        }
        if (automatic) await announce(t(writeBoundaryPassed ? 'notify.autoSubmitFailedCheck' : 'notify.autoSubmitFailed', { slug: app.slug }),
          writeBoundaryPassed ? 'auto_submit_uncertain' : 'auto_submit_failed');
        continue;
      }
      repo.finish(candidate, outcome);
      repo.recordSnapshot(app.id, confirmed);
      row.slot = confirmed.slot;
      row.outcome = outcome;
      if (automatic) await announce(t('notify.autoSubmitDone', { slug: app.slug }), 'auto_submit_ok');
    }
    if (!options.syncOnly) {
      for (const row of result.apps) repo.recordOutcome(row.appId, row.outcome);
    }
    try { repo.pruneEvents(); }
    catch { console.warn('ShipQ events_prune_failed'); }
    if (result.warnings.length) result.status = 'warning';
    repo.setWorker(mode, result.status);
    return result;
  } catch (error) {
    repo.setWorker(mode, 'failed');
    throw error;
  } finally {
    release();
  }
}
