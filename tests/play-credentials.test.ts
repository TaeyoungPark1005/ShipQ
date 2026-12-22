import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { findPlayCredentials } from '../src/adapters/play.js';
import { migrations } from '../src/db/migrations.js';
import { Repository } from '../src/db/repository.js';
import type { App } from '../src/types.js';

test('Play credentials respect explicit, app config, repo config, and literal Appfile priority', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shipq-play-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const repoPath = join(root, 'AlphaApp');
  const app: App = { version: null, build: null, id: 1, slug: 'alphaapp-android', platform: 'android', bundleId: 'test.app', repoPath,
    releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN' };
  const env = { HOME: home };
  const appConfig = join(home, '.config', 'alphaapp', 'play-service-account.json');
  const appfile = join(repoPath, 'android', 'fastlane', 'Appfile');
  const key = join(repoPath, 'android', 'fastlane', 'key.json');
  await mkdir(join(repoPath, 'android', 'fastlane'), { recursive: true });
  await writeFile(appfile, 'json_key_file("key.json")\n');
  await writeFile(key, '{}');
  assert.equal(await findPlayCredentials(app, env), key);
  await mkdir(join(home, '.config', 'alphaapp'), { recursive: true });
  await writeFile(appConfig, '{}');
  assert.equal(await findPlayCredentials(app, env), appConfig);
  assert.equal(await findPlayCredentials(app, { ...env, GOOGLE_PLAY_JSON_KEY: '/first', GOOGLE_APPLICATION_CREDENTIALS: '/second' }), '/first');
  assert.equal(await findPlayCredentials(app, { ...env, GOOGLE_APPLICATION_CREDENTIALS: '/second' }), '/second');
  assert.equal(await findPlayCredentials({ ...app, slug: 'other-android' }, env), appConfig);

  const assigned = join(home, '.config', 'shipq', 'play-service-account.json');
  await mkdir(join(home, '.config', 'shipq'), { recursive: true });
  await writeFile(assigned, '{}');
  const direct = { ...app, playKeyPath: '~/.config/shipq/play-service-account.json' };
  assert.equal(await findPlayCredentials(direct, env), assigned);
  assert.equal(await findPlayCredentials(direct, { ...env, GOOGLE_APPLICATION_CREDENTIALS: '/explicit' }), '/explicit');
  await assert.rejects(findPlayCredentials({ ...direct, playKeyPath: join(home, 'missing.json') }, env), /PLAY_KEY_PATH_NOT_FOUND/);
  assert.equal(await findPlayCredentials({ ...app, playKeyPath: 'android/fastlane/key.json' }, env), key);
  await rm(appConfig);
  await writeFile(appfile, 'json_key_file("missing.json")\n');
  assert.equal(await findPlayCredentials(app, env), assigned);
  await rm(assigned);
  await assert.rejects(findPlayCredentials(app, env), /PLAY_CREDENTIALS_REQUIRED/);
});

test('Play Appfile ignores dynamic and commented Ruby and checks second Appfile', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shipq-play-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app: App = { version: null, build: null, id: 1, slug: 'example-android', platform: 'android', bundleId: 'test.app', repoPath: root,
    releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN' };
  await mkdir(join(root, 'android', 'fastlane'), { recursive: true });
  await mkdir(join(root, 'fastlane'), { recursive: true });
  await writeFile(join(root, 'android', 'fastlane', 'Appfile'), '# json_key_file("secret.json")\njson_key_file(ENV["KEY"])\n');
  await writeFile(join(root, 'fastlane', 'Appfile'), "json_key_file '../safe.json'\n");
  await writeFile(join(root, 'safe.json'), '{}');
  assert.equal(await findPlayCredentials(app, { HOME: join(root, 'home') }), join(root, 'safe.json'));
});

test('repository migrates play_key_path and stores or clears app-specific key paths', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shipq-play-key-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.db');
  const raw = new DatabaseSync(path);
  raw.exec(migrations.slice(0, 8).join('\n') + `
    PRAGMA user_version=8;
    INSERT INTO apps(slug,platform,bundleId,repoPath,releaseType) VALUES('play','android','test.play','/repo','MANUAL');`);
  raw.close();

  const repo = new Repository(path);
  t.after(() => repo.close());
  const migrated = new DatabaseSync(path);
  t.after(() => migrated.close());
  assert.equal(migrated.prepare('PRAGMA user_version').get()?.user_version, 9);
  assert.equal(repo.app(1).playKeyPath, null);

  const key = '~/.config/shipq/play-service-account.json';
  assert.equal(repo.patchApp(1, { playKeyPath: key }).playKeyPath, key);
  assert.equal(repo.app(1).playKeyPath, key);
  assert.equal(repo.patchApp(1, { playKeyPath: '' }).playKeyPath, null);
  assert.equal(repo.patchApp(1, { playKeyPath: key }).playKeyPath, key);
  assert.equal(repo.patchApp(1, { playKeyPath: null }).playKeyPath, null);
  assert.throws(() => repo.patchApp(1, { playKeyPath: 'bad\npath' }), /invalid_play_key_path/);

  const added = repo.addApp({ slug: 'assigned', platform: 'android', packageName: 'test.assigned', repoPath: '/repo', playKeyPath: key });
  assert.equal(added.playKeyPath, key);
});
