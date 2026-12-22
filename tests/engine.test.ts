import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { clearLock, lockStatus, tick } from '../src/core/worker.js';
import { Repository } from '../src/db/repository.js';
import { copyDatabaseConsistently } from '../src/db/legacy.js';
import type { Adapter, Snapshot } from '../src/types.js';

function seed(t: { after(fn: () => void): void }) {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const one = repo.addQueue({ appId: app.id, version: '1', build: 'build-1' });
  const two = repo.addQueue({ appId: app.id, version: '2', build: 'build-2', keepQueued: true });
  return { repo, app, one, two };
}
const free: Snapshot = { state: 'PREPARE_FOR_SUBMISSION', slot: 'FREE' };
const retryForbidden = async (): Promise<Snapshot> => { assert.fail('unexpected provider write'); };

test('local approval selects the earliest approved artifact; dry run neither claims nor writes', async t => {
  const { repo, one, two } = seed(t);
  repo.patchQueue(two.id, { action: 'approve' });
  const result = await tick(repo, { dryRun: true }, { syncApp: async () => free, submitVersion: retryForbidden });
  assert.equal(result.apps[0]?.candidateId, two.id);
  assert.equal(repo.item(two.id).status, 'queued');
  assert.equal(repo.item(one.id).approved, false);
});

test('a failed submission never retries on a free snapshot lacking exact completion evidence', async t => {
  const { repo, one, two } = seed(t);
  repo.patchQueue(one.id, { action: 'approve' });
  repo.patchQueue(two.id, { action: 'approve' });
  let calls = 0;
  const adapter: Adapter = {
    syncApp: async () => free,
    submitVersion: async (_app, _item, live, _warn, guard) => {
      assert.equal(live, true);
      guard();
      calls++;
      throw new Error('unstable network; secret text');
    },
  };
  await tick(repo, { dryRun: false, notify: async () => {} }, adapter);
  assert.equal(repo.item(one.id).status, 'uncertain');
  await tick(repo, { dryRun: false, notify: async () => {} }, adapter);
  assert.equal(calls, 1);
  assert.equal(repo.events().filter(e => e.kind === 'notified' && e.detail === 'submission_stuck').length, 1);
  assert.equal(JSON.stringify(repo.events()).includes('secret text'), false);
});

test('global pause set during sync prevents a provider write', async t => {
  const { repo, one } = seed(t);
  repo.patchQueue(one.id, { action: 'approve' });
  await tick(repo, { dryRun: false }, {
    syncApp: async () => { repo.setGlobalPause(true); return free; },
    submitVersion: retryForbidden,
  });
  assert.equal(repo.item(one.id).status, 'queued');
  assert.equal(repo.overview().globalPaused, true);
});

test('another repository cannot run tick or sync for the same database during an active tick', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-engine-'));
  const path = join(dir, 'store.db');
  const first = new Repository(path);
  const second = new Repository(path);
  t.after(() => { first.close(); second.close(); rmSync(dir, { recursive: true, force: true }); });
  first.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  let release: (() => void) | undefined;
  const latch = new Promise<void>(resolve => { release = resolve; });
  const pending = tick(first, { dryRun: true }, {
    syncApp: async () => { await latch; return free; },
    submitVersion: retryForbidden,
  });
  try {
    const result = await tick(second, { syncOnly: true }, {
      syncApp: async () => { assert.fail('lock did not hold'); },
      submitVersion: retryForbidden,
    });
    assert.equal(result.status, 'busy');
  } finally {
    release?.();
    await pending;
  }
});

test('editing approved release notes or release type invalidates approval transactionally', t => {
  const { repo, app, one } = seed(t);
  repo.patchQueue(one.id, { action: 'approve' });
  repo.patchQueue(one.id, { notes: { 'en-US': 'New notes' } });
  assert.equal(repo.item(one.id).approved, false);
  repo.patchQueue(one.id, { action: 'approve' });
  repo.patchApp(app.id, { releaseType: 'MANUAL' });
  assert.equal(repo.item(one.id).approved, false);
});

test('preflight failure preserves notes and returns to queued without approval', async t => {
  const { repo, one } = seed(t);
  repo.patchQueue(one.id, { notes: { 'en-US': 'Keep this note' } });
  repo.patchQueue(one.id, { action: 'approve' });
  const options = { dryRun: false };
  const result = await tick(repo, options, {
    syncApp: async () => free,
    submitVersion: async () => { throw new Error('before write'); },
  });
  assert.equal(result.apps[0]?.outcome, 'preflight_failed');
  assert.equal(repo.item(one.id).status, 'queued');
  assert.equal(repo.item(one.id).approved, false);
  assert.equal(repo.item(one.id).notes['en-US'], 'Keep this note');
  await tick(repo, options, { syncApp: async () => free, submitVersion: retryForbidden });
});

test('exact terminal evidence frees an uncertain artifact and the next approved item', async t => {
  const { repo, app, one, two } = seed(t);
  repo.patchQueue(one.id, { action: 'approve' });
  repo.patchQueue(two.id, { action: 'approve' });
  await tick(repo, { dryRun: false, notify: async () => {} }, {
    syncApp: async () => free,
    submitVersion: async (_app, _item, _live, _warn, guard) => {
      guard();
      throw new Error('after write');
    },
  });
  repo.recordSnapshot(app.id, { slot: 'OCCUPIED', state: 'READY_FOR_REVIEW', version: one.version, build: one.build });
  assert.equal(repo.item(one.id).status, 'uncertain');
  const result = await tick(repo, { dryRun: true, notify: async () => {} }, {
    syncApp: async () => ({ slot: 'FREE', state: 'READY_FOR_DISTRIBUTION', version: one.version, build: one.build }),
    submitVersion: retryForbidden,
  });
  assert.equal(repo.item(one.id).status, 'complete');
  assert.equal(result.apps[0]?.candidateId, two.id);
});

test('sync fails closed and does not resend a rejection alert after a transient error', async t => {
  const { repo, app } = seed(t);
  let notices = 0;
  const options = { syncOnly: true, notify: async () => { notices++; } };
  const rejected: Adapter = {
    syncApp: async () => ({ slot: 'REJECTED', state: 'REJECTED' }),
    submitVersion: retryForbidden,
  };
  await tick(repo, options, rejected);
  assert.equal(repo.app(app.id).paused, true);
  const failed = await tick(repo, options, {
    syncApp: async () => { throw new Error('secret error'); },
    submitVersion: retryForbidden,
  });
  assert.equal(failed.status, 'warning');
  assert.equal(repo.app(app.id).slot, 'UNKNOWN');
  await tick(repo, options, rejected);
  assert.equal(notices, 1);
  assert.equal(repo.app(app.id).paused, true);
  assert.equal(JSON.stringify(repo.events()).includes('secret error'), false);
});

test('structured AUTH diagnostics stay local in overview while notifications use only the classification', async t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'play', platform: 'android', packageName: 'test.app', repoPath: '/repo' });
  const detailed = 'AUTH ' + JSON.stringify({
    keyPath: '/tmp/example/play-service-account.json',
    projectDomain: 'example.iam.gserviceaccount.com',
    guidance: 'Play Console에서 이 서비스 계정에 해당 앱의 앱 정보 보기·출시 관리 권한을 부여해야 합니다',
  });
  const messages: string[] = [];
  const result = await tick(repo, {
    syncOnly: true,
    notify: async (_app, _warn, message) => { messages.push(message); },
  }, {
    syncApp: async () => ({ slot: 'UNKNOWN', state: 'UNKNOWN', error: detailed }),
    submitVersion: retryForbidden,
  });
  assert.equal(result.status, 'warning');
  assert.equal(repo.app(app.id).sync.error, detailed);
  assert.equal(repo.apps()[0]?.sync.error, detailed);
  assert.equal(repo.overview().apps[0]?.sync.error, detailed);
  assert.deepEqual(messages, ['play 스토어 상태 조회 실패 · AUTH']);
  assert.doesNotMatch(messages.join('\n'), /play-service-account|example\.iam/);
  assert.doesNotMatch(detailed, /test@|private_key|PRIVATE KEY/);

  repo.recordSync(app.id, 'AUTH {"guidance":"secret adapter text"}');
  assert.equal(repo.app(app.id).sync.error, 'AUTH');
});

test('file database persists state across reopen, uses WAL and rejects orphan queue rows', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-sqlite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'state.db');
  const repo = new Repository(path);
  const app = repo.addApp({ slug: 'play', platform: 'android', packageName: 'test.app', repoPath: '/repo' });
  const item = repo.addQueue({ appId: app.id, version: '1', build: '3' });
  repo.patchQueue(item.id, { action: 'approve' });
  repo.setGlobalPause(true);
  repo.close();

  const raw = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    assert.equal(raw.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
    assert.equal(raw.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
    assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version, 9);
    assert.throws(() => raw.prepare("INSERT INTO queue(appId,version,build,notes,position) VALUES(404,'1','2','{}',1)").run(), /FOREIGN KEY/);
  } finally {
    raw.close();
  }
  const reopened = new Repository(path);
  try {
    assert.equal(reopened.item(item.id).approved, true);
    assert.equal(reopened.overview().globalPaused, true);
  } finally {
    reopened.close();
  }
});

test('legacy database copy preserves queue data and never overwrites the new database', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-legacy-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = join(dir, 'srq.db');
  const target = join(dir, 'shipq.db');
  const original = new Repository(legacy);
  const app = original.addApp({ slug: 'legacy', platform: 'ios', bundleId: 'test.legacy', repoPath: '/repo' });
  const item = original.addQueue({ appId: app.id, version: '1', build: '10' }, true);
  original.close();

  assert.equal(copyDatabaseConsistently(legacy, target), true);
  const migrated = new Repository(target);
  assert.equal(migrated.item(item.id).approved, true);
  assert.equal(migrated.apps()[0]?.slug, 'legacy');
  migrated.close();

  const changed = new Repository(legacy);
  changed.addApp({ slug: 'newer', platform: 'ios', bundleId: 'test.newer', repoPath: '/repo' });
  changed.close();
  assert.equal(copyDatabaseConsistently(legacy, target), false);
  const preserved = new Repository(target);
  assert.deepEqual(preserved.apps().map(row => row.slug), ['legacy']);
  preserved.close();
});

test('sync persists detailed store state without changing slot semantics', async t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'state-app', platform: 'ios', bundleId: 'test.state', repoPath: '/repo' });
  assert.equal(repo.app(app.id).storeState, null);
  for (const [state, slot] of [
    ['WAITING_FOR_REVIEW', 'OCCUPIED'], ['IN_REVIEW', 'OCCUPIED'],
    ['PENDING_DEVELOPER_RELEASE', 'OCCUPIED'], ['PREPARE_FOR_SUBMISSION', 'FREE'],
  ] as const) {
    await tick(repo, { dryRun: true }, { syncApp: async () => ({ state, slot }), submitVersion: retryForbidden });
    assert.equal(repo.app(app.id).storeState, state);
    assert.equal(repo.apps()[0]?.storeState, state);
    assert.equal(repo.overview().apps[0]?.storeState, state);
    assert.equal(repo.app(app.id).slot, slot);
  }
});

test('dead locks are cleared only between submissions, with a single alert for abandoned writes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-lock-'));
  const repo = new Repository(join(dir, 'queue.db'));
  t.after(() => { repo.close(); rmSync(dir, { recursive: true }); });
  const app = repo.addApp({ slug: 'ios', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const lock = repo.path + '.lock';
  writeFileSync(lock, String(process.pid));
  assert.equal(repo.overview().worker.lock.alive, true);
  assert.throws(() => clearLock(repo), /lock_holder_alive/);
  writeFileSync(lock, 'invalid');
  assert.partialDeepStrictEqual(lockStatus(repo), { held: true, pid: null, alive: null });
  assert.throws(() => clearLock(repo), /lock_not_recoverable/);
  writeFileSync(lock, '2147483647');
  assert.equal(lockStatus(repo).alive, false);
  assert.equal((await tick(repo)).status, 'busy');
  assert.equal(lockStatus(repo).held, false);
  assert.equal(repo.events()[0].kind, 'lock_auto_cleared');
  repo.recordSnapshot(app.id, free);
  const item = repo.addQueue({ appId: app.id, build: '1', version: '1' }, true);
  assert.ok(repo.claim(app, item));
  writeFileSync(lock, '2147483647');
  const notices: string[] = [];
  for (let i = 0; i < 2; i++) {
    assert.equal((await tick(repo, { notify: async (_, __, ___, meta) => { notices.push(meta!.kind); } })).status, 'busy');
  }
  assert.deepEqual(notices, ['submission_stuck']);
  assert.equal(repo.overview().queue[0].stuck, false);
  assert.deepEqual(clearLock(repo), { needsResolve: [item.id] });
  assert.equal(repo.events()[0].kind, 'lock_cleared');
  assert.equal(repo.overview().queue[0].stuck, true);
});

test('warning compression is per app and pruning is selective, atomic and daily', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-prune-'));
  const repo = new Repository(join(dir, 'queue.db'));
  const db = new DatabaseSync(repo.path);
  t.after(() => { db.close(); repo.close(); rmSync(dir, { recursive: true }); });
  const { id } = repo.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const warn = () => repo.audit('worker_warning', id, undefined, 'webhook_invalid');
  warn();
  repo.audit('other');
  warn();
  assert.equal(repo.eventsByApp(id).length, 2);
  db.exec("UPDATE events SET at='2000-01-01T00:00:00.000Z'");
  assert.equal(repo.overview().webhookFailed, false);
  warn();
  repo.audit('notified', id, undefined, 'approved');
  warn();
  assert.equal(repo.eventsByApp(id).filter(e => e.kind === 'worker_warning').length, 3);
  for (const detail of ['FREE:UNKNOWN','UNKNOWN:FREE','OCCUPIED:FREE']) repo.audit('slot_changed', id, undefined, detail);
  db.exec("UPDATE events SET at='2000-01-01T00:00:00.000Z'");
  warn();
  assert.equal(repo.pruneEvents(), 5);
  assert.equal(repo.pruneEvents(), 0);
  assert.deepEqual(repo.events().filter(e => e.kind === 'events_pruned').map(e => e.detail), ['5']);
  assert.deepEqual(repo.eventsByApp(id).map(e => e.detail), ['webhook_invalid','OCCUPIED:FREE','approved','']);
  db.exec("DELETE FROM settings WHERE key='events_pruned_at'; UPDATE events SET at='2000-01-01T00:00:00.000Z';" +
    "CREATE TRIGGER fail_prune BEFORE INSERT ON events WHEN NEW.kind='events_pruned' BEGIN SELECT RAISE(ABORT,'failed'); END;");
  t.mock.method(console, 'warn', () => {});
  const result = await tick(repo, { syncOnly: true }, { syncApp: async () => free, submitVersion: retryForbidden });
  assert.equal(result.status, 'ok');
  assert.ok(repo.events().some(event => event.detail === 'webhook_invalid'));
});

test('a new artifact supersedes queued items by default while keepQueued stacks behind them', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const old = repo.addQueue({ appId: app.id, version: '1.0.1', build: '13' }, true);
  const fresh = repo.addQueue({ appId: app.id, version: '1.0.2', build: '14' });
  assert.equal(fresh.position, 1);
  assert.equal(fresh.status, 'queued');
  assert.equal(repo.item(old.id).status, 'cancelled');
  assert.equal(repo.item(old.id).approved, false);
  const superseded = repo.events().filter(e => e.kind === 'queue_superseded');
  assert.equal(superseded.length, 1);
  assert.partialDeepStrictEqual(superseded[0], { appId: app.id, queueId: old.id, detail: String(fresh.id) });

  const third = repo.addQueue({ appId: app.id, version: '1.0.3', build: '15', keepQueued: true });
  assert.equal(third.position, 2);
  assert.equal(repo.item(fresh.id).status, 'queued');

  const fourth = repo.addQueue({ appId: app.id, version: '1.0.4', build: '16' });
  assert.equal(fourth.position, 1);
  assert.equal(repo.item(fresh.id).status, 'cancelled');
  assert.equal(repo.item(third.id).status, 'cancelled');
  assert.equal(repo.events().filter(e => e.kind === 'queue_superseded').length, 3);
});

test('superseding never touches active submissions and duplicate detection still wins', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const active = repo.addQueue({ appId: app.id, version: '1', build: 'a' }, true);
  repo.recordSnapshot(app.id, free);
  assert.ok(repo.claim(repo.app(app.id), active));
  repo.finish(active, 'uncertain');
  const fresh = repo.addQueue({ appId: app.id, version: '2', build: 'b' });
  assert.equal(repo.item(active.id).status, 'uncertain');
  assert.equal(repo.item(active.id).approved, true);
  assert.equal(fresh.position, 1);
  assert.equal(repo.events().some(e => e.kind === 'queue_superseded'), false);
  assert.throws(() => repo.addQueue({ appId: app.id, version: '3', build: 'a' }), /duplicate_artifact/);
});

test('cancelling a queued item compacts the surviving positions without gaps', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const one = repo.addQueue({ appId: app.id, version: '1', build: '1' });
  const two = repo.addQueue({ appId: app.id, version: '2', build: '2', keepQueued: true });
  const three = repo.addQueue({ appId: app.id, version: '3', build: '3', keepQueued: true });
  assert.deepEqual([one, two, three].map(item => item.position), [1, 2, 3]);
  repo.patchQueue(one.id, { action: 'cancel' });
  assert.equal(repo.item(two.id).position, 1);
  assert.equal(repo.item(three.id).position, 2);
});

test('companion tracks are validated per platform, stored and reset approval on edit', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const ios = repo.addApp({ slug: 'ios', platform: 'ios', bundleId: 'test.ios', repoPath: '/repo' });
  const play = repo.addApp({ slug: 'play', platform: 'android', packageName: 'test.play', repoPath: '/repo' });
  assert.throws(() => repo.addQueue({ appId: ios.id, version: '1', build: '1', companionTracks: { 'wear:production': '1009' } }),
    /invalid_companion_tracks/);
  const invalid = [
    { production: '1' }, { 'wear:production': '0' }, { 'wear:production': '2100000001' }, { Wear: '1' },
    { 'wear:production': 'abc' }, Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['t' + i, '1'])),
  ];
  for (const [index, companionTracks] of invalid.entries()) {
    assert.throws(() => repo.addQueue({ appId: play.id, version: '1', build: String(500 + index), companionTracks }),
      /invalid_companion_tracks/, JSON.stringify(companionTracks));
  }
  assert.throws(() => repo.addQueue({ appId: play.id, version: '1', build: '99', companionTracks: ['wear:production'] }),
    /invalid_companion_tracks/);
  const item = repo.addQueue({ appId: play.id, version: '1', build: '100', companionTracks: { 'wear:production': '1009' } });
  assert.deepEqual(item.companionTracks, { 'wear:production': '1009' });
  repo.patchQueue(item.id, { action: 'approve' });
  const updated = repo.updateQueue(item.id, { companionTracks: { 'wear:production': '1010' } });
  assert.deepEqual(updated.companionTracks, { 'wear:production': '1010' });
  assert.equal(updated.approved, false);
  assert.equal(updated.preflightStatus, null);
  assert.equal(repo.events()[0].kind, 'queue_companion_tracks_updated');
  const iosItem = repo.addQueue({ appId: ios.id, version: '1', build: 'x' });
  assert.throws(() => repo.updateQueue(iosItem.id, { companionTracks: { 'wear:production': '1' } }), /invalid_companion_tracks/);
});

test('stale preflight writes and claims are rejected after companion tracks change', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const play = repo.addApp({ slug: 'play', platform: 'android', packageName: 'test.play', repoPath: '/repo' });
  const item = repo.addQueue({ appId: play.id, version: '1', build: '100', companionTracks: { 'wear:production': '1009' } }, true);
  assert.equal(repo.recordPreflight(repo.app(play.id), item, { status: 'ok' }), true);
  assert.equal(repo.item(item.id).preflightStatus, 'ok');
  repo.updateQueue(item.id, { companionTracks: { 'wear:production': '1010' } });
  assert.equal(repo.item(item.id).preflightStatus, null);
  assert.equal(repo.recordPreflight(repo.app(play.id), item, { status: 'ok' }), false);
  assert.equal(repo.item(item.id).preflightStatus, null);
  repo.updateQueue(item.id, { approved: true });
  repo.recordSnapshot(play.id, free);
  assert.equal(repo.claim(repo.app(play.id), item), false);
  assert.equal(repo.item(item.id).status, 'queued');
  assert.equal(repo.claim(repo.app(play.id), repo.item(item.id)), true);
});
