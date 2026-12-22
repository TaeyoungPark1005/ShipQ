// 메인 창과 메뉴바 팝오버가 함께 쓰는 화면 조각
// DOM은 createElement로만 만든다. 인라인 스타일, HTML 문자열 주입, 인라인 이벤트 속성은 쓰지 않는다(CSP)

import { t, catalogs } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const ICONS = {
  clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
  refresh: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'],
  refreshAll: ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
  power: ['M12 2v10', 'M18.4 6.6a9 9 0 1 1-12.77.04'],
  play: ['M6 3l14 9-14 9V3z'],
  plug: ['M12 22v-5', 'M9 8V2', 'M15 8V2', 'M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z'],
  alert: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  layers: ['m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z', 'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65', 'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65'],
  hourglass: ['M5 22h14', 'M5 2h14', 'M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22', 'M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2'],
  check: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'm9 12 2 2 4-4'],
  octx: ['M7.86 2h8.28L22 7.86v8.28L16.14 22H7.86L2 16.14V7.86L7.86 2z', 'm15 9-6 6', 'm9 9 6 6'],
  help: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'],
  list: ['M3 12h.01', 'M3 18h.01', 'M3 6h.01', 'M8 12h13', 'M8 18h13', 'M8 6h13'],
  zap: ['M13 2 3 14h9l-1 8 10-12h-9l1-8z'],
  hand: ['M18 11V6a2 2 0 0 0-4 0', 'M14 10V4a2 2 0 0 0-4 0v2', 'M10 10.5V6a2 2 0 0 0-4 0v8', 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'],
  chev: ['m9 18 6-6-6-6'],
  search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'm21 21-4.3-4.3'],
  pause: ['M6 4h4v16H6z', 'M14 4h4v16h-4z'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
  info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 16v-4', 'M12 8h.01'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  plus: ['M5 12h14', 'M12 5v14'],
  settings: ['M20 7h-9', 'M14 17H5', 'M17 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M7 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  xcircle: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'm15 9-6 6', 'm9 9 6 6'],
  send: ['m22 2-7 20-4-9-9-4Z', 'M22 2 11 13'],
  copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2'],
  code: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'],
  message: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  guide: ['M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z', 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'],
  window: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M2 9h20'],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
};

// 심사 경과 시간 (DOM 없이 쓰는 순수 함수. tests/grouping.test.ts가 검증한다)
// 0 → 1시간 미만, 1~23 → N시간째, 24 이상 → D일째 또는 D일 H시간째
export function formatReviewElapsed(hours) {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) return '';
  const whole = Math.floor(hours);
  if (whole < 1) return t('elapsed.underHour');
  if (whole < 24) return t('elapsed.hours', { hours: whole });
  const days = Math.floor(whole / 24);
  const rest = whole % 24;
  return rest ? t('elapsed.daysHours', { days, hours: rest }) : t('elapsed.days', { days });
}

// 목록·팝오버처럼 좁은 자리에 쓰는 짧은 표기: 하루가 넘으면 날짜만 쓴다
export function formatReviewElapsedShort(hours) {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 24) return formatReviewElapsed(hours);
  return t('elapsed.days', { days: Math.floor(hours / 24) });
}

export function pendingReleaseLabel(app) {
  const age = formatReviewElapsed(app?.pendingReleaseHours);
  return age ? t('pendingRelease', { age }) : '';
}

export function stallLabel(platform, limits) {
  const hours = platform === 'android' ? limits?.android ?? 72 : limits?.apple ?? 48;
  return t('stall.hours', { hours });
}

const CHECK_FAILURES = new Set([
  'notes_missing',
  'ASC_INVALID_NOTES', 'ASC_ITEM_NOT_AUTHORIZED', 'ASC_BUILD_NOT_ELIGIBLE', 'ASC_VERSION_NOT_EDITABLE', 'ASC_UNRELATED_DRAFT',
  'PLAY_INVALID_NOTES', 'PLAY_ITEM_NOT_AUTHORIZED', 'PLAY_MANUAL_PUBLISHING_UNVERIFIABLE', 'PLAY_BUILD_NOT_NEW',
]);

export function preflightMark(item) {
  if (item.preflightStatus === 'ok') return { icon: 'check', tone: 'green', title: t('preflight.ok') };
  if (item.preflightStatus === 'partial') return { icon: 'check', tone: 'gray', title: t('preflight.partial') };
  if (item.preflightStatus !== 'failed') return null;
  const code = item.preflightCode;
  const title = CHECK_FAILURES.has(code) ? t(`check.${code}`)
    : syncErrorCode(code) ? t(`syncError.${syncErrorCode(code)}`) : t('check.fallback');
  return { icon: 'alert', tone: 'amber', title };
}

export function verificationLabel(result, write) {
  if (!result) return null;
  if (result.skipped) return { label: t('verify.skipped'), tone: 'wait', note: t('verify.skippedNote') };
  const label = result.ok ? t('verify.ok') : t('verify.failed');
  const note = write ? t('verify.write') : t('verify.readonly');
  return { label, tone: result.ok ? 'ok' : 'failed', note: result.ok ? note : t('verify.note', { note }) };
}

function clockInZone(now, timeZone) {
  if (!timeZone) {
    const date = new Date(now);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(now));
  const value = type => parts.find(part => part.type === type)?.value ?? '00';
  return `${value('hour')}:${value('minute')}`;
}

export function quietNow(range, now = Date.now(), timeZone) {
  if (!range) return false;
  const clock = clockInZone(now, timeZone);
  const { start, end } = range;
  return start > end ? clock >= start || clock < end : clock >= start && clock < end;
}

// 심사 중이고 경과 시간이 있을 때만 값이 있다
export function reviewElapsed(app, limits) {
  if (app?.slot !== 'OCCUPIED' || app.reviewElapsedHours === null || app.reviewElapsedHours === undefined) return null;
  const text = formatReviewElapsed(app.reviewElapsedHours);
  if (!text) return null;
  return { text, short: formatReviewElapsedShort(app.reviewElapsedHours), stalled: app.stalled === true, stall: stallLabel(app.platform, limits) };
}

// 스토어 콘솔 바로 열기: 데스크톱 앱은 허용 도메인만 여는 IPC, 브라우저는 새 탭
export function consoleLabel(platform) {
  return platform === 'android' ? t('console.play') : t('console.asc');
}

export function openConsole(app) {
  if (typeof app?.consoleUrl !== 'string' || !app.consoleUrl) return;
  window.shipqDesktop?.openExternal ? window.shipqDesktop.openExternal(app.consoleUrl) : window.open(app.consoleUrl, '_blank', 'noopener,noreferrer');
}

// 플랫폼 미니 배지 글리프(채움)
const GLYPHS = {
  ios: { fill: true, d: ['M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.1 1-4 2.4-1.7 3-.4 7.3 1.2 9.7.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.1-.8s1.9.8 3.2.8c1.3 0 2.1-1.2 2.9-2.4.9-1.3 1.3-2.6 1.3-2.7 0 0-2.4-1-2.4-3.9zM14 5.5c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1.1.1 2.1-.6 2.8-1.4z'] },
  android: { fill: true, d: ['M6 10h12v7.5a1.5 1.5 0 0 1-1.5 1.5H16v2.5a1.5 1.5 0 0 1-3 0V19h-2v2.5a1.5 1.5 0 0 1-3 0V19h-.5A1.5 1.5 0 0 1 6 17.5zM6.2 9A6 6 0 0 1 9.4 4.2L8.3 2.6l.8-.5 1.2 1.7a6 6 0 0 1 3.4 0l1.2-1.7.8.5-1.1 1.6A6 6 0 0 1 17.8 9zM10 6.3a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4 0a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z'] },
  macos: { fill: false, d: ['M4.5 5h15A1.5 1.5 0 0 1 21 6.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 14.5v-8A1.5 1.5 0 0 1 4.5 5z', 'M8 20h8'] },
};

export const PLATFORM = { ios: 'iOS', macos: 'macOS', android: 'Android' };
export const SLOT = { FREE: 'slot.free', OCCUPIED: 'slot.occupied', REJECTED: 'slot.rejected', UNKNOWN: 'slot.unknown' };
export function slotLabel(slot) { return t(SLOT[slot] ?? 'slot.unknown'); }
const REJECTION_STATES = new Set(['INVALID_BINARY', 'METADATA_REJECTED', 'REJECTED', 'UNRESOLVED_ISSUES', 'DEVELOPER_REJECTED']);

export function rejectionGuide(app) {
  if (app.slot !== 'REJECTED') return '';
  return REJECTION_STATES.has(app.storeState) ? t(`rejection.${app.storeState}.long`) : t('rejection.fallback');
}

export function showResumeGuide(app, events) {
  return app.paused && app.slot !== 'REJECTED' && Boolean(events?.some(event =>
    event.appId === app.id && event.kind === 'app_rejected_paused'));
}

function hoursText(value) {
  return value < 1 ? t('hours.underHour') : t('hours.value', { hours: Number(value.toFixed(1)) });
}

export function typicalReview(stats, platform = false) {
  if (!Number.isFinite(stats?.medianHours) || stats.sampleCount < 3) return '';
  const hours = hoursText(stats.medianHours);
  return platform ? t('typical.platform', { hours, count: stats.sampleCount })
    : t('typical.short', { hours, count: stats.sampleCount });
}

export function reviewSummary(stats) {
  if (!typicalReview(stats)) return t('reviewStats.empty', { count: stats?.sampleCount ?? 0 });
  const source = stats.observedOnly ? t('reviewStats.observedOnly') : stats.observedCount ? t('reviewStats.observedIncluded', { count: stats.observedCount }) : '';
  const range = t('reviewStats.range', { count: Math.min(10, stats.sampleCount), min: hoursText(stats.minHours), max: hoursText(stats.maxHours) });
  return [typicalReview(stats), range, t('reviewStats.rejectionRate', { rate: Math.round(stats.rejectionRate * 100) }), source].filter(Boolean).join(' · ');
}

const OUTCOME_KEYS = { approved: 1, rejected: 1, withdrawn: 1, unknown: 1, ongoing: 1, pending: 1 };

export function reviewRow(cycle, now = Date.now()) {
  const state = cycle.outcome ?? (cycle.approvedAt ? 'pending' : 'ongoing');
  const key = OUTCOME_KEYS[state] ? state : 'unknown';
  const tone = { approved: 'green', rejected: 'red', withdrawn: 'gray', unknown: 'gray', ongoing: 'blue', pending: 'green' }[key];
  const icon = { approved: 'check', rejected: 'octx', withdrawn: 'xcircle', unknown: 'help', ongoing: 'hourglass', pending: 'check' }[key];
  const stop = cycle.outcome === 'rejected' || cycle.outcome === 'withdrawn' ? cycle.endedAt : cycle.approvedAt ?? cycle.endedAt;
  const hours = ((stop ? Date.parse(stop) : now) - Date.parse(cycle.startedAt)) / 3600000;
  const duration = Number.isFinite(hours) && hours >= 0 ? hoursText(hours) : t('reviewRow.durationUnknown');
  const source = cycle.startedSource === 'backfill' ? t('reviewRow.backfill') : cycle.startedSource === 'observed' ? t('reviewRow.observed') : '';
  return { label: t(`outcome.${key}`), tone, icon, duration, source };
}

export function displayState(app) {
  if (app?.slot === 'REJECTED') return { label: REJECTION_STATES.has(app.storeState) ? t(`rejection.${app.storeState}.short`) : t('slot.rejected.short'), tone: 'rejected' };
  if (app?.slot === 'UNKNOWN') return { label: t('state.unknown'), tone: 'unknown' };
  if (['WAITING_FOR_REVIEW', 'WAITING_FOR_EXPORT_COMPLIANCE'].includes(app?.storeState)) return { label: t('state.waiting'), tone: 'waiting' };
  if (app?.storeState === 'IN_REVIEW') return { label: t('state.review'), tone: 'review' };
  if (['PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE', 'APPROVED', 'ACCEPTED'].includes(app?.storeState)) return { label: t('state.pending'), tone: 'pending' };
  if (app?.storeState === 'PREPARE_FOR_SUBMISSION') return { label: t('state.preparing'), tone: 'free' };
  if (app?.slot === 'FREE') return { label: t('state.free'), tone: 'free' };
  return { label: t('state.review'), tone: 'review' };
}

export const SLOT_ICON = { FREE: 'check', OCCUPIED: 'hourglass', REJECTED: 'octx', UNKNOWN: 'help' };
export const SLOT_ORDER = { REJECTED: 0, UNKNOWN: 1, OCCUPIED: 2, FREE: 3 };

// 앱 목록 정렬 (DOM 없이 쓰는 순수 함수. 메인 창과 팝오버가 함께 쓰고 tests/grouping.test.ts가 검증한다)
// 'project': 같은 앱(프로젝트)의 iOS·macOS·Android를 한 묶음으로. 'status': 슬롯 상태 우선
export const SORT_MODES = ['project', 'status'];
export const PLATFORM_RANK = { ios: 0, macos: 1, android: 2 };
// 묶음끼리는 가장 시급한 슬롯 순서로 줄 세운다(리젝 → 심사 중 → 미확인 → 비어 있음)
export const GROUP_URGENCY = { REJECTED: 0, OCCUPIED: 1, UNKNOWN: 2, FREE: 3 };
const PLATFORM_SUFFIX = /-(ios|macos|android)$/i;
const collator = new Intl.Collator('ko', { sensitivity: 'base', numeric: true });

function rank(table, value) { return table[value] ?? 9; }
function folderName(repoPath) {
  return String(repoPath ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
}
function squash(value) { return String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); }

// 묶음 키: 슬러그에서 플랫폼 접미사를 뗀 값. 슬러그가 비면 저장소 폴더명
export function appGroupKey(app) {
  const slug = String(app?.slug ?? '').trim().replace(PLATFORM_SUFFIX, '').toLowerCase();
  return slug || squash(folderName(app?.repoPath)) || `app-${app?.id ?? '?'}`;
}

// 묶음 표시명: 저장소 폴더명이 키와 같으면(AlphaApp) 그 대소문자를 쓰고, 아니면 키를 단어 첫 글자만 키워 쓴다(lensdemo → Lensdemo)
export function appGroupLabel(key, members = []) {
  for (const app of members) {
    const folder = folderName(app?.repoPath);
    if (folder && squash(folder) === squash(key)) return folder;
  }
  return String(key).split(/[-_\s]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(' ') || String(key);
}

function byPlatformThenName(a, b) {
  return rank(PLATFORM_RANK, a.platform) - rank(PLATFORM_RANK, b.platform)
    || collator.compare(String(a.slug ?? ''), String(b.slug ?? '')) || (a.id ?? 0) - (b.id ?? 0);
}

// 앱별 묶음: [{ key, label, apps }] (묶음 안은 iOS → macOS → Android)
export function groupApps(list) {
  const groups = new Map();
  for (const app of list ?? []) {
    const key = appGroupKey(app);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(app);
  }
  return [...groups].map(([key, apps]) => {
    const sorted = [...apps].sort(byPlatformThenName);
    return { key, label: appGroupLabel(key, sorted), apps: sorted, urgency: Math.min(...sorted.map(app => rank(GROUP_URGENCY, app.slot))) };
  }).sort((a, b) => a.urgency - b.urgency || collator.compare(a.label, b.label) || collator.compare(a.key, b.key))
    .map(({ key, label, apps }) => ({ key, label, apps }));
}

// 상태별: 슬롯 상태(리젝 → 미확인 → 심사 중 → 비어 있음) → 이름순
export function sortAppsByStatus(list) {
  return [...(list ?? [])].sort((a, b) => rank(SLOT_ORDER, a.slot) - rank(SLOT_ORDER, b.slot)
    || collator.compare(String(a.slug ?? ''), String(b.slug ?? '')) || (a.id ?? 0) - (b.id ?? 0));
}

// 화면에 놓일 순서 그대로의 평평한 목록. 방향키 이동도 이 순서를 따른다
export function orderApps(list, mode = 'project') {
  return mode === 'status' ? sortAppsByStatus(list) : groupApps(list).flatMap(group => group.apps);
}

function svgShell(size, attrs) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true', class: 'icon', ...attrs })) {
    svg.setAttribute(key, String(value));
  }
  return svg;
}

function addPaths(svg, list) {
  for (const d of list) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function icon(name, size = 16, weight = 1.9) {
  const svg = svgShell(size, { fill: 'none', stroke: 'currentColor', 'stroke-width': weight, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  return addPaths(svg, ICONS[name] ?? []);
}

export function glyph(platform, size) {
  const g = GLYPHS[platform];
  if (!g) return null;
  const svg = svgShell(size, g.fill
    ? { fill: 'currentColor' }
    : { fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  return addPaths(svg, g.d);
}

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

// 앱 이름 첫 글자. 아이콘이 없을 때 이니셜 타일에 쓴다
function initial(app) {
  const name = String(app.slug ?? '').replace(/[^\p{L}\p{N}]/gu, '');
  return (name[0] ?? '?').toUpperCase();
}

// 아이콘이 없다고 확인된 앱은 다시 요청하지 않는다
const missingIcons = new Set();

// 실제 앱 아이콘 + 우하단 플랫폼 미니 배지. size는 css 클래스(ai-28, ai-34, ai-48)로 정한다
export function appTile(app, size) {
  const fallback = () => h('span', { class: `ai-mg ai-mg-${app.platform}`, 'aria-hidden': 'true', text: initial(app) });
  let face;
  if (missingIcons.has(app.id)) {
    face = fallback();
  } else {
    face = h('img', { class: 'ai-img', src: `/api/apps/${app.id}/icon`, alt: '', width: size, height: size, decoding: 'async', draggable: 'false' });
    face.addEventListener('error', () => {
      missingIcons.add(app.id);
      face.replaceWith(fallback());
    }, { once: true });
  }
  return h('span', { class: `ai ai-${size}` },
    face,
    h('span', { class: `ai-pf ai-pf-${app.platform}`, title: PLATFORM[app.platform] ?? app.platform }, glyph(app.platform, size >= 48 ? 12 : size >= 34 ? 10 : 8)));
}

const SYNC_ERROR_CODES = new Set(['AUTH', 'RATE_LIMIT', 'NETWORK', 'TIMEOUT', 'SERVER', 'NOT_FOUND', 'UNEXPECTED']);

export function syncErrorCode(error) {
  const code = typeof error === 'string' ? error.split(' ', 1)[0] : '';
  return SYNC_ERROR_CODES.has(code) ? code : '';
}

export function syncErrorDetails(error) {
  if (typeof error !== 'string') return {};
  const space = error.indexOf(' ');
  if (space < 0) return {};
  try {
    const value = JSON.parse(error.slice(space + 1));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(['keyPath', 'projectDomain', 'guidance']
      .filter(key => typeof value[key] === 'string' && value[key]).map(key => [key, value[key]]));
  } catch {
    return {};
  }
}

function syncErrorText(error) {
  const code = syncErrorCode(error);
  if (!code) return '';
  const label = t(`syncError.${code}`);
  const details = syncErrorDetails(error);
  // guidance는 DB에 저장된 한국어 자유 문장일 수 있다. 알려진 문장만 번역하고 나머지는 그대로 둔다
  const guidance = details.guidance === catalogs.ko['syncError.playGuidance'] || details.guidance === 'PLAY_AUTH_PERMISSION' ? t('syncError.playGuidance') : details.guidance;
  const extra = [
    details.keyPath ? t('syncError.keyPath', { path: details.keyPath }) : '',
    details.projectDomain ? t('syncError.projectDomain', { domain: details.projectDomain }) : '',
    guidance ?? '',
  ].filter(Boolean);
  return [label, ...extra].join(' · ');
}

export function syncWarning(code) {
  const match = /^(?:ASC_SYNC_UNAVAILABLE|PLAY_LIFECYCLE_UNAVAILABLE):([A-Z_]+(?:\s+.+)?)$/.exec(code);
  return match ? syncErrorText(match[1]) || t('syncError.UNEXPECTED') : '';
}

export function lastCheck(sync, now = Date.now()) {
  if (!sync?.lastOkAt) return sync?.failCount ? t('lastCheck.never') : t('lastCheck.pending');
  const minutes = Math.floor((now - Date.parse(sync.lastOkAt)) / 60000);
  const age = minutes < 1 ? t('time.justNow') : minutes < 60 ? t('time.minutesAgo', { minutes })
    : minutes < 1440 ? t('time.hoursAgo', { hours: Math.floor(minutes / 60) }) : t('time.daysAgo', { days: Math.floor(minutes / 1440) });
  return t('lastCheck.age', { age });
}

export function syncMessage(sync, now = Date.now()) {
  if (!sync || (sync.lastOkAt && !sync.stale && !sync.error)) return '';
  const code = syncErrorCode(sync.error);
  const error = code ? t(`syncError.${code}`) : '';
  return [lastCheck(sync, now), error].filter(Boolean).join(' · ');
}

export function oldestSuccess(apps) {
  return apps.reduce((oldest, app) => {
    const at = app.sync?.lastOkAt;
    return at && (!oldest || Date.parse(at) < Date.parse(oldest)) ? at : oldest;
  }, null);
}

export function lockNotice(previous, lock) {
  if (!lock?.held || lock.alive !== false || previous?.alive !== false || !previous.held ||
      previous.pid !== lock.pid || lock.ageSeconds < previous.ageSeconds) return '';
  const age = lock.ageSeconds > 86400 ? t('lockNotice.age', { hours: Math.floor(lock.ageSeconds / 3600) }) : '';
  return t('lockNotice') + age;
}

const BLOCKER_CODES = new Set([
  'global_paused', 'app_paused', 'slot_occupied', 'slot_rejected', 'slot_unknown',
  'active_submission', 'head_unapproved', 'no_approved_item', 'notes_missing',
  'auto_submit_off', 'write_approval_missing', 'preflight_failed', 'play_manual_unsupported',
]);

export function nextSubmission(app, version) {
  const reasons = (app.next?.blockers ?? []).map(code => BLOCKER_CODES.has(code) ? t(`blocker.${code}`) : t('blocker.fallback'));
  const first = reasons[0] ?? (app.autoSubmit ? t('nextSubmission.auto') : t('nextSubmission.manual'));
  return { text: version ? t('nextSubmission.version', { version, first }) : first, title: reasons.join(' · ') || first };
}
