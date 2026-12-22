// 한국어 알림·상태 문구는 ko를 명시해 기기 언어와 무관하게 검사한다
process.env.SHIPQ_LANG = 'ko';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { listen } from '../electron/runtime.js';
import { makeAsc } from '../src/adapters/asc.js';
import { tick } from '../src/core/worker.js';
import { migrations } from '../src/db/migrations.js';
import { Repository } from '../src/db/repository.js';
import { createMcpServer } from '../src/mcp/server.js';
import { createReviewServer } from '../src/server/index.js';

const input = { slug: 'demo', platform: 'ios', bundleId: 'example.demo', repoPath: '/repo' };
const busy = { slot: 'OCCUPIED', state: 'IN_REVIEW', version: '2', build: '12' } as const;
const free = { slot: 'FREE', state: 'READY_FOR_SALE' } as const;
const hour = 3_600_000;
function fixture(t: TestContext) {
  let now = Date.parse('2026-12-01T00:00:00Z');
  const repo = new Repository(':memory:', () => now);
  const { id } = repo.addApp(input);
  t.after(() => repo.close());
  return { repo, id, at: () => new Date(now).toISOString(), advance(n: number) { now += n * hour; } };
}

test('v6 upgrade restores exactly once and keeps a single open review across restarts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'review-v7-'));
  const path = join(dir, 'test.db');
  const db = new DatabaseSync(path);
  db.exec(migrations.slice(0, 6).join('\n') + `
    PRAGMA user_version=6;
    INSERT INTO apps(slug,platform,bundleId,repoPath,releaseType,slot,last_version)
      VALUES('demo','ios','example.demo','/repo','MANUAL','OCCUPIED','3');
    INSERT INTO events(at,kind,appId,detail) VALUES
      ('2026-01-01T00:00:00Z','slot_changed',1,'FREE:OCCUPIED'),
      ('2026-01-01T01:00:00Z','worker_warning',1,'OCCUPIED:FREE'),
      ('2026-01-01T02:00:00Z','slot_changed',1,'OCCUPIED:UNKNOWN'),
      ('2026-01-01T03:00:00Z','slot_changed',1,'UNKNOWN:REJECTED'),
      ('2026-01-01T04:00:00Z','slot_changed',1,'REJECTED:OCCUPIED');`);
  let repo = new Repository(path);
  t.after(() => { repo.close(); db.close(); rmSync(dir, { recursive: true }); });
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 9);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='review_cycles_backfilled'").get()?.value, '1');
  assert.throws(() => db.exec("INSERT INTO review_cycles(appId,started_at,started_source) VALUES(1,'x','store')"), /UNIQUE/);
  assert.deepEqual(repo.reviews(1).cycles.map(c => [c.version, c.outcome, c.startedSource]), [
    ['3', null, 'backfill'], [null, 'rejected', 'backfill'],
  ]);
  repo.close();
  repo = new Repository(path);
  repo.recordSnapshot(1, free);
  assert.equal(repo.reviews(1).cycles.length, 2);
  assert.equal(repo.reviews(1).stats.observedOnly, true);
  repo.close();
  repo = new Repository(path);
  assert.equal(repo.reviews(1).cycles.length, 2);
});

test('store timestamp, artifact link and first approval survive UNKNOWN until release', t => {
  const { repo, id, advance, at } = fixture(t);
  const item = repo.addQueue({ appId: id, version: '2', build: 'abc' }, true);
  repo.recordSnapshot(id, free);
  assert.ok(repo.claim(repo.app(id), item));
  const start = at();
  advance(1);
  repo.recordSnapshot(id, { ...busy, inReviewSince: start, artifactId: 'abc' });
  advance(2);
  const pending = { ...busy, state: 'PENDING_DEVELOPER_RELEASE' };
  repo.recordSnapshot(id, pending);
  const approvedAt = at();
  advance(20);
  repo.recordSnapshot(id, pending);
  repo.recordSnapshot(id, { slot: 'UNKNOWN', state: 'UNKNOWN' });
  assert.equal(repo.reviews(id).cycles[0].endedAt, null);
  repo.recordSnapshot(id, pending);
  advance(4);
  repo.recordSnapshot(id, { slot: 'UNKNOWN', state: 'UNKNOWN' });
  repo.recordSnapshot(id, { slot: 'FREE', state: 'OTHER' });
  repo.recordSnapshot(id, free);
  const { cycles } = repo.reviews(id);
  assert.equal(cycles.length, 1);
  assert.deepEqual({ ...cycles[0] }, { id: 1, appId: id, version: '2', build: '12', startedAt: start,
    startedSource: 'store', approvedAt, endedAt: at(), outcome: 'approved', queueId: item.id });
});

test('observed reviews distinguish release, withdrawal, rejection and unresolved outcomes', t => {
  const { repo, id, advance, at } = fixture(t);
  for (const [state, slot, outcome] of [
    ['READY_FOR_SALE','FREE','approved'], ['PREPARE_FOR_SUBMISSION','FREE','withdrawn'],
    ['INVALID_BINARY','REJECTED','rejected'], ['DEVELOPER_REJECTED','REJECTED','withdrawn'],
    ['OTHER','FREE','unknown'],
  ] as const) {
    const startedAt = at();
    repo.recordSnapshot(id, busy);
    advance(2);
    repo.recordSnapshot(id, { slot, state });
    assert.partialDeepStrictEqual({ ...repo.reviews(id).cycles[0] }, { startedAt, startedSource: 'observed',
      approvedAt: outcome === 'approved' ? at() : null, endedAt: at(), outcome });
  }
  assert.equal(repo.reviews(id).stats.sampleCount, 2);
});

test('monitor and MCP share 30 newest cycles and independent apple/android rollups', async t => {
  const { repo, id, advance } = fixture(t);
  const mac = repo.addApp({ ...input, slug: 'mac', platform: 'macos' });
  const play = repo.addApp({ ...input, slug: 'play', platform: 'android' });
  for (const appId of [mac.id, play.id, ...Array(31).fill(id)]) {
    repo.recordSnapshot(appId, busy);
    advance(2);
    repo.recordSnapshot(appId, free);
  }
  const overview = repo.overview();
  assert.equal(overview.reviewStats.apple.sampleCount, 32);
  assert.equal(overview.reviewStats.android.sampleCount, 1);
  assert.equal(overview.apps[0].reviewStats.sampleCount, 31);
  const server = createReviewServer(repo, { readOnlyMonitor: true });
  const base = await listen(server, 0);
  t.after(() => server.close());
  const response = await fetch(base + 'api/apps/1/reviews');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.cycles.length, 30);
  assert.equal(data.cycles[0].id, 33);
  assert.deepEqual(data.stats, overview.apps[0].reviewStats);
  assert.deepEqual(data.platformStats, overview.reviewStats.apple);
  assert.deepEqual(repo.reviews(play.id).platformStats, overview.reviewStats.android);
  assert.equal((await fetch(base + 'api/apps/999/reviews')).status, 404);
  const mcp = createMcpServer(repo);
  const client = new Client({ name: 'reviews', version: '1' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await mcp.connect(remote);
  await client.connect(local);
  t.after(async () => { await client.close(); await mcp.close(); });
  assert.equal((await client.listTools()).tools.length, 23);
  assert.deepEqual((await client.callTool({ name: 'shipq_reviews_list', arguments: { appId: id } })).structuredContent, data);
  assert.ok((await client.callTool({ name: 'shipq_reviews_list', arguments: {} })).isError);
});

test('developer withdrawal pauses the app with a distinct one-time notification', async t => {
  const { repo, id } = fixture(t);
  repo.recordSnapshot(id, busy);
  const messages: string[] = [];
  for (let i = 0; i < 2; i++) await tick(repo, { syncOnly: true, notify: async (_, __, msg) => { messages.push(msg); } }, {
    async syncApp() { return { slot: 'REJECTED', state: 'DEVELOPER_REJECTED' }; },
    async submitVersion() { assert.fail(); },
  });
  assert.deepEqual(messages, ['demo 심사가 직접 철회되어 제출을 멈췄습니다']);
  assert.equal(repo.app(id).paused, true);
  assert.equal(repo.reviews(id).cycles[0].outcome, 'withdrawn');
});

test('ASC exposes unresolved review issues even if the version itself is available', async t => {
  const { repo, id } = fixture(t);
  const asc = makeAsc({ token: async () => 'mock', fetch: async (input, init) => {
    assert.equal(init?.method, 'GET');
    const path = new URL(String(input)).pathname;
    if (path === '/v1/apps') return Response.json({ data: [{ id: 'a', attributes: { bundleId: 'example.demo' } }] });
    if (path.endsWith('/appStoreVersions')) return Response.json({ data: [{ id: 'v', attributes: {
      platform: 'IOS', appStoreState: 'READY_FOR_SALE', versionString: '2', createdDate: '2026-01-01',
    } }] });
    if (path.endsWith('/reviewSubmissions')) return Response.json({ data: [{ id: 'r', attributes: { platform: 'IOS', state: 'UNRESOLVED_ISSUES' } }] });
    return Response.json({ data: path.endsWith('/build') ? null : [] });
  } });
  assert.partialDeepStrictEqual(await asc.syncApp(repo.app(id), assert.fail), { slot: 'REJECTED', state: 'UNRESOLVED_ISSUES' });
});
