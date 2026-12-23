// 한국어 알림·상태 문구는 ko를 명시해 기기 언어와 무관하게 검사한다
process.env.SHIPQ_LANG = 'ko';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { desktopWorker, externalLink, listen, scheduleSync, summary, workerInterval } from '../electron/runtime.js';
import { Hover } from '../electron/interaction.js';
import { databasePath, Repository } from '../src/db/repository.js';
import { standardDatabasePath } from '../src/db/location.js';
import { createReviewServer } from '../src/server/index.js';

test('occupied port falls back to a working loopback dashboard and rejects live API calls', async t => {
  const occupied = createServer();
  const repo = new Repository(':memory:');
  const worker = desktopWorker(repo, async () => {});
  const server = createReviewServer(repo, { desktopWorker: worker.run });
  t.after(() => { server.close(); occupied.close(); repo.close(); });
  const first = await listen(occupied, 0);
  const dashboard = await listen(server, Number(new URL(first).port));
  assert.notEqual(dashboard, first);
  assert.equal(new URL(dashboard).hostname, '127.0.0.1');
  assert.deepEqual(await (await fetch(dashboard + 'api/apps')).json(), []);
  const response = await fetch(dashboard + 'api/tick', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ live: true, dryRun: false }),
  });
  assert.equal(response.status, 403);
  assert.equal(repo.overview().worker.lastTickAt, null);
});

test('monitor only allows dashboard reads, sync and global pause', async t => {
  const repo = new Repository(':memory:');
  const app = repo.addApp({ slug: 'sample', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const item = repo.addQueue({ appId: app.id, version: '1', build: '1' });
  let syncs = 0;
  const worker = desktopWorker(repo, async () => {}, {
    async syncApp() { syncs++; return { slot: 'FREE', state: 'READY' }; },
    async submitVersion() { throw Error('unexpected submit'); },
  });
  const settings: boolean[] = [];
  const server = createReviewServer(repo, { readOnlyMonitor: true, desktopWorker: worker.run,
    onDesktopSettings: value => { settings.push(value.openAtLogin); } });
  t.after(() => { server.close(); repo.close(); });
  const base = await listen(server, 0);
  for (const path of ['', 'assets/app.js', 'assets/timeline.js', 'assets/styles.css', 'api/overview', 'api/apps', 'api/queue', 'api/events']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    await response.text();
  }
  for (const route of [
    'POST api/apps/' + app.id + '/reviews', 'GET api/apps/0/reviews', 'GET api/lock', 'POST api/lock/clear', 'POST api/queue/' + item.id + '/resolve',
    'GET index.html', 'GET assets/unknown.js', 'GET api/future', 'GET api/sync', 'HEAD api/apps',
    'POST api/apps', 'POST api/apps/discover', 'POST api/queue', 'POST api/tick',
    'PATCH api/apps/' + app.id, 'PATCH api/queue/' + item.id, 'DELETE api/queue/' + item.id,
    'PUT api/settings/global-pause', 'POST api/future',
  ]) {
    const [method, path] = route.split(' ');
    const response = await fetch(base + path, { method });
    assert.equal(response.status, 403, route);
    await response.text();
  }
  assert.deepEqual(await (await fetch(base + 'api/apps/' + app.id + '/events')).json(), repo.eventsByApp(app.id).map(row => ({ ...row })));
  assert.deepEqual(await (await fetch(base + 'api/apps/' + app.id + '/reviews')).json(), repo.reviews(app.id));
  for (const openAtLogin of ['true', true]) {
    const response = await fetch(base + 'api/settings/desktop', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ openAtLogin }) });
    assert.equal(response.status, openAtLogin === true ? 200 : 400);
  }
  assert.deepEqual(settings, [true]);
  assert.deepEqual(repo.overview().desktop, { openAtLogin: true, language: 'system' });
  assert.equal(syncs, 0);
  assert.equal(repo.item(item.id).status, 'queued');
  const sync = await fetch(base + 'api/sync', { method: 'POST' });
  assert.equal(sync.status, 200);
  assert.equal((await sync.json()).mode, 'sync');
  assert.equal(syncs, 1);
  for (const paused of [true, false]) {
    const response = await fetch(base + 'api/settings/global-pause', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { paused });
    assert.equal(repo.isPaused(), paused);
  }
  const initialPrefs = await (await fetch(base + 'api/settings/notifications')).json();
  assert.deepEqual(initialPrefs, {
    kinds: { autoSubmit: true, rejected: true, stalled: true, pendingRelease: true, syncFailing: true },
    stallHours: { apple: 48, android: 72 }, stallRepeatHours: 0, pendingReleaseHours: 24, quietHours: null,
    reviewApprovedMac: true, celebrationSound: 'Glass', celebrationEffect: 'fullscreen' });
  const updated = await fetch(base + 'api/settings/notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reviewApprovedMac: false, celebrationSound: 'Ping', celebrationEffect: 'window' }),
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ...initialPrefs, reviewApprovedMac: false, celebrationSound: 'Ping', celebrationEffect: 'window' });
  const badSound = await fetch(base + 'api/settings/notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ celebrationSound: '../etc/passwd' }),
  });
  assert.equal(badSound.status, 400);
  const tested = await fetch(base + 'api/settings/notifications/test', { method: 'POST' });
  assert.equal(tested.status, 200);
  assert.equal((await tested.json()).ok, true);
});

test('desktop jobs only sync even for approved candidates and notify once per rejection', async t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'sample', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const item = repo.addQueue({ appId: app.id, version: '1', build: '1' });
  repo.patchQueue(item.id, { action: 'approve' });
  let rejected = false;
  let notifications = 0;
  let writes = 0;
  const worker = desktopWorker(repo, async () => { notifications++; }, {
    async syncApp() {
      return rejected ? { slot: 'REJECTED', state: 'REJECTED' } : { slot: 'FREE', state: 'READY' };
    },
    async submitVersion() { writes++; throw Error(); },
  });
  assert.equal((await worker.run()).apps[0].outcome, 'synced');
  assert.equal((await worker.run({ dryRun: false, syncOnly: false })).mode, 'sync');
  assert.equal(writes, 0);
  assert.equal(repo.item(item.id).status, 'queued');
  rejected = true;
  assert.equal((await worker.run({ syncOnly: true })).mode, 'sync');
  await worker.run();
  assert.equal(notifications, 1);
  assert.equal(repo.app(app.id).paused, true);
});

test('tray summary distinguishes unknown from available and shows global pause', () => {
  assert.equal(summary([{ slot: 'UNKNOWN' }, { slot: 'OCCUPIED' }, { slot: 'FREE' },
    { slot: 'REJECTED' }, { slot: 'FREE' }], true), '심사 중 1 · 빈 슬롯 2 · 리젝 1 · 확인 안 됨 0 · 전역 일시정지');
  assert.match(summary([
    { slot: 'FREE', sync: { stale: true, error: 'AUTH' } },
    { slot: 'UNKNOWN', sync: { stale: false, error: 'NOT_FOUND' } },
    { slot: 'UNKNOWN', sync: { stale: false, error: 'NETWORK' } },
  ], false), /확인 안 됨 2/);
  assert.match(summary([], false), /실행 중$/);
});

test('external navigation rejects local dashboard paths and dangerous protocols', () => {
  const base = 'http://127.0.0.1:4780/';
  for (const url of [base + 'api/apps', 'javascript:alert(1)', 'file:///tmp/a', 'custom://action', 'bad']) {
    assert.equal(externalLink(url), undefined);
  }
  for (const url of ['https://example.org/', 'https://play.google.com.evil.test/', 'http://play.google.com/',
    'https://play.google.com@other.test/', 'https://user@play.google.com/', 'https://play.google.com:8443/',
    'https://appstoreconnect.apple.com\\@evil.test/', null, {}]) assert.equal(externalLink(url), undefined);
  for (const url of ['https://appstoreconnect.apple.com/apps/123/appstore', 'https://play.google.com/console/developers']) {
    assert.equal(externalLink(url), url);
  }
});

test('desktop and CLI prefer SHIPQ_DB_PATH over SHIPQ_DB before the standard location', () => {
  assert.equal(databasePath({ env: { HOME: process.env.HOME }, checkoutRoot: null }), standardDatabasePath(process.env.HOME!));
  assert.equal(databasePath({ env: { HOME: process.env.HOME, SHIPQ_DB: '/legacy/db' }, checkoutRoot: null }), '/legacy/db');
  assert.equal(databasePath({ env: { HOME: process.env.HOME, SHIPQ_DB: '/legacy/db', SHIPQ_DB_PATH: '/explicit/db' }, checkoutRoot: null }), '/explicit/db');
});

test('desktop defers overdue, sleeping and offline polls until network recovery', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let calls = 0;
  let online = true;
  const timer = scheduleSync(() => { calls++; }, () => online);
  t.mock.timers.tick(workerInterval);
  assert.equal(calls, 1);
  timer.suspend();
  t.mock.timers.tick(workerInterval * 3);
  timer.resume();
  t.mock.timers.tick(29_999);
  assert.equal(calls, 1);
  online = false;
  t.mock.timers.tick(1);
  assert.equal(calls, 1);
  online = true;
  t.mock.timers.tick(30_000);
  assert.equal(calls, 2);
  t.mock.timers.setTime(Date.now() + workerInterval * 2);
  t.mock.timers.tick(1);
  assert.equal(calls, 2);
  t.mock.timers.tick(30_000);
  assert.equal(calls, 3);
  timer.suspend();
});

test('clicked pinned popover never closes from mouse exit', () => {
  const h = new Hover();
  h.click(0);
  for (const now of [100, 250, 1_000, 2_000]) h.sample(now, false, false);
  assert.equal(h.mode, 'pinned');
});

test('pinning a hover popover keeps it open after mouse exit', () => {
  const h = new Hover();
  h.enter(0);
  h.sample(150, true, false);
  assert.equal(h.mode, 'hover');
  h.pin();
  h.sample(2_000, false, false);
  assert.equal(h.mode, 'pinned');

  const waiting = new Hover();
  waiting.enter(0);
  waiting.pin();
  waiting.sample(2_000, false, false);
  assert.equal(waiting.mode, 'pinned');
});

test('pinned blur closes outside the tray but tray clicks toggle cleanly', () => {
  const outside = new Hover();
  outside.click(0);
  assert.equal(outside.blur(1_000, false), true);
  assert.equal(outside.mode, 'hidden');

  const trayToggle = new Hover();
  trayToggle.click(0);
  assert.equal(trayToggle.blur(1_000, true), false);
  assert.equal(trayToggle.mode, 'pinned');
  trayToggle.click(1_001);
  assert.equal(trayToggle.mode, 'hidden');

  const race = new Hover();
  race.click(0);
  assert.equal(race.blur(1_000, false), true);
  race.click(1_100);
  assert.equal(race.mode, 'hidden');
  race.click(1_201);
  assert.equal(race.mode, 'pinned');
});

test('macOS popover workspace is constant while activation follows interaction mode', async () => {
  const { popoverOptions, configurePopover, showPopover } = await import('../electron/interaction.js');
  assert.deepEqual(popoverOptions('darwin'), { type: 'panel', fullscreenable: false, hiddenInMissionControl: true });
  assert.deepEqual(popoverOptions('linux'), { fullscreenable: false });
  const calls: unknown[][] = [];
  const panel = {
    setVisibleOnAllWorkspaces: (...args: unknown[]) => calls.push(['workspaces', ...args]),
    setAlwaysOnTop: (...args: unknown[]) => calls.push(['top', ...args]),
    showInactive: () => calls.push(['inactive']),
    show: () => calls.push(['show']),
    focus: () => calls.push(['focus']),
  };
  configurePopover(panel, 'darwin');
  showPopover(panel, 'darwin', 'pinned');
  showPopover(panel, 'darwin', 'hover');
  assert.deepEqual(calls, [
    ['workspaces', true, { visibleOnFullScreen: true }], ['top', true, 'pop-up-menu', 1],
    ['show'], ['focus'], ['inactive'],
  ]);
  calls.length = 0;
  configurePopover(panel, 'linux');
  showPopover(panel, 'linux', 'pinned');
  assert.deepEqual(calls, [['show'], ['focus']]);
});

test('desktop startup, notification selection and cursor display are connected to Electron', async () => {
  const { readFile } = await import('node:fs/promises');
  const main = await readFile(new URL('../electron/main.ts', import.meta.url), 'utf8');
  assert.match(main, /screen\.getDisplayNearestPoint\(screen\.getCursorScreenPoint\(\)\)\.workArea/);
  assert.match(main, /notification\.on\('click',[\s\S]*?openDashboard\(\);\s*if \(item\.id > 0[^)]*\) window\?\.webContents\.send\('shipq:select-app', item\.id\)/);
  assert.match(main, /await notify\(\{\s*id: 0,/);
  assert.match(main, /app\.getLoginItemSettings\(\)/);
  assert.match(main, /desktop\.openAtLogin !== login\.openAtLogin/);
  assert.match(main, /app\.setLoginItemSettings\(\{ openAtLogin: settings\.openAtLogin \}\)/);
  assert.match(main, /createReviewServer\(repo, \{ readOnlyMonitor: true, [^}]*onDesktopSettings/);
  assert.ok(main.indexOf('configureLanguage(\'system\', app.getLocale())') < main.indexOf('new Repository(databasePath({ checkoutRoot }))'));
  assert.match(main, /if \(!login\.wasOpenedAtLogin\) openDashboard\(\)/);
});
