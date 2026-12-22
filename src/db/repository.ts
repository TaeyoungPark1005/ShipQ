import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { backfillCycles, reviewStats, type ReviewCycle, type ReviewOutcome } from '../core/review-stats.js';
import { APPROVED_STATES, RELEASED_STATES } from '../core/review-states.js';
import { blockers } from '../core/blockers.js';
import { lockStatus, writeEnabled } from '../core/worker-state.js';
import type { DesktopSettings, Resolution, App, Preflight, NotificationSettings, Platform, QueueItem, ReleaseType, Slot, Snapshot } from '../types.js';
import { migrations } from './migrations.js';
import { nextApproved, observedOutcome } from '../core/slot-policy.js';
import { defaults, mergePreferences, notificationPatch, parseNotificationSettings, syncInterval } from '../core/preferences.js';
import { normalizeSyncError } from '../core/sync-error.js';
import { copyDatabaseConsistently } from './legacy.js';

const appFields = 'approved_at AS approvedAt,id,slug,platform,bundleId,repoPath,play_key_path AS playKeyPath,releaseType,paused,slot,last_store_state AS storeState,last_version AS version,last_build AS build,auto_submit AS autoSubmit,in_review_since AS inReviewSince,asc_app_id AS ascAppId,last_sync_at AS lastAt,last_sync_ok_at AS lastOkAt,sync_fail_count AS failCount,last_sync_error AS error,last_outcome AS lastOutcome,last_outcome_at AS lastOutcomeAt';
const cycleFields = `id,appId,version,build,started_at AS startedAt,approved_at AS approvedAt,
  ended_at AS endedAt,outcome,started_source AS startedSource,queueId`;
const defaultDb = fileURLToPath(new URL('../../.data/shipq.db', import.meta.url));
const legacyDefaultDb = fileURLToPath(new URL('../../.data/srq.db', import.meta.url));

export function databasePath(fallback = defaultDb): string {
  return process.env.SHIPQ_DB_PATH || process.env.SHIPQ_DB || fallback;
}

type Input = Record<string, unknown>;
type QueuePatch = Partial<Pick<QueueItem, 'approved' | 'position' | 'notes' | 'companionTracks'>> & { status?: 'cancelled' };
type AppRow = Omit<App, 'sync' | 'next' | 'paused' | 'autoSubmit' | 'pendingReleaseHours' | 'reviewElapsedHours' | 'stalled' | 'consoleUrl'> & { paused: number; autoSubmit: number }
  & Omit<App['sync'], 'stale'> & Pick<App['next'], 'lastOutcome' | 'lastOutcomeAt'>;
type QueueRow = Omit<QueueItem, 'approved' | 'notes' | 'companionTracks' | 'preflightStatus' | 'preflightCode' | 'preflightAt'> & {
  approved: number; notes: string; companion_tracks: string;
  preflight_status: Preflight['status'] | null; preflight_code: string | null; preflight_at: string | null;
};
interface WorkerRow { paused: number; lastTickAt: string | null; mode: string | null; result: string | null }

export class RepositoryError extends Error {
  readonly status: 400 | 404 | 409 | 429;
  constructor(status: 400 | 404 | 409 | 429, message: string) {
    super(message);
    this.status = status;
  }
}

function bad(message: string): never { throw new RepositoryError(400, message); }
function conflict(message: string): never { throw new RepositoryError(409, message); }
function id(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) bad('invalid_id');
  return value;
}
function string(value: unknown, name: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) bad(`invalid_${name}`);
  return value.trim();
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') bad('invalid_paused');
  return value;
}
function platform(value: unknown): Platform {
  if (value !== 'ios' && value !== 'macos' && value !== 'android') bad('invalid_platform');
  return value;
}
function releaseType(value: unknown): ReleaseType {
  if (value !== 'MANUAL' && value !== 'AFTER_APPROVAL') bad('invalid_release_type');
  return value;
}
function playKeyPath(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) bad('invalid_play_key_path');
  return value.trim() || null;
}
function notes(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) bad('invalid_notes');
  const pairs = Object.entries(value);
  if (pairs.length > 64) bad('invalid_notes');
  for (const [key, note] of pairs) {
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(key) ||
        typeof note !== 'string' || !note.trim() || note.length > 4000 || note.includes('\0')) bad('invalid_notes');
  }
  return Object.fromEntries(pairs) as Record<string, string>;
}
function companionTracks(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) bad('invalid_companion_tracks');
  const pairs = Object.entries(value);
  if (pairs.length > 8) bad('invalid_companion_tracks');
  for (const [track, code] of pairs) {
    if (track === 'production' || !/^[a-z][a-z0-9_:-]{1,63}$/.test(track) ||
        typeof code !== 'string' || !/^[1-9][0-9]*$/.test(code) || Number(code) > 2100000000) bad('invalid_companion_tracks');
  }
  return Object.fromEntries(pairs) as Record<string, string>;
}
function appFrom(repo: Repository, data: AppRow, prefs = repo.notificationSettings()): App {
  const { lastAt, lastOkAt, failCount, error, lastOutcome, lastOutcomeAt, ...row } = data;
  const now = repo.now();
  const head = repo.head(row.id);
  const active = repo.active(row.id);
  const interval = syncInterval(row.slot, Boolean(row.autoSubmit), Boolean(head || active));
  const stale = lastOkAt === null ? failCount > 0 : now - Date.parse(lastOkAt) > interval * 6;
  const approved = head?.approved ? head : repo.candidate(row.id);
  const candidate = row.autoSubmit ? head : approved ?? head;
  const reasons = blockers({
    globalPaused: repo.isPaused(), appPaused: Boolean(row.paused), slot: row.slot,
    active: Boolean(active), autoSubmit: Boolean(row.autoSubmit),
    headUnapproved: head?.approved === false, hasApproved: Boolean(approved),
    preflightFailed: candidate?.preflightStatus === 'failed',
    notesMissing: Boolean(candidate && !Object.keys(candidate.notes).length),
    writeEnabled: writeEnabled(row), platform: row.platform, releaseType: row.releaseType,
  });
  const android = row.platform === 'android';
  const elapsed = row.slot === 'OCCUPIED' && row.inReviewSince
    ? Math.max(0, Math.floor((now - Date.parse(row.inReviewSince)) / 3_600_000)) : null;
  const apple = 'https://appstoreconnect.apple.com/apps';
  return {
    sync: { lastAt, lastOkAt, failCount, error, stale },
    next: { itemId: candidate?.id ?? null, version: candidate?.version ?? null, blockers: reasons, lastOutcome, lastOutcomeAt },
    ...row, paused: Boolean(row.paused), autoSubmit: row.autoSubmit === 1,
    pendingReleaseHours: row.approvedAt ? Math.max(0, Math.floor((now - Date.parse(row.approvedAt)) / 3_600_000)) : null,
    reviewElapsedHours: elapsed, stalled: elapsed !== null && elapsed >= (android ? prefs.stallHours.android : prefs.stallHours.apple),
    consoleUrl: android ? 'https://play.google.com/console/developers'
      : row.ascAppId ? `${apple}/${encodeURIComponent(row.ascAppId)}/appstore` : apple,
  };
}
function queueFrom(row: QueueRow): QueueItem {
  const { preflight_status, preflight_code, preflight_at, companion_tracks, ...rest } = row;
  return { ...rest, preflightStatus: preflight_status, preflightCode: preflight_code, preflightAt: preflight_at,
    approved: Boolean(row.approved), notes: JSON.parse(row.notes) as Record<string, string>,
    companionTracks: JSON.parse(companion_tracks) as Record<string, string> };
}

export const DEFAULT_NOTIFICATION_SETTINGS = defaults;

export function isStuck(item: QueueItem, slot: Slot | undefined, held: boolean): boolean {
  return item.status === 'uncertain' || (item.status === 'submitting' && !held)
    || (item.status === 'submitted' && slot === 'FREE');
}

export class Repository {
  readonly path: string;
  private readonly db: DatabaseSync;

  private readonly tickClock = new AsyncLocalStorage<() => number>();
  readonly now = () => (this.tickClock.getStore() ?? this.clock)();
  withClock<T>(now: () => number, run: () => T): T { return this.tickClock.run(now, run); }

  constructor(path = databasePath(), private readonly clock: () => number = Date.now) {
    if (path !== ':memory:') {
      mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
      if (resolve(path) === resolve(defaultDb)) copyDatabaseConsistently(legacyDefaultDb, path);
    }
    this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 5000 });
    this.path = path === ':memory:' ? path : realpathSync(path);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.tx(() => {
        const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
        if (typeof version !== 'number' || version > migrations.length) throw new Error('unsupported_database_version');
        for (let index = version; index < migrations.length; index++) {
          this.db.exec(migrations[index]!);
          this.db.exec(`PRAGMA user_version=${index + 1}`);
        }
        this.backfillReviews();
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  private backfillReviews() {
    if (this.db.prepare("SELECT 1 FROM settings WHERE key='review_cycles_backfilled'").get()) return;
    const events = this.db.prepare(`SELECT appId,at,detail FROM events
      WHERE kind='slot_changed' AND appId IS NOT NULL ORDER BY id`).all() as unknown as Parameters<typeof backfillCycles>[0];
    const insert = this.db.prepare(`INSERT INTO review_cycles(appId,started_at,ended_at,outcome,started_source)
      VALUES(?,?,?,?,'backfill')`);
    for (const row of backfillCycles(events)) insert.run(row.appId, row.startedAt, row.endedAt, row.outcome);
    // Only an ongoing review can be associated with the app's current metadata.
    this.db.exec(`UPDATE review_cycles SET (version,build,approved_at) =
      (SELECT last_version,last_build,approved_at FROM apps WHERE apps.id=review_cycles.appId)
      WHERE ended_at IS NULL AND started_source='backfill';
      INSERT INTO settings(key,value) VALUES('review_cycles_backfilled','1');`);
  }
  close(): void { this.db.close(); }
  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  apps(): App[] {
    const prefs = this.notificationSettings();
    return (this.db.prepare(`SELECT ${appFields} FROM apps ORDER BY id`).all() as unknown as AppRow[]).map(row => appFrom(this, row, prefs));
  }
  app(appId: number): App {
    const row = this.db.prepare(`SELECT ${appFields} FROM apps WHERE id=?`).get(id(appId));
    if (!row) throw new RepositoryError(404, 'app_not_found');
    return appFrom(this, row as unknown as AppRow);
  }
  addApp(input: Input): App {
    const slug = string(input.slug, 'slug');
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) bad('invalid_slug');
    const kind = platform(input.platform);
    const bundleId = string(input.bundleId ?? input.packageName, 'bundle_id');
    const bundlePattern = kind === 'android' ? /^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/ : /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
    if (!bundlePattern.test(bundleId)) bad('invalid_bundle_id');
    const repoPath = string(input.repoPath, 'repo_path', 4096);
    const release = releaseType(input.releaseType ?? 'AFTER_APPROVAL');
    const keyPath = input.playKeyPath === undefined ? null : playKeyPath(input.playKeyPath);
    return this.tx(() => {
      if (this.db.prepare('SELECT id FROM apps WHERE slug=? OR (platform=? AND bundleId=?)').get(slug, kind, bundleId)) conflict('duplicate_app');
      const appId = Number(this.db.prepare('INSERT INTO apps(slug,platform,bundleId,repoPath,play_key_path,releaseType) VALUES(?,?,?,?,?,?)').run(slug,kind,bundleId,repoPath,keyPath,release).lastInsertRowid);
      this.audit('app_added', appId);
      return this.app(appId);
    });
  }
  patchApp(appId: number, input: Input): App {
    return this.tx(() => {
      const app = this.app(appId);
      if (!Object.keys(input).length || Object.keys(input).some(key => !['releaseType','paused','repoPath','autoSubmit','playKeyPath'].includes(key))) bad('invalid_app_patch');
      const release = 'releaseType' in input ? releaseType(input.releaseType) : app.releaseType;
      const auto = 'autoSubmit' in input ? input.autoSubmit : app.autoSubmit;
      if (typeof auto !== 'boolean') bad('invalid_auto_submit');
      const paused = 'paused' in input ? bool(input.paused) : app.paused;
      const repoPath = 'repoPath' in input ? string(input.repoPath, 'repo_path', 4096) : app.repoPath;
      const keyPath = 'playKeyPath' in input ? playKeyPath(input.playKeyPath) : app.playKeyPath;
      if (release !== app.releaseType || repoPath !== app.repoPath) {
        if (this.active(appId)) conflict('submission_in_progress');
        this.db.prepare("UPDATE queue SET approved=0 WHERE appId=? AND status='queued'").run(appId);
      }
      if (release !== app.releaseType || repoPath !== app.repoPath || paused !== app.paused || auto !== app.autoSubmit || keyPath !== app.playKeyPath) {
        this.invalidateChecks(appId);
      }
      this.db.prepare('UPDATE apps SET releaseType=?,paused=?,repoPath=?,auto_submit=?,play_key_path=? WHERE id=?').run(release,Number(paused),repoPath,Number(auto),keyPath,appId);
      this.audit('app_updated', appId);
      return this.app(appId);
    });
  }
  private invalidateChecks(appId: number) {
    this.db.prepare(`UPDATE queue SET preflight_status=NULL,preflight_code=NULL,preflight_at=NULL
      WHERE appId=? AND status='queued'`).run(appId);
  }
  recordPreflight(app: App, item: QueueItem, result: Preflight) {
    // A note edit or policy change may have landed while the GETs were in flight.
    return this.db.prepare(`UPDATE queue SET preflight_status=?,preflight_code=?,preflight_at=?
      WHERE id=? AND status='queued' AND notes=? AND companion_tracks=? AND appId=? AND EXISTS
      (SELECT 1 FROM apps WHERE id=? AND paused=? AND auto_submit=? AND releaseType=? AND repoPath=? AND COALESCE(play_key_path,'')=?)`)
      .run(result.status, result.code ?? null, new Date(this.now()).toISOString(), item.id, JSON.stringify(item.notes),
        JSON.stringify(item.companionTracks),
        app.id, app.id, Number(app.paused), Number(app.autoSubmit), app.releaseType, app.repoPath, app.playKeyPath ?? '').changes === 1;
  }
  queue(): QueueItem[] {
    return (this.db.prepare('SELECT * FROM queue ORDER BY appId,position,id').all() as unknown as QueueRow[]).map(queueFrom);
  }
  item(itemId: number): QueueItem {
    const row = this.db.prepare('SELECT * FROM queue WHERE id=?').get(id(itemId));
    if (!row) throw new RepositoryError(404, 'queue_item_not_found');
    return queueFrom(row as unknown as QueueRow);
  }
  addQueue(input: Input, approved = false): QueueItem {
    if (typeof approved !== 'boolean') bad('invalid_approved');
    const appId = id(input.appId);
    const version = string(input.version, 'version');
    const build = string(input.build, 'build');
    const localized = notes(input.notes ?? {});
    if (input.keepQueued !== undefined && typeof input.keepQueued !== 'boolean') bad('invalid_keep_queued');
    const keep = input.keepQueued === true;
    const companions = companionTracks(input.companionTracks ?? {});
    return this.tx(() => {
      const app = this.app(appId);
      if (app.platform === 'android' && !/^[1-9][0-9]*$/.test(build)) bad('invalid_version_code');
      if (app.platform !== 'android' && Object.keys(companions).length) bad('invalid_companion_tracks');
      if (this.db.prepare("SELECT id FROM queue WHERE appId=? AND build=? AND status!='cancelled'").get(appId,build)) conflict('duplicate_artifact');
      const superseded: number[] = [];
      if (!keep) {
        const stale = this.db.prepare("SELECT id FROM queue WHERE appId=? AND status='queued' ORDER BY position,id").all(appId);
        const cancel = this.db.prepare("UPDATE queue SET approved=0,status='cancelled' WHERE id=?");
        for (const row of stale) {
          cancel.run(row.id);
          superseded.push(Number(row.id));
        }
      }
      const itemId = Number(this.db.prepare(`
        INSERT INTO queue(appId,version,build,notes,approved,position,companion_tracks) VALUES
        (?,?,?,?,?,(SELECT coalesce(max(position),0)+1 FROM queue WHERE appId=? AND status='queued'),?)
      `).run(appId,version,build,JSON.stringify(localized),Number(approved),appId,JSON.stringify(companions)).lastInsertRowid);
      this.audit('queue_added', appId, itemId);
      if (approved) this.audit('queue_approve', appId, itemId);
      for (const oldId of superseded) this.audit('queue_superseded', appId, oldId, String(itemId));
      return this.item(itemId);
    });
  }
  private queuedItem(itemId: number): QueueItem {
    const item = this.item(itemId);
    if (item.status !== 'queued') conflict('queue_item_locked');
    return item;
  }
  patchQueue(itemId: number, input: Input): QueueItem {
    return this.tx(() => {
      const item = this.queuedItem(itemId);
      const action = input.action;
      const keys = Object.keys(input);
      if (!keys.includes('action') && keys.length > 0 && keys.every(key => key === 'notes' || key === 'companionTracks')) {
        return this.applyQueuePatch(item, input);
      }
      if (keys.some(key => key !== 'action' && !(action === 'reorder' && key === 'position'))) bad('invalid_queue_patch');
      if (action === 'approve' || action === 'unapprove') return this.applyQueuePatch(item, { approved: action === 'approve' });
      if (action === 'cancel') return this.applyQueuePatch(item, { status: 'cancelled' });
      if (action === 'reorder') return this.applyQueuePatch(item, { position: input.position });
      bad('invalid_queue_action');
    });
  }
  updateQueue(itemId: number, patch: QueuePatch): QueueItem {
    return this.tx(() => this.applyQueuePatch(this.queuedItem(itemId), patch));
  }
  private applyQueuePatch(item: QueueItem, patch: Input): QueueItem {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) bad('invalid_queue_patch');
    const keys = Object.keys(patch);
    if (!keys.length || keys.some(key => !['approved','position','notes','companionTracks','status'].includes(key))) bad('invalid_queue_patch');
    const cancel = keys.includes('status');
    if (cancel && (patch.status !== 'cancelled' || patch.approved === true)) bad('invalid_queue_patch');
    const { id: itemId, appId } = item;
    if (keys.includes('notes')) {
      this.db.prepare('UPDATE queue SET notes=?,approved=0,preflight_status=NULL,preflight_code=NULL,preflight_at=NULL WHERE id=?').run(JSON.stringify(notes(patch.notes)),itemId);
      this.audit('queue_notes_updated', appId, itemId);
    }
    if (keys.includes('companionTracks')) {
      const companions = companionTracks(patch.companionTracks);
      const kind = this.db.prepare('SELECT platform FROM apps WHERE id=?').get(appId)?.platform;
      if (kind !== 'android' && Object.keys(companions).length) bad('invalid_companion_tracks');
      this.db.prepare('UPDATE queue SET companion_tracks=?,approved=0,preflight_status=NULL,preflight_code=NULL,preflight_at=NULL WHERE id=?')
        .run(JSON.stringify(companions),itemId);
      this.audit('queue_companion_tracks_updated', appId, itemId);
    }
    if (keys.includes('position')) {
      const position = id(patch.position);
      const others = this.db.prepare("SELECT id FROM queue WHERE appId=? AND status='queued' AND id!=? ORDER BY position,id").all(appId,itemId).map(row => Number(row.id));
      if (position > others.length + 1) bad('invalid_position');
      others.splice(position - 1, 0, itemId);
      const setPosition = this.db.prepare('UPDATE queue SET position=? WHERE id=?');
      others.forEach((other, index) => setPosition.run(index + 1, other));
      this.audit('queue_reorder', appId, itemId);
    }
    if (keys.includes('approved')) {
      if (typeof patch.approved !== 'boolean') bad('invalid_approved');
      this.db.prepare('UPDATE queue SET approved=? WHERE id=?').run(Number(patch.approved), itemId);
      this.audit(patch.approved ? 'queue_approve' : 'queue_unapprove', appId, itemId);
    }
    if (cancel) {
      this.db.prepare("UPDATE queue SET approved=0,status='cancelled' WHERE id=?").run(itemId);
      this.audit('queue_cancel', appId, itemId);
      const remaining = this.db.prepare("SELECT id FROM queue WHERE appId=? AND status='queued' ORDER BY position,id").all(appId)
        .map(row => Number(row.id));
      const compact = this.db.prepare('UPDATE queue SET position=? WHERE id=?');
      remaining.forEach((other, index) => compact.run(index + 1, other));
    }
    return this.item(itemId);
  }
  deleteQueue(itemId: number): QueueItem {
    return this.tx(() => {
      const item = this.item(itemId);
      if (item.status !== 'queued' && item.status !== 'cancelled') conflict('queue_item_locked');
      this.db.prepare('DELETE FROM queue WHERE id=?').run(itemId);
      this.audit('queue_deleted', item.appId, undefined, String(itemId));
      return item;
    });
  }
  eventsByApp(appId: number) {
    return this.db.prepare('SELECT * FROM events WHERE appId=? ORDER BY id DESC LIMIT 200').all(id(appId));
  }
  pruneEvents(): number {
    return this.tx(() => {
      const last = this.db.prepare("SELECT value FROM settings WHERE key='events_pruned_at'").get()?.value;
      if (typeof last === 'string' && this.now() - Date.parse(last) < 86_400_000) return 0;
      const cutoff = new Date(this.now() - 30 * 86_400_000).toISOString();
      const count = Number(this.db.prepare(`DELETE FROM events WHERE at < ? AND
        (kind='worker_warning' OR (kind='slot_changed' AND (detail LIKE 'UNKNOWN:%' OR detail LIKE '%:UNKNOWN')))`).run(cutoff).changes);
      this.db.prepare("INSERT OR REPLACE INTO settings VALUES('events_pruned_at',?)").run(new Date(this.now()).toISOString());
      this.audit('events_pruned', undefined, undefined, String(count));
      return count;
    });
  }
  notifications() {
    return this.db.prepare(`SELECT e.at,e.detail AS kind,e.appId,a.slug FROM events e LEFT JOIN apps a ON e.appId=a.id
      WHERE e.kind='notified' ORDER BY e.id DESC LIMIT 50`).all();
  }
  events() { return this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 200').all(); }
  audit(kind: string, appId?: number, itemId?: number, detail = ''): void {
    if (kind === 'worker_warning') {
      const last = this.db.prepare('SELECT kind,detail,at FROM events WHERE appId IS ? ORDER BY id DESC LIMIT 1').get(appId ?? null);
      if (last?.kind === kind && last.detail === detail && this.now() - Date.parse(String(last.at)) < 3_600_000) return;
    }
    this.db.prepare('INSERT INTO events(at,kind,appId,queueId,detail) VALUES(?,?,?,?,?)')
      .run(new Date(this.now()).toISOString(),kind,appId ?? null,itemId ?? null,detail);
  }
  private worker(): WorkerRow {
    return this.db.prepare('SELECT paused,lastTickAt,mode,result FROM worker WHERE id=1').get() as unknown as WorkerRow;
  }
  isPaused(): boolean { return Boolean(this.worker().paused); }
  setGlobalPause(paused: boolean): boolean {
    return this.tx(() => {
      this.db.prepare('UPDATE worker SET paused=? WHERE id=1').run(Number(bool(paused)));
      this.audit(paused ? 'global_paused' : 'global_resumed');
      return paused;
    });
  }
  webhookUrl(): string | null {
    return this.db.prepare("SELECT value FROM settings WHERE key='webhook_url'").get()?.value as string | undefined ?? null;
  }
  desktopSettings(): DesktopSettings {
    const raw = this.db.prepare("SELECT value FROM settings WHERE key='desktop_settings'").get()?.value;
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : null;
      const language = parsed?.language;
      return {
        openAtLogin: parsed?.openAtLogin === true,
        language: language === 'ko' || language === 'en' ? language : 'system',
      };
    } catch { return { openAtLogin: false, language: 'system' }; }
  }
  setDesktopSettings(input: Input): DesktopSettings {
    const keys = Object.keys(input);
    if (!keys.length || keys.some(key => key !== 'openAtLogin' && key !== 'language')) bad('invalid_desktop_settings');
    if (Object.hasOwn(input, 'openAtLogin') && typeof input.openAtLogin !== 'boolean') bad('invalid_desktop_settings');
    if (Object.hasOwn(input, 'language') && input.language !== 'system' && input.language !== 'ko' && input.language !== 'en') {
      bad('invalid_desktop_settings');
    }
    const previous = this.desktopSettings();
    const settings: DesktopSettings = {
      openAtLogin: Object.hasOwn(input, 'openAtLogin') ? input.openAtLogin as boolean : previous.openAtLogin,
      language: Object.hasOwn(input, 'language') ? input.language as DesktopSettings['language'] : previous.language,
    };
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES('desktop_settings',?)").run(JSON.stringify(settings));
    return settings;
  }
  notificationSettings(): NotificationSettings {
    const raw = this.db.prepare("SELECT value FROM settings WHERE key='notification_settings'").get()?.value as string | undefined;
    return parseNotificationSettings(raw);
  }
  setNotificationSettings(patch: Record<string, unknown>): NotificationSettings {
    const parsed = notificationPatch.safeParse(patch);
    if (!parsed.success || !Object.keys(parsed.data).length) bad('invalid_notification_settings');
    const next = mergePreferences(this.notificationSettings(), parsed.data);
    this.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('notification_settings',?)").run(JSON.stringify(next));
    return next;
  }
  setWebhookUrl(value: string | null) {
    if (value === null) {
      this.db.prepare("DELETE FROM settings WHERE key='webhook_url'").run();
    } else {
      const url = typeof value === 'string' && /^https:\/\//i.test(value) ? URL.parse(value) : null;
      if (!url || url.protocol !== 'https:' || url.username || url.password) bad('invalid_webhook_url');
      this.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('webhook_url',?)").run(value);
    }
    return { configured: value !== null };
  }
  private reviewSummary() {
    const samples = this.db.prepare(`SELECT c.appId,c.started_at AS startedAt,c.approved_at AS approvedAt,
      c.ended_at AS endedAt,c.outcome,c.started_source AS startedSource,a.platform
      FROM review_cycles c JOIN apps a ON a.id=c.appId
      WHERE c.ended_at IS NOT NULL AND c.outcome IN ('approved','rejected')`).all() as unknown as
      (Parameters<typeof reviewStats>[0][number] & { appId: number; platform: Platform })[];
    const byApp = new Map<number, typeof samples>();
    const apple: typeof samples = [], android: typeof samples = [];
    for (const row of samples) {
      (row.platform === 'android' ? android : apple).push(row);
      const rows = byApp.get(row.appId) ?? [];
      rows.push(row);
      byApp.set(row.appId, rows);
    }
    return {
      forApp: (appId: number) => reviewStats(byApp.get(appId) ?? []),
      platforms: { apple: reviewStats(apple), android: reviewStats(android) },
    };
  }
  reviews(appId: number) {
    const app = this.app(appId);
    const cycles = this.db.prepare(`SELECT ${cycleFields} FROM review_cycles
      WHERE appId=? ORDER BY id DESC LIMIT 30`).all(appId) as unknown as ReviewCycle[];
    const summary = this.reviewSummary();
    return { cycles: cycles.map(row => ({ ...row })), stats: summary.forApp(appId),
      platformStats: app.platform === 'android' ? summary.platforms.android : summary.platforms.apple };
  }
  overview() {
    const worker = this.worker();
    const lock = lockStatus(this);
    const summary = this.reviewSummary();
    const apps = this.apps().map(app => ({ ...app, reviewStats: summary.forApp(app.id) }));
    const slots = new Map(apps.map(app => [app.id, app.slot]));
    const queue = this.queue().map(item => ({ ...item, stuck: isStuck(item, slots.get(item.appId), lock.held) }));
    const webhookFailed = Boolean(this.db.prepare(`SELECT 1 FROM events WHERE kind='worker_warning'
      AND detail IN ('slack_notification_failed','discord_notification_failed','webhook_invalid','slack_webhook_invalid','discord_webhook_invalid')
      AND at>=? LIMIT 1`).get(new Date(this.now() - 86_400_000).toISOString()));
    const queueSummary: Record<string, number> = Object.fromEntries(
      ['queued', 'cancelled', 'submitting', 'submitted', 'uncertain', 'complete', 'rejected', 'approved'].map(status => [status, 0]),
    );
    for (const item of queue) {
      queueSummary[item.status] = (queueSummary[item.status] ?? 0) + 1;
      if (item.status === 'queued' && item.approved) queueSummary.approved = (queueSummary.approved ?? 0) + 1;
    }
    return {
      desktop: this.desktopSettings(), webhookFailed, webhookConfigured: this.webhookUrl() !== null,
      reviewStats: summary.platforms, notifications: this.notificationSettings(), apps, queue, queueSummary, globalPaused: Boolean(worker.paused),
      worker: { ...worker, lock, paused: Boolean(worker.paused) },
    };
  }
  setWorker(mode: string, result: string): void {
    this.db.prepare('UPDATE worker SET lastTickAt=?,mode=?,result=? WHERE id=1').run(new Date(this.now()).toISOString(),mode,result);
  }
  active(appId: number): QueueItem | undefined {
    const row = this.db.prepare("SELECT * FROM queue WHERE appId=? AND status IN ('submitting','submitted','uncertain')").get(appId);
    return row ? queueFrom(row as unknown as QueueRow) : undefined;
  }
  head(appId: number): QueueItem | undefined {
    const row = this.db.prepare("SELECT * FROM queue WHERE appId=? AND status='queued' ORDER BY position,id LIMIT 1").get(appId);
    return row ? queueFrom(row as unknown as QueueRow) : undefined;
  }
  candidate(appId: number, automatic = false): QueueItem | undefined {
    if (automatic) {
      const head = this.head(appId);
      return head?.approved ? head : undefined;
    }
    const rows = this.db.prepare("SELECT * FROM queue WHERE appId=? AND status='queued'").all(appId) as unknown as QueueRow[];
    return nextApproved(rows.map(queueFrom));
  }
  claim(app: App, item: QueueItem, automatic = false): boolean {
    return this.tx(() => {
      const current = this.app(app.id);
      if ((automatic && !current.autoSubmit) || this.isPaused() || current.paused || current.slot !== 'FREE' || current.releaseType !== app.releaseType ||
          current.repoPath !== app.repoPath || this.active(app.id)) return false;
      const candidate = this.candidate(app.id, automatic);
      if (candidate?.id !== item.id || JSON.stringify(candidate.notes) !== JSON.stringify(item.notes) ||
          JSON.stringify(candidate.companionTracks) !== JSON.stringify(item.companionTracks)) return false;
      this.db.prepare("UPDATE queue SET status='submitting' WHERE id=?").run(item.id);
      this.audit('submit_started', app.id, item.id);
      return true;
    });
  }
  canWrite(appId: number, itemId: number, automatic = false): boolean {
    const app = this.app(appId);
    return (!automatic || app.autoSubmit) && app.slot === 'FREE' && !this.isPaused() && !app.paused && this.active(appId)?.id === itemId && this.item(itemId).status === 'submitting';
  }
  finish(item: QueueItem, status: 'submitted' | 'uncertain' | 'complete' | 'queued'): void {
    this.tx(() => {
      if (this.item(item.id).status !== 'submitting') conflict('queue_item_not_submitting');
      this.db.prepare('UPDATE queue SET status=?,approved=? WHERE id=?').run(status,Number(status !== 'queued'),item.id);
      this.audit(status === 'queued' ? 'submit_preflight_failed' : status === 'uncertain' ? 'submit_uncertain' : 'submit_confirmed', item.appId,item.id);
    });
  }
  recordSync(appId: number, error?: string, startedAt = this.now()): void {
    const now = new Date(startedAt).toISOString();
    if (error === undefined) {
      this.db.prepare(`UPDATE apps SET last_sync_at=?,last_sync_ok_at=?,sync_fail_count=0,
        last_sync_error=NULL,sync_alerted_at=NULL WHERE id=?`).run(now, now, appId);
    } else {
      const code = normalizeSyncError(error);
      this.db.prepare(`UPDATE apps SET last_sync_at=?,sync_fail_count=sync_fail_count+1,
        last_sync_error=? WHERE id=?`).run(now, code, appId);
    }
  }
  markSyncAlerted(appId: number): boolean {
    return this.db.prepare(`UPDATE apps SET sync_alerted_at=? WHERE id=? AND sync_alerted_at IS NULL
      AND sync_fail_count>0`).run(new Date(this.now()).toISOString(), appId).changes === 1;
  }
  recordOutcome(appId: number, outcome: string): void {
    if (!/^[a-zA-Z0-9_.:-]{1,80}$/.test(outcome)) bad('invalid_outcome');
    this.db.prepare('UPDATE apps SET last_outcome=?,last_outcome_at=? WHERE id=?').run(outcome, new Date(this.now()).toISOString(), appId);
  }
  markStuck(item: QueueItem): boolean {
    return this.db.prepare(`INSERT INTO events(kind,appId,queueId,detail)
      SELECT 'submission_stuck',?,?,'' WHERE NOT EXISTS
      (SELECT 1 FROM events WHERE queueId=? AND kind='submission_stuck')`).run(item.appId,item.id,item.id).changes === 1;
  }
  withLockRecovery<T>(fn: () => T): T {
    // Serialize competing stale-file removals across worker processes.
    return this.tx(fn);
  }
  resolveItem(item: QueueItem, status: 'cancelled' | 'complete' | 'rejected' | 'submitted', outcome: Resolution) {
    return this.tx(() => {
      const current = this.item(item.id);
      if (current.status !== status) {
        if (current.status !== item.status || this.active(item.appId)?.id !== item.id) conflict('queue_item_not_active');
        this.db.prepare('UPDATE queue SET status=?,approved=? WHERE id=?').run(status,Number(status !== 'cancelled'),item.id);
      }
      this.audit('submission_resolved', item.appId, item.id, `${item.status}:${status}:${outcome}`);
      return this.item(item.id);
    });
  }
  markStall(appId: number, repeat = 0): boolean {
    const now = this.now();
    return this.db.prepare(`UPDATE apps SET stall_notified_at=?,stall_notified_count=stall_notified_count+1
      WHERE id=? AND slot='OCCUPIED' AND (stall_notified_at IS NULL OR (? > 0 AND stall_notified_at<=?))`)
      .run(new Date(now).toISOString(), appId, repeat, new Date(now - repeat * 3_600_000).toISOString()).changes === 1;
  }
  markRelease(appId: number, hours: number) {
    const now = this.now();
    return hours > 0 && this.db.prepare(`UPDATE apps SET release_reminded_at=? WHERE id=? AND approved_at IS NOT NULL
      AND coalesce(release_reminded_at,approved_at)<=?`).run(new Date(now).toISOString(), appId,
        new Date(now - hours * 3_600_000).toISOString()).changes === 1;
  }
  private recordReview(app: App, snapshot: Snapshot, active?: QueueItem) {
    if (snapshot.slot === 'UNKNOWN') return;
    const now = new Date(this.now()).toISOString();
    const open = this.db.prepare('SELECT id,approved_at FROM review_cycles WHERE appId=? AND ended_at IS NULL').get(app.id);
    if (snapshot.slot === 'OCCUPIED') {
      const approvedAt = APPROVED_STATES.has(snapshot.state) ? now : null;
      const queueId = active && observedOutcome(active, snapshot) === 'submitted' ? active.id : null;
      if (!open) {
        const submitted = Date.parse(snapshot.inReviewSince ?? '');
        const fromStore = Number.isFinite(submitted);
        this.db.prepare(`INSERT INTO review_cycles(appId,version,build,started_at,approved_at,started_source,queueId)
          VALUES(?,?,?,?,?,?,?)`).run(app.id, snapshot.version ?? null, snapshot.build ?? null,
            fromStore ? new Date(submitted).toISOString() : now, approvedAt, fromStore ? 'store' : 'observed', queueId);
      } else {
        this.db.prepare(`UPDATE review_cycles SET approved_at=coalesce(approved_at,?),version=coalesce(version,?),
          build=coalesce(build,?),queueId=coalesce(queueId,?) WHERE id=?`)
          .run(approvedAt, snapshot.version ?? null, snapshot.build ?? null, queueId, open.id);
      }
      return;
    }
    if (!open) return;
    let outcome: ReviewOutcome = 'unknown';
    if (snapshot.slot === 'REJECTED') outcome = snapshot.state === 'DEVELOPER_REJECTED' ? 'withdrawn' : 'rejected';
    else if (open.approved_at || APPROVED_STATES.has(app.storeState ?? '') || RELEASED_STATES.has(snapshot.state)) outcome = 'approved';
    else if (['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED'].includes(snapshot.state)) outcome = 'withdrawn';
    this.db.prepare(`UPDATE review_cycles SET ended_at=?,outcome=?,approved_at=coalesce(approved_at,?) WHERE id=?`)
      .run(now, outcome, outcome === 'approved' ? now : null, open.id);
  }
  recordSnapshot(appId: number, snapshot: Snapshot): boolean {
    return this.tx(() => {
      const app = this.app(appId);
      const slot: Slot = snapshot.slot;
      const rejected = slot === 'REJECTED';
      const latched = Boolean(this.db.prepare('SELECT rejectionLatched FROM apps WHERE id=?').get(appId)?.rejectionLatched);
      const unavailable = slot === 'UNKNOWN' && snapshot.version === undefined && snapshot.build === undefined;
      const reset = slot === 'FREE' || rejected;
      const pending = app.platform === 'android' ? snapshot.state === 'APPROVED' : snapshot.state === 'PENDING_DEVELOPER_RELEASE';
      const approvedAt = pending ? app.approvedAt ?? new Date(this.now()).toISOString() : null;
      if (rejected && !app.paused) this.invalidateChecks(appId);
      const submitted = Date.parse(snapshot.inReviewSince ?? '');
      const since = reset ? null : slot === 'UNKNOWN' ? app.inReviewSince
        : Number.isFinite(submitted) ? new Date(submitted).toISOString() : app.inReviewSince ?? new Date(this.now()).toISOString();
      this.db.prepare(`UPDATE apps SET slot=?,paused=?,rejectionLatched=?,last_version=?,last_build=?,last_store_state=?,
        asc_app_id=coalesce(?,asc_app_id),in_review_since=?,
        approved_at=?,release_reminded_at=CASE WHEN ? IS NULL THEN NULL ELSE release_reminded_at END,
        stall_notified_count=CASE WHEN ? THEN 0 ELSE stall_notified_count END,
        stall_notified_at=CASE WHEN ? THEN NULL ELSE stall_notified_at END WHERE id=?`)
        .run(slot,Number(app.paused || rejected),Number(rejected || (slot === 'UNKNOWN' && latched)),
          unavailable ? app.version : snapshot.version ?? null, unavailable ? app.build : snapshot.build ?? null, snapshot.state,
          snapshot.ascAppId ?? null, since, approvedAt, approvedAt, Number(reset), Number(reset), appId);
      if (app.slot !== slot) this.audit('slot_changed', appId, undefined, `${app.slot}:${slot}`);
      const active = this.active(appId);
      this.recordReview(app, snapshot, active);
      if (active) {
        const next = observedOutcome(active, snapshot);
        if (next && active.status !== next) {
          this.db.prepare('UPDATE queue SET status=? WHERE id=?').run(next,active.id);
          this.audit('submission_reconciled', appId,active.id,next);
        }
      }
      if (rejected && !latched) {
        this.audit('app_rejected_paused', appId);
        return true;
      }
      return false;
    });
  }
}
