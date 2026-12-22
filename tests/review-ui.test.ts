import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
// @ts-expect-error 브라우저용 순수 ESM 모듈(타입 선언 없음)
import { setLanguage } from '../public/i18n.js';
// 한국어 문구 검사는 ko를 명시한다
setLanguage('ko');
// @ts-expect-error 브라우저용 순수 ESM 모듈(타입 선언 없음)
import * as ui from '../public/ui.js';

const read = (file: string) => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');

test('review elapsed hours become short Korean labels', () => {
  assert.equal(ui.formatReviewElapsed(0), '1시간 미만');
  assert.equal(ui.formatReviewElapsed(0.6), '1시간 미만');
  assert.equal(ui.formatReviewElapsed(1), '1시간째');
  assert.equal(ui.formatReviewElapsed(18), '18시간째');
  assert.equal(ui.formatReviewElapsed(23), '23시간째');
  assert.equal(ui.formatReviewElapsed(24), '1일째');
  assert.equal(ui.formatReviewElapsed(48), '2일째');
  assert.equal(ui.formatReviewElapsed(53), '2일 5시간째');
  for (const bad of [null, undefined, -1, Number.NaN, Infinity, '18']) assert.equal(ui.formatReviewElapsed(bad), '');
  assert.equal(ui.formatReviewElapsedShort(0), '1시간 미만');
  assert.equal(ui.formatReviewElapsedShort(18), '18시간째');
  assert.equal(ui.formatReviewElapsedShort(53), '2일째');
  assert.equal(ui.formatReviewElapsedShort(null), '');
});

test('review elapsed only shows for apps in review and carries the store stall threshold', () => {
  assert.equal(ui.reviewElapsed({ slot: 'FREE', reviewElapsedHours: 5, platform: 'ios' }), null);
  assert.equal(ui.reviewElapsed({ slot: 'OCCUPIED', reviewElapsedHours: null, platform: 'ios' }), null);
  assert.equal(ui.reviewElapsed({ slot: 'OCCUPIED', platform: 'ios' }), null);
  assert.deepEqual(ui.reviewElapsed({ slot: 'OCCUPIED', reviewElapsedHours: 0, stalled: false, platform: 'ios' }),
    { text: '1시간 미만', short: '1시간 미만', stalled: false, stall: '48시간 이상 지연' });
  assert.deepEqual(ui.reviewElapsed({ slot: 'OCCUPIED', reviewElapsedHours: 50, stalled: true, platform: 'macos' }),
    { text: '2일 2시간째', short: '2일째', stalled: true, stall: '48시간 이상 지연' });
  assert.deepEqual(ui.reviewElapsed({ slot: 'OCCUPIED', reviewElapsedHours: 73, stalled: true, platform: 'android' }),
    { text: '3일 1시간째', short: '3일째', stalled: true, stall: '72시간 이상 지연' });
  // stalled는 백엔드 값만 믿는다
  assert.equal(ui.reviewElapsed({ slot: 'OCCUPIED', reviewElapsedHours: 80, platform: 'android' }).stalled, false);
});

test('store console button opens the allowed console through the desktop bridge or a new tab', () => {
  assert.equal(ui.consoleLabel('ios'), 'App Store Connect 열기');
  assert.equal(ui.consoleLabel('macos'), 'App Store Connect 열기');
  assert.equal(ui.consoleLabel('android'), 'Google Play Console 열기');
  const original = (globalThis as { window?: unknown }).window;
  try {
    const desktop: string[] = [];
    const tabs: unknown[][] = [];
    (globalThis as { window?: unknown }).window = {
      shipqDesktop: { openExternal: (url: string) => desktop.push(url) },
      open: (...args: unknown[]) => tabs.push(args),
    };
    ui.openConsole({ consoleUrl: 'https://appstoreconnect.apple.com/apps/123/appstore' });
    ui.openConsole({ consoleUrl: '' });
    ui.openConsole(undefined);
    assert.deepEqual(desktop, ['https://appstoreconnect.apple.com/apps/123/appstore']);
    assert.equal(tabs.length, 0);
    (globalThis as { window?: unknown }).window = { open: (...args: unknown[]) => tabs.push(args) };
    ui.openConsole({ consoleUrl: 'https://play.google.com/console/developers' });
    assert.deepEqual(tabs, [['https://play.google.com/console/developers', '_blank', 'noopener,noreferrer']]);
  } finally {
    (globalThis as { window?: unknown }).window = original;
  }
});

test('main window and popover show review elapsed, console link, auto-submit and webhook status', async () => {
  const [html, script, css, popover, popoverCss, uiSource] = await Promise.all([
    read('index.html'), read('app.js'), read('styles.css'), read('popover.js'), read('popover.css'), read('ui.js')]);
  // 콘솔 버튼은 앱 동기화 버튼 바로 왼쪽
  assert.match(html, /id="btn-console" data-icon="external"[^>]*hidden><\/button>\s*<button type="button" class="ib" id="btn-sync-app"/);
  assert.match(script, /\$\('#btn-console'\)\.addEventListener\('click', \(\) => openConsole\(currentApp\(\)\)\)/);
  assert.match(script, /consoleLabel\(app\.platform\)/);
  assert.match(uiSource, /window\.shipqDesktop\?\.openExternal \? window\.shipqDesktop\.openExternal\(app\.consoleUrl\) : window\.open\(app\.consoleUrl, '_blank', 'noopener,noreferrer'\)/);
  // 심사 상태 카드: 진행 중 경과, 정체면 주황 강조
  assert.match(script, /t\('metric\.elapsedProgress', \{ text: elapsed\.text \}\)/);
  assert.match(script, /t\('review\.elapsedTitle', \{ text: elapsed\.text \}\)/);
  assert.match(script, /elapsed\?\.stalled \? ' is-stalled' : ''/);
  assert(css.includes('.mt .s.is-stalled {'));
  // 목록·팝오버: 경과 또는 주황 지연 칩, 줄바꿈 없이
  assert.match(script, /elapsedMark\(elapsed\)/);
  assert.match(script, /t\('elapsed\.stalledAria', \{ short: elapsed\.short \}\)/);
  assert.match(popover, /elapsed\.stalledShort/);
  assert(css.includes('.lr .el.is-stalled {'));
  assert.match(css, /\.lr-m \{[^}]*white-space: nowrap/);
  assert.match(popover, /elapsedLine\(elapsed\)/);
  assert.match(popoverCss, /\.pr-s \{[^}]*white-space: nowrap[^}]*text-overflow: ellipsis/);
  assert(popoverCss.includes('.pr-s.is-stalled {'));
  // 출시 방식 카드에 자동 제출 상태
  const { catalogs } = await import('../public/i18n.js') as { catalogs: { ko: Record<string, string> } };
  assert.equal(catalogs.ko['elapsed.stalledShort'], '지연 {short}');
  assert.equal(catalogs.ko['elapsed.stalledAria'], '지연 {short}');
  assert.equal(catalogs.ko['metric.autoOn'], '자동 제출 켜짐');
  assert.equal(catalogs.ko['metric.autoOff'], '자동 제출 꺼짐');
  assert.ok(script.includes('metric.autoOn') && script.includes('metric.autoOff'));
  // 시작 가이드: 웹훅 배지는 overview의 설정과 최근 실패 여부를 본다, 새 프롬프트 2개
  assert.match(script, /state\.overview\?\.webhookConfigured/);
  assert.equal(catalogs.ko['guide.webhook'], '알림 웹훅');
  assert.ok(script.includes('guide.webhook'));
  assert.equal(catalogs.ko['mcp.webhook.title'], 'Slack·Discord 알림 연결');
  assert.equal(catalogs.ko['mcp.webhook.body'], 'ShipQ MCP로 심사 완료·리젝·지연 알림을 받을 Slack/Discord 웹훅 URL을 설정해 줘');
  assert.equal(catalogs.ko['mcp.autoSubmit.title'], '사전 승인 자동 제출 켜기');
  assert.equal(catalogs.ko['mcp.autoSubmit.body'], 'ShipQ MCP로 이 앱의 사전 승인 자동 제출(autoSubmit)을 켜 줘');
  assert.match(script, /'webhook', 'autoSubmit'/);
  // 새 알림 경고 코드도 한국어로 보인다
  for (const code of ['webhook_invalid', 'slack_webhook_invalid', 'discord_webhook_invalid', 'slack_notification_failed', 'discord_notification_failed']) {
    assert.ok(script.includes(code), code);
    assert.match(catalogs.ko[`warning.${code}`] ?? '', /[가-힣]/, code);
  }
  // CSP·문구 규칙 유지
  const i18nSource = await read('i18n.js');
  for (const [name, source] of [['app.js', script], ['popover.js', popover], ['ui.js', uiSource], ['i18n.js', i18nSource]]) {
    assert.doesNotMatch(source, /\.style\b|innerHTML|insertAdjacentHTML|—/, name);
    assert.doesNotMatch(source, /[가-힣]\.['`]/, name);
  }
});

test('store state labels distinguish waiting, review, release, and preparation', () => {
  const cases = [
    ['OCCUPIED', 'WAITING_FOR_REVIEW', '심사 대기 중', 'waiting'],
    ['OCCUPIED', 'WAITING_FOR_EXPORT_COMPLIANCE', '심사 대기 중', 'waiting'],
    ['OCCUPIED', 'IN_REVIEW', '심사 중', 'review'],
    ['OCCUPIED', 'PENDING_DEVELOPER_RELEASE', '출시 대기', 'pending'],
    ['OCCUPIED', 'PENDING_APPLE_RELEASE', '출시 대기', 'pending'],
    ['FREE', 'PREPARE_FOR_SUBMISSION', '제출 준비 중', 'free'],
    ['FREE', 'READY_FOR_SALE', '비어 있음', 'free'],
    ['OCCUPIED', null, '심사 중', 'review'],
    ['REJECTED', 'IN_REVIEW', '리젝', 'rejected'],
    ['UNKNOWN', 'IN_REVIEW', '미확인', 'unknown'],
  ];
  for (const [slot, storeState, label, tone] of cases) {
    assert.deepEqual(ui.displayState({ slot, storeState }), { label, tone });
  }
});

test('sync copy distinguishes unobserved, stale, recent errors and the oldest successful check', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const lastOkAt = '2026-12-19T09:00:00Z';
  assert.equal(ui.syncMessage({ lastOkAt: null, failCount: 0 }, now), '아직 확인 안 함');
  assert.equal(ui.syncMessage({ lastOkAt, stale: true }, now), '마지막 확인 3시간 전');
  assert.equal(ui.syncMessage({ lastOkAt, stale: false }, now), '');
  assert.equal(ui.syncMessage({ lastOkAt: null, failCount: 1, error: 'AUTH' }, now), '성공한 조회 없음 · 스토어 키 확인 필요');
  assert.equal(ui.oldestSuccess([{ sync: { lastOkAt: null } }, { sync: { lastOkAt: '2026-12-19T10:00:00Z' } },
    { sync: { lastOkAt } }]), lastOkAt);
  assert.equal(ui.oldestSuccess([]), null);
  const errors = { AUTH: '스토어 키 확인 필요', RATE_LIMIT: '호출 한도 초과 · 잠시 뒤 다시 확인',
    NETWORK: '네트워크 연결 확인', TIMEOUT: '스토어 응답 지연', SERVER: '스토어 서버 오류',
    NOT_FOUND: '앱 식별자 확인 필요', UNEXPECTED: '스토어 상태 조회 실패' };
  for (const [error, label] of Object.entries(errors)) {
    assert.equal(ui.syncMessage({ lastOkAt, error }, now), '마지막 확인 3시간 전 · ' + label);
    for (const prefix of ['ASC_SYNC_UNAVAILABLE', 'PLAY_LIFECYCLE_UNAVAILABLE']) {
      assert.equal(ui.syncWarning(prefix + ':' + error), label);
    }
  }
  const detailed = 'AUTH ' + JSON.stringify({
    keyPath: '/tmp/example/play-service-account.json',
    projectDomain: 'example.iam.gserviceaccount.com',
    guidance: 'Play Console에서 이 서비스 계정에 해당 앱의 앱 정보 보기·출시 관리 권한을 부여해야 합니다',
  });
  assert.equal(ui.syncMessage({ lastOkAt, error: detailed }, now), '마지막 확인 3시간 전 · 스토어 키 확인 필요');
  assert.equal(ui.syncWarning('PLAY_LIFECYCLE_UNAVAILABLE:' + detailed),
    '스토어 키 확인 필요 · 키 경로 /tmp/example/play-service-account.json · GCP 프로젝트 도메인 example.iam.gserviceaccount.com · Play Console에서 이 서비스 계정에 해당 앱의 앱 정보 보기·출시 관리 권한을 부여해야 합니다');
});

test('lock banner needs consecutive observations of the same abandoned lock', () => {
  const lock = { held: true, alive: false, pid: 5, ageSeconds: 300 };
  for (const before of [null, { ...lock, held: false }, { ...lock, alive: null }, { ...lock, pid: 6 }]) {
    assert.equal(ui.lockNotice(before, lock), '');
  }
  assert.equal(ui.lockNotice(lock, { ...lock, alive: true }), '');
  assert.equal(ui.lockNotice(lock, lock), '이전 실행이 비정상 종료돼 동기화가 멈췄어요');
  assert.match(ui.lockNotice(lock, { ...lock, ageSeconds: 90000 }), /25시간 경과/);
});

test('queue summary shows the first reason, all reasons in the tooltip and both ready modes', () => {
  const next = { blockers: ['slot_occupied','head_unapproved','write_approval_missing'] };
  assert.deepEqual(ui.nextSubmission({ next }, 'v1.2.0'), { text: '다음 v1.2.0 · 앞선 심사 진행 중',
    title: '앞선 심사 진행 중 · 선두 항목 미승인 · 이 실행 환경에 쓰기 승인 없음' });
  assert.equal(ui.nextSubmission({ next: { blockers: [] }, autoSubmit: true }, 'v2').text, '다음 v2 · 다음 주기에 제출 예정');
  assert.equal(ui.nextSubmission({ next: { blockers: [] }, autoSubmit: false }, 'v2').text, '다음 v2 · 제출 가능 · 수동 제출 대기');
});

test('pending release age and configured stall thresholds use the server fields', () => {
  for (const [hours, label] of [[null, ''], [0, '출시 대기 1시간 미만'], [7, '출시 대기 7시간째'],
    [24, '출시 대기 1일째'], [53, '출시 대기 2일 5시간째']]) {
    assert.equal(ui.pendingReleaseLabel({ pendingReleaseHours: hours }), label);
  }
  const limits = { apple: 12, android: 96 };
  assert.equal(ui.stallLabel('macos', limits), '12시간 이상 지연');
  assert.equal(ui.stallLabel('android', limits), '96시간 이상 지연');
  const quiet = { start: '22:00', end: '08:00' };
  assert.equal(ui.quietNow(quiet, Date.parse('2026-01-01T13:00Z'), 'Asia/Seoul'), true);
  assert.equal(ui.quietNow(quiet, Date.parse('2026-01-01T23:00Z'), 'Asia/Seoul'), false);
  assert.equal(ui.quietNow(quiet, Date.parse('2026-03-08T13:00Z'), 'America/New_York'), false);
  assert.equal(ui.quietNow(quiet, Date.parse('2026-03-09T03:00Z'), 'America/New_York'), true);
  assert.equal(ui.quietNow(null), false);
});

test('preflight marks distinguish full, partial and failed checks without exposing raw codes', () => {
  assert.equal(ui.preflightMark({ preflightStatus: null }), null);
  assert.deepEqual(ui.preflightMark({ preflightStatus: 'ok' }), { icon: 'check', tone: 'green', title: '사전 점검 통과' });
  assert.deepEqual(ui.preflightMark({ preflightStatus: 'partial' }), { icon: 'check', tone: 'gray', title: '기본 점검 통과' });
  const failed = (preflightCode: string) => ui.preflightMark({ preflightStatus: 'failed', preflightCode });
  assert.deepEqual(failed('notes_missing'), { icon: 'alert', tone: 'amber', title: '릴리즈 노트가 없어요' });
  assert.match(failed('ASC_BUILD_NOT_ELIGIBLE').title, /만료/);
  assert.match(failed('PLAY_BUILD_NOT_NEW').title, /버전 코드/);
  assert.equal(failed('unknown_raw').title, '빌드·노트 점검 필요');
  assert.equal(ui.nextSubmission({ next: { blockers: ['preflight_failed'] } }, 'v1.2').text, '다음 v1.2 · 빌드·노트 점검 필요');
});

test('connection verification separates read access, write approval and skipped Play', () => {
  assert.equal(ui.verificationLabel(null, true), null);
  assert.deepEqual(ui.verificationLabel({ ok: true }, false), { label: '인증 확인됨', tone: 'ok', note: '조회만 가능' });
  assert.equal(ui.verificationLabel({ ok: true }, true).note, '제출 가능');
  assert.equal(ui.verificationLabel({ ok: false, error: 'AUTH' }, false).label, '인증 실패');
  assert.equal(ui.verificationLabel({ skipped: true }, true).note, '등록된 Android 앱 없음');
});

test('review history labels use decision time, sample size and observed source without invented values', () => {
  assert.equal(ui.typicalReview({ sampleCount: 2, medianHours: 18 }), '');
  assert.equal(ui.typicalReview({ sampleCount: 4, medianHours: null }), '');
  const stats = { sampleCount: 12, medianHours: 22, minHours: 6, maxHours: 36, rejectionRate: 0.25, observedCount: 3 };
  assert.equal(ui.typicalReview(stats), '보통 22시간 (최근 12건 기준)');
  assert.equal(ui.typicalReview(stats, true), '이 플랫폼 중앙값 22시간 · 최근 12건 기준');
  assert.match(ui.reviewSummary(stats), /최근 10건 6시간~36시간 · 리젝 25% · 관측 기준 3건 포함/);
  assert.match(ui.reviewSummary({ sampleCount: 2 }), /표본 2건/);
  const cycle = { startedAt: '2026-12-01T00:00Z', approvedAt: '2026-12-01T06:30Z',
    endedAt: '2026-12-03T00:00Z', startedSource: 'observed', outcome: 'approved' };
  assert.deepEqual(ui.reviewRow(cycle), { label: '승인', tone: 'green', icon: 'check', duration: '6.5시간', source: '관측 기준' });
  assert.equal(ui.reviewRow({ ...cycle, startedSource: 'backfill' }).source, '관측 기준 · 역산');
  assert.equal(ui.reviewRow({ ...cycle, outcome: 'withdrawn' }).duration, '48시간');
  assert.equal(ui.reviewRow({ ...cycle, outcome: null, endedAt: null }).label, '승인 · 출시 대기');
  assert.equal(ui.reviewRow({ ...cycle, startedAt: 'bad' }).duration, '시간 미확인');
});

test('rejection guidance is state specific and the resume prompt requires a paused app and its own rejection', () => {
  for (const [storeState, text] of Object.entries({
    INVALID_BINARY: '빌드 문제 · 새 빌드 필요', METADATA_REJECTED: '메타데이터 수정 후 재제출',
    REJECTED: '심사 지침 위반 · 콘솔에서 사유 확인', UNRESOLVED_ISSUES: '미해결 이슈 · 콘솔에서 답변',
    DEVELOPER_REJECTED: '직접 철회함',
  })) {
    const app = { slot: 'REJECTED', storeState };
    assert.equal(ui.rejectionGuide(app), text);
    assert.equal(ui.displayState(app).tone, 'rejected');
  }
  const app = { id: 1, paused: true, slot: 'FREE' };
  const events = [{ kind: 'app_rejected_paused', appId: 1 }];
  assert.equal(ui.showResumeGuide(app, events), true);
  assert.equal(ui.showResumeGuide({ ...app, id: 2 }, events), false);
  assert.equal(ui.showResumeGuide({ ...app, paused: false }, events), false);
  assert.equal(ui.showResumeGuide({ ...app, slot: 'REJECTED' }, events), false);
  assert.equal(ui.showResumeGuide(app, null), false);
  assert.equal(ui.rejectionGuide(app), '');
});
