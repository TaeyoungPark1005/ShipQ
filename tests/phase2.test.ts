import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { listen } from '../electron/runtime.js';
import { request } from '../src/adapters/http.js';
import { migrations } from '../src/db/migrations.js';
import { Repository } from '../src/db/repository.js';
import { checkQueue, tick } from '../src/core/worker.js';
import { createReviewServer } from '../src/server/index.js';
import type { Adapter, Snapshot } from '../src/types.js';

const hour = 3_600_000;
const appInput = { slug: 'demo', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' };
const free = { slot: 'FREE', state: 'AVAILABLE' } as const;
const noWrite = async (): Promise<never> => assert.fail('unexpected store write');
function fixture(t: TestContext) {
  let time = new Date(2026, 0, 1, 22, 0, 0, 0).getTime();
  const now = () => time;
  const repo = new Repository(':memory:', now);
  t.after(() => repo.close());
  const { id } = repo.addApp(appInput);
  const messages: string[] = [];
  const notify = async (_: unknown, __: unknown, message: string) => { messages.push(message); };
  const sync = (snapshot: Snapshot) => tick(repo, { now, syncOnly: true, notify }, {
    syncApp: async () => snapshot, submitVersion: noWrite,
  });
  return { repo, id, sync, messages, now, advance(ms: number) { time += ms; } };
}

test('v5 to v6 preserves approvals and old preferences, checks status domain and counts stalls', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v6-'));
  const path = join(dir, 'queue.db');
  const db = new DatabaseSync(path);
  db.exec(migrations.slice(0, 5).join('\n') + `
    PRAGMA user_version=5;
    INSERT INTO apps(slug,platform,bundleId,repoPath,releaseType) VALUES('old','ios','test.app','/repo','MANUAL');
    INSERT INTO queue(appId,version,build,notes,position,approved) VALUES(1,'1','abc','{}',1,1);
    INSERT INTO settings VALUES('notification_settings','{"reviewApprovedMac":false,"celebrationSound":"Hero"}');`);
  let clock = Date.now();
  const repo = new Repository(path, () => clock);
  t.after(() => { repo.close(); db.close(); rmSync(dir, { recursive: true }); });
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 9);
  assert.partialDeepStrictEqual(repo.item(1), { approved: true, preflightStatus: null, preflightAt: null, preflightCode: null });
  assert.deepEqual(repo.item(1).companionTracks, {});
  assert.throws(() => db.exec("UPDATE queue SET preflight_status='maybe'"), /CHECK/);
  assert.partialDeepStrictEqual(repo.notificationSettings(), { reviewApprovedMac: false, celebrationSound: 'Hero',
    stallHours: { apple: 48, android: 72 }, pendingReleaseHours: 24, quietHours: null, kinds: { stalled: true } });
  repo.setNotificationSettings({ stallHours: { apple: 6 }, stallRepeatHours: 6 });
  const sync = () => tick(repo, { syncOnly: true, notify: async () => {} }, {
    syncApp: async () => ({ slot: 'OCCUPIED', state: 'IN_REVIEW' }), submitVersion: noWrite,
  });
  await sync();
  clock += 6 * hour;
  await sync();
  clock += 6 * hour - 1;
  await sync();
  assert.equal(repo.notifications().length, 1);
  clock++;
  await sync();
  assert.equal(repo.notifications().length, 2);
  assert.equal(db.prepare('SELECT stall_notified_count AS n FROM apps').get()?.n, 2);
  repo.recordSnapshot(1, free);
  assert.equal(db.prepare('SELECT stall_notified_count AS n FROM apps').get()?.n, 0);
});

test('quiet local hours suppress native only, keep webhook and audit, except rejections', async t => {
  const { repo, messages, sync, advance } = fixture(t);
  repo.setNotificationSettings({ quietHours: { start: '22:00', end: '08:00' }, stallHours: { apple: 6 } });
  repo.setWebhookUrl('https://example.test/hook');
  const hook = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW' });
  advance(6 * hour);
  await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW' });
  await sync(free);
  await sync({ slot: 'REJECTED', state: 'REJECTED' });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /리젝/);
  assert.equal(hook.mock.callCount(), 3);
  assert.deepEqual(repo.notifications().map(e => e.kind), ['rejected','approved','stalled']);
  advance(4 * hour);
  await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW' });
  await sync(free);
  assert.equal(messages.length, 2);
  repo.setNotificationSettings({ kinds: { rejected: false } });
  await sync({ slot: 'REJECTED', state: 'REJECTED' });
  assert.equal(messages.length, 2);
  assert.equal(hook.mock.callCount(), 4);
});

for (const platform of ['ios','android']) test(platform + ' pending reminder repeats, excludes Apple release and resets', async t => {
  const { repo, id, advance, messages } = fixture(t);
  const appId = platform === 'ios' ? id : repo.addApp({ ...appInput, platform, slug: 'play' }).id;
  repo.setNotificationSettings({ pendingReleaseHours: 6, kinds: { stalled: false } });
  const state = platform === 'ios' ? 'PENDING_DEVELOPER_RELEASE' : 'APPROVED';
  const sync = (value = state) => tick(repo, { appId, syncOnly: true, notify: async (_, __, message) => { messages.push(message); } },
    { syncApp: async () => ({ slot: 'OCCUPIED', state: value }), submitVersion: noWrite });
  await sync();
  const at = repo.app(appId).approvedAt;
  assert.ok(at);
  advance(6 * hour - 1);
  await sync();
  assert.deepEqual(messages, []);
  advance(1);
  await sync();
  await sync();
  advance(6 * hour);
  await sync();
  assert.deepEqual(messages, [6,12].map(n => repo.app(appId).slug + ' 승인 후 ' + n + '시간째 출시 대기 중입니다'));
  assert.equal(repo.app(appId).approvedAt, at);
  assert.equal(repo.app(appId).pendingReleaseHours, 12);
  await sync('PENDING_APPLE_RELEASE');
  advance(7 * hour);
  await sync('PENDING_APPLE_RELEASE');
  assert.equal(repo.app(appId).approvedAt, null);
  assert.equal(messages.length, 2);
  await sync();
  assert.equal(repo.app(appId).pendingReleaseHours, 0);
});

test('GET retries once for transient failures, honors capped Retry-After and never retries writes', async () => {
  for (const method of ['GET','PATCH','POST','DELETE','PUT']) {
    let count = 0;
    const delays: number[] = [];
    const job = request(async () => ++count === 1 ? new Response(null, { status: 503, headers: { 'Retry-After': '61' } })
      : Response.json({ ok: true }), 'ASC', 'https://example.test', { method }, async ms => { delays.push(ms); });
    if (method === 'GET') assert.deepEqual(await job, { ok: true });
    else await assert.rejects(job, /HTTP_503/);
    assert.equal(count, method === 'GET' ? 2 : 1);
    assert.deepEqual(delays, method === 'GET' ? [10000] : []);
  }
  for (const status of [0, 429, 500, 502, 503, 504]) {
    let count = 0;
    await assert.rejects(request(async () => {
      count++;
      if (!status) throw new TypeError('fetch failed');
      return new Response(null, { status });
    }, 'PLAY', 'https://example.test', {}, async ms => { assert.ok(ms >= 500 && ms <= 1500); }));
    assert.equal(count, status === 500 ? 1 : 2);
  }
});

test('four parallel readers finish before serial processing and global pause prevents all writes', async t => {
  const { repo } = fixture(t);
  for (let i = 2; i <= 7; i++) repo.addApp({ ...appInput, slug: 'a' + i, bundleId: 'test.a' + i });
  for (const app of repo.apps()) repo.addQueue({ appId: app.id, version: '1', build: '1' }, true);
  let running = 0, max = 0, writes = 0;
  const result = await tick(repo, { dryRun: false }, {
    async syncApp(app) {
      max = Math.max(max, ++running);
      await new Promise(resolve => setImmediate(resolve));
      if (app.id === 7) repo.setGlobalPause(true);
      running--;
      return free;
    },
    async submitVersion() { writes++; return free; },
  });
  assert.equal(max, 4);
  assert.equal(writes, 0);
  assert.deepEqual(result.apps.map(row => row.appId), [1,2,3,4,5,6,7]);
  assert.ok(result.apps.every(row => row.outcome === 'paused'));
});

test('periodic scheduling checks only the head, honors 6h cache, invalidates on edits and leaves approval intact', async t => {
  const { repo, id, advance } = fixture(t);
  const calls: number[] = [];
  const adapter: Adapter = { syncApp: async () => free, submitVersion: noWrite,
    async preflight(_, item) { calls.push(item.id); return { status: 'failed', code: 'notes_missing' }; } };
  const run = () => tick(repo, { periodic: true, syncOnly: true }, adapter);
  await run();
  advance(29 * 60_000);
  assert.equal((await run()).apps.length, 0);
  advance(60_000);
  assert.equal((await run()).apps.length, 1);
  const first = repo.addQueue({ appId: id, version: '1', build: '1' }, true);
  const second = repo.addQueue({ appId: id, version: '2', build: '2', keepQueued: true });
  advance(300_000);
  await run();
  assert.ok(repo.app(id).next.blockers.includes('preflight_failed'));
  assert.equal(repo.item(first.id).approved, true);
  advance(5 * hour);
  assert.equal(repo.app(id).sync.stale, true);
  await run();
  assert.deepEqual(calls, [first.id]);
  advance(hour);
  await run();
  assert.deepEqual(calls, [first.id, first.id]);
  repo.patchQueue(first.id, { notes: { ko: '수정' } });
  assert.equal(repo.item(first.id).preflightAt, null);
  advance(300_000);
  await run();
  assert.equal(calls.length, 3);
  repo.patchApp(id, { releaseType: 'MANUAL' });
  assert.equal(repo.item(first.id).preflightCode, null);
  await checkQueue(repo, second.id, adapter);
  assert.equal(calls.at(-1), second.id);
});

test('monitor settings, notification projection and rate-limited setup probes need no lock or body', async t => {
  const { repo, id, advance } = fixture(t);
  let reads = 0;
  const server = createReviewServer(repo, { readOnlyMonitor: true, probes: {
    async asc() { reads++; throw Error('ASC_HTTP_401'); }, async play() { reads++; },
  } });
  const base = await listen(server, 0);
  t.after(() => server.close());
  const post = (path: string, data?: object) => fetch(base + 'api/' + path, { method: 'POST',
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
  for (const patch of [{ bogus: true }, { kinds: { hidden: false } }, { stallHours: { android: 241 } },
    { stallHours: { apple: 5 } }, { pendingReleaseHours: 1 }, { stallRepeatHours: 169 },
    { quietHours: { start: '24:00', end: '08:00' } }]) {
    assert.equal((await post('settings/notifications', patch)).status, 400);
  }
  const ok = await post('settings/notifications', { stallHours: { android: 6 }, pendingReleaseHours: 0 });
  assert.deepEqual((await ok.json()).stallHours, { android: 6, apple: 48 });
  for (let i = 0; i < 51; i++) repo.audit('notified', id, undefined, i === 50 ? 'approved' : 'stalled');
  const events = await (await fetch(base + 'api/notifications')).json();
  assert.equal(events.length, 50);
  assert.deepEqual(events[0], { appId: id, slug: 'demo', at: repo.events()[0].at, kind: 'approved' });
  assert.equal((await post('setup/verify', {})).status, 400);
  assert.deepEqual(await (await post('setup/verify')).json(), {
    asc: { ok: false, error: 'AUTH' }, play: { skipped: true }, writeApproval: { asc: false, play: false },
  });
  assert.equal((await post('setup/verify')).status, 429);
  assert.equal(reads, 1);
  advance(60_000);
  const play = repo.addApp({ ...appInput, slug: 'play', platform: 'android' });
  assert.deepEqual((await (await post('setup/verify')).json()).play, { ok: true, apps: [{ ok: true, appId: play.id }] });
  assert.equal(reads, 3);
});

test('slow reads do not skip the next interval, and low ASC quota only defers idle periodic reads', async t => {
  const { repo, id, advance } = fixture(t);
  const other = repo.addApp({ ...appInput, slug: 'active', bundleId: 'test.active' });
  repo.patchApp(other.id, { autoSubmit: true });
  const adapter: Adapter = {
    async syncApp() { advance(1000); return free; },
    deferIdleSync: () => true, submitVersion: noWrite,
  };
  const run = (periodic: boolean) => tick(repo, { periodic, syncOnly: true }, adapter);
  assert.equal((await run(true)).apps.length, 2);
  advance(298_000);
  assert.deepEqual((await run(true)).apps.map(a => a.appId), [other.id]);
  advance(30 * 60_000);
  assert.deepEqual((await run(true)).apps.map(a => a.appId), [other.id]);
  assert.deepEqual((await run(false)).apps.map(a => a.appId), [id, other.id]);
});

test('late preflight cannot overwrite invalidated settings or notes', async t => {
  const { repo, id } = fixture(t);
  const item = repo.addQueue({ appId: id, build: '1', version: '1', notes: { ko: '원본' } });
  const adapter: Adapter = { syncApp: async () => free, submitVersion: noWrite,
    async preflight() {
      repo.patchQueue(item.id, { notes: { ko: '변경' } });
      return { status: 'ok' };
    } };
  assert.equal((await checkQueue(repo, item.id, adapter)).checks[0].code, 'state_changed');
  assert.equal(repo.item(item.id).preflightStatus, null);
});
