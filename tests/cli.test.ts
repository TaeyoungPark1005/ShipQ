import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('separate CLI processes share queue order, approval, cancellation and app pause state', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath,
    ['--import', 'tsx', 'src/cli.ts', ...args],
    { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, SHIPQ_DB: join(dir, 'queue.db') },
      stdio: ['ignore', 'pipe', 'pipe'] }));
  const app = run('apps', 'add', '--slug', 'demo', '--platform', 'android',
    '--package-name', 'com.example.demo', '--repo-path', dir, '--play-key-path', '~/play.json');
  assert.equal(app.releaseType, 'AFTER_APPROVAL');
  assert.equal(app.autoSubmit, false);
  assert.equal(app.playKeyPath, '~/play.json');
  assert.equal(run('apps', 'update', String(app.id), '--play-key-path', '/tmp/play.json').playKeyPath, '/tmp/play.json');
  assert.equal(run('apps', 'update', String(app.id), '--play-key-path', '').playKeyPath, null);
  assert.equal(run('apps', 'update', String(app.id), '--auto-submit', 'true').autoSubmit, true);
  assert.equal(run('apps', 'update', String(app.id), '--auto-submit', 'false').autoSubmit, false);
  assert.deepEqual(run('webhook', 'set', 'https://hooks.example.test/secret'), { configured: true });
  assert.deepEqual(run('webhook', 'clear'), { configured: false });
  const add = (version: string) => run('queue', 'add', '--app-id', String(app.id),
    '--version', version, '--build', version, '--notes', '{"ko":"수정 사항"}', '--keep-queued');
  const one = add('1'), two = add('2');
  run('queue', 'approve', String(one.id));
  run('queue', 'reorder', String(two.id), '1');
  const items = run('queue', 'list');
  assert.equal(items[0].id, two.id);
  assert.equal(items[1].approved, true);
  assert.equal(items[1].notes.ko, '수정 사항');
  assert.equal(run('queue', 'unapprove', String(one.id)).approved, false);
  assert.equal(run('queue', 'cancel', String(two.id)).status, 'cancelled');
  assert.equal(run('apps', 'pause', String(app.id)).paused, true);
  assert.equal(run('apps', 'list')[0].paused, true);
  const failed = { checks: [{ itemId: one.id, status: 'failed', code: 'PLAY_ITEM_NOT_AUTHORIZED' }] };
  assert.deepEqual(run('queue', 'check', String(one.id)), failed);
  assert.deepEqual(run('queue', 'check'), failed);
  assert.equal(run('apps', 'resume', String(app.id)).paused, false);
});

test('CLI lock recovery and queue resolution require confirmation', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-cli-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.db');
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args],
    { encoding: 'utf8', env: { ...process.env, SHIPQ_DB_PATH: path }, stdio: ['ignore','pipe','pipe'] }));
  writeFileSync(path + '.lock', '2147483647');
  assert.throws(() => run('lock', 'clear'), /--confirm/);
  assert.equal(run('lock', 'status').alive, false);
  assert.deepEqual(run('lock', 'clear', '--confirm'), { needsResolve: [] });
  assert.equal(run('lock', 'status').held, false);
  for (const outcome of ['not-submitted', 'complete']) {
    assert.throws(() => run('queue', 'resolve', '1', '--as', outcome), /--confirm/);
    assert.throws(() => run('queue', 'resolve', '1', '--as', outcome, '--confirm'), /queue_item_not_found/);
  }
});

test('CLI supersedes queued builds by default and edits companion tracks', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-cli-companion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath,
    ['--import', 'tsx', 'src/cli.ts', ...args],
    { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, SHIPQ_DB: join(dir, 'queue.db') },
      stdio: ['ignore', 'pipe', 'pipe'] }));
  const app = run('apps', 'add', '--slug', 'wear', '--platform', 'android',
    '--package-name', 'com.example.wear', '--repo-path', dir);
  const one = run('queue', 'add', '--app-id', String(app.id), '--version', '1', '--build', '1');
  const two = run('queue', 'add', '--app-id', String(app.id), '--version', '2', '--build', '2',
    '--companion-tracks', '{"wear:production":"1009"}');
  assert.equal(two.position, 1);
  assert.deepEqual(two.companionTracks, { 'wear:production': '1009' });
  assert.equal(run('queue', 'list').find((item: { id: number }) => item.id === one.id).status, 'cancelled');
  const three = run('queue', 'add', '--app-id', String(app.id), '--version', '3', '--build', '3', '--keep-queued');
  assert.equal(three.position, 2);
  assert.equal(run('queue', 'list').find((item: { id: number }) => item.id === two.id).status, 'queued');
  const updated = run('queue', 'set-companions', String(two.id), '{"wear:production":"1010"}');
  assert.deepEqual(updated.companionTracks, { 'wear:production': '1010' });
  assert.equal(updated.approved, false);
  assert.throws(() => run('queue', 'set-companions', String(two.id), '{bad'), /JSON/);
  assert.throws(() => run('queue', 'add', '--app-id', String(app.id), '--version', '4', '--build', '4',
    '--companion-tracks', '{bad'), /JSON/);
});

test('CLI accepts tick --periodic and rejects conflicting run modes', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-cli-periodic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath,
    ['--import', 'tsx', 'src/cli.ts', ...args],
    { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, SHIPQ_DB: join(dir, 'queue.db') },
      stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.deepEqual(run('tick', '--periodic'), { mode: 'dry-run', status: 'ok', apps: [], warnings: [] });
  assert.throws(() => run('tick', '--dry-run', '--live', '--periodic'));
});

test('CLI discovery accepts --root and explains when no root can be inferred', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-cli-discovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'build.gradle'), 'applicationId "com.example.discovered"');
  const projectRoot = join(dir, 'projects');
  mkdirSync(projectRoot);
  mkdirSync(join(projectRoot, 'demo'));
  writeFileSync(join(projectRoot, 'demo', 'build.gradle'), 'applicationId "com.example.discovered"');
  const env = { ...process.env, SHIPQ_DB_PATH: join(dir, 'queue.db') };
  delete env.SHIPQ_PROJECTS_ROOT;
  const found = JSON.parse(execFileSync(process.execPath,
    ['--import', 'tsx', 'src/cli.ts', 'apps', 'discover', '--root', projectRoot],
    { cwd: process.cwd(), encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.equal(found[0].packageName, 'com.example.discovered');
  const missing = spawnSync(process.execPath,
    ['--import', 'tsx', 'src/cli.ts', 'apps', 'discover'],
    { cwd: process.cwd(), encoding: 'utf8', env });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /DISCOVERY_ROOT_REQUIRED/);
  assert.match(missing.stderr, /--root|SHIPQ_PROJECTS_ROOT/);
  const absent = join(dir, 'absent-projects');
  const notFound = spawnSync(process.execPath,
    ['--import', 'tsx', 'src/cli.ts', 'apps', 'discover', '--root', absent],
    { cwd: process.cwd(), encoding: 'utf8', env });
  assert.equal(notFound.status, 1);
  assert.match(notFound.stderr, /DISCOVERY_ROOT_NOT_FOUND/);
  assert.ok(notFound.stderr.includes(absent));
});
