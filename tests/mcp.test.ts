import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { writeEnabled } from '../src/core/worker-state.js';
import { Repository } from '../src/db/repository.js';
import { createMcpServer } from '../src/mcp/server.js';
import type { Adapter } from '../src/types.js';

const tools = [
  'shipq_reviews_list',
  'shipq_notifications_get', 'shipq_notifications_set', 'shipq_queue_check', 'shipq_setup_verify',
  'shipq_lock_status', 'shipq_lock_clear', 'shipq_queue_resolve',
  'shipq_overview', 'shipq_apps_list', 'shipq_apps_discover', 'shipq_apps_add', 'shipq_apps_update',
  'shipq_webhook_set', 'shipq_sync', 'shipq_queue_list', 'shipq_queue_add', 'shipq_queue_update', 'shipq_queue_delete',
  'shipq_tick_dry_run', 'shipq_tick_live', 'shipq_global_pause', 'shipq_events_list',
].sort();
const ios = { slug: 'example', platform: 'ios', bundleId: 'com.example.app', repoPath: '/repo' };
const android = { slug: 'play', platform: 'android', packageName: 'com.example.app', repoPath: '/repo' };
const notes = { ko: '안정성 개선' };
const makeClient = () => new Client({ name: 'shipq-test', version: '1.0.0' });

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.ok(result.structuredContent);
  return result.structuredContent;
}

async function setup(t: TestContext) {
  const repo = new Repository(':memory:');
  const root = mkdtempSync(join(tmpdir(), 'shipq-mcp-'));
  const synced: number[] = [];
  const adapter: Adapter = {
    async preflight() { return { status: 'ok' }; },
    async syncApp(app) {
      synced.push(app.id);
      return { slot: 'FREE', state: 'PREPARE_FOR_SUBMISSION' };
    },
    async submitVersion() { assert.fail('unexpected submission'); },
  };
  const server = createMcpServer(repo, { adapter, discoveryRoot: root, probes: {
    async asc() {}, async play() {},
  } });
  const client = makeClient();
  t.after(async () => {
    await client.close();
    await server.close();
    repo.close();
    rmSync(root, { recursive: true, force: true });
  });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  return {
    repo, root, synced,
    run: call.bind(null, client),
    async reject(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, true, name);
      return result;
    },
  };
}

test('stdio entry point initializes, lists the exact tools and retains local state', async t => {
  const client = makeClient();
  const errors: Error[] = [];
  client.onerror = error => errors.push(error);
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', 'src/mcp/index.ts'],
    env: { SHIPQ_DB_PATH: ':memory:' },
  }));
  const listed = await client.listTools();
  assert.deepEqual(listed.tools.map(tool => tool.name).sort(), tools);
  assert.match(listed.tools.find(tool => tool.name === 'shipq_apps_discover')?.description ?? '', /root/);
  assert.deepEqual((await call(client, 'shipq_overview')).apps, []);
  const app = await call(client, 'shipq_apps_add', ios);
  assert.deepEqual((await call(client, 'shipq_apps_list')).apps, [app]);
  assert.deepEqual(errors, []);
});


test('discovery without any inferable root is a tool error with next-step guidance', async t => {
  const previous = process.env.SHIPQ_PROJECTS_ROOT;
  delete process.env.SHIPQ_PROJECTS_ROOT;
  t.after(() => { if (previous === undefined) delete process.env.SHIPQ_PROJECTS_ROOT; else process.env.SHIPQ_PROJECTS_ROOT = previous; });
  const repo = new Repository(':memory:');
  const server = createMcpServer(repo);
  const client = makeClient();
  t.after(async () => {
    await client.close();
    await server.close();
    repo.close();
  });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  const result = await client.callTool({ name: 'shipq_apps_discover', arguments: {} });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent?.code, 'discovery_root_required');
  assert.match(String(result.structuredContent?.message), /root|SHIPQ_PROJECTS_ROOT/);
  const absent = join(tmpdir(), 'shipq-mcp-absent-root');
  const notFound = await client.callTool({ name: 'shipq_apps_discover', arguments: { root: absent } });
  assert.equal(notFound.isError, true);
  assert.equal(notFound.structuredContent?.code, 'discovery_root_not_found');
  assert.ok(String(notFound.structuredContent?.message).includes(absent));
});

test('discovery is read-only; app edits, global pause and audit share the repository', async t => {
  const { repo, root, run } = await setup(t);
  mkdirSync(join(root, 'demo'));
  writeFileSync(join(root, 'demo/build.gradle'), 'applicationId "com.example.app"');
  assert.partialDeepStrictEqual(await run('shipq_apps_discover'), { candidates: [{ packageName: android.packageName }] });
  mkdirSync(join(root, 'empty'));
  assert.deepEqual(await run('shipq_apps_discover', { root: join(root, 'empty') }), { candidates: [] });
  assert.deepEqual(await run('shipq_apps_list'), { apps: [] });
  const app = await run('shipq_apps_add', ios);
  assert.equal(app.releaseType, 'AFTER_APPROVAL');
  const play = await run('shipq_apps_add', android);
  assert.equal(play.bundleId, android.packageName);
  const patch = { paused: true, releaseType: 'MANUAL' };
  assert.deepEqual(await run('shipq_apps_update', { appId: app.id, ...patch }), { ...app, ...patch, next: { ...app.next, blockers: ['app_paused', ...app.next.blockers] } });
  const keyed = await run('shipq_apps_add', { slug: 'keyed', platform: 'android', packageName: 'com.example.keyed', repoPath: '/repo', playKeyPath: '~/key.json' });
  assert.equal(keyed.playKeyPath, '~/key.json');
  assert.equal((await run('shipq_apps_update', { appId: keyed.id, playKeyPath: '/tmp/key.json' })).playKeyPath, '/tmp/key.json');
  assert.equal((await run('shipq_apps_update', { appId: keyed.id, playKeyPath: '' })).playKeyPath, null);
  assert.equal((await run('shipq_apps_update', { appId: keyed.id, playKeyPath: null })).playKeyPath, null);
  for (const paused of [true, false]) {
    assert.deepEqual(await run('shipq_global_pause', { paused }), { paused });
    assert.equal(repo.isPaused(), paused);
    assert.deepEqual(await run('shipq_overview'), repo.overview());
  }
  assert.deepEqual((await run('shipq_events_list')).events, repo.events());
});

test('queue changes are atomic, protect status and filter terminal rows independently', async t => {
  const { repo, run, reject } = await setup(t);
  const app = repo.addApp(ios);
  const appId = app.id;
  const first = await run('shipq_queue_add', { appId, version: '1', build: '10', notes });
  assert.equal(first.approved, false);
  const second = await run('shipq_queue_add', { appId, version: '2', build: '11', approved: true, notes, keepQueued: true });
  assert.equal(second.approved, true);
  const itemId = second.id;
  const before = repo.events();
  const failed = await reject('shipq_queue_update', { itemId, notes: { ko: '변경' }, position: 99 });
  assert.deepEqual(failed.structuredContent, { code: 'invalid_position' });
  assert.deepEqual(repo.queue(), [first, second]);
  assert.deepEqual(repo.events(), before);
  await reject('shipq_queue_update', { itemId, status: 'submitted' });
  await run('shipq_queue_update', { itemId, position: 1, notes: { ko: '변경' } });
  assert.partialDeepStrictEqual(repo.queue()[0], { id: itemId, approved: false, notes: { ko: '변경' } });
  await run('shipq_queue_update', { itemId, approved: true });
  repo.recordSnapshot(appId, { slot: 'FREE', state: 'PREPARE_FOR_SUBMISSION' });
  const candidate = repo.candidate(appId)!;
  assert.equal(candidate.id, itemId);
  assert.ok(repo.claim(app, candidate));
  repo.finish(candidate, 'complete');
  const cancelled = await run('shipq_queue_update', { itemId: first.id, status: 'cancelled' });
  assert.equal(cancelled.status, 'cancelled');
  const other = repo.addQueue({ appId: repo.addApp(android).id, version: '3', build: '12' });
  assert.deepEqual(await run('shipq_queue_list'), { queue: [other] });
  assert.deepEqual((await run('shipq_queue_list', { appId, includeCancelled: true })).queue, [cancelled]);
  assert.deepEqual((await run('shipq_queue_list', { appId, includeCompleted: true })).queue, [repo.item(candidate.id)]);
  await reject('shipq_queue_delete', { itemId });
  await run('shipq_queue_delete', { itemId: first.id });
  assert.deepEqual(repo.queue(), [repo.item(candidate.id), other]);
});

test('store write approval variables enable only the matching platform in the MCP process', t => {
  const keys = ['ASC_WRITE_APPROVED', 'PLAY_WRITE_APPROVED'] as const;
  const old = new Map(keys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      const value = old.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.ASC_WRITE_APPROVED;
  delete process.env.PLAY_WRITE_APPROVED;
  assert.equal(writeEnabled({ platform: 'ios' }), false);
  assert.equal(writeEnabled({ platform: 'macos' }), false);
  assert.equal(writeEnabled({ platform: 'android' }), false);
  process.env.ASC_WRITE_APPROVED = '1';
  assert.equal(writeEnabled({ platform: 'ios' }), true);
  assert.equal(writeEnabled({ platform: 'macos' }), true);
  assert.equal(writeEnabled({ platform: 'android' }), false);
  process.env.PLAY_WRITE_APPROVED = '1';
  assert.equal(writeEnabled({ platform: 'android' }), true);
  process.env.PLAY_WRITE_APPROVED = 'true';
  assert.equal(writeEnabled({ platform: 'android' }), false);
});

test('sync skips candidate selection, dry run previews only and live gates precede sync', async t => {
  const { repo, synced, run, reject } = await setup(t);
  const appId = repo.addApp(ios).id;
  const play = repo.addApp(android);
  const item = await run('shipq_queue_add', { appId, version: '1', build: '10', approved: true, notes });
  for (const key of ['PLAY_WRITE_APPROVED', 'ASC_WRITE_APPROVED']) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const injected = await reject('shipq_tick_live', { appId, confirmLive: true, ASC_WRITE_APPROVED: 'fake-value' });
  assert.deepEqual(injected.structuredContent, { code: 'invalid_arguments' });
  assert.doesNotMatch(JSON.stringify(injected), /fake-value/);
  const blocked = await reject('shipq_tick_live', { appId, confirmLive: true });
  assert.deepEqual(blocked.structuredContent, { code: 'write_approval_missing' });
  process.env.ASC_WRITE_APPROVED = '1';
  await reject('shipq_tick_live', { appId: play.id, confirmLive: true });
  await reject('shipq_tick_live', { appId });
  await reject('shipq_tick_live', { appId, confirmLive: false });
  await reject('shipq_tick_live', { confirmLive: true });
  assert.deepEqual(synced, []);
  assert.deepEqual((await run('shipq_sync', { appId })).apps, [{ appId, slot: 'FREE', outcome: 'synced' }]);
  assert.deepEqual((await run('shipq_tick_dry_run', { appId })).apps,
    [{ appId, slot: 'FREE', outcome: 'would_submit', candidateId: item.id }]);
  assert.deepEqual(synced, [appId, appId]);
  assert.deepEqual(repo.queue(), [item]);
});

test('MCP app opt-in and webhook updates never return the secret', async t => {
  const { run, reject } = await setup(t);
  const app = await run('shipq_apps_add', ios);
  assert.equal((await run('shipq_apps_update', { appId: app.id, autoSubmit: true })).autoSubmit, true);
  assert.deepEqual(await run('shipq_webhook_set', { url: 'https://example.test/SECRET' }), { configured: true });
  assert.equal((await run('shipq_overview')).webhookConfigured, true);
  for (const value of [await run('shipq_overview'), await run('shipq_events_list'),
    await reject('shipq_webhook_set', { url: 'http://example.test/SECRET' })]) {
    assert.doesNotMatch(JSON.stringify(value), /SECRET/);
  }
  assert.deepEqual(await run('shipq_webhook_set', { url: null }), { configured: false });
  assert.equal((await run('shipq_overview')).webhookConfigured, false);
});

test('MCP recovery requires literal confirmations and scopes event history', async t => {
  const { repo, run, reject, synced } = await setup(t);
  const app = repo.addApp(ios);
  repo.addApp(android);
  const item = repo.addQueue({ appId: app.id, version: '1', build: '10' }, true);
  repo.recordSnapshot(app.id, { slot: 'FREE', state: 'AVAILABLE' });
  assert.ok(repo.claim(app, item));
  const args = { itemId: item.id, outcome: 'not_submitted' };
  assert.equal((await run('shipq_lock_status')).held, false);
  assert.deepEqual((await reject('shipq_lock_clear', { confirm: false })).structuredContent, { code: 'invalid_arguments' });
  assert.deepEqual((await reject('shipq_lock_clear', { confirm: true })).structuredContent, { code: 'lock_not_recoverable' });
  await reject('shipq_queue_resolve', args);
  await reject('shipq_queue_resolve', { ...args, confirmManualCheck: 'true' });
  assert.deepEqual(synced, []);
  assert.equal((await run('shipq_queue_resolve', { ...args, confirmManualCheck: true })).status, 'cancelled');
  assert.deepEqual(synced, [app.id]);
  assert.deepEqual((await run('shipq_events_list', { appId: app.id, limit: 2 })).events, repo.eventsByApp(app.id).slice(0, 2));
});

test('Phase 2 tools validate nested patches, check queued items and limit connection probes', async t => {
  const { run, reject, repo } = await setup(t);
  await run('shipq_notifications_set', { kinds: { stalled: false }, stallHours: { apple: 12 } });
  assert.partialDeepStrictEqual(await run('shipq_notifications_get'), {
    kinds: { stalled: false, rejected: true }, stallHours: { apple: 12, android: 72 },
  });
  await reject('shipq_notifications_set', { kinds: { stale: false } });
  const appId = repo.addApp(ios).id;
  const itemId = repo.addQueue({ appId, version: '1', build: '123', notes }).id;
  assert.deepEqual(await run('shipq_queue_check', { itemId }), { checks: [{ itemId, status: 'ok' }] });
  assert.equal(repo.item(itemId).preflightStatus, 'ok');
  assert.deepEqual((await run('shipq_setup_verify')).play, { skipped: true });
  await reject('shipq_setup_verify', {});
});

test('queue add supersedes stale queued items by default and companion tracks round-trip', async t => {
  const { repo, run, reject } = await setup(t);
  const play = repo.addApp(android);
  const first = await run('shipq_queue_add', { appId: play.id, version: '1', build: '10', notes,
    companionTracks: { 'wear:production': '1009' } });
  assert.deepEqual(first.companionTracks, { 'wear:production': '1009' });
  const second = await run('shipq_queue_add', { appId: play.id, version: '2', build: '11', notes });
  assert.equal(second.position, 1);
  assert.deepEqual(second.companionTracks, {});
  assert.equal(repo.item(first.id).status, 'cancelled');
  assert.equal(repo.item(first.id).approved, false);
  assert.ok(repo.events().some(e => e.kind === 'queue_superseded' && e.queueId === first.id && e.detail === String(second.id)));
  const kept = await run('shipq_queue_add', { appId: play.id, version: '3', build: '12', notes, keepQueued: true });
  assert.equal(kept.position, 2);
  assert.equal(repo.item(second.id).status, 'queued');
  const updated = await run('shipq_queue_update', { itemId: second.id, companionTracks: { 'wear:production': '1010' } });
  assert.deepEqual(updated.companionTracks, { 'wear:production': '1010' });
  assert.equal(updated.approved, false);
  assert.equal(repo.events()[0].kind, 'queue_companion_tracks_updated');
  await reject('shipq_queue_add', { appId: play.id, version: '4', build: '13', notes, companionTracks: { production: '1' } });
  const iosApp = repo.addApp(ios);
  const wrongPlatform = await reject('shipq_queue_add', { appId: iosApp.id, version: '1', build: '1', notes,
    companionTracks: { 'wear:production': '1' } });
  assert.deepEqual(wrongPlatform.structuredContent, { code: 'invalid_companion_tracks' });
});
