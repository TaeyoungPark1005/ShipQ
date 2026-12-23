import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectSetup } from '../src/core/setup.js';
import { verifySetup } from '../src/core/verify.js';
import { Repository } from '../src/db/repository.js';
import type { App } from '../src/types.js';

test('setup detects complete credentials and rejects partial or malformed files without exposing secrets', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { HOME: home };
  const app: App = { id: 1, slug: 'sample-android', platform: 'android', bundleId: 'test.app', repoPath: join(home, 'sample'), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null };
  const inspect = (extra: NodeJS.ProcessEnv = {}) => inspectSetup([app], { home, env: { ...env, ...extra }, projectRoot: home });
  let state = await inspect();
  assert.deepEqual(state.asc, { configured: false, source: 'none' });
  assert.deepEqual(state.play, { configured: false, source: 'none', detectedAppsCount: 0 });
  assert.equal(state.mcp.built, false);
  assert.equal(state.fastlaneRequired, false);
  await mkdir(join(home, '.blitz'), { recursive: true });
  await mkdir(join(home, '.appstoreconnect/private_keys'), { recursive: true });
  await writeFile(join(home, '.blitz/asc-credentials.json'), JSON.stringify({ key_id: 'SECRETID', issuer_id: 'SECRETISSUER' }));
  assert.equal((await inspect()).asc.configured, false);
  const apple = join(home, '.appstoreconnect/private_keys/AuthKey_SECRETID.p8');
  await writeFile(apple, 'SECRETAPPLEKEY');
  assert.deepEqual((await inspect()).asc, { configured: true, source: 'blitz' });
  assert.equal((await inspect({ ASC_KEY_ID: 'SECRETID' })).asc.configured, false);
  assert.deepEqual((await inspect({ ASC_KEY_ID: 'SECRETID', ASC_ISSUER_ID: 'SECRETISSUER', ASC_KEY_FILEPATH: apple })).asc, { configured: true, source: 'env' });
  const config = join(home, '.config/sample/play-service-account.json');
  await mkdir(join(home, '.config/sample'), { recursive: true });
  await writeFile(config, JSON.stringify({ type: 'service_account', client_email: 'SECRETEMAIL' }));
  assert.equal((await inspect()).play.configured, false);
  await writeFile(config, JSON.stringify({ type: 'service_account', client_email: 'SECRETEMAIL', private_key: 'SECRETKEY' }));
  state = await inspect();
  assert.deepEqual(state.play, { configured: true, source: 'config', detectedAppsCount: 1 });
  assert.deepEqual((await inspect({ GOOGLE_APPLICATION_CREDENTIALS: config })).play, { configured: true, source: 'env', detectedAppsCount: 1 });
  assert.equal((await inspect({ GOOGLE_PLAY_JSON_KEY: join(home, 'missing') })).play.configured, false);
  assert.doesNotMatch(JSON.stringify(state), /SECRETID|SECRETISSUER|SECRETAPPLEKEY|SECRETEMAIL|SECRETKEY|private_key|client_email/);
  await rm(config);
  await mkdir(join(app.repoPath, 'fastlane'), { recursive: true });
  await writeFile(join(app.repoPath, 'fastlane/Appfile'), "json_key_file 'key.json'\n");
  await writeFile(join(app.repoPath, 'fastlane/key.json'), JSON.stringify({ type: 'service_account', client_email: 'SECRETEMAIL', private_key: 'SECRETKEY' }));
  assert.deepEqual((await inspect()).play, { configured: true, source: 'appfile', detectedAppsCount: 1 });
  await mkdir(join(home, 'dist/mcp'), { recursive: true });
  await writeFile(join(home, 'dist/mcp/index.js'), '');
  assert.equal((await inspect()).mcp.built, true);
});


test('ASC credentials prefer env, then the ShipQ file, then the legacy file only when absent', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-asc-order-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const app: App = { id: 1, slug: 'sample-ios', platform: 'ios', bundleId: 'test.app', repoPath: join(home, 'sample'), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null };
  const inspect = (extra: NodeJS.ProcessEnv = {}) => inspectSetup([app], { home, env: { HOME: home, ...extra }, projectRoot: home });
  await mkdir(join(home, '.blitz'), { recursive: true });
  await mkdir(join(home, '.appstoreconnect/private_keys'), { recursive: true });
  await writeFile(join(home, '.blitz/asc-credentials.json'), JSON.stringify({ key_id: 'LEGACYID', issuer_id: 'LEGACYISSUER' }));
  await writeFile(join(home, '.appstoreconnect/private_keys/AuthKey_LEGACYID.p8'), 'LEGACYKEY');
  assert.deepEqual((await inspect()).asc, { configured: true, source: 'blitz' });

  const custom = join(home, '.config/shipq/keys/local-key.p8');
  await mkdir(join(home, '.config/shipq/keys'), { recursive: true });
  await writeFile(custom, 'LOCALKEY');
  await writeFile(join(home, '.config/shipq/asc-credentials.json'), JSON.stringify({ key_id: 'STANDARDID', issuer_id: 'STANDARDISSUER', key_path: 'keys/local-key.p8' }));
  assert.deepEqual((await inspect()).asc, { configured: true, source: 'shipq' });

  const envKey = join(home, 'env-key.p8');
  await writeFile(envKey, 'ENVKEY');
  assert.deepEqual((await inspect({ ASC_KEY_ID: 'ENVID', ASC_ISSUER_ID: 'ENVISSUER', ASC_KEY_FILEPATH: envKey })).asc, { configured: true, source: 'env' });
});

test('ASC accepts a home-relative key_path and a malformed ShipQ file never falls through to legacy credentials', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-asc-path-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const app: App = { id: 1, slug: 'sample-ios', platform: 'ios', bundleId: 'test.app', repoPath: join(home, 'sample'), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null };
  const inspect = () => inspectSetup([app], { home, env: { HOME: home }, projectRoot: home });
  const file = join(home, '.config/shipq/asc-credentials.json');
  await mkdir(join(home, '.config/shipq'), { recursive: true });
  await mkdir(join(home, '.blitz'), { recursive: true });
  await mkdir(join(home, '.appstoreconnect/private_keys'), { recursive: true });
  await writeFile(join(home, '.blitz/asc-credentials.json'), JSON.stringify({ key_id: 'LEGACYID', issuer_id: 'LEGACYISSUER' }));
  await writeFile(join(home, '.appstoreconnect/private_keys/AuthKey_LEGACYID.p8'), 'LEGACYKEY');
  await writeFile(file, '{broken');
  assert.deepEqual((await inspect()).asc, { configured: false, source: 'none' });
  await writeFile(file, JSON.stringify({ key_id: 'STANDARDID' }));
  assert.deepEqual((await inspect()).asc, { configured: false, source: 'none' });
  await writeFile(file, JSON.stringify({ key_id: 'STANDARDID', issuer_id: 'STANDARDISSUER', key_path: 42 }));
  assert.deepEqual((await inspect()).asc, { configured: false, source: 'none' });

  const homeKey = join(home, 'keys/home-key.p8');
  await mkdir(join(home, 'keys'), { recursive: true });
  await writeFile(homeKey, 'LOCALKEY');
  await writeFile(file, JSON.stringify({ key_id: 'STANDARDID', issuer_id: 'STANDARDISSUER', key_path: '~/keys/home-key.p8' }));
  assert.deepEqual((await inspect()).asc, { configured: true, source: 'shipq' });
});


test('setup returns an absolute MCP script path and a home-shortened display path', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-home with space-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = join(home, 'shipq checkout');
  const inside = await inspectSetup([], { home, env: { HOME: home }, projectRoot: project });
  assert.equal(inside.mcp.scriptPath, join(project, 'dist', 'mcp', 'index.js'));
  assert.equal(inside.mcp.displayPath, '~/shipq checkout/dist/mcp/index.js');
  const outsideRoot = join(await mkdtemp(join(tmpdir(), 'setup-outside-')), 'shipq');
  const outside = await inspectSetup([], { home, env: { HOME: home }, projectRoot: outsideRoot });
  assert.equal(outside.mcp.displayPath, join(outsideRoot, 'dist', 'mcp', 'index.js'));
});

test('the shared ShipQ Play key is a normal multi-app configuration and is reported as the ShipQ source', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-shared-standard-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const makeApp = (id: number, slug: string): App => ({ id, slug, platform: 'android', bundleId: `test.app${id}`,
    repoPath: join(home, slug), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null });
  const key = join(home, '.config', 'shipq', 'play-service-account.json');
  await mkdir(join(home, '.config', 'shipq'), { recursive: true });
  await writeFile(key, JSON.stringify({
    type: 'service_account', client_email: 'shared@example.iam.gserviceaccount.com', private_key: 'SECRETKEY',
  }));
  const assigned = { ...makeApp(2, 'two-android'), playKeyPath: '~/.config/shipq/play-service-account.json' };
  const state = await inspectSetup([makeApp(1, 'one-android'), assigned], { home, env: { HOME: home }, projectRoot: home });
  assert.deepEqual(state.play, { configured: true, source: 'shipq', detectedAppsCount: 2 });
  assert.equal(state.play.warnings, undefined);
});


test('setup warns when separate app folders share one Play service account without exposing secrets', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-shared-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const makeApp = (id: number, slug: string): App => ({ id, slug, platform: 'android', bundleId: `test.app${id}`,
    repoPath: join(home, slug), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null });
  const apps = [makeApp(1, 'sample-android'), makeApp(2, 'other-android')];
  const email = 'shared-account@alphaapp.iam.gserviceaccount.com';
  const paths = [];
  for (const name of ['sample', 'other']) {
    const file = join(home, '.config', name, 'play-service-account.json');
    await mkdir(join(home, '.config', name), { recursive: true });
    await writeFile(file, JSON.stringify({ type: 'service_account', client_email: email, private_key: 'SECRETKEY' }));
    paths.push(file);
  }
  const state = await inspectSetup(apps, { home, env: { HOME: home }, projectRoot: home });
  assert.equal(state.play.configured, true);
  assert.equal(state.play.detectedAppsCount, 2);
  assert.equal(state.play.warnings?.length, 1);
  assert.deepEqual(state.play.warnings?.[0], {
    code: 'PLAY_SHARED_SERVICE_ACCOUNT',
    message: '여러 앱이 같은 Play 서비스 계정 키를 공유합니다. 앱별 전용 계정이나 ShipQ 공용 계정으로 분리하고, Play Console에서 각 앱의 앱 정보 보기·출시 관리 권한을 확인하세요',
    projectDomain: 'alphaapp.iam.gserviceaccount.com',
    consumers: ['other', 'sample'],
    keyPaths: paths.sort(),
  });
  assert.doesNotMatch(JSON.stringify(state), /shared-account@|SECRETKEY|private_key|client_email/);
});

test('setup verify exposes shared key warnings supplied by the credential probe', async t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const warning = {
    code: 'PLAY_SHARED_SERVICE_ACCOUNT' as const,
    message: '공유 경고',
    projectDomain: 'alphaapp.iam.gserviceaccount.com',
    consumers: ['other', 'sample'],
    keyPaths: ['/tmp/sample.json', '/tmp/other.json'],
  };
  const result = await verifySetup(repo, {
    asc: async () => {}, play: async () => {}, credentialWarnings: async () => [warning],
  });
  assert.deepEqual(result.play, { skipped: true, warnings: [warning] });
  assert.doesNotMatch(JSON.stringify(result), /shared-account@|SECRETKEY|private_key|client_email/);
});

test('setup warns when one explicit Play key file is shared by multiple Android apps', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-shared-explicit-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const makeApp = (id: number, slug: string): App => ({ id, slug, platform: 'android', bundleId: `test.app${id}`,
    repoPath: join(home, slug), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null });
  const apps = [makeApp(1, 'sample-android'), makeApp(2, 'other-android')];
  const key = join(home, 'shared-play-key.json');
  await writeFile(key, JSON.stringify({
    type: 'service_account', client_email: 'shared-account@alphaapp.iam.gserviceaccount.com', private_key: 'SECRETKEY',
  }));
  const state = await inspectSetup(apps, { home, env: { HOME: home, PLAY_SERVICE_ACCOUNT_FILE: key }, projectRoot: home });
  const warning = state.play.warnings?.[0];
  assert.equal(warning?.code, 'PLAY_SHARED_SERVICE_ACCOUNT');
  assert.deepEqual(warning?.consumers, ['other', 'sample']);
  assert.deepEqual(warning?.keyPaths, [key]);
  assert.equal(warning?.projectDomain, 'alphaapp.iam.gserviceaccount.com');
  assert.doesNotMatch(JSON.stringify(state), /shared-account@|SECRETKEY|private_key|client_email/);
});

test('setup does not count a storage folder as another consumer for one app-assigned Play key', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-assigned-key-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const makeApp = (id: number, slug: string): App => ({ id, slug, platform: 'android', bundleId: `test.app${id}`,
    repoPath: join(home, slug), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null,
    playKeyPath: '~/.config/team/play-service-account.json' });
  const key = join(home, '.config', 'team', 'play-service-account.json');
  await mkdir(join(home, '.config', 'team'), { recursive: true });
  await writeFile(key, JSON.stringify({
    type: 'service_account', client_email: 'assigned' + '@shipq.iam.gserviceaccount.com', private_key: 'SECRETKEY',
  }));

  const first = makeApp(1, 'sampleproxy-android');
  let state = await inspectSetup([first], { home, env: { HOME: home }, projectRoot: home });
  assert.deepEqual(state.play, { configured: true, source: 'app', detectedAppsCount: 1 });

  state = await inspectSetup([first, makeApp(2, 'other-android')], { home, env: { HOME: home }, projectRoot: home });
  const warning = state.play.warnings?.[0];
  assert.equal(warning?.code, 'PLAY_SHARED_SERVICE_ACCOUNT');
  assert.deepEqual(warning?.consumers, ['other', 'sampleproxy']);
  assert.deepEqual(warning?.keyPaths, [key]);
  assert.doesNotMatch(JSON.stringify(state), /assigned@|SECRETKEY|private_key|client_email/);
});

test('setup still warns when several apps intentionally share the AlphaApp Play key', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-alphaapp-shared-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const makeApp = (id: number, slug: string, playKeyPath: string | null = null): App => ({ id, slug, platform: 'android', bundleId: `test.app${id}`,
    repoPath: join(home, slug), releaseType: 'MANUAL', paused: false, slot: 'UNKNOWN', version: null, build: null,
    ...(playKeyPath ? { playKeyPath } : {}) });
  const key = join(home, '.config', 'alphaapp', 'play-service-account.json');
  await mkdir(join(home, '.config', 'alphaapp'), { recursive: true });
  await writeFile(key, JSON.stringify({
    type: 'service_account', client_email: 'shared' + '@alphaapp.iam.gserviceaccount.com', private_key: 'SECRETKEY',
  }));
  const apps = [
    makeApp(1, 'alphaapp-android'),
    makeApp(2, 'lensdemo-android', '~/.config/alphaapp/play-service-account.json'),
    makeApp(3, 'petdemo-android', '~/.config/alphaapp/play-service-account.json'),
  ];
  const state = await inspectSetup(apps, { home, env: { HOME: home }, projectRoot: home });
  const warning = state.play.warnings?.[0];
  assert.equal(warning?.code, 'PLAY_SHARED_SERVICE_ACCOUNT');
  assert.deepEqual(warning?.consumers, ['alphaapp', 'lensdemo', 'petdemo']);
  assert.deepEqual(warning?.keyPaths, [key]);
});

test('setup returns the complete repository MCP command contract', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-mcp-contract-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const project = join(home, 'shipq checkout');
  const state = await inspectSetup([], { home, env: { HOME: home }, projectRoot: project });
  const script = join(project, 'dist', 'mcp', 'index.js');
  assert.equal(state.mcp.command, 'node');
  assert.deepEqual(state.mcp.args, [script]);
  assert.deepEqual(state.mcp.env, {});
  assert.equal(state.mcp.scriptPath, script);
  assert.equal(state.mcp.built, false);
  assert.equal(state.mcp.ready, false);
});

test('setup returns packaged MCP command, asar args, node-mode env and readiness', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-mcp-packaged-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const command = '/Applications/ShipQ.app/Contents/MacOS/ShipQ';
  const script = '/Applications/ShipQ.app/Contents/Resources/app.asar/dist-electron/src/mcp/index.js';
  const state = await inspectSetup([], { home, env: { HOME: home }, mcp: {
    command, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' }, built: true,
  } });
  assert.equal(state.mcp.command, command);
  assert.deepEqual(state.mcp.args, [script]);
  assert.deepEqual(state.mcp.env, { ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(state.mcp.ready, true);
  assert.equal(state.mcp.blockedReason, undefined);
});

test('setup marks AppTranslocation and removable-volume MCP configurations as not copyable', async t => {
  const home = await mkdtemp(join(tmpdir(), 'setup-mcp-blocked-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const [command, reason] of [
    ['/private/var/folders/x/AppTranslocation/abc/d/ShipQ.app/Contents/MacOS/ShipQ', 'app-translocation'],
    ['/Volumes/ShipQ/ShipQ.app/Contents/MacOS/ShipQ', 'removable-volume'],
  ] as const) {
    const state = await inspectSetup([], { home, env: { HOME: home }, mcp: {
      command, args: ['/tmp/app.asar/dist-electron/src/mcp/index.js'], env: { ELECTRON_RUN_AS_NODE: '1' }, built: true,
    } });
    assert.equal(state.mcp.ready, false);
    assert.equal(state.mcp.blockedReason, reason);
  }
});
