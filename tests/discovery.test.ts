import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { discoverApps, DiscoveryRootNotFoundError, DiscoveryRootRequiredError, DiscoveryRootUnreadableError, expandDiscoveryRoot, resolveDiscoveryRootEntries, resolveDiscoveryRoots } from '../src/core/discover.js';

async function androidRepo(root: string, name: string, packageName: string) {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'build.gradle'), `applicationId "${packageName}"`);
  return path;
}

test('discovery root resolution prefers an explicit root, expands home, then uses the environment', async t => {
  const home = await mkdtemp(join(tmpdir(), 'shipq-discovery-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(expandDiscoveryRoot('~/apps', home), join(home, 'apps'));
  assert.deepEqual(resolveDiscoveryRoots({ root: '~/apps', env: { HOME: home, SHIPQ_PROJECTS_ROOT: '/elsewhere' }, repoPaths: ['/registered/app'] }), [join(home, 'apps')]);
  assert.deepEqual(resolveDiscoveryRoots({ env: { HOME: home, SHIPQ_PROJECTS_ROOT: '~/env-apps' }, repoPaths: ['/registered/app'] }), [join(home, 'env-apps')]);
});

test('discovery root resolution uses unique parents of registered apps and requires a root otherwise', async () => {
  assert.deepEqual(resolveDiscoveryRoots({ env: {}, repoPaths: ['/work/one/app', '/work/one/other', '/work/two/app'] }), ['/work/one', '/work/two']);
  assert.throws(() => resolveDiscoveryRoots({ env: {} }), DiscoveryRootRequiredError);
  await assert.rejects(discoverApps(undefined), /DISCOVERY_ROOT_REQUIRED/);
});

test('discovery scans multiple roots once and deduplicates overlapping results', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shipq-discovery-roots-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const one = join(root, 'one');
  const two = join(root, 'two');
  await mkdir(one, { recursive: true });
  await mkdir(two, { recursive: true });
  await androidRepo(one, 'First', 'com.example.first');
  await androidRepo(two, 'Second', 'com.example.second');
  const both = await discoverApps([one, two, one]);
  assert.deepEqual(both.map(app => app.packageName).sort(), ['com.example.first', 'com.example.second']);
});

test('an explicit root that is missing or not a directory is a not-found error naming the path', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shipq-discovery-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const absent = join(root, 'does-not-exist');
  await assert.rejects(discoverApps(absent), error => {
    assert.ok(error instanceof DiscoveryRootNotFoundError);
    assert.match(error.message, /DISCOVERY_ROOT_NOT_FOUND/);
    assert.ok(error.message.includes(absent));
    return true;
  });
  const file = join(root, 'file.txt');
  await writeFile(file, 'not a directory');
  await assert.rejects(discoverApps(file), DiscoveryRootNotFoundError);
  const entries = resolveDiscoveryRootEntries({ root: absent, env: {} });
  assert.deepEqual(entries, [{ path: absent, explicit: true }]);
  await assert.rejects(discoverApps(entries), DiscoveryRootNotFoundError);
});

test('missing inferred roots are skipped while valid ones scan; all missing means a root is required', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shipq-discovery-inferred-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const valid = join(root, 'valid');
  await mkdir(valid, { recursive: true });
  await androidRepo(valid, 'Demo', 'com.example.inferred');
  const gone = join(root, 'gone');
  const inferred = [
    { path: gone, explicit: false },
    { path: valid, explicit: false },
  ];
  const found = await discoverApps(inferred);
  assert.deepEqual(found.map(app => app.packageName), ['com.example.inferred']);
  await assert.rejects(discoverApps([{ path: gone, explicit: false }]), /DISCOVERY_ROOT_REQUIRED/);
  const entries = resolveDiscoveryRootEntries({ env: {}, repoPaths: [join(valid, 'demo-app')] });
  assert.deepEqual(entries, [{ path: valid, explicit: false }]);
});

test('an unreadable root is reported instead of silently skipped', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shipq-discovery-unreadable-'));
  const blocked = join(root, 'blocked');
  await mkdir(blocked, { recursive: true });
  await chmod(blocked, 0o000);
  t.after(async () => {
    await chmod(blocked, 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await assert.rejects(discoverApps([{ path: blocked, explicit: false }]), error => {
    assert.ok(error instanceof DiscoveryRootUnreadableError);
    assert.match(error.message, /DISCOVERY_ROOT_UNREADABLE/);
    assert.ok(error.message.includes(blocked));
    return true;
  });
});
