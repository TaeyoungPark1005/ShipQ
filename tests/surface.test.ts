import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Repository } from '../src/db/repository.js';
import { renderLaunchd } from '../src/launchd.js';
import { createReviewServer, listenHost } from '../src/server/index.js';
import type { Adapter } from '../src/types.js';

test('loopback API validates requests and manages the approved queue', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shipq-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mobile = join(root, 'Sample', 'android', 'app');
  const mac = join(root, 'Sample', 'macos', 'Client.xcodeproj');
  await mkdir(mobile, { recursive: true });
  await mkdir(mac, { recursive: true });
  await writeFile(join(mobile, 'build.gradle.kts'), 'applicationId = "org.example.mobile"');
  await writeFile(join(mac, 'project.pbxproj'),
    'SDKROOT = macosx; PRODUCT_BUNDLE_IDENTIFIER = org.example.mac.Tests; PRODUCT_BUNDLE_IDENTIFIER = org.example.mac.watchkitapp;');
  const config = join(root, 'Sample', 'macos', 'Runner', 'Configs');
  await mkdir(config, { recursive: true });
  await writeFile(join(config, 'AppInfo.xcconfig'), 'PRODUCT_BUNDLE_IDENTIFIER = org.example.mac\n');
  const probe = join(root, 'Sample', 'android-probe');
  await mkdir(probe, { recursive: true });
  await writeFile(join(probe, 'build.gradle.kts'), 'applicationId = "org.example.mobile.probe"');
  await symlink(join(root, 'Sample'), join(root, 'LinkedRepo'));
  const repo = new Repository(':memory:');
  const writes: boolean[] = [];
  const adapter: Adapter = {
    async syncApp() { return { slot: 'FREE', state: 'READY_FOR_REVIEW' }; },
    async submitVersion(_app, item, live, _warn, guard) {
      guard();
      writes.push(live);
      return { slot: 'OCCUPIED', state: 'WAITING_FOR_REVIEW', version: item.version, build: item.build };
    },
  };
  const server = createReviewServer(repo, { discoveryRoot: root, adapter });
  server.listen(0, listenHost);
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    repo.close();
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://${listenHost}:${address.port}`;
  const get = (path: string) => fetch(base + path);
  const send = (path: string, input: unknown, method = 'POST', headers: Record<string, string> = {}) =>
    fetch(base + path, { method, body: JSON.stringify(input), headers: { 'Content-Type': 'application/json', ...headers } });

  assert.match(await (await get('/index.html')).text(), /스토어 심사 관제판/);
  for (const [asset, type] of [['/assets/app.js', 'text/javascript'], ['/assets/timeline.js', 'text/javascript'], ['/assets/ui.js', 'text/javascript'], ['/assets/styles.css', 'text/css']]) {
    const response = await get(asset);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', new RegExp(type));
    assert.match(response.headers.get('content-security-policy') ?? '', /style-src 'self'/);
  }
  const mark = await get('/assets/brand-mark.svg');
  assert.equal(mark.status, 200);
  assert.match(mark.headers.get('content-type') ?? '', /image\/svg\+xml/);
  assert.match(mark.headers.get('content-security-policy') ?? '', /img-src 'self'/);
  assert.doesNotMatch(await mark.text(), /<script|\son\w+=|https?:\/\/(?!www\.w3\.org\/2000\/svg")/);
  assert.equal((await get('/assets/overview.js')).status, 404);
  assert.deepEqual(await (await get('/api/apps')).json(), []);
  const deniedHost = await new Promise<number | undefined>((resolve, reject) => {
    const req = httpRequest(base + '/api/overview', { headers: { Host: 'invalid.example' } }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(deniedHost, 403);
  assert.equal((await send('/api/apps/discover', {}, 'POST', { Origin: 'https://invalid.example' })).status, 403);
  assert.equal((await send('/api/apps/discover', {}, 'POST', { Origin: base, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await send('/api/apps/discover', { root: 1 })).status, 400);
  const absentRoot = join(root, 'absent-projects');
  const notFound = await send('/api/apps/discover', { root: absentRoot });
  assert.equal(notFound.status, 400);
  const notFoundBody = await notFound.json() as { error: string };
  assert.match(notFoundBody.error, /DISCOVERY_ROOT_NOT_FOUND/);
  assert.ok(notFoundBody.error.includes(absentRoot));
  const emptyRoot = join(root, 'empty');
  await mkdir(emptyRoot);
  const explicit = await send('/api/apps/discover', { root: emptyRoot });
  assert.equal(explicit.status, 200);
  assert.deepEqual(await explicit.json(), []);
  const discovery = await send('/api/apps/discover', {});
  assert.equal(discovery.status, 200);
  const candidates = await discovery.json() as Array<{ platform: string; bundleId?: string; packageName?: string }>;
  assert.deepEqual(candidates.map(c => [c.platform, c.bundleId ?? c.packageName]),
    [['android', 'org.example.mobile'], ['macos', 'org.example.mac']]);

  assert.equal((await send('/api/apps', { slug: 'sample', platform: 'ios', bundleId: 'org.example.ios', repoPath: root, slot: 'FREE' })).status, 400);
  const app = await send('/api/apps', { slug: 'sample', platform: 'ios', bundleId: 'org.example.ios', repoPath: root, playKeyPath: '/tmp/play.json' }, 'POST', { Origin: base });
  assert.equal(app.status, 201);
  const appBody = await app.json() as { id: number; playKeyPath: string | null };
  assert.equal(appBody.playKeyPath, '/tmp/play.json');
  const appId = appBody.id;
  const cleared = await send(`/api/apps/${appId}`, { playKeyPath: null }, 'PATCH');
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json() as { playKeyPath: string | null }).playKeyPath, null);
  assert.equal((await send(`/api/apps/${appId}`, { paused: true }, 'PATCH')).status, 200);
  const queued = await send('/api/queue', { appId, version: '1.2.0', build: 'test-build', notes: { en: 'Changes' } });
  assert.equal(queued.status, 201);
  const itemId = (await queued.json() as { id: number }).id;
  assert.equal((await send(`/api/queue/${itemId}`, { action: 'approve' }, 'PATCH')).status, 200);

  for (const input of [{ dryRun: false }, { live: true }, { dryRun: true, live: true }, { dryRun: 'false', live: true }]) {
    assert.equal((await send('/api/tick', input)).status, 400);
  }
  assert.equal((await send('/api/settings/global-pause', { paused: true })).status, 200);
  assert.equal((await send('/api/tick', { dryRun: false, live: true })).status, 200);
  assert.deepEqual(writes, []);
  assert.equal((await send('/api/settings/global-pause', { paused: false })).status, 200);
  assert.equal((await send(`/api/apps/${appId}`, { paused: false }, 'PATCH')).status, 200);
  const dry = await send('/api/tick', {});
  assert.equal(dry.status, 200);
  assert.equal((await dry.json() as { mode: string }).mode, 'dry-run');
  assert.equal((await send('/api/sync', { appId })).status, 200);
  assert.deepEqual(writes, []);
  const live = await send('/api/tick', { dryRun: false, live: true });
  assert.equal(live.status, 200);
  assert.equal((await live.json() as { mode: string }).mode, 'live');
  assert.deepEqual(writes, [true]);
  const second = await send('/api/queue', { appId, version: '1.3.0', build: 'second-build' });
  assert.equal(second.status, 201);
  const secondId = (await second.json() as { id: number }).id;
  assert.equal((await fetch(base + `/api/queue/${secondId}`, { method: 'DELETE' })).status, 204);
  const overview = await (await get('/api/overview')).json() as { globalPaused: boolean; queue: { id: number; status: string }[] };
  assert.equal(overview.globalPaused, false);
  assert.equal(overview.queue.find(entry => entry.id === itemId)?.status, 'submitted');
  assert.equal(overview.queue.some(entry => entry.id === secondId), false);
  assert((await (await get('/api/events')).json() as unknown[]).length > 0);
});

test('launchd output uses a five-minute interval and defaults to dry run', () => {
  assert.match(renderLaunchd(), /<key>StartInterval<\/key>\s*<integer>300<\/integer>/);
  assert.match(renderLaunchd(), /<string>--dry-run<\/string>/);
  assert.match(renderLaunchd(), /<string>--periodic<\/string>/);
  assert.doesNotMatch(renderLaunchd(), /<string>--live<\/string>/);
  assert.match(renderLaunchd(true), /<string>--live<\/string>/);
  assert.match(renderLaunchd(true), /<string>--periodic<\/string>/);
});

test('dashboard is a read-only monitor without write controls', async () => {
  const read = (file: string) => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
  const [html, script, mcpConfig, css, i18n] = await Promise.all([read('index.html'), read('app.js'), read('mcp-config.js'), read('styles.css'), read('i18n.js')]);
  const client = script + mcpConfig;
  const { catalogs } = await import('../public/i18n.js') as { catalogs: { ko: Record<string, string> } };
  const ko = catalogs.ko;
  // 화면 문구는 app.js의 t(key) 배선과 i18n.js 카탈로그의 한국어 값이 함께 있어야 한다
  const wired = (key: string, text: string) => {
    assert.ok(script.includes(key), key);
    assert.equal(ko[key], text, key);
  };
  assert.match(html, /조회 전용/);
  // 군더더기 칩과 카드 안 로그는 다시 넣지 않는다
  assert.doesNotMatch(html + script, /mode-chip|모니터링 전용|최근 이벤트|MCP·CLI로 추가/);
  for (const id of ['btn-discover', 'btn-dryrun', 'btn-queue-add', 'dlg-apps', 'dlg-queue', 'form-app', 'form-queue', 'tick-panel']) {
    assert.doesNotMatch(html + script, new RegExp(id), id);
  }
  assert.doesNotMatch(html, /<(?:form|dialog|textarea)\b/);
  assert.doesNotMatch(html, /\sstyle=|<style|<script>(?!<)/);
  assert.doesNotMatch(html, /https?:\/\//);
  // 허용된 API만 호출한다
  const calls = [...script.matchAll(/api\('(\w+)', ['`]([^'`]+)['`]/g)].map(([, method, path]) => `${method} ${path}`);
  assert.deepEqual([...new Set(calls)].sort(),
    ['GET /api/apps/${app.id}/events', 'GET /api/apps/${app.id}/reviews', 'GET /api/events', 'GET /api/notifications', 'GET /api/overview', 'GET /api/setup',
      'POST /api/settings/desktop', 'POST /api/settings/global-pause',
      'POST /api/settings/notifications', 'POST /api/settings/notifications/test', 'POST /api/setup/verify', 'POST /api/sync']);
  assert.doesNotMatch(script, /'(?:PATCH|DELETE)'|\/api\/tick|\/api\/apps\/discover|\/api\/queue/);
  assert.doesNotMatch(html + script, /resolve|lock\/clear|h\(['"](?:form|dialog|textarea)['"]|\son\w+=/i);
  assert.match(html, /id="btn-settings"[\s\S]*?>설정</);
  assert.match(html, /스토어 상태를 30분째 확인하지 못했어요/);
  // 정적 문구는 ko 카탈로그가 같은 글자를 가진다
  assert.equal(ko['html.staleBanner'], '스토어 상태를 30분째 확인하지 못했어요');
  assert.equal(ko['head.settings'], '설정');
  assert.match(script, /!overview.apps.length \|\| !overview.apps.every/);
  // 언어 선택은 브라우저에서도 보이고 로그인 자동 실행은 데스크톱에서만 보인다
  assert.match(script, /if \(window\.shipqDesktop\) \{/);
  assert.match(script, /'\/api\/settings\/desktop', \{ language: value \}/);
  assert.match(script, /state.detail === detail/);
  wired('settings.openAtLogin', '로그인할 때 자동으로 열기');
  wired('settings.general', '일반');
  wired('queue.stuck', '결과 확인 필요');
  wired('stuck.notSubmitted', '콘솔 확인 결과 제출 안 됨으로 정리');
  wired('stuck.complete', '출시 완료로 정리');
  wired('lock.prompt', 'ShipQ 락 상태를 확인하고 안전하면 정리해 줘');
  wired('badge.sendFailed', '전송 실패');
  for (const text of ['openAtLogin: !enabled', 'item.stuck',
    'nextSubmission(app', 'copyButton(() => lockPrompt', 'syncMessage(app.sync)',
    'app.sync?.stale', 'state.overview.webhookFailed']) assert.ok(script.includes(text), text);
  assert.doesNotMatch(script, /\.style\b|innerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(css, /@import|url\(/);
  assert.doesNotMatch(html + script + i18n, /—/);
  // 기록은 심사·알림·전체 필터와 로컬 날짜 묶음을 쓰는 하나의 타임라인 함수로 그린다
  assert.match(script, /from '\.\/timeline\.js'/);
  assert.equal(ko['tl.emptyReview'], '심사 기록 없음');
  assert.ok(script.includes('tl.emptyReview'));
  assert.equal([...script.matchAll(/timelineSection\(/g)].length, 3);
  // 2단 마스터-디테일: 왼쪽 목록(검색·필터 칩·앱 행·전체 일시정지) + 오른쪽 상세 헤더
  for (const id of ['app-search', 'scope-nav', 'app-nav', 'btn-kill', 'dh-id', 'btn-console', 'btn-sync-app', 'btn-sync']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.equal(ko['filter.all'], '전체');
  assert.equal(ko['filter.log'], '기록');
  assert.match(script, /\[\['all', t\('filter\.all'\)\], \['ios', 'iOS'\], \['macos', 'macOS'\], \['android', 'Android'\], \['log', t\('filter\.log'\)\]\]/);
  assert.match(script, /addEventListener\('shipq:select-app'/);
  assert.match(script, /appTile\(app, 34\)/);
  assert.match(script, /appTile\(app, 48\)/);
  wired('metric.slot', '심사 상태');
  wired('metric.release', '출시 방식');
  // 좌측 상단은 앱 개수 대신 교체 가능한 로고 파일 + 프로그램 이름
  assert.doesNotMatch(html + script, /app-count|<h1>앱<\/h1>/);
  assert.match(html, /<img class="brand-mark" src="\/assets\/brand-mark\.svg" alt=""/);
  assert.match(html, /class="brand-name">ShipQ</);
  assert.match(css, /\.brand-mark \{/);
  // 시작 가이드: 전체 일시정지 바로 위 버튼, 누르면 3단계 안내, 앱을 고르면 상세로 돌아간다
  assert.match(html, /id="btn-guide"[\s\S]*시작 가이드[\s\S]*id="guide-dot"[\s\S]*id="btn-kill"/);
  assert.doesNotMatch(html + script, /btn-mcp|'MCP 연결'/);
  assert.match(script, /\$\('#btn-guide'\)\.addEventListener\('click'/);
  assert.match(script, /state\.view = 'guide'/);
  assert.match(script, /state\.view = 'app'/);
  // 앱이 0개면 첫 화면이 시작 가이드, 첫 앱이 등록되면 상세로 넘어간다
  assert.match(script, /if \(state\.autoGuide\) state\.view = apps\(\)\.length \? 'app' : 'guide'/);
  wired('head.guideSub', 'fastlane 없이 App Store Connect · Google Play API에 바로 연결해요');
  wired('guide.step1', '스토어 API 키 준비');
  wired('guide.step2', '에이전트 MCP 연결');
  wired('guide.step3', '첫 앱 등록 · 자주 쓰는 프롬프트');
  assert.equal(ko['badge.connected'], '연결됨');
  assert.equal(ko['badge.notSet'], '미설정');
  wired('guide.setupPrompt', '설정 프롬프트');
  wired('guide.ascNeed', '.p8 개인키 + Key ID + Issuer ID');
  assert.equal(ko['prompt.setup'], 'ShipQ MCP 서버({command})를 연결하고, 내 프로젝트 폴더에서 앱을 찾아 등록해 줘');
  assert.ok(ko['mcp.discover.body'].includes('프로젝트 폴더를 모르면 먼저 나에게 물어봐 줘'));
  // 프롬프트 카드는 MCP_PROMPT_KEYS와 템플릿 키로 만든다
  assert.match(script, /MCP_PROMPT_KEYS = \['discover', 'sync', 'queueNext', 'checkSubmit', 'webhook', 'autoSubmit'\]/);
  assert.ok(script.includes('mcp.${key}.title'), 'mcp title template');
  assert.equal(ko['mcp.discover.title'], '앱 전체 자동 탐지·등록');
  assert.equal(ko['mcp.sync.title'], '현재 심사 상태 동기화');
  assert.equal(ko['mcp.queueNext.title'], '다음 빌드 대기열 등록');
  assert.equal(ko['mcp.checkSubmit.title'], '앞 심사 완료 후 제출 점검');
  assert.equal(ko.copied, '복사됨');
  assert.equal(ko.copyFailed, '복사 실패');
  for (const key of ['키 파일', '기존 키 파일', '앱별 키', 'fastlane 키']) {
    assert.ok(Object.values(ko).includes(key), key);
  }
  for (const text of [
    '~/.config/shipq/asc-credentials.json', '~/.config/shipq/play-service-account.json', 'GOOGLE_PLAY_JSON_KEY',
    'mcp_servers.shipq', 'mcpServers',
  ]) assert(client.includes(text), text);
  assert.doesNotMatch(script, /shipq (?:MCP|에서|대기열)/);
  // MCP 경로는 /api/setup의 mcp.scriptPath를 쓰고 사용자 경로를 하드코딩하지 않는다
  assert.match(script, /state\.setup\?\.mcp\?\.scriptPath/);
  assert.match(script, /state\.setup\?\.mcp\?\.displayPath/);
  assert.match(script, /copyButton\(\(\) => prompt\(\), t\('copyLabel', \{ label: t\('guide\.setupPrompt'\) \}\)\)/);
  assert.equal(ko['copyLabel'], '{label} 복사');
  // 앱 위치 이동 안내에서는 설정 코드와 복사 도구를 숨기고 같은 경고를 두 번 보여 주지 않는다
  assert.match(css, /\[hidden\] \{ display: none !important; \}/);
  assert.match(script, /note\.textContent = blocked \? '' : config\[2\]/);
  assert.match(script, /for \(const element of \[guideRefs\.mcpSetupCopy, guideRefs\.mcpConfigCopy, guideRefs\.configTabs\]\) if \(element\) element\.hidden = Boolean\(blocked\)/);
  assert.match(script, /guideRefs\.codeBlock\.hidden = Boolean\(blocked\)/);
  assert.doesNotMatch(script, /\/Users\//);
  for (const cls of ['.step-n', '.badge.is-ok', '.badge.is-off', '.store-cards', '.nav-guide']) assert(css.includes(cls + ' {'), cls);
  // 복사는 표준 클립보드 API와 CSP 안의 숨긴 텍스트 대체 경로만 쓴다
  assert.match(script, /navigator\.clipboard\.writeText/);
  assert.match(script, /document\.execCommand\('copy'\)/);
  assert.match(script, /COPY_FEEDBACK_MS = 1500/);
  // 사용자 문구는 문장 끝 마침표를 쓰지 않는다
  assert.doesNotMatch(script, /[가-힣]\.['`]/);
  assert.doesNotMatch(i18n, /[가-힣]\.['`]/);
  for (const text of ['도와줘. ', '둬. ', '맞춰 줘. ', '안내해 줘. ', '등록해 줘. ']) assert.ok(!script.includes(text), text);
});

test('shared tiles and the menu bar popover keep the CSP and read-only rules', async () => {
  const read = (file: string) => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
  const [ui, popover, popoverHtml, popoverCss, celebrateJs, celebrateHtml, celebrateCss] = await Promise.all([
    read('ui.js'), read('popover.js'), read('popover.html'), read('popover.css'),
    read('celebration.js'), read('celebration.html'), read('celebration.css'),
  ]);
  const { catalogs } = await import('../public/i18n.js') as { catalogs: { ko: Record<string, string> } };
  assert.equal(catalogs.ko['popover.recent'], '최근 알림');
  for (const [name, source] of [['ui.js', ui], ['popover.js', popover], ['celebration.js', celebrateJs]]) {
    assert.doesNotMatch(source, /\.style\b|innerHTML|insertAdjacentHTML|setAttribute\('on/, name);
    assert.doesNotMatch(source, /—/, name);
  }
  assert.doesNotMatch(celebrateHtml, /\son\w+=|\sstyle=|<style|https?:\/\//);
  assert.doesNotMatch(celebrateCss, /@import|url\(/);
  // 아이콘 404는 인라인 onerror가 아니라 리스너로 이니셜 타일로 바꾼다
  assert.match(ui, /\/api\/apps\/\$\{app\.id\}\/icon/);
  assert.match(ui, /addEventListener\('error'/);
  assert.doesNotMatch(popoverHtml, /\son\w+=|\sstyle=|<style|https?:\/\//);
  assert.doesNotMatch(popoverCss, /@import|url\(/);
  const calls = [...popover.matchAll(/call\('(\w+)', '([^']+)'/g)].map(([, method, path]) => `${method} ${path}`);
  assert.deepEqual([...new Set(calls)].sort(), ['GET /api/notifications', 'GET /api/overview', 'GET /api/settings/general', 'POST /api/settings/global-pause', 'POST /api/sync']);
  assert.match(popover, /openMain\(app\.id\)/);
  assert.match(popover, /recentNotifications\(notifications, overview\?\.apps\)/);
  assert.match(popover, /onclick: \(\) => openMain\(appId\)/);
  assert.ok(popover.includes('popover.recent'), 'popover.recent wiring');
  assert.match(popover, /15_000/);
  assert.match(popover, /oldestSuccess\(apps\)/);
  assert.match(popover, /syncMessage\(app.sync\)/);
  assert.doesNotMatch(popover + ui, /\/api\/(?:queue|lock)|resolve|lock\/clear/);
});

test('sidebar brand mark and packaged app icon come from the same vector logo', async () => {
  const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  const [mark, logo, pkg] = await Promise.all([read('public/brand-mark.svg'), read('build/icon.svg'), read('package.json')]);
  // 사이드바 마크는 아이콘 바깥 여백만 잘라낸 같은 도형이다
  const shapes = (svg: string) => svg.replace(/<svg[^>]*>/, '').replace(/shipq-/g, '').trim();
  assert.equal(shapes(mark), shapes(logo));
  assert.match(mark, /viewBox="100 100 824 824"/);
  assert.doesNotMatch(mark, /<script|\son\w+=|<image|href=/);
  assert.equal(JSON.parse(pkg).build.mac.icon, 'build/icon.icns');
  const icns = await readFile(new URL('../build/icon.icns', import.meta.url));
  assert.equal(icns.subarray(0, 4).toString('latin1'), 'icns');
});

test('Phase 2 monitor uses strict settings patches, accessible chips and bodyless verification', async () => {
  const read = (name: string) => readFile(new URL('../public/' + name, import.meta.url), 'utf8');
  const [script, shared, popover, timeline] = await Promise.all(['app.js', 'ui.js', 'popover.js', 'timeline.js'].map(read));
  const { catalogs } = await import('../public/i18n.js') as { catalogs: { ko: Record<string, string> } };
  const ko = catalogs.ko;
  for (const source of [script, shared, popover, timeline]) {
    assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|\.style\b|—|다\.['"`]|<(?:form|dialog|textarea)\b|h\(['"](?:form|dialog|textarea)['"]/i);
  }
  const wiredPairs: Array<[string, string]> = [
    ['settings.kinds', '알림 종류'], ['settings.timing', '정체 기준'], ['kind.rejected', '리젝'], ['kind.stalled', '심사 지연'],
    ['kind.autoSubmit', '자동 제출 결과'], ['kind.syncFailing', '스토어 조회 실패'], ['kind.pendingRelease', '출시 대기 리마인더'],
    ['settings.stallRepeat', '지연 반복 알림'], ['settings.onceOnly', '한 번만'], ['settings.quietHours', '조용한 시간'],
    ['guide.testConnection', '연결 테스트'], ['error.retry', '잠시 뒤 다시 시도하세요'], ['tl.emptyNotifications', '알림 기록 없음'],
  ];
  for (const [key, text] of wiredPairs) {
    assert.ok(script.includes(key), key);
    assert.equal(ko[key], text, key);
  }
  for (const text of ['Apple (iOS/macOS)', 'Android', '22:00~08:00', '23:00~08:00', '00:00~08:00']) assert.ok(script.includes(text), text);
  assert.doesNotMatch(script + shared + popover + timeline, /Asia\/Seoul|조용한 시간 \(KST\)|kstClock|kstDay/);
  for (const key of ['rejected', 'stalled', 'autoSubmit', 'syncFailing', 'pendingRelease']) assert.ok(script.includes("['" + key + "',"));
  assert.match(script, /kinds: \{ \[key\]: !on \}/);
  assert.match(script, /\[6, 12, 24, 48, 72, 96\]/);
  assert.match(script, /\[0, 12, 24, 48\]/);
  assert.match(script, /'aria-pressed': String\(current === value\)/);
  assert.match(script, /api\('POST', '\/api\/setup\/verify'\)/);
  assert.match(script, /response\.status === 429/);
  assert.match(script, /preflightMark\(item\)/);
  assert.match(script, /'aria-label': mark\.title/);
  assert.match(script, /\['notifications', t\('tl\.notifications'\), notifications\.length/);
  assert.equal(ko['tl.notifications'], '알림');
});

test('review detail is read-only, independent of timeline failures and uses copy-only resume guidance', async () => {
  const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const { catalogs } = await import('../public/i18n.js') as { catalogs: { ko: Record<string, string> } };
  const ko = catalogs.ko;
  assert.match(script, /Promise\.allSettled/);
  for (const [key, text] of [['history.title', '심사 이력'], ['history.failed', '심사 이력을 불러오지 못했어요'],
    ['resume.title', '리젝이 해결됐어요 · 제출을 재개하려면'], ['resume.copy', '제출 재개 프롬프트']]) {
    assert.ok(script.includes(key), key);
    assert.equal(ko[key], text, key);
  }
  for (const text of ['reviewHistory(app)', 'reviewRow(cycle)',
    'typicalReview(app.reviewStats)', 'state.overview.reviewStats?.apple', 'state.overview.reviewStats?.android',
    'copyButton(() => prompt, t(\'resume.copy\'))']) assert.ok(script.includes(text), text);
  assert.doesNotMatch(script.slice(script.indexOf('function resumeGuide'), script.indexOf('function detailView')), /api\(|onclick:/);
});

test('loopback queue API supports keepQueued and companion tracks', async t => {
  const repo = new Repository(':memory:');
  const server = createReviewServer(repo);
  server.listen(0, listenHost);
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    repo.close();
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://${listenHost}:${address.port}`;
  const send = (path: string, input: unknown, method = 'POST') =>
    fetch(base + path, { method, body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' } });

  const app = repo.addApp({ slug: 'play', platform: 'android', packageName: 'com.example.app', repoPath: '/repo' });
  const first = await send('/api/queue', { appId: app.id, version: '1', build: '10', companionTracks: { 'wear:production': '1009' } });
  assert.equal(first.status, 201);
  const firstItem = await first.json() as { id: number; companionTracks: Record<string, string> };
  assert.deepEqual(firstItem.companionTracks, { 'wear:production': '1009' });
  const second = await send('/api/queue', { appId: app.id, version: '2', build: '11' });
  assert.equal(second.status, 201);
  const secondItem = await second.json() as { id: number; position: number };
  assert.equal(secondItem.position, 1);
  assert.equal(repo.item(firstItem.id).status, 'cancelled');
  const third = await send('/api/queue', { appId: app.id, version: '3', build: '12', keepQueued: true });
  assert.equal((await third.json() as { position: number }).position, 2);
  const patched = await send(`/api/queue/${secondItem.id}`, { companionTracks: { 'wear:production': '1010' } }, 'PATCH');
  assert.equal(patched.status, 200);
  assert.deepEqual((await patched.json() as { companionTracks: Record<string, string> }).companionTracks, { 'wear:production': '1010' });
  assert.equal((await send(`/api/queue/${secondItem.id}`, { bogus: true }, 'PATCH')).status, 400);
  const iosApp = repo.addApp({ slug: 'ios', platform: 'ios', bundleId: 'com.example.ios', repoPath: '/repo' });
  const rejected = await send('/api/queue', { appId: iosApp.id, version: '1', build: '1', companionTracks: { 'wear:production': '1' } });
  assert.equal(rejected.status, 400);
});
