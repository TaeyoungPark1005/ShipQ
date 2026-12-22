import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeAsc } from '../src/adapters/asc.js';
import { makePlay } from '../src/adapters/play.js';
import { tick } from '../src/core/worker.js';
import { Repository } from '../src/db/repository.js';
import type { App, QueueItem } from '../src/types.js';

const apple: App = { autoSubmit: false, ascAppId: null, inReviewSince: null, reviewElapsedHours: null,
  stalled: false, consoleUrl: 'https://appstoreconnect.apple.com/apps', version: null, build: null, id: 1, slug: 'sample', platform: 'ios', bundleId: 'com.example.app', repoPath: '/tmp',
  releaseType: 'MANUAL', paused: false, slot: 'FREE' };
const android: App = { ...apple, platform: 'android', releaseType: 'AFTER_APPROVAL' };
const item: QueueItem = { id: 1, appId: 1, version: '2.0', build: '200', approved: true,
  position: 1, status: 'queued', notes: { 'en-US': 'Release notes.' }, companionTracks: {} };
const testHome = mkdtempSync(join(tmpdir(), 'shipq-adapter-empty-home-'));
const token = async () => 'mock';
const noWarning = (code: string) => assert.fail(code);
const reply = (value: unknown) => Response.json(value);
const wrap = (id: string, attributes: object) => ({ id, attributes });
const release = (state: string, version = '2.0', versionCode = 200) => ({
  releaseName: version, track: 'production', releaseLifecycleState: 'RELEASE_LIFECYCLE_STATE_' + state,
  activeArtifacts: [{ versionCode }],
});
function allowWrite(t: import('node:test').TestContext, key: string) {
  const old = process.env[key];
  process.env[key] = '1';
  t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
}
const urlOf = (value: string | URL | Request) => new URL(value instanceof Request ? value.url : value);

test('write approval must be explicit before authentication, even for a valid queue item', async () => {
  const noToken = async () => assert.fail('should stop before authentication');
  for (const [factory, app, key] of [[makeAsc, apple, 'ASC_WRITE_APPROVED'], [makePlay, android, 'PLAY_WRITE_APPROVED']] as const) {
    for (const [live, value] of [[false, '1'], [true, 'yes'], ['true', '1']] as const) {
      const adapter = factory({ env: { [key]: value }, token: noToken });
      await assert.rejects(adapter.submitVersion(app, item, live as boolean, noWarning,
        () => assert.fail('guard only after authentication and preflight')), new RegExp(key + '_REQUIRED'));
    }
  }
});

test('Injected approval cannot override an absent process approval', async t => {
  allowWrite(t, 'ASC_WRITE_APPROVED');
  delete process.env.ASC_WRITE_APPROVED;
  const adapter = makeAsc({ env: { ASC_WRITE_APPROVED: '1' }, token: async () => assert.fail('authenticated') });
  await assert.rejects(adapter.submitVersion(apple, item, true, noWarning, () => assert.fail('guard')),
    /ASC_WRITE_APPROVED_REQUIRED/);
});

test('Play read-only sync uses release lifecycle when in review', async () => {
  const called: string[] = [];
  const play = makePlay({
    token, env: { HOME: testHome }, fetch: async (url, init) => {
      called.push(urlOf(url).pathname);
      assert.equal(init?.method, 'GET');
      return reply({ releases: [release('IN_REVIEW')] });
    },
  });
  assert.deepEqual(await play.syncApp(android, noWarning),
    { slot: 'OCCUPIED', state: 'IN_REVIEW', version: '2.0', build: '200' });
  assert.deepEqual(called, ['/androidpublisher/v3/applications/com.example.app/tracks/production/releases']);
});

test('Play app-assigned missing key reports AUTH with the configured path and never reaches the network', async t => {
  const home = await mkdtemp(join(tmpdir(), 'shipq-missing-key-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const missing = join(home, 'missing.json');
  const warnings: string[] = [];
  const play = makePlay({ env: { HOME: home }, fetch: async () => assert.fail('unexpected network access') });
  const snapshot = await play.syncApp({ ...android, playKeyPath: missing }, code => warnings.push(code));
  assert.equal(snapshot.slot, 'UNKNOWN');
  assert.match(snapshot.error ?? '', /^AUTH /);
  assert.deepEqual(JSON.parse(snapshot.error!.slice(snapshot.error!.indexOf(' ') + 1)), { keyPath: missing });
  assert.deepEqual(warnings, [`PLAY_LIFECYCLE_UNAVAILABLE:${snapshot.error}`]);
});

test('Play published release is free using only the direct API', async () => {
  const play = makePlay({ token, env: { HOME: testHome }, fetch: async (_url, init) => {
    assert.equal(init?.method, 'GET');
    return reply({ releases: [release('PUBLISHED')] });
  } });
  assert.deepEqual(await play.syncApp(android, noWarning),
    { slot: 'FREE', state: 'AVAILABLE', version: '2.0', build: '200' });
});

test('Play configured unavailable edit read fails closed without creating an edit', async () => {
  const warnings: string[] = [];
  const play = makePlay({ token, env: { HOME: testHome, PLAY_READ_EDIT_ID: 'existing' },
    fetch: async (url, init) => {
      assert.equal(init?.method, 'GET');
      return urlOf(url).pathname.endsWith('/releases') ? reply({ releases: [release('PUBLISHED')] })
        : new Response('', { status: 404 });
    },
  });
  assert.equal((await play.syncApp(android, code => warnings.push(code))).slot, 'UNKNOWN');
  assert.deepEqual(warnings, ['PLAY_EDIT_TRACKS_UNAVAILABLE', 'PLAY_LIFECYCLE_UNAVAILABLE:NOT_FOUND']);
});

test('Play submit stages only the target, refuses to cancel active review, and reads the target lifecycle again', async t => {
  allowWrite(t, 'PLAY_WRITE_APPROVED');
  let edited = false;
  let committed = false;
  let guards = 0;
  const writes: string[] = [];
  const play = makePlay({ token, env: { HOME: testHome, PLAY_WRITE_APPROVED: '1' },
    fetch: async (input, init) => {
      const url = urlOf(input);
      const p = url.pathname;
      if (init?.method !== 'GET') {
        writes.push(p.split('/').at(-1)!);
        assert.equal(guards, writes.length);
      }
      if (p.endsWith('/releases')) return reply({ releases: committed
        ? [release('IN_REVIEW'), release('PUBLISHED', '1.0', 100)] : [release('PUBLISHED', '1.0', 100)] });
      if (p.endsWith('/edits')) return reply({ id: 'new-edit' });
      if (p.endsWith('/tracks')) return reply({ tracks: [{ track: 'production', releases: [{
        name: edited ? item.version : '1.0', status: 'completed', versionCodes: [edited ? item.build : '100'],
      }] }] });
      if (p.endsWith('/tracks/production')) {
        assert.deepEqual(JSON.parse(String(init?.body)), { track: 'production', releases: [
          { name: item.version, status: 'completed', versionCodes: [item.build],
            releaseNotes: [{ language: 'en-US', text: 'Release notes.' }] },
        ] });
        edited = true;
        return reply({});
      }
      if (p.endsWith(':validate')) return reply({});
      if (p.endsWith(':commit')) {
        assert.equal(url.searchParams.get('changesInReviewBehavior'), 'ERROR_IF_IN_REVIEW');
        assert.equal(url.searchParams.has('changesNotSentForReview'), false);
        committed = true;
        return reply({});
      }
      return assert.fail('Unexpected request');
    },
  });
  assert.deepEqual(await play.preflight(android, { ...item, approved: false }, noWarning), { status: 'partial' });
  assert.deepEqual(writes, []);
  assert.deepEqual(await play.submitVersion(android, item, true, noWarning, () => { guards += 1; }),
    { slot: 'OCCUPIED', state: 'IN_REVIEW', version: '2.0', build: '200' });
  assert.deepEqual(writes, ['edits', 'production', 'new-edit:validate', 'new-edit:commit']);
});

test('ASC filters versions, reviews and builds by platform, ignoring a historical rejection', async () => {
  const asc = makeAsc({ env: { HOME: testHome }, token, fetch: async (input, init) => {
    assert.equal(init?.method, 'GET');
    const url = urlOf(input);
    const p = url.pathname;
    if (p === '/v1/apps') return reply({ data: [wrap('app', { bundleId: apple.bundleId })] });
    if (p.endsWith('/appStoreVersions')) {
      assert.equal(url.searchParams.get('filter[platform]'), 'MAC_OS');
      return reply({ data: [
        wrap('old', { platform: 'MAC_OS', appStoreState: 'REJECTED', versionString: '1.0', createdDate: '2025-01-01' }),
        wrap('current', { platform: 'MAC_OS', appStoreState: 'READY_FOR_SALE', versionString: '2.0',
          createdDate: '2025-02-01', releaseType: 'MANUAL' }),
      ] });
    }
    if (p.endsWith('/reviewSubmissions')) {
      assert.equal(url.searchParams.get('filter[platform]'), 'MAC_OS');
      return reply({ data: [wrap('previous', { platform: 'MAC_OS', state: 'COMPLETE' })] });
    }
    if (p.endsWith('/builds')) {
      assert.equal(url.searchParams.get('filter[preReleaseVersion.platform]'), 'MAC_OS');
      assert.equal(url.searchParams.get('sort'), '-uploadedDate');
      return reply({ data: [wrap('latest-build', {})] });
    }
    if (p.endsWith('/builds/current-build')) return reply({ data: wrap('current-build', { version: '42' }) });
    if (p.endsWith('/current/relationships/build')) return reply({ data: { id: 'current-build' } });
    return assert.fail('Unexpected request');
  } });
  assert.deepEqual(await asc.syncApp({ ...apple, platform: 'macos' }, noWarning), {
    ascAppId: 'app', slot: 'FREE', state: 'READY_FOR_SALE', version: '2.0', artifactId: 'current-build', build: '42',
    releaseType: 'MANUAL', latestBuild: 'latest-build',
  });
});

for (const readback of ['MANUAL', 'AFTER_APPROVAL']) test('ASC detects the reviewed version release type: ' + readback, async t => {
  allowWrite(t, 'ASC_WRITE_APPROVED');
  let created = false;
  let added = false;
  let submitted = false;
  let attached = false;
  let notes = '';
  let guards = 0;
  const writes: string[] = [];
  const current = () => wrap('new', {
    platform: 'IOS', appStoreState: submitted ? 'WAITING_FOR_REVIEW' : 'PREPARE_FOR_SUBMISSION',
    versionString: item.version, createdDate: '2025-02-01', releaseType: submitted ? readback : 'MANUAL',
  });
  const review = () => wrap('submission', { platform: 'IOS', state: submitted ? 'WAITING_FOR_REVIEW' : 'READY_FOR_REVIEW' });
  const asc = makeAsc({ token, env: { ASC_WRITE_APPROVED: '1' }, fetch: async (input, init) => {
    const p = urlOf(input).pathname;
    if (init?.method !== 'GET') {
      writes.push(p);
      assert.equal(guards, writes.length);
      const body = JSON.parse(String(init?.body)).data;
      switch (p) {
        case '/v1/appStoreVersions':
          assert.equal(body.attributes.releaseType, 'MANUAL');
          assert.equal(body.relationships.app.data.id, 'app');
          created = true;
          return reply({ data: current() });
        case '/v1/appStoreVersions/new/relationships/build':
          assert.equal(body.id, item.build);
          attached = true;
          return new Response(null, { status: 204 });
        case '/v1/appStoreVersionLocalizations/en':
          notes = body.attributes.whatsNew;
          return reply({});
        case '/v1/reviewSubmissions':
          assert.equal(body.attributes.platform, 'IOS');
          added = true;
          return reply({ data: review() });
        case '/v1/reviewSubmissionItems':
          assert.equal(body.relationships.appStoreVersion.data.id, 'new');
          assert.equal(body.relationships.reviewSubmission.data.id, 'submission');
          return reply({});
        case '/v1/reviewSubmissions/submission':
          assert.equal(body.attributes.submitted, true);
          submitted = true;
          return reply({ data: review() });
        default: return assert.fail('Unexpected write ' + p);
      }
    }
    switch (p) {
      case '/v1/apps': return reply({ data: [wrap('app', { bundleId: apple.bundleId })] });
      case '/v1/apps/app/appStoreVersions': return reply({ data: [
        wrap('old', { platform: 'IOS', appStoreState: 'READY_FOR_SALE', versionString: '1.0', createdDate: '2025-01-01' }),
        ...(created ? [current()] : []),
      ] });
      case '/v1/apps/app/reviewSubmissions': return reply({ data: added ? [review()] : [] });
      case '/v1/builds/200': return reply({ data: wrap('200', { version: '43', expired: false, processingState: 'VALID' }) });
      case '/v1/builds/200/app': return reply({ data: wrap('app', { bundleId: apple.bundleId }) });
      case '/v1/builds/200/preReleaseVersion': return reply({ data: wrap('metadata', { platform: 'IOS', version: item.version }) });
      case '/v1/appStoreVersions/new/appStoreVersionLocalizations':
        return reply({ data: [wrap('en', { locale: 'en-US', whatsNew: notes })] });
      case '/v1/appStoreVersions/new/relationships/build': return reply({ data: attached ? { id: item.build } : null });
      case '/v1/appStoreVersions/new': return reply({ data: current() });
      case '/v1/reviewSubmissions/submission': return reply({ data: review() });
      default: return assert.fail('Unexpected read ' + p);
    }
  } });
  const warnings: string[] = [];
  assert.deepEqual(await asc.preflight(apple, { ...item, approved: false }, noWarning), { status: 'ok' });
  assert.deepEqual(writes, []);
  const result = asc.submitVersion(apple, item, true, code => warnings.push(code), () => { guards += 1; });
  if (readback === 'MANUAL') {
    assert.deepEqual(await result, {
      slot: 'OCCUPIED', state: 'WAITING_FOR_REVIEW', version: item.version, artifactId: item.build, build: '43', releaseType: 'MANUAL',
    });
    assert.deepEqual(warnings, []);
  } else {
    await assert.rejects(result, /ASC_SUBMISSION_UNVERIFIED/);
    assert.deepEqual(warnings, ['ASC_SUBMISSION_UNVERIFIED']);
  }
  assert.equal(writes.length, 6);
});

test('Play accepts versionName and code, but multiple artifacts are display-only', async () => {
  const row = { track: 'production', releaseLifecycleState: 'RELEASE_LIFECYCLE_STATE_IN_REVIEW', versionName: '1.2' };
  for (const [fields, expected] of [
    [{ versionCode: 9 }, { build: '9' }],
    [{ activeArtifacts: [{ versionCode: 10 }, { versionCode: 9 }] }, { build: '10', artifactId: null }],
  ] as const) {
    const play = makePlay({ token, env: { HOME: testHome }, fetch: async () => reply({ releases: [{ ...row, ...fields }] }) });
    assert.deepEqual(await play.syncApp(android, noWarning),
      { slot: 'OCCUPIED', state: 'IN_REVIEW', version: '1.2', ...expected });
  }
});

test('ASC unattached latest valid build is for display only', async () => {
  const asc = makeAsc({ token, fetch: async (url, init) => {
    assert.equal(init?.method, 'GET');
    const { pathname, searchParams } = urlOf(url);
    if (pathname.endsWith('/apps')) return reply({ data: [wrap('app', { bundleId: apple.bundleId })] });
    if (pathname.endsWith('/appStoreVersions')) return reply({ data: [wrap('v', {
      platform: 'IOS', createdDate: '2026-01-01', versionString: '2', appStoreState: 'PREPARE_FOR_SUBMISSION',
    })] });
    if (pathname.endsWith('/reviewSubmissions')) return reply({ data: [] });
    if (pathname.endsWith('/relationships/build')) return reply({ data: null });
    assert.equal(pathname, '/v1/builds');
    assert.equal(searchParams.get('filter[processingState]'), 'VALID');
    assert.equal(searchParams.get('filter[expired]'), 'false');
    return reply({ data: [wrap('latest', { version: '77' })] });
  } });
  const seen = await asc.syncApp(apple, noWarning);
  assert.equal(seen.version, '2');
  assert.equal(seen.build, '77');
  assert.equal(seen.artifactId, null);
});

test('ASC sync selects the active submission date and retains the app ID', async () => {
  const asc = makeAsc({ token, env: { HOME: testHome }, fetch: async input => {
    const path = urlOf(input).pathname;
    if (path === '/v1/apps') return reply({ data: [wrap('123', { bundleId: apple.bundleId })] });
    if (path.endsWith('/reviewSubmissions')) return reply({ data: [
      wrap('past', { platform: 'IOS', state: 'COMPLETE', submittedDate: '2025-01-01T00:00:00Z' }),
      wrap('active', { platform: 'IOS', state: 'IN_REVIEW', submittedDate: '2026-01-01T09:00:00+09:00' }),
    ] });
    return reply({ data: [] });
  } });
  const snapshot = await asc.syncApp(apple, noWarning);
  assert.equal(snapshot.ascAppId, '123');
  assert.equal(snapshot.inReviewSince, '2026-01-01T00:00:00.000Z');
});

async function writeTempServiceAccount(t: import('node:test').TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'shipq-play-oauth-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const file = join(dir, 'sa.json');
  await writeFile(file, JSON.stringify({
    type: 'service_account',
    client_email: 'test@example.iam.gserviceaccount.com',
    private_key: privateKey,
  }));
  return file;
}

test('Play 401 invalidates cached OAuth token and retries once with a fresh token', async t => {
  const keyFile = await writeTempServiceAccount(t);
  let oauthCalls = 0;
  let apiCalls = 0;
  const authHeaders: string[] = [];
  const play = makePlay({
    env: { HOME: testHome, GOOGLE_PLAY_JSON_KEY: keyFile },
    fetch: async (input, init) => {
      const url = urlOf(input);
      if (url.origin === 'https://oauth2.googleapis.com') {
        oauthCalls += 1;
        return reply({ access_token: `tok-${oauthCalls}`, expires_in: 3600 });
      }
      apiCalls += 1;
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      authHeaders.push(auth);
      if (apiCalls === 1) return reply({ releases: [release('PUBLISHED', '1.0', 100)] });
      if (apiCalls === 2) return new Response('', { status: 401 });
      return reply({ releases: [release('NOT_APPROVED', '2.0', 200)] });
    },
  });

  // First sync caches tok-1.
  const first = await play.syncApp(android, noWarning);
  assert.deepEqual(first, { slot: 'FREE', state: 'AVAILABLE', version: '1.0', build: '100' });
  assert.equal(oauthCalls, 1);

  // Second sync reuses tok-1, receives 401, evicts cache, fetches tok-2, and succeeds on single retry.
  const second = await play.syncApp(android, noWarning);
  assert.deepEqual(second, { slot: 'REJECTED', state: 'REJECTED', version: '2.0', build: '200' });
  assert.equal(oauthCalls, 2);
  assert.equal(apiCalls, 3);
  assert.deepEqual(authHeaders, ['Bearer tok-1', 'Bearer tok-1', 'Bearer tok-2']);

  // Third sync reuses cached tok-2 without another OAuth call.
  const third = await play.syncApp(android, noWarning);
  assert.equal(third.slot, 'REJECTED');
  assert.equal(oauthCalls, 2);
  assert.equal(apiCalls, 4);
  assert.equal(authHeaders[3], 'Bearer tok-2');
});

test('Play 401 retries at most once and reports AUTH on second failure', async t => {
  const keyFile = await writeTempServiceAccount(t);
  let oauthCalls = 0;
  let apiCalls = 0;
  const warnings: string[] = [];
  const play = makePlay({
    env: { HOME: testHome, GOOGLE_PLAY_JSON_KEY: keyFile },
    fetch: async input => {
      const url = urlOf(input);
      if (url.origin === 'https://oauth2.googleapis.com') {
        oauthCalls += 1;
        return reply({ access_token: `tok-${oauthCalls}`, expires_in: 3600 });
      }
      apiCalls += 1;
      return new Response('', { status: 401 });
    },
  });

  const snapshot = await play.syncApp(android, code => warnings.push(code));
  assert.equal(snapshot.slot, 'UNKNOWN');
  assert.equal(snapshot.state, 'UNKNOWN');
  assert.match(snapshot.error ?? '', /^AUTH /);
  const diagnostic = JSON.parse(snapshot.error!.slice(snapshot.error!.indexOf(' ') + 1));
  assert.deepEqual(diagnostic, {
    keyPath: keyFile,
    projectDomain: 'example.iam.gserviceaccount.com',
    guidance: 'Play Console에서 이 서비스 계정에 해당 앱의 앱 정보 보기·출시 관리 권한을 부여해야 합니다',
  });
  assert.doesNotMatch(snapshot.error ?? '', /test@|private_key|PRIVATE KEY/);
  assert.equal(oauthCalls, 2);
  assert.equal(apiCalls, 2);
  assert.deepEqual(warnings, [`PLAY_LIFECYCLE_UNAVAILABLE:${snapshot.error}`]);
});

test('Play refreshes token when within 300-second expiry margin', async t => {
  const keyFile = await writeTempServiceAccount(t);
  let oauthCalls = 0;
  const play = makePlay({
    env: { HOME: testHome, GOOGLE_PLAY_JSON_KEY: keyFile },
    fetch: async input => {
      if (urlOf(input).origin === 'https://oauth2.googleapis.com') {
        oauthCalls += 1;
        return reply({ access_token: `short-${oauthCalls}`, expires_in: 300 });
      }
      return reply({ releases: [release('PUBLISHED')] });
    },
  });

  await play.syncApp(android, noWarning);
  await play.syncApp(android, noWarning);
  assert.equal(oauthCalls, 2);
});

test('Play quota-shaped 403 retries a GET and recovers when a later response succeeds', async () => {
  let calls = 0;
  const play = makePlay({ token, env: { HOME: testHome }, fetch: async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { code: 403, message: 'Listing releases quota exceeded.', status: 'PERMISSION_DENIED' } }), { status: 403 });
    }
    return reply({ releases: [release('PUBLISHED')] });
  } });

  assert.deepEqual(await play.syncApp(android, noWarning),
    { slot: 'FREE', state: 'AVAILABLE', version: '2.0', build: '200' });
  assert.equal(calls, 2);
});

test('Play persistent quota-shaped 403 is RATE_LIMIT without auth details or an immediate sync alert', async t => {
  let calls = 0;
  const play = makePlay({ token, env: { HOME: testHome }, fetch: async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { code: 403, message: 'Listing releases quota exceeded.', status: 'PERMISSION_DENIED' } }), { status: 403 });
  } });

  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const { id } = repo.addApp({ slug: 'quota-app', platform: 'android', bundleId: 'com.example.quota', repoPath: '/repo' });
  let alerts = 0;
  const result = await tick(repo, { syncOnly: true, notify: async () => { alerts += 1; } }, play);
  assert.equal(result.apps[0]?.outcome, 'sync_failed');
  assert.deepEqual(result.warnings, [{ appId: id, code: 'PLAY_LIFECYCLE_UNAVAILABLE:RATE_LIMIT' }]);
  assert.equal(calls, 3);
  assert.equal(alerts, 0);
  assert.equal(repo.app(id).sync.error, 'RATE_LIMIT');
  assert.equal(repo.app(id).sync.failCount, 1);
  assert.doesNotMatch(JSON.stringify(repo.app(id).sync), /keyPath|guidance|Play Console/);
});

test('Play ordinary 403 remains AUTH and is not retried', async () => {
  let calls = 0;
  const warnings: string[] = [];
  const play = makePlay({ token, env: { HOME: testHome }, fetch: async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { code: 403, message: 'The service account does not have permission.', status: 'PERMISSION_DENIED' } }), { status: 403 });
  } });

  const snapshot = await play.syncApp(android, code => warnings.push(code));
  assert.deepEqual(snapshot, { slot: 'UNKNOWN', state: 'UNKNOWN', error: 'AUTH' });
  assert.deepEqual(warnings, ['PLAY_LIFECYCLE_UNAVAILABLE:AUTH']);
  assert.equal(calls, 1);
});

test('Play OAuth quota-shaped 403 is also RATE_LIMIT and is not retried because it is a POST', async t => {
  const keyFile = await writeTempServiceAccount(t);
  let oauthCalls = 0;
  const warnings: string[] = [];
  const play = makePlay({
    env: { HOME: testHome, GOOGLE_PLAY_JSON_KEY: keyFile },
    fetch: async input => {
      assert.equal(urlOf(input).origin, 'https://oauth2.googleapis.com');
      oauthCalls += 1;
      return new Response(JSON.stringify({ error: { code: 403, message: 'quota exceeded for token requests', status: 'PERMISSION_DENIED' } }), { status: 403 });
    },
  });

  const snapshot = await play.syncApp(android, code => warnings.push(code));
  assert.deepEqual(snapshot, { slot: 'UNKNOWN', state: 'UNKNOWN', error: 'RATE_LIMIT' });
  assert.deepEqual(warnings, ['PLAY_LIFECYCLE_UNAVAILABLE:RATE_LIMIT']);
  assert.equal(oauthCalls, 1);
});

test('Play GET requests are serialized with the configured minimum gap', async () => {
  const starts: number[] = [];
  let active = 0;
  let maxActive = 0;
  const play = makePlay({ token, env: { HOME: testHome }, minRequestGapMs: 30, fetch: async () => {
    starts.push(Date.now());
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise<void>(resolve => setTimeout(resolve, 5));
    active -= 1;
    return reply({ releases: [release('PUBLISHED')] });
  } });

  await Promise.all([play.syncApp(android, noWarning), play.syncApp(android, noWarning)]);
  assert.equal(starts.length, 2);
  assert.equal(maxActive, 1);
  assert.ok(starts[1]! - starts[0]! >= 20, `gap was ${starts[1]! - starts[0]!}ms`);
});

test('Play syncApp classifies errors without leaking sensitive details', async () => {
  const cases: Array<{ name: string; fail: () => Promise<Response>; expected: string }> = [
    { name: 'http 503', fail: async () => new Response('', { status: 503 }), expected: 'PLAY_LIFECYCLE_UNAVAILABLE:SERVER' },
    { name: 'timeout', fail: async () => { const e = new Error('timed out https://secret.example?token=abc'); e.name = 'TimeoutError'; throw e; }, expected: 'PLAY_LIFECYCLE_UNAVAILABLE:TIMEOUT' },
    { name: 'network', fail: async () => { throw new TypeError('fetch failed for https://api.example?key=secret'); }, expected: 'PLAY_LIFECYCLE_UNAVAILABLE:NETWORK' },
    { name: 'parse', fail: async () => new Response('not-json', { status: 200 }), expected: 'PLAY_LIFECYCLE_UNAVAILABLE:UNEXPECTED' },
    { name: 'unknown sanitized', fail: async () => { throw new Error('Bearer ya29.secret-token-value'); }, expected: 'PLAY_LIFECYCLE_UNAVAILABLE:UNEXPECTED' },
  ];
  for (const c of cases) {
    const warnings: string[] = [];
    const play = makePlay({ token, env: { HOME: testHome }, fetch: c.fail });
    const snapshot = await play.syncApp(android, code => warnings.push(code));
    assert.deepEqual(snapshot, { slot: 'UNKNOWN', state: 'UNKNOWN', error: c.expected.split(':')[1] }, c.name);
    assert.deepEqual(warnings, [c.expected], c.name);
    assert.equal(warnings[0]!.includes('secret'), false, c.name);
    assert.equal(warnings[0]!.includes('ya29'), false, c.name);
  }
});

test('ASC failures expose only a shared classification', async () => {
  for (const [status, error] of [[401,'AUTH'],[403,'AUTH'],[404,'NOT_FOUND'],[429,'RATE_LIMIT'],
    [500,'SERVER'],[200,'UNEXPECTED'],[0,'NETWORK']] as const) {
    const warnings: string[] = [];
    const asc = makeAsc({ token, fetch: async () => {
      if (!status) throw Object.assign(Error('private path'), { code: 'ECONNREFUSED' });
      return new Response('private body', { status });
    } });
    assert.deepEqual(await asc.syncApp(apple, code => warnings.push(code)), { slot: 'UNKNOWN', state: 'UNKNOWN', error });
    assert.deepEqual(warnings, ['ASC_SYNC_UNAVAILABLE:' + error]);
  }
});

test('Play first release and list limit are policy UNKNOWN without a sync failure', async () => {
  for (const releases of [[], Array(20).fill(release('PUBLISHED'))]) {
    const play = makePlay({ token, env: { HOME: testHome }, fetch: async () => reply({ releases }) });
    assert.deepEqual(await play.syncApp(android, noWarning), { slot: 'UNKNOWN', state: 'UNKNOWN' });
  }
});

test('preflight shares validation failures with submission and performs only store GETs', async t => {
  allowWrite(t, 'ASC_WRITE_APPROVED');
  allowWrite(t, 'PLAY_WRITE_APPROVED');
  const methods: string[] = [];
  let expired = true;
  let version = '1.0';
  let state = 'IN_REVIEW';
  const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    methods.push(init?.method ?? '');
    const path = urlOf(url).pathname;
    if (path.endsWith('/releases')) return reply({ releases: [release('IN_REVIEW', '1.0', 100)] });
    if (path === '/v1/apps') return reply({ data: [wrap('app', { bundleId: apple.bundleId })] });
    if (path.endsWith('/appStoreVersions')) return reply({ data: [wrap('v', {
      platform: 'IOS', appStoreState: state, versionString: version, createdDate: '2026-01-01',
    })] });
    if (path.endsWith('/reviewSubmissions')) return reply({ data: [] });
    if (path.endsWith('/app')) return reply({ data: wrap('app', {}) });
    if (path.endsWith('/preReleaseVersion')) return reply({ data: wrap('pre', { platform: 'IOS', version: item.version }) });
    return reply({ data: wrap(item.build, { expired, processingState: 'VALID' }) });
  };
  const asc = makeAsc({ token, fetch, env: { ASC_WRITE_APPROVED: '1' } });
  const play = makePlay({ token, fetch, env: { HOME: testHome, PLAY_WRITE_APPROVED: '1' } });
  let guards = 0;
  async function fails(provider: typeof asc | typeof play, app: App, input: QueueItem, code: string) {
    assert.deepEqual(await provider.preflight(app, input, noWarning), { status: 'failed', code });
    await assert.rejects(provider.submitVersion(app, input, true, noWarning, () => { guards++; }), { message: code });
  }
  await fails(asc, apple, item, 'ASC_BUILD_NOT_ELIGIBLE');
  expired = false;
  assert.deepEqual(await asc.preflight(apple, item, noWarning), { status: 'ok' });
  version = item.version;
  await fails(asc, apple, item, 'ASC_VERSION_NOT_EDITABLE');
  version = '3.0';
  state = 'PREPARE_FOR_SUBMISSION';
  await fails(asc, apple, item, 'ASC_UNRELATED_DRAFT');
  await fails(asc, apple, { ...item, version: 'bad' }, 'ASC_ITEM_NOT_AUTHORIZED');
  await fails(asc, apple, { ...item, notes: {} }, 'notes_missing');
  await fails(play, android, { ...item, build: '100' }, 'PLAY_BUILD_NOT_NEW');
  await fails(play, android, { ...item, build: '2100000001' }, 'PLAY_ITEM_NOT_AUTHORIZED');
  await fails(play, android, { ...item, notes: { ko: '가'.repeat(501) } }, 'PLAY_INVALID_NOTES');
  await fails(play, { ...android, releaseType: 'MANUAL' }, item, 'PLAY_MANUAL_PUBLISHING_UNVERIFIABLE');
  assert.deepEqual(await play.preflight(android, item, noWarning), { status: 'partial' });
  assert.equal(guards, 0);
  assert.deepEqual([...new Set(methods)], ['GET']);
});

test('setup probes issue exactly one scoped GET per store', async () => {
  const calls: string[] = [];
  const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = urlOf(url);
    calls.push(init?.method + ' ' + u.pathname + u.search);
    return reply({ data: [], releases: [] });
  };
  await makeAsc({ token, fetch }).verify();
  await makePlay({ token, fetch, env: { HOME: testHome } }).verify(android);
  assert.deepEqual(calls, ['GET /v1/apps?limit=1', 'GET /androidpublisher/v3/applications/com.example.app/tracks/production/releases']);
});

test('ASC reserves the next snapshot when the rolling quota is low, then clears on a fresh header', async () => {
  let remaining = 5;
  const asc = makeAsc({ token, fetch: async () => Response.json({ data: [] },
    { headers: { 'X-Rate-Limit': 'user-hour-lim:3500;user-hour-rem:' + remaining + ';' } }) });
  await asc.verify();
  assert.equal(asc.deferIdleSync(), true);
  remaining = 100;
  await asc.verify();
  assert.equal(asc.deferIdleSync(), false);
});

test('Play never replays an edit POST after a 401', async t => {
  allowWrite(t, 'PLAY_WRITE_APPROVED');
  let posts = 0;
  const play = makePlay({ token, env: { HOME: testHome, PLAY_WRITE_APPROVED: '1' }, fetch: async (_, init) => {
    if (init?.method === 'GET') return reply({ releases: [release('PUBLISHED', '1.0', 100)] });
    posts++;
    return new Response(null, { status: 401 });
  } });
  await assert.rejects(play.submitVersion(android, item, true, noWarning, () => {}), /PLAY_HTTP_401/);
  assert.equal(posts, 1);
});

test('Play submit stages companion tracks in the same edit and verifies each readback', async t => {
  allowWrite(t, 'PLAY_WRITE_APPROVED');
  let edited = false;
  let wearEdited = false;
  let committed = false;
  let guards = 0;
  const writes: string[] = [];
  const wearItem: QueueItem = { ...item, companionTracks: { 'wear:production': '1009' } };
  const play = makePlay({ token, env: { HOME: testHome, PLAY_WRITE_APPROVED: '1' },
    fetch: async (input, init) => {
      const url = urlOf(input);
      const p = url.pathname;
      if (init?.method !== 'GET') {
        writes.push(p.split('/').at(-1)!);
        assert.equal(guards, writes.length);
      }
      if (p.endsWith('/releases')) return reply({ releases: committed
        ? [release('IN_REVIEW'), release('PUBLISHED', '1.0', 100)] : [release('PUBLISHED', '1.0', 100)] });
      if (p.endsWith('/edits')) return reply({ id: 'new-edit' });
      if (p.endsWith('/tracks')) return reply({ tracks: [
        { track: 'production', releases: [{
          name: edited ? item.version : '1.0', status: 'completed', versionCodes: [edited ? item.build : '100'],
        }] },
        ...(wearEdited ? [{ track: 'wear:production', releases: [{
          name: item.version, status: 'completed', versionCodes: ['1009'],
        }] }] : []),
      ] });
      if (p.endsWith('/tracks/production')) {
        assert.deepEqual(JSON.parse(String(init?.body)), { track: 'production', releases: [
          { name: item.version, status: 'completed', versionCodes: [item.build],
            releaseNotes: [{ language: 'en-US', text: 'Release notes.' }] },
        ] });
        edited = true;
        return reply({});
      }
      if (p.endsWith('/tracks/wear%3Aproduction')) {
        assert.deepEqual(JSON.parse(String(init?.body)), { track: 'wear:production', releases: [
          { name: item.version, status: 'completed', versionCodes: ['1009'],
            releaseNotes: [{ language: 'en-US', text: 'Release notes.' }] },
        ] });
        wearEdited = true;
        return reply({});
      }
      if (p.endsWith(':validate')) return reply({});
      if (p.endsWith(':commit')) {
        assert.equal(edited, true);
        assert.equal(wearEdited, true);
        committed = true;
        return reply({});
      }
      return assert.fail('Unexpected request');
    },
  });
  assert.deepEqual(await play.submitVersion(android, wearItem, true, noWarning, () => { guards += 1; }),
    { slot: 'OCCUPIED', state: 'IN_REVIEW', version: '2.0', build: '200' });
  assert.deepEqual(writes, ['edits', 'production', 'wear%3Aproduction', 'new-edit:validate', 'new-edit:commit']);
});

test('Play edit verification fails when a companion track readback is missing', async t => {
  allowWrite(t, 'PLAY_WRITE_APPROVED');
  let edited = false;
  const wearItem: QueueItem = { ...item, companionTracks: { 'wear:production': '1009' } };
  const play = makePlay({ token, env: { HOME: testHome, PLAY_WRITE_APPROVED: '1' },
    fetch: async (input, init) => {
      const p = urlOf(input).pathname;
      if (p.endsWith('/releases')) return reply({ releases: [release('PUBLISHED', '1.0', 100)] });
      if (p.endsWith('/edits')) return reply({ id: 'new-edit' });
      if (p.endsWith('/tracks')) return reply({ tracks: [{ track: 'production', releases: [{
        name: edited ? item.version : '1.0', status: 'completed', versionCodes: [edited ? item.build : '100'],
      }] }] });
      if (p.endsWith('/tracks/production') || p.endsWith('/tracks/wear%3Aproduction')) {
        edited = true;
        return reply({});
      }
      return assert.fail('Unexpected request');
    },
  });
  const failure = await play.submitVersion(android, wearItem, true, noWarning, () => {}).then(
    () => assert.fail('expected rejection'), error => error);
  assert.equal(failure.message, 'PLAY_EDIT_VERIFICATION_FAILED');
});

test('Play preflight rejects malformed companion tracks before any write', async () => {
  const play = makePlay({ token, env: { HOME: testHome }, fetch: async () => reply({ releases: [release('PUBLISHED', '1.0', 100)] }) });
  for (const companionTracks of [
    { production: '100' }, { 'wear:production': '0' }, { 'wear:production': '2100000001' }, { WEAR: '100' },
    Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['track' + i, '100'])),
  ]) {
    assert.deepEqual(await play.preflight(android, { ...item, companionTracks }, noWarning),
      { status: 'failed', code: 'PLAY_ITEM_NOT_AUTHORIZED' }, JSON.stringify(companionTracks));
  }
  assert.deepEqual(await play.preflight(android, { ...item, companionTracks: { 'wear:production': '1009' } }, noWarning),
    { status: 'partial' });
});
