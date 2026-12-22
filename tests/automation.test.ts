// 한국어 알림·상태 문구는 ko를 명시해 기기 언어와 무관하게 검사한다
process.env.SHIPQ_LANG = 'ko';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Repository } from '../src/db/repository.js';
import { tick } from '../src/core/worker.js';
import { desktopWorker, listen } from '../electron/runtime.js';
import { createReviewServer } from '../src/server/index.js';
import type { Adapter, Platform, Snapshot } from '../src/types.js';

function setup(t: TestContext, platform: Platform = 'ios') {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'sample', platform, bundleId: 'test.app', repoPath: '/repo' });
  const messages: string[] = [];
  const notify = async (_app: unknown, _warn: unknown, message: string) => { messages.push(message); };
  const sync = (snapshot: Snapshot) => tick(repo, { syncOnly: true, notify }, {
    async syncApp() { return snapshot; },
    async submitVersion() { assert.fail('unexpected write'); },
  });
  return { repo, app, messages, notify, sync };
}

for (const platform of ['ios', 'macos', 'android'] as const) test(platform + ' stall boundary, reset and completion', async t => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { repo, app, messages, sync } = setup(t, platform);
  const hours = platform === 'android' ? 72 : 48;
  const busy = { slot: 'OCCUPIED', state: 'IN_REVIEW' } as const;
  await sync({ ...busy, ...(platform === 'android' ? {} : { ascAppId: '123' }) });
  assert.equal(repo.app(app.id).inReviewSince, new Date(now).toISOString());
  assert.equal(repo.app(app.id).consoleUrl, platform === 'android' ? 'https://play.google.com/console/developers'
    : 'https://appstoreconnect.apple.com/apps/123/appstore');
  t.mock.timers.tick(hours * 3600000 - 1);
  await sync(busy);
  assert.equal(repo.app(app.id).stalled, false);
  assert.deepEqual(messages, []);
  t.mock.timers.tick(1);
  await sync(busy);
  assert.equal(repo.overview().apps[0].stalled, true);
  await sync({ slot: 'UNKNOWN', state: 'UNKNOWN' });
  assert.equal(repo.app(app.id).reviewElapsedHours, null);
  await sync(busy);
  await sync(busy);
  const free = { slot: 'FREE', state: 'AVAILABLE' } as const;
  await sync(free);
  await sync(free);
  assert.equal(repo.app(app.id).inReviewSince, null);
  assert.deepEqual(messages, [`sample 심사가 ${hours}시간째 진행 중입니다`, 'sample 심사가 완료되어 슬롯이 비었습니다']);
  await sync({ ...busy, inReviewSince: new Date(now).toISOString() });
  assert.equal(messages.length, 3);
  await sync({ slot: 'REJECTED', state: 'REJECTED' });
  assert.equal(repo.app(app.id).inReviewSince, null);
  assert.equal(messages.length, 4);
  assert.equal(messages.at(-1), 'sample 심사가 리젝되어 제출을 멈췄습니다');
  assert.deepEqual(repo.events().filter(e => e.kind === 'notified').map(e => e.detail),
    ['rejected', 'stalled', 'approved', 'stalled']);
});

test('only periodic jobs can auto-submit an opted-in, unpaused and approved FIFO head', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { repo, app, messages, notify } = setup(t);
  const first = repo.addQueue({ appId: app.id, version: '1', build: '1' }, true);
  repo.addQueue({ appId: app.id, version: '2', build: '2', keepQueued: true }, true);
  let writes = 0;
  let busy = false;
  const worker = desktopWorker(repo, notify, {
    async syncApp() { return { slot: busy ? 'OCCUPIED' : 'FREE', state: 'READY' }; },
    async submitVersion(_, item, live, _warn, guard) {
      guard();
      writes++;
      assert.equal(live, true);
      assert.equal(item.id, first.id);
      return { slot: 'OCCUPIED', state: 'IN_REVIEW', version: '1', build: '1' };
    },
  });
  t.mock.timers.tick(300_000);
  await worker.periodic();
  repo.patchApp(app.id, { autoSubmit: true });
  await worker.run({ allowAutoSubmit: true, dryRun: false });
  repo.setGlobalPause(true);
  t.mock.timers.tick(300_000);
  await worker.periodic();
  repo.setGlobalPause(false);
  repo.patchApp(app.id, { paused: true });
  t.mock.timers.tick(300_000);
  await worker.periodic();
  repo.patchApp(app.id, { paused: false });
  repo.updateQueue(first.id, { approved: false });
  t.mock.timers.tick(300_000);
  await worker.periodic();
  repo.updateQueue(first.id, { approved: true });
  busy = true;
  t.mock.timers.tick(300_000);
  await worker.periodic();
  assert.equal(writes, 0);
  busy = false;
  t.mock.timers.tick(300_000);
  await worker.periodic();
  assert.equal(writes, 1);
  assert.equal(repo.item(first.id).status, 'submitted');
  assert.ok(repo.app(app.id).inReviewSince);
  assert.equal(messages.at(-1), 'sample 자동 제출 완료');
  assert.ok(repo.events().some(e => e.kind === 'notified' && e.detail === 'auto_submit_ok'));
});

test('revoking opt-in during preflight blocks the write and notifies failure', async t => {
  const { repo, app, notify, messages } = setup(t);
  repo.patchApp(app.id, { autoSubmit: true });
  repo.addQueue({ appId: app.id, version: '1', build: '1' }, true);
  let writes = 0;
  const adapter: Adapter = {
    async syncApp() { return { slot: 'FREE', state: 'READY' }; },
    async submitVersion(_, _item, _live, _warn, guard) {
      repo.patchApp(app.id, { autoSubmit: false });
      guard();
      writes++;
      throw Error();
    },
  };
  const result = await tick(repo, { allowAutoSubmit: true, notify }, adapter);
  assert.equal(writes, 0);
  assert.equal(result.apps[0].outcome, 'preflight_failed');
  assert.deepEqual(messages, ['sample 자동 제출 실패']);
});

test('HTTPS webhooks use the correct payload, redact warnings and hide settings from HTTP', async t => {
  const { repo, sync } = setup(t);
  const server = createReviewServer(repo);
  const base = await listen(server, 0);
  t.after(() => server.close());
  repo.setWebhookUrl('https://hooks.slack.com/SECRET');
  const overview = await (await fetch(base + 'api/overview')).json();
  assert.equal(overview.webhookConfigured, true);
  assert.doesNotMatch(JSON.stringify(overview), /SECRET|webhookUrl/);
  assert.throws(() => repo.setWebhookUrl('http://example.test/SECRET'), /invalid_webhook_url/);
  const requests: RequestInit[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(init);
    if (requests.length === 3) throw Error('SECRET');
    return new Response(null, { status: requests.length === 2 ? 500 : 204 });
  });
  for (const domain of ['hooks.slack.com', 'discord.com', 'discordapp.com']) {
    repo.setWebhookUrl('https://' + domain + '/SECRET');
    await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW' });
    await sync({ slot: 'FREE', state: 'AVAILABLE' });
  }
  assert.equal(requests.length, 3);
  assert.equal(repo.overview().webhookFailed, true);
  for (const [i, request] of requests.entries()) {
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal);
    assert.deepEqual(JSON.parse(String(request.body)), { [i ? 'content' : 'text']: 'sample 심사가 완료되어 슬롯이 비었습니다' });
  }
  assert.equal(repo.events().filter(e => e.detail === 'discord_notification_failed').length, 2);
  assert.doesNotMatch(JSON.stringify(repo.events()), /SECRET/);
  repo.setWebhookUrl(null);
  assert.equal(repo.webhookUrl(), null);
});

test('review approval notifies with configured sound and effect, covers manual approval once, and respects opt-out', async t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  repo.addApp({ slug: 'alphaapp-ios', platform: 'ios', bundleId: 'com.example.alphaapp', repoPath: '/repo', releaseType: 'MANUAL' });
  const seen: Array<{ message: string; kind?: string; sound?: string; effect?: string }> = [];
  const notify: TickOptions['notify'] = async (_app, _warn, message, meta) => {
    seen.push({ message, kind: meta?.kind, sound: meta?.sound, effect: meta?.effect });
  };
  const sync = (snapshot: Snapshot) => tick(repo, { syncOnly: true, notify }, {
    async syncApp() { return snapshot; },
    async submitVersion() { throw Error(); },
  });

  // Customize sound and effect.
  repo.setNotificationSettings({ reviewApprovedMac: true, celebrationSound: 'Hero', celebrationEffect: 'window' });

  // IN_REVIEW -> PENDING_DEVELOPER_RELEASE triggers approval notification once.
  await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW', version: '1.2.0' });
  await sync({ slot: 'OCCUPIED', state: 'PENDING_DEVELOPER_RELEASE', version: '1.2.0' });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], {
    message: 'alphaapp-ios 심사가 통과되었습니다 (출시 대기)',
    kind: 'approved',
    sound: 'Hero',
    effect: 'window',
  });

  // Subsequent release (PENDING_DEVELOPER_RELEASE -> READY_FOR_SALE) does not double-notify.
  await sync({ slot: 'FREE', state: 'READY_FOR_SALE', version: '1.2.0' });
  assert.equal(seen.length, 1);

  // Turning off reviewApprovedMac suppresses Mac approval notifications while keeping webhooks intact.
  repo.setNotificationSettings({ reviewApprovedMac: false });
  await sync({ slot: 'OCCUPIED', state: 'IN_REVIEW', version: '1.3.0' });
  await sync({ slot: 'FREE', state: 'READY_FOR_SALE', version: '1.3.0' });
  assert.equal(seen.length, 1);
});
