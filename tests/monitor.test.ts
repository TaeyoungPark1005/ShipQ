import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { migrations } from '../src/db/migrations.js';
import { Repository } from '../src/db/repository.js';
import { tick } from '../src/core/worker.js';
import { appIcon } from '../src/core/icon.js';
import { createReviewServer } from '../src/server/index.js';
import { listen } from '../electron/runtime.js';
import { Hover, position, inside, inPopoverArea, trayState } from '../electron/interaction.js';

test('v1 migration preserves apps, sync stores nullable display fields and survives reopen', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-'));
  const path = join(dir, 'queue.db');
  const db = new DatabaseSync(path);
  db.exec(migrations[0]! + `PRAGMA user_version=1;
    INSERT INTO apps(slug,platform,bundleId,repoPath,releaseType) VALUES('sample','ios','test.app','/repo','MANUAL');`);
  db.close();
  const repo = new Repository(path);
  assert.equal(repo.app(1).version, null);
  assert.equal(repo.app(1).build, null);
  await tick(repo, { syncOnly: true }, {
    async syncApp() { return { slot: 'FREE', state: 'READY_FOR_SALE', version: '1.2', build: '003', artifactId: 'abc' }; },
    async submitVersion() { throw Error('unexpected submission'); },
  });
  repo.recordSnapshot(1, { slot: 'UNKNOWN', state: 'UNKNOWN' });
  repo.close();
  const read = new Repository(path);
  t.after(() => { read.close(); rmSync(dir, { recursive: true }); });
  assert.equal(read.apps()[0]?.version, '1.2');
  assert.equal(read.overview().apps[0]?.build, '003');
  read.recordSnapshot(1, { slot: 'FREE', state: 'READY', version: '2' });
  assert.equal(read.app(1).build, null);
});

test('monitor serves only matching PNGs and static popover assets, rejects escapes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'icons-'));
  const root = join(dir, 'repo');
  const set = join(root, 'Assets.xcassets/AppIcon.appiconset');
  const res = join(root, 'android/app/src/main/res');
  mkdirSync(set, { recursive: true });
  mkdirSync(res, { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const outside = join(dir, 'external.png');
  const file = join(set, 'AppIcon-1024.png');
  writeFileSync(outside, png);
  symlinkSync(outside, file);
  const repo = new Repository(':memory:');
  const app = repo.addApp({ slug: 'sample', platform: 'ios', bundleId: 'test.app', repoPath: root });
  const server = createReviewServer(repo, { readOnlyMonitor: true, projectRoot: dir });
  t.after(() => { server.close(); repo.close(); rmSync(dir, { recursive: true }); });
  const base = await listen(server, 0);
  const priorEnv = { ...process.env };
  t.after(() => { process.env = priorEnv; });
  const secretKey = join(dir, 'service.json');
  writeFileSync(secretKey, JSON.stringify({ type: 'service_account', client_email: 'HTTP_SECRET_EMAIL', private_key: 'HTTP_SECRET_PRIVATE' }));
  process.env.GOOGLE_PLAY_JSON_KEY = secretKey;
  process.env.ASC_KEY_ID = 'HTTP_SECRET_ID';
  process.env.ASC_ISSUER_ID = 'HTTP_SECRET_ISSUER';
  process.env.ASC_KEY_FILEPATH = secretKey;
  const setupResponse = await fetch(base + 'api/setup');
  assert.equal(setupResponse.status, 200);
  const setupText = await setupResponse.text();
  const setup = JSON.parse(setupText);
  assert.equal(typeof setup.asc.configured, 'boolean');
  assert.equal(typeof setup.play.configured, 'boolean');
  assert.equal(setup.fastlaneRequired, false);
  // 패키징된 앱은 app.asar 안이 아니라 저장소의 dist/mcp/index.js를 알려 준다
  assert.equal(setup.mcp.scriptPath, join(dir, 'dist', 'mcp', 'index.js'));
  assert.doesNotMatch(setupText, /HTTP_SECRET_EMAIL|HTTP_SECRET_PRIVATE|HTTP_SECRET_ID|HTTP_SECRET_ISSUER|private_key|client_email|issuer_id|key_id/);
  const url = base + 'api/apps/1/icon';
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(base + 'api/apps/99/icon')).status, 404);
  assert.equal((await fetch(url, { method: 'POST' })).status, 403);
  assert.equal((await fetch(url + '?file=outside')).status, 403);
  unlinkSync(file);
  writeFileSync(file, Buffer.alloc(2 * 1024 * 1024 + 1));
  assert.equal(await appIcon(app), undefined);
  writeFileSync(file, 'invalid png');
  assert.equal(await appIcon(app), undefined);
  writeFileSync(file, png);
  const response = await fetch(url);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  assert.equal(await appIcon({ ...app, repoPath: root + '/../repo' }), undefined);
  assert.deepEqual(await appIcon({ ...app, platform: 'macos' }), png);
  const external = join(dir, 'launcher');
  mkdirSync(external);
  writeFileSync(join(external, 'ic_launcher.png'), png);
  symlinkSync(external, join(res, 'mipmap-xxxhdpi'));
  const android = { ...app, platform: 'android' as const };
  assert.equal(await appIcon(android), undefined);
  mkdirSync(join(res, 'mipmap-xxhdpi'));
  writeFileSync(join(res, 'mipmap-xxhdpi/ic_launcher.png'), png);
  assert.deepEqual(await appIcon(android), png);
  for (const path of ['popover.html', 'assets/popover.js', 'assets/popover.css', 'assets/ui.js']) {
    const asset = await fetch(base + path);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-security-policy')!, /img-src 'self';/);
    assert.ok((await asset.text()).length);
  }
});

test('tray priority and placement on negative-origin and small displays', () => {
  assert.equal(trayState([], false), 'idle');
  assert.equal(trayState([{ slot: 'OCCUPIED' }], false), 'review');
  assert.equal(trayState([{ slot: 'OCCUPIED' }], true), 'paused');
  assert.equal(trayState([{ slot: 'REJECTED' }], true), 'alert');
  const tray = { x: -24, y: -100, width: 24, height: 22 };
  assert.deepEqual(position(tray, { x: -1440, y: -78, width: 1440, height: 800 }),
    { x: -420, y: -78, width: 420, height: 600 });
  const tiny = { x: 0, y: 24, width: 300, height: 250 };
  assert.deepEqual(position(tray, tiny), tiny);
  assert.ok(inside({ x: -1, y: -80 }, tray));
  assert.ok(!inside({ x: 0, y: -80 }, tray));
});

test('hover delay, crossing grace, cancellation, pin toggle and dismissal', () => {
  const h = new Hover();
  h.enter(0);
  h.sample(100, false, false);
  assert.equal(h.mode, 'hidden');
  h.enter(200);
  h.sample(349, true, false);
  assert.equal(h.mode, 'waiting');
  h.sample(350, true, false);
  assert.equal(h.mode, 'hover');
  h.sample(360, false, false);
  h.sample(609, false, true);
  h.sample(650, false, false);
  h.sample(899, false, false);
  assert.equal(h.mode, 'hover');
  h.sample(900, false, false);
  assert.equal(h.mode, 'hidden');
  h.enter(950);
  h.click(950);
  h.sample(1000, false, false);
  h.sample(2000, false, false);
  assert.equal(h.mode, 'pinned');
  h.click(2000);
  assert.equal(h.mode, 'hidden');
  h.click(2100);
  h.sample(2150, false, false);
  h.sample(2300, false, true);
  h.sample(5000, false, false);
  assert.equal(h.mode, 'pinned');
  h.click(5000);
  assert.equal(h.mode, 'hidden');
  h.click();
  h.close();
  assert.equal(h.mode, 'hidden');
});


test('tray to popover bridge keeps both hover and clicked popovers open', () => {
  const tray = { x: 200, y: 0, width: 24, height: 24 };
  const panel = { x: 100, y: 34, width: 420, height: 600 };
  assert.equal(inPopoverArea({ x: 210, y: 29 }, tray, panel), true);
  assert.equal(inPopoverArea({ x: 150, y: 29 }, tray, panel), false);
  assert.equal(inPopoverArea({ x: 210, y: 10 }, tray, panel), true);
  assert.equal(inPopoverArea({ x: 150, y: 40 }, tray, panel), true);
  const h = new Hover();
  h.click(0);
  h.sample(100, false, false);
  h.sample(200, false, inPopoverArea({ x: 210, y: 29 }, tray, panel));
  h.sample(600, false, true);
  assert.equal(h.mode, 'pinned');
});

test('v4 upgrade preserves app, queue, events and initializes v5 defaults', t => {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-v5-'));
  const path = join(dir, 'queue.db');
  const db = new DatabaseSync(path);
  db.exec(migrations.slice(0, 4).join('\n') + `
    PRAGMA user_version=4;
    INSERT INTO apps(slug,platform,bundleId,repoPath,releaseType) VALUES('old','ios','test.app','/repo','MANUAL');
    INSERT INTO queue(appId,version,build,notes,approved,position) VALUES(1,'1','abc','{}',1,1);
    INSERT INTO events(kind,appId,queueId,detail) VALUES('queue_approve',1,1,'kept');`);
  db.close();
  const repo = new Repository(path);
  const raw = new DatabaseSync(path);
  t.after(() => { raw.close(); repo.close(); rmSync(dir, { recursive: true }); });
  assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version, 9);
  assert.deepEqual(raw.prepare('PRAGMA index_info(events_app)').all().map(x => x.name), ['appId','id']);
  assert.equal(repo.app(1).slug, 'old');
  assert.deepEqual(repo.app(1).sync, { lastAt: null, lastOkAt: null, failCount: 0, error: null, stale: false });
  assert.equal(repo.app(1).next.lastOutcome, null);
  assert.equal(repo.app(1).next.lastOutcomeAt, null);
  assert.equal(raw.prepare('SELECT sync_alerted_at FROM apps').get()?.sync_alerted_at, null);
  assert.equal(repo.item(1).approved, true);
  assert.equal(repo.eventsByApp(1)[0].detail, 'kept');
  assert.deepEqual(repo.desktopSettings(), { openAtLogin: false, language: 'system' });
  repo.setDesktopSettings({ openAtLogin: true });
  assert.deepEqual(repo.overview().desktop, { openAtLogin: true, language: 'system' });
});

test('tray prioritizes rejections, stale data and immediate credential errors over pause and review', () => {
  for (const sync of [{ stale: true, error: null }, { stale: false, error: 'AUTH' }, { stale: false, error: 'NOT_FOUND' }]) {
    const app = { slot: 'OCCUPIED', sync } as const;
    assert.equal(trayState([app], true), 'stale');
    assert.equal(trayState([app], false), 'stale');
    assert.equal(trayState([app, { slot: 'REJECTED' }], true), 'alert');
  }
  assert.equal(trayState([{ slot: 'UNKNOWN', sync: { stale: false, error: 'NETWORK' } }], false), 'idle');
});
