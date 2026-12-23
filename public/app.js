// 스토어 심사 관제판 (조회 전용, 2단 마스터-디테일)
// 앱 등록·큐 관리·제출은 에이전트(MCP)와 CLI가 맡는다. 이 화면은 조회, 동기화, 전체 일시정지만 한다
// 왼쪽 목록에서 앱을 고르면 오른쪽 상세가 화면 전환 없이 바뀐다
// 모든 화면 값은 /api/* 응답에서만 만든다. 인라인 스타일과 외부 리소스는 쓰지 않는다(CSP)

import { runConfetti } from './celebration.js';
import { appVersion, describeEvent, groupByDay, localClock, reviewEvents, stripUuid, timelineEvents } from './timeline.js';
import { rejectionGuide, showResumeGuide, reviewRow, reviewSummary, typicalReview, pendingReleaseLabel, preflightMark, verificationLabel, quietNow, lastCheck, lockNotice, nextSubmission, syncMessage, syncWarning, syncErrorCode, PLATFORM, SLOT_ICON, SORT_MODES, displayState, appTile, consoleLabel, glyph, groupApps, h, icon, openConsole, orderApps, reviewElapsed } from './ui.js';
import { t, setLanguage, getLanguage, pickLanguage, dateLocale } from './i18n.js';
import { mcpJson, mcpToml, mcpShellCommand as shellCommandFor } from './mcp-config.js';

const $ = selector => document.querySelector(selector);

// 표시 문구
const PLATFORM_SHORT = { ios: 'iOS', macos: 'macOS', android: 'AND' };
const RELEASE = { AFTER_APPROVAL: 'release.AFTER_APPROVAL', MANUAL: 'release.MANUAL' };
const RELEASE_SHORT = { AFTER_APPROVAL: 'releaseShort.AFTER_APPROVAL', MANUAL: 'releaseShort.MANUAL' };
const RELEASE_ICON = { AFTER_APPROVAL: 'zap', MANUAL: 'hand' };
const QUEUE_STATUS = {
  queued: ['queue.queued', 'tone-muted'],
  submitting: ['queue.submitting', 'tone-accent'],
  submitted: ['queue.submitted', 'tone-blue'],
  uncertain: ['queue.uncertain', 'tone-amber'],
  complete: ['queue.complete', 'tone-green'],
  rejected: ['queue.rejected', 'tone-red'],
  cancelled: ['queue.cancelled', 'tone-gray'],
};
const ACTIVE_STATUSES = ['submitting', 'submitted', 'uncertain'];
const DONE_STATUSES = ['complete', 'cancelled', 'rejected'];
const MODE = { sync: 'mode.sync', 'dry-run': 'mode.dry-run', live: 'mode.live' };
const RESULT = {
  ok: ['result.ok', 'is-ok'],
  warning: ['result.warning', 'is-warn'],
  busy: ['result.busy', 'is-warn'],
  failed: ['result.failed', 'is-bad'],
};
const WARNING_CODES = [
  'provider_sync_failed', 'provider_slot_unknown', 'rejection_notification_failed', 'write_approval_missing',
  'provider_submit_uncertain', 'provider_submit_preflight_failed', 'unrecognized_adapter_warning', 'macos_notification_failed',
  'PLAY_LIFECYCLE_UNAVAILABLE', 'ASC_SYNC_UNAVAILABLE', 'PLAY_EDIT_HAS_PENDING_RELEASE', 'PLAY_EDIT_TRACKS_UNAVAILABLE',
  'PLAY_SUBMISSION_UNVERIFIED', 'ASC_SUBMISSION_UNVERIFIED',
  'webhook_invalid', 'slack_webhook_invalid', 'discord_webhook_invalid', 'slack_notification_failed', 'discord_notification_failed',
];
// describeEvent에 넘길 경고 문구표는 렌더 때마다 현재 언어로 새로 만든다
function warningLabels() {
  return Object.fromEntries(WARNING_CODES.map(code => [code, t(`warning.${code}`)]));
}
function warningText(code) {
  return WARNING_CODES.includes(code) ? t(`warning.${code}`) : '';
}
// 시작 가이드: 스토어 API 키 상태(/api/setup)와 에이전트에 붙여넣는 문구·설정. 등록·대기열은 에이전트가 맡는다
// 설정 값은 /api/setup의 mcp.command·args·env를 쓰고, 프롬프트 표시는 displayCommand·displayPath를 쓴다. 받기 전에는 자리표시 경로를 보여 준다
const MCP_ENTRY_PLACEHOLDER = '<shipq>/dist/mcp/index.js';
const setupPrompt = command => t('prompt.setup', { command });
function mcpRuntime() {
  const mcp = state.setup?.mcp ?? {};
  return {
    command: typeof mcp.command === 'string' && mcp.command ? mcp.command : 'node',
    args: Array.isArray(mcp.args) && mcp.args.length ? mcp.args.map(String) : [mcpEntry()],
    env: mcp.env && typeof mcp.env === 'object' && !Array.isArray(mcp.env) ? mcp.env : {},
  };
}
function mcpShellCommand() {
  return shellCommandFor(mcpRuntime(), {
    command: state.setup?.mcp?.displayCommand,
    path: state.setup?.mcp?.displayPath,
  });
}
function mcpBlocked() {
  return state.setup?.mcp?.blockedReason;
}
const ASC_PROMPT = () => t('prompt.asc');
const PLAY_PROMPT = () => t('prompt.play');
const MCP_PROMPT_KEYS = ['discover', 'sync', 'queueNext', 'checkSubmit', 'webhook', 'autoSubmit'];
const MCP_PROMPTS = () => MCP_PROMPT_KEYS.map(key => [t(`mcp.${key}.title`), t(`mcp.${key}.body`)]);
const MCP_CONFIGS = () => [
  ['json', 'JSON', t('guide.jsonTab'), () => mcpJson(mcpRuntime())],
  ['toml', 'Codex TOML', 'Codex config.toml', () => mcpToml(mcpRuntime())],
];
const SOURCE = {
  shipq: 'source.shipq',
  blitz: 'source.blitz',
  env: 'source.env',
  config: 'source.config',
  appfile: 'source.appfile',
  app: 'source.app',
};
const COPY_FEEDBACK_MS = 1500;
const FILTERS = () => [['all', t('filter.all')], ['ios', 'iOS'], ['macos', 'macOS'], ['android', 'Android'], ['log', t('filter.log')]];
const NOTIFICATION_SOUNDS = () => [['none', t('sound.off')], ['Glass', 'Glass'], ['Hero', 'Hero'], ['Funk', 'Funk'], ['Ping', 'Ping'], ['Purr', 'Purr']];
const NOTIFICATION_EFFECTS = () => [['none', t('sound.off')], ['window', t('effect.window')], ['fullscreen', t('effect.fullscreen')]];
const FEED_LIMIT = 30;
// 목록 정렬: 앱별(같은 앱의 iOS·macOS·Android 묶음, 기본) 또는 상태별. 선택은 이 기기에 기억한다
const SORTS = () => [['project', t('sort.project'), t('sort.projectHint')], ['status', t('sort.status'), t('sort.statusHint')]];
const SORT_KEY = 'shipq.sidebarSort';
function savedSort() {
  try {
    const value = localStorage.getItem(SORT_KEY);
    return SORT_MODES.includes(value) ? value : 'project';
  } catch {
    return 'project';
  }
}

// 상태
const state = {
  overview: null,
  events: [],
  notificationEvents: null,
  detail: null,
  filter: 'all', // 'all' | 'ios' | 'macos' | 'android' | 'log'
  selected: null, // 앱 id
  query: '',
  eventFilter: 'review',
  verification: null,
  feedOpen: false,
  view: 'app', // 'app'(앱 상세·기록) | 'guide'(시작 가이드)
  autoGuide: true, // 앱이 0개면 시작 가이드를 자동으로 연다. 사용자가 직접 화면을 고르면 끈다
  setup: null, // GET /api/setup 결과
  mcpConfig: 'json',
  sort: savedSort(), // 'project'(앱별) | 'status'(상태별)
};

// API
class ApiError extends Error {
  constructor(message, offline = false) {
    super(message);
    this.offline = offline;
  }
}

function friendly(message, status) {
  if (typeof message !== 'string' || !message.trim()) return t('error.http', { status });
  return message.trim().replace(/[.。]\s*$/, '');
}

async function api(method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError(t('error.offline'), true);
  }
  const text = response.status === 204 ? '' : await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (response.status === 429) throw new ApiError(t('error.retry'));
  if (!response.ok) throw new ApiError(friendly(data?.error, response.status));
  return data;
}

// 토스트
function toast(title, kind = 'ok', text = '') {
  const iconName = kind === 'error' ? 'alert' : kind === 'warn' ? 'info' : 'check';
  const close = () => node.remove();
  const node = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    icon(iconName),
    h('div', { class: 'toast-body' }, h('div', { class: 'toast-title', text: title }), text ? h('div', { class: 'toast-text', text }) : null),
    h('button', { type: 'button', class: 'ib', 'aria-label': t('toast.dismiss'), onclick: close }, icon('x', 14)));
  $('#toasts').append(node);
  setTimeout(close, kind === 'error' ? 9000 : 4000);
}

// 버튼 실행 래퍼: 실패는 반드시 토스트로 알린다
async function run(button, task, success) {
  if (button) {
    button.disabled = true;
    button.classList.add('is-busy');
  }
  try {
    const result = await task();
    const message = typeof success === 'function' ? success(result) : success;
    if (message) toast(message);
    await load();
    return result;
  } catch (error) {
    toast(error instanceof ApiError ? error.message : t('error.unknown'), 'error');
    return undefined;
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove('is-busy');
    }
  }
}

// 데이터 로드
let loading = null;
let lastLoadError = '';
let lockSample = null;
async function load() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const [overview, events, notices] = await Promise.all([
        api('GET', '/api/overview'), api('GET', '/api/events'),
        state.filter === 'log' ? api('GET', '/api/notifications').catch(() => null) : null,
      ]);
      const lock = overview.worker?.lock;
      // 일반 갱신은 15초지만 죽은 락은 30초 간격으로 재확인한다
      const now = Date.now();
      const sameLock = lockNotice(lockSample?.lock, lock);
      if (!sameLock) lockSample = lock?.held && lock.alive === false ? { lock, at: now } : null;
      const notice = sameLock && now - lockSample.at >= 30_000 ? sameLock : '';
      $('#lock-banner').hidden = !notice;
      $('#lock-message').textContent = notice;
      $('#lock-message').title = notice ? `PID ${lock.pid}` : '';
      $('#stale-banner').hidden = !overview.apps.length || !overview.apps.every(app => app.sync?.stale);
      const lang = pickLanguage(overview.desktop?.language ?? 'system', navigator.language);
      if (lang !== getLanguage()) {
        applyLanguageValue(lang);
        guidePanel = null;
        state.detail = null;
      }
      state.overview = overview;
      state.events = Array.isArray(events) ? events : [];
      state.notificationEvents = Array.isArray(notices)
        ? notices.map(({ at, appId, kind }) => ({ at, appId, kind: 'notified', detail: kind })) : null;
      // 앱이 0개면 빈 화면 대신 시작 가이드, 에이전트가 첫 앱을 등록하면 그 앱 상세로 넘어간다
      if (state.autoGuide) state.view = apps().length ? 'app' : 'guide';
      $('#conn-banner').hidden = true;
      lastLoadError = '';
      render();
    } catch (error) {
      const message = error instanceof ApiError ? error.message : t('error.loadFailed');
      lockSample = null;
      $('#stale-banner').hidden = true;
      $('#lock-banner').hidden = true;
      $('#conn-text').textContent = message;
      $('#conn-banner').hidden = false;
      if (!(error instanceof ApiError && error.offline) && message !== lastLoadError) toast(t('error.loadToast'), 'error', message);
      lastLoadError = message;
      if (!state.overview) renderUnavailable();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// 선택이 바뀌거나 새 개요가 오면 이전 요청의 응답을 버린다
async function loadDetail(app) {
  const previous = state.detail;
  if (previous?.id === app.id && previous.overview === state.overview) return;
  const same = previous?.id === app.id;
  const detail = state.detail = { id: app.id, overview: state.overview,
    events: same ? previous.events : null, reviews: same ? previous.reviews : null };
  const [events, reviews] = await Promise.allSettled([
    api('GET', `/api/apps/${app.id}/events`),
    api('GET', `/api/apps/${app.id}/reviews`),
  ]);
  if (events.status === 'fulfilled') detail.events = events.value;
  else detail.failed = true;
  if (reviews.status === 'fulfilled') detail.reviews = reviews.value;
  else detail.reviewsFailed = true;
  if (state.detail === detail && state.view === 'app' && currentApp()?.id === app.id) renderBody(app);
}

// 스토어 키·MCP 상태. 실패해도 관제판은 그대로 두고 가이드만 '확인 못 함'으로 둔다
async function loadSetup() {
  try {
    state.setup = await api('GET', '/api/setup');
  } catch {
    state.setup = state.setup ?? { failed: true };
  }
  updateGuide();
  renderGuideButton();
}

// 데이터 도우미
function relTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 45) return t('time.justNow');
  if (seconds < 3600) return t('time.minutesAgo', { minutes: Math.max(1, Math.round(seconds / 60)) });
  if (seconds < 86400) return t('time.hoursAgo', { hours: Math.round(seconds / 3600) });
  return date.toLocaleString(dateLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function fullTime(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString(dateLocale());
}
function apps() { return state.overview?.apps ?? []; }
function queue() { return state.overview?.queue ?? []; }
function appById(id) { return apps().find(app => app.id === id); }
function matchesQuery(app) {
  const query = state.query.trim().toLowerCase();
  return !query || [app.slug, app.bundleId].some(value => String(value ?? '').toLowerCase().includes(query));
}
function matchesFilter(app) {
  return !PLATFORM[state.filter] || app.platform === state.filter;
}
function filteredApps() { return apps().filter(app => matchesFilter(app) && matchesQuery(app)); }
// 화면에 놓인 순서 그대로. 방향키 이동과 첫 앱 선택이 이 순서를 따른다
function listedApps() { return orderApps(filteredApps(), state.sort); }
function queuedOf(appId) {
  return queue().filter(item => item.appId === appId && item.status === 'queued')
    .sort((a, b) => a.position - b.position || a.id - b.id);
}
function activeOf(appId) {
  return queue().find(item => item.appId === appId && ACTIVE_STATUSES.includes(item.status));
}
function lastRejectedOf(appId) {
  return queue().filter(item => item.appId === appId && item.status === 'rejected').sort((a, b) => b.id - a.id)[0];
}
function queueItem(id) { return queue().find(item => item.id === id); }

// 오른쪽에 보일 앱: 고른 앱이 목록에 있으면 그 앱, 없으면 목록 첫 앱
function currentApp() {
  if (state.filter === 'log') return undefined;
  const list = listedApps();
  const app = list.find(entry => entry.id === state.selected) ?? list[0];
  if (app) state.selected = app.id;
  return app;
}

// 앱 선택: 목록 클릭, 방향키, 메뉴바 팝오버(shipq:select-app)가 모두 이 함수를 쓴다
function selectApp(id) {
  if (!Number.isSafeInteger(id) || id < 1) return;
  state.selected = id;
  const app = appById(id);
  if (state.filter === 'log' || (app && !matchesFilter(app))) state.filter = 'all';
  if (app && !matchesQuery(app)) {
    state.query = '';
    $('#app-search').value = '';
  }
  state.view = 'app';
  state.autoGuide = false;
  if (!state.overview) return;
  state.feedOpen = false;
  render();
  $('#body').scrollTop = 0;
  document.querySelector('.lrow[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
}

function setSort(value) {
  if (!SORT_MODES.includes(value) || state.sort === value) return;
  state.sort = value;
  try { localStorage.setItem(SORT_KEY, value); } catch { /* 저장 못 해도 이번 창에서는 바뀐다 */ }
  if (state.overview) renderSide(state.view === 'app' ? currentApp() : undefined);
  else renderSortToggle();
}

function setFilter(value) {
  state.filter = value;
  if (value === 'log') void load();
  state.view = 'app';
  state.autoGuide = false;
  state.feedOpen = false;
  render();
  $('#body').scrollTop = 0;
}

// 조각
// 제목에 색을 입히는 핵심 심사 사건. 관리 기록은 아이콘에만 색을 둔다
const REVIEW_KINDS = new Set(['slot_changed', 'app_rejected_paused', 'submission_reconciled', 'submit_started', 'submit_confirmed', 'submit_uncertain']);

function statusPill(app) {
  const state = displayState(app);
  // 사이드바는 좁으므로 긴 대기 배지만 짧게 쓴다. 전체 표현은 title/aria-label에 남긴다
  const short = ['WAITING_FOR_REVIEW', 'WAITING_FOR_EXPORT_COMPLIANCE'].includes(app?.storeState);
  return h('span', { class: `pill c-${state.tone}`, ...(short ? { title: state.label, 'aria-label': state.label } : {}) },
    h('span', { class: `dot${app.slot === 'OCCUPIED' ? ' live' : ''}`, 'aria-hidden': 'true' }),
    short ? t('state.waiting.short') : state.label);
}

// 심사 경과: 평소엔 흐린 글자, 정체면 주황 지연 칩(앱 이름 자리를 지키려 경고 아이콘 + 날짜만 쓴다)
function elapsedMark(elapsed) {
  if (!elapsed) return null;
  return elapsed.stalled
    ? h('span', { class: 'el is-stalled', title: `${elapsed.stall} · ${elapsed.text}`, 'aria-label': t('elapsed.stalledAria', { short: elapsed.short }) }, icon('alert', 11, 2.4), elapsed.short)
    : h('span', { class: 'el', title: t('review.elapsedTitle', { text: elapsed.text }), text: elapsed.short });
}

function pausedMark(app) {
  return app.paused ? h('span', { class: 'paused tone-amber', title: t('app.paused'), 'aria-label': t('app.paused'), role: 'img' }, icon('pause', 12, 2.2)) : null;
}

// 심사 타임라인: 앱 상세 기록과 기록 필터가 같은 함수를 쓴다
function timelineRow(event, withApp) {
  const view = describeEvent(event, { warning: warningLabels(), queueItem });
  const app = withApp && event.appId ? appById(event.appId) : undefined;
  return h('li', { class: 'tl-i' },
    h('span', { class: `tl-ic ${view.tone}`, 'aria-hidden': 'true' }, icon(view.icon, 13, 2.3)),
    h('span', { class: 'tl-t' },
      h('b', { class: REVIEW_KINDS.has(event.kind) ? view.tone : null, text: view.title }),
      app ? h('span', { class: 'app' }, h('span', { class: `pfx pf-${app.platform}`, text: PLATFORM_SHORT[app.platform] ?? app.platform }), app.slug) : null,
      view.detail ? h('span', { class: 'x', title: view.detailTitle || null, text: view.detail }) : null),
    h('time', { class: 'tl-tm', datetime: event.at, title: fullTime(event.at), text: localClock(event.at) }));
}

function timelineSection({ appId, withApp = false } = {}) {
  const query = state.query.trim();
  const detail = appId === undefined ? null : state.detail;
  const base = detail ? detail.events ?? [] : state.events.filter(event =>
    !query || (event.appId && matchesQuery(appById(event.appId) ?? {})));
  const review = timelineEvents(base, 'review');
  const all = timelineEvents(base, 'all');
  const notificationBase = withApp && state.notificationEvents
    ? state.notificationEvents.filter(event => !query || matchesQuery(appById(event.appId) ?? {})) : base;
  const notifications = timelineEvents(notificationBase, 'notifications');
  const list = { review, notifications, all }[state.eventFilter];
  const shown = state.feedOpen ? list : list.slice(0, FEED_LIMIT);
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': t('tl.filter') },
    [['review', t('tl.review'), review.length, t('tl.reviewHint')], ['notifications', t('tl.notifications'), notifications.length, t('tl.notificationsHint')], ['all', t('tl.all'), all.length, t('tl.allHint')]].map(([value, label, count, hint]) => h('button', {
      type: 'button',
      title: hint,
      'aria-pressed': String(state.eventFilter === value),
      onclick: () => { state.eventFilter = value; state.feedOpen = false; renderBody(); },
    }, label, h('span', { class: 'n', text: String(count) }))));
  const days = groupByDay(shown);
  const rows = days.length
    ? days.map(day => h('div', { class: 'tl-day' },
      h('div', { class: 'tl-date', text: day.label }),
      h('ol', { class: 'tl' }, day.entries.map(event => timelineRow(event, withApp)))))
    : h('div', { class: 'none', text: { review: t('tl.emptyReview'), notifications: t('tl.emptyNotifications'), all: t('tl.emptyAll') }[state.eventFilter] });
  const more = list.length > FEED_LIMIT ? h('button', {
    type: 'button',
    class: 'more',
    'aria-expanded': String(state.feedOpen),
    onclick: () => { state.feedOpen = !state.feedOpen; renderBody(); },
  }, state.feedOpen ? t('tl.collapse') : t('tl.older', { count: list.length - FEED_LIMIT })) : null;
  return h('section', { class: 'sec', 'aria-label': t('tl.history') },
    h('div', { class: 'sec-h' }, h('h2', {}, icon('activity', 14), withApp ? t('tl.appHistory') : t('tl.history')), h('span', { class: 'sp' }), seg),
    detail?.failed ? h('div', { class: 'none', role: 'status', text: t('tl.loadFailed') }) : null,
    detail && !detail.events ? (detail.failed ? null : h('div', { class: 'none', text: t('tl.loading') })) : rows, more);
}

// 렌더
function render() {
  const app = state.view === 'app' ? currentApp() : undefined;
  renderSide(app);
  renderHead(app);
  renderBody(app);
}

function renderUnavailable() {
  const body = $('#body');
  body.setAttribute('aria-busy', 'false');
  body.replaceChildren(h('div', { class: 'dbody' }, h('div', { class: 'empty' }, icon('plug', 20), h('b', { text: t('unavailable.title') }),
    h('span', { text: t('unavailable.sub') }))));
  $('#worker-status').textContent = t('conn.offline');
  $('#worker-dot').className = 'dot is-bad';
}

function renderSide(current) {
  const list = apps();
  const counts = { all: list.length, ios: 0, macos: 0, android: 0, log: reviewEvents(state.events).length };
  for (const app of list) counts[app.platform] = (counts[app.platform] ?? 0) + 1;
  renderGuideButton();
  $('#scope-nav').replaceChildren(...FILTERS().map(([value, label]) => h('button', {
    type: 'button',
    class: 'chip',
    'aria-pressed': String(state.view === 'app' && state.filter === value),
    title: value === 'log' ? t('chip.logTitle', { count: counts.log }) : t('chip.appCount', { count: counts[value] ?? 0 }),
    onclick: () => setFilter(value),
  }, value === 'log' ? icon('activity', 12, 2.2) : null, label)));

  renderSortToggle();
  const nav = $('#app-nav');
  const visible = listedApps();
  if (!list.length || !visible.length) {
    nav.replaceChildren(h('div', { class: 'nav-empty', text: list.length ? t('search.empty') : t('apps.empty') }));
    return;
  }
  const row = app => {
    const version = appVersion(app.version, app.build);
    const waiting = queuedOf(app.id).length;
    const pending = pendingReleaseLabel(app);
    const elapsed = pending ? null : reviewElapsed(app, state.overview.notifications?.stallHours);
    return h('button', {
      type: 'button',
      class: 'lrow',
      'aria-current': String(current?.id === app.id),
      title: [app.slug, pending || displayState(app).label, elapsed?.text, elapsed?.stalled ? elapsed.stall : null].filter(Boolean).join(' · '),
      onclick: () => selectApp(app.id),
    },
    appTile(app, 34),
    h('span', { class: 'lt' },
      h('span', { class: 'nm' }, h('span', { class: 'nm-t', text: app.slug }), pausedMark(app)),
      h('span', { class: 'sub', title: version.title || null, text: version.text || PLATFORM[app.platform] || app.platform })),
    h('span', { class: 'lr' },
      h('span', { class: 'sync-marks' },
        app.sync?.stale ? h('span', { role: 'img', title: lastCheck(app.sync), 'aria-label': lastCheck(app.sync) }, icon('clock', 13)) : null,
        ['AUTH', 'NOT_FOUND'].includes(syncErrorCode(app.sync?.error)) ? h('span', { class: 'tone-amber', role: 'img',
          title: syncMessage(app.sync), 'aria-label': syncMessage(app.sync) }, icon('alert', 14)) : null,
        statusPill(app)),
      h('span', { class: 'lr-m' },
        elapsedMark(elapsed),
        h('span', { class: `q${waiting ? '' : ' is-zero'}`, text: t('sidebar.queued', { count: waiting }) }))));
  };
  if (state.sort === 'status') {
    nav.replaceChildren(...visible.map(row));
    return;
  }
  // 앱별: 플랫폼 필터를 켜면 묶음마다 1개뿐이라 소제목을 빼고 순서만 앱별로 둔다
  const groups = groupApps(visible);
  const headed = !PLATFORM[state.filter];
  nav.replaceChildren(...groups.map(group => h('div', { class: `lgrp${headed ? '' : ' is-flat'}`, role: 'group', 'aria-label': group.label },
    headed ? h('div', { class: 'lgrp-h', 'aria-hidden': 'true' },
      h('span', { class: 'lgrp-t', text: group.label, title: group.label }),
      h('span', { class: 'lgrp-n', text: String(group.apps.length) })) : null,
    group.apps.map(row))));
}

// 시작 가이드 버튼: 스토어 키가 하나라도 미설정이면 주황 점을 단다
function renderGuideButton() {
  const settingsBtn = $('#btn-settings');
  if (settingsBtn) settingsBtn.setAttribute('aria-pressed', String(state.view === 'settings'));
  const button = $('#btn-guide');
  const setup = state.setup;
  const pending = Boolean(setup && !setup.failed && (!setup.asc?.configured || !setup.play?.configured || !setup.mcp?.built || setup.play?.warnings?.length));
  button.setAttribute('aria-pressed', String(state.view === 'guide'));
  button.title = pending ? t('guide.buttonPending') : t('guide.buttonDone');
  $('#guide-dot').hidden = !pending;
}

function renderSortToggle() {
  $('#sort-seg').replaceChildren(...SORTS().map(([value, label, hint]) => h('button', {
    type: 'button',
    title: hint,
    'aria-pressed': String(state.sort === value),
    onclick: () => setSort(value),
  }, label)));
}

function renderHead(app) {
  const { worker, globalPaused } = state.overview;
  const id = $('#dh-id');
  if (state.view === 'settings') {
    id.replaceChildren(h('span', { class: 'dh-ic', 'aria-hidden': 'true' }, icon('settings', 22, 2)), h('div', { class: 'dh-t' },
      h('div', { class: 'dh-r1' }, h('h1', { text: t('head.settings') })),
      h('div', { class: 'dh-r2' }, h('span', { class: 'pfn wrapping', text: window.shipqDesktop ? t('head.settingsDesktop') : t('head.settingsWeb') }))));
  } else if (state.view === 'guide') {
    id.replaceChildren(h('span', { class: 'dh-ic', 'aria-hidden': 'true' }, icon('guide', 22, 2)), h('div', { class: 'dh-t' },
      h('div', { class: 'dh-r1' }, h('h1', { text: t('head.guide') })),
      h('div', { class: 'dh-r2' }, h('span', { class: 'pfn wrapping', text: t('head.guideSub') }))));
  } else if (app) {
    const version = appVersion(app.version, app.build);
    id.replaceChildren(appTile(app, 48), h('div', { class: 'dh-t' },
      h('div', { class: 'dh-r1' },
        h('h1', { text: app.slug, title: app.slug }),
        version.text ? h('span', { class: 'vb', title: version.title || null, text: version.text }) : null,
        pausedMark(app)),
      h('div', { class: 'dh-r2' },
        h('span', { class: 'pfn', text: PLATFORM[app.platform] ?? app.platform }),
        h('code', { class: 'mono', text: app.bundleId, title: app.bundleId }))));
  } else if (state.filter === 'log') {
    id.replaceChildren(h('span', { class: 'dh-ic', 'aria-hidden': 'true' }, icon('activity', 22, 2)), h('div', { class: 'dh-t' },
      h('div', { class: 'dh-r1' }, h('h1', { text: t('head.log') })),
      h('div', { class: 'dh-r2' }, h('span', { class: 'pfn', text: t('head.logSub', { count: apps().length }) }))));
  } else {
    id.replaceChildren(h('div', { class: 'dh-t' }, h('div', { class: 'dh-r1' }, h('h1', { text: apps().length ? t('search.empty') : t('apps.empty') }))));
  }

  const consoleButton = $('#btn-console');
  consoleButton.hidden = !app?.consoleUrl;
  if (app?.consoleUrl) {
    const label = consoleLabel(app.platform);
    consoleButton.setAttribute('aria-label', label);
    consoleButton.title = label;
  }

  const appSync = $('#btn-sync-app');
  appSync.hidden = !app;
  if (app) {
    appSync.setAttribute('aria-label', t('sync.app', { slug: app.slug }));
    appSync.title = t('sync.app', { slug: app.slug });
  }

  const status = $('#worker-status');
  const dot = $('#worker-dot');
  if (worker?.lastTickAt) {
    const mode = worker.mode === 'sync' || !worker.mode ? '' : `${MODE[worker.mode] ? t(MODE[worker.mode]) : worker.mode} `;
    const [labelKey, tone] = RESULT[worker.result] ?? [null, 'is-none'];
    const label = labelKey ? t(labelKey) : worker.result ?? t('result.none');
    status.textContent = t('syncedAt', { age: relTime(worker.lastTickAt) });
    $('#sync-state').title = `${mode}${label} · ${fullTime(worker.lastTickAt)}`;
    dot.className = `dot ${tone}`;
  } else {
    status.textContent = t('sync.none');
    $('#sync-state').title = '';
    dot.className = 'dot is-none';
  }

  const kill = $('#btn-kill');
  kill.setAttribute('aria-checked', String(Boolean(globalPaused)));
  kill.title = globalPaused ? t('pause.onTitle') : t('pause.offTitle');
  $('#pause-banner').hidden = !globalPaused;
}

function renderBody(app = state.view === 'app' ? currentApp() : undefined) {
  const body = $('#body');
  body.setAttribute('aria-busy', 'false');
  if (state.view === 'settings') {
    body.replaceChildren(settingsView());
    return;
  }
  if (state.view === 'guide') {
    // 15초 새로고침에도 탭과 복사 표시가 유지되도록 한 번 만든 패널을 그대로 둔다
    guidePanel ??= guideView();
    if (body.firstChild !== guidePanel || body.childNodes.length !== 1) body.replaceChildren(guidePanel);
    updateGuide();
    return;
  }
  if (state.filter === 'log') {
    body.replaceChildren(h('div', { class: 'dbody' }, eventFeed()));
    return;
  }
  if (app) {
    void loadDetail(app);
    body.replaceChildren(...detailView(app));
    return;
  }
  body.replaceChildren(h('div', { class: 'dbody' }, apps().length
    ? h('div', { class: 'empty' }, icon('search', 20), h('b', { text: t('search.empty') }))
    : h('div', { class: 'empty' }, icon('inbox', 20), h('b', { text: t('apps.empty') }),
      h('button', { type: 'button', class: 'btn', onclick: () => $('#btn-guide').click() }, icon('guide', 14), t('guide.open')))));
}

// 앱의 마지막 기록이 동기화 경고일 때만 한 줄로 알린다
function latestWarning(appId) {
  const last = state.detail?.id === appId && state.detail.events?.[0];
  if (last?.kind !== 'worker_warning') return '';
  const code = last.detail;
  return syncWarning(code) || warningText(code) || code || t('kind.worker_warning');
}

// sub는 글자 또는 조각 배열. subCls로 보조 줄만 강조한다
function metric(label, value, sub, cls = '', title = null, subCls = '') {
  return h('div', { class: `mt${cls}`, title },
    h('span', { class: 'k', text: label }),
    h('span', { class: 'v' }, value),
    h('span', { class: `s${subCls}` }, sub || ''));
}

function metrics(app) {
  const queued = queuedOf(app.id);
  const active = activeOf(app.id);
  const rejected = app.slot === 'REJECTED' ? lastRejectedOf(app.id) : undefined;
  const shown = active ?? rejected;
  const shownLabel = shown ? appVersion(shown.version, shown.build) : undefined;
  const approved = queued.filter(item => item.approved).length;
  // 심사 중이면 경과 시간을 먼저, 정체면 주황 경고로 바꾼다
  const elapsed = reviewElapsed(app, state.overview.notifications?.stallHours);
  const fallback = shownLabel?.text ?? (app.paused ? t('app.paused') : '');
  const health = syncMessage(app.sync);
  const pending = pendingReleaseLabel(app);
  const typical = elapsed && typicalReview(app.reviewStats);
  const comparison = typical ? `${elapsed.text} · ${typical}` : '';
  const guidance = rejectionGuide(app);
  const slotSub = elapsed
    ? [elapsed.stalled ? h('span', { class: 'stall' }, icon('alert', 12, 2.4), elapsed.stall) : t('metric.elapsedProgress', { text: elapsed.text }),
      elapsed.stalled ? ` · ${elapsed.text}` : '', shownLabel?.text ? ` · ${shownLabel.text}` : '']
    : fallback;
  const slotTitle = [elapsed ? t('review.elapsedTitle', { text: elapsed.text }) : null, shownLabel?.title || null].filter(Boolean).join(' · ') || null;
  const release = RELEASE[app.releaseType] ? t(RELEASE[app.releaseType]) : '';
  const autoState = app.autoSubmit ? t('state.on') : t('state.off');
  const auto = app.autoSubmit
    ? h('span', { class: 'auto-on' }, icon('zap', 11, 2.4), t('metric.autoOn'))
    : t('metric.autoOff');
  return h('div', { class: 'mts' },
    metric(t('metric.slot'), [icon(SLOT_ICON[app.slot] ?? 'help', 16, 2.2), displayState(app).label],
      guidance || pending || health || comparison || slotSub,
      ` c-${displayState(app).tone}${guidance || comparison ? ' with-context' : ''}`,
      [guidance, pending, health, comparison || slotTitle].filter(Boolean).join(' · '),
      pending ? '' : health ? (app.sync.error ? ' sync-health is-stalled' : ' sync-health') : elapsed?.stalled ? ' is-stalled' : ''),
    metric(t('metric.queue'), String(queued.length),
      queued.length ? t('metric.queueNext', { version: stripUuid(app.next?.version ?? queued[0].version), approved }) : t('metric.queueEmpty'), queued.length ? '' : ' is-zero'),
    metric(t('metric.release'), [icon(RELEASE_ICON[app.releaseType] ?? 'zap', 15, 2), RELEASE_SHORT[app.releaseType] ? t(RELEASE_SHORT[app.releaseType]) : app.releaseType],
      release ? [release, ' · ', auto] : [auto], '',
      `${release ? `${release} · ` : ''}${t('metric.autoTitle', { state: autoState })}`));
}

function queueVersion(item) {
  const label = appVersion(item.version, item.build);
  return h('span', { class: 'ver', title: label.title || null }, h('b', { text: label.text || t('queue.versionNone') }));
}

function stuckHelp(app, item) {
  const prompt = key => {
    const label = t(key);
    return h('span', { class: 'prompt' }, label,
      copyButton(() => t('stuck.prompt', { slug: app.slug, id: item.id, label: t(key) }), label));
  };
  return h('div', { class: 'stuck-help' },
    h('span', { text: t('stuck.intro') }),
    h('div', { class: 'prompts' }, prompt('stuck.notSubmitted'), prompt('stuck.complete')));
}

function queueRows(items, app) {
  return items.map(item => {
    const order = item.status === 'queued' ? queuedOf(item.appId).findIndex(other => other.id === item.id) + 1 : 0;
    const [labelKey, tone] = QUEUE_STATUS[item.status] ?? [null, 'tone-gray'];
    const label = labelKey ? t(labelKey) : item.status;
    const mark = preflightMark(item);
    const approval = item.status === 'queued' || item.approved
      ? h('span', { class: `tag ${item.approved ? 'tone-green' : 'tone-muted'}`, text: item.approved ? t('queue.approved') : t('queue.unapproved') })
      : h('span');
    return h('div', { class: `qr${DONE_STATUSES.includes(item.status) ? ' is-done' : ''}` },
      order ? h('span', { class: 'pos', text: String(order), title: t('queue.order', { order }) })
        : h('span', { class: `pos ${ACTIVE_STATUSES.includes(item.status) ? 'tone-blue' : ''}` }, icon(ACTIVE_STATUSES.includes(item.status) ? 'activity' : 'check', 14)),
      queueVersion(item),
      h('span', { class: `tag ${tone}`, text: label }),
      item.stuck ? h('span', { class: 'stuck-tag' },
        h('span', { class: 'tag tone-amber', text: t('queue.stuck') }),
        h('button', { type: 'button', class: 'ib', title: consoleLabel(app.platform),
          'aria-label': consoleLabel(app.platform), onclick: () => openConsole(app) }, icon('external', 14))) :
        h('span', { class: 'approval' }, approval, mark ? h('span', {
          class: `preflight tone-${mark.tone}`, role: 'img', title: mark.title, 'aria-label': mark.title,
        }, icon(mark.icon, 15, 2.3)) : null),
      item.stuck ? stuckHelp(app, item) : null);
  });
}

function resumeGuide(app) {
  if (state.detail?.failed || !showResumeGuide(app, state.detail?.events)) return null;
  const prompt = t('resume.prompt', { slug: app.slug, id: app.id });
  return h('aside', { class: 'resume-guide' }, icon('info', 16),
    h('div', {}, h('b', { text: t('resume.title') }),
      h('div', { text: t('resume.sub') })),
    h('span', { class: 'sp' }), copyButton(() => prompt, t('resume.copy')));
}

const startDate = () => new Intl.DateTimeFormat(dateLocale(), { year: '2-digit', month: '2-digit', day: '2-digit' });
function reviewHistory(app) {
  const detail = state.detail;
  const reviews = detail?.reviews;
  const cycles = reviews?.cycles ?? [];
  const stats = reviews?.stats ?? app.reviewStats;
  const rows = cycles.map(cycle => {
    const version = appVersion(cycle.version, cycle.build);
    const view = reviewRow(cycle);
    const date = new Date(cycle.startedAt);
    return h('li', { class: 'cycle' },
      h('time', { datetime: cycle.startedAt, title: fullTime(cycle.startedAt),
        text: Number.isFinite(date.getTime()) ? startDate().format(date) : t('history.dateUnknown') }),
      h('b', { class: 'cycle-version', text: version.text || t('history.versionUnknown'), title: version.title }),
      h('span', { class: 'cycle-source', text: view.source, title: view.source ? t('history.sourceTitle') : null }),
      h('span', { class: 'cycle-duration', text: view.duration }),
      h('span', { class: `cycle-result tone-${view.tone}` }, icon(view.icon, 14), view.label));
  });
  return h('section', { class: 'sec history', 'aria-label': t('history.title') },
    h('div', { class: 'sec-h' }, h('h2', {}, icon('clock', 14), t('history.title')),
      h('span', { class: 'cnt', text: t('history.count', { count: cycles.length }) })),
    h('div', { class: 'cycle-summary', text: reviewSummary(stats) }),
    detail?.reviewsFailed ? h('div', { class: 'none', role: 'status', text: t('history.failed') }) : null,
    rows.length ? h('ol', { class: 'cycles', 'aria-label': t('history.recent') }, rows)
      : detail?.reviewsFailed ? null : h('div', { class: 'none', text: reviews ? t('history.empty') : t('history.loading') }));
}

function detailView(app) {
  // 끝난 항목(완료·리젝)은 남기되 취소된 항목은 대기열에서 뺀다
  const items = queue().filter(item => item.appId === app.id && item.status !== 'cancelled')
    .sort((a, b) => (DONE_STATUSES.includes(a.status) - DONE_STATUSES.includes(b.status)) || a.position - b.position || b.id - a.id);
  const warning = latestWarning(app.id);
  const next = nextSubmission(app, appVersion(app.next?.version).short);
  const queueSec = h('section', { class: 'sec' },
    h('div', { class: 'sec-h' }, h('h2', {}, icon('list', 14), t('metric.queue')), h('span', { class: 'cnt', text: String(items.filter(item => item.status === 'queued').length) }),
      app.next ? h('span', { class: 'next-submission', ...next }) : null),
    items.length ? queueRows(items, app) : h('div', { class: 'none', text: t('queue.none') }));
  return [
    resumeGuide(app), metrics(app),
    warning ? h('div', { class: 'warn', title: warning }, icon('alert', 13, 2.2), h('span', { text: warning })) : null,
    h('div', { class: 'dbody' }, queueSec, reviewHistory(app), timelineSection({ appId: app.id })),
  ].filter(Boolean);
}

// 클립보드 복사: 표준 API가 막히면 숨긴 텍스트로 한 번 더 시도한다
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 아래 대체 경로로 넘어간다
  }
  const proxy = h('pre', { class: 'clip-proxy', 'aria-hidden': 'true', text });
  document.body.append(proxy);
  try {
    window.getSelection().selectAllChildren(proxy);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    proxy.remove();
  }
}

function copyButton(getText, label) {
  const text = h('span', { class: 'copy-t', text: t('copy') });
  let timer;
  const button = h('button', {
    type: 'button',
    class: 'copy-btn',
    'aria-label': t('copyLabel', { label }),
    title: t('copyLabel', { label }),
    onclick: async () => {
      const ok = await copyText(getText());
      clearTimeout(timer);
      button.classList.toggle('is-copied', ok);
      button.classList.toggle('is-failed', !ok);
      text.textContent = ok ? t('copied') : t('copyFailed');
      timer = setTimeout(() => {
        button.classList.remove('is-copied', 'is-failed');
        text.textContent = t('copy');
      }, COPY_FEEDBACK_MS);
    },
  }, icon('copy', 14, 2), text);
  return button;
}

// 시작 가이드 3단계. 15초 새로고침에도 탭과 복사 표시가 유지되도록 패널은 한 번만 만들고 값만 바꾼다
let guidePanel = null;
const guideRefs = {};
function stepHead(n, title, ...rest) {
  return h('div', { class: 'step-h' }, h('span', { class: 'step-n', text: String(n) }), h('h2', { text: title }), h('span', { class: 'sp' }), ...rest);
}
function webhookBadge() {
  const el = h('span', { class: 'badge is-wait', text: t('badge.checking'), title: t('guide.webhookTitle') });
  guideRefs.webhook = el;
  return el;
}
function badge(key) {
  const el = h('span', { class: 'badge is-wait', text: t('badge.checking') });
  guideRefs[key] = el;
  return el;
}
function storeCard({ key, platform, title, scope, need, path, prompt }) {
  const source = h('span', { class: 'store-src' });
  guideRefs[key + 'Source'] = source;
  const access = guideRefs[key + 'Access'] = h('span', { class: 'store-access' });
  return h('div', { class: 'store-card' },
    h('div', { class: 'store-h' },
      h('span', { class: `store-ic pf-${platform}`, 'aria-hidden': 'true' }, glyph(platform, 18)),
      h('div', { class: 'store-t' }, h('b', { text: title }), h('span', { text: scope })),
      h('div', { class: 'store-auth', 'aria-live': 'polite' }, badge(key), access)),
    h('dl', { class: 'store-need' },
      h('dt', { text: t('guide.need') }), h('dd', { text: need }),
      h('dt', { text: t('guide.location') }), h('dd', {}, ...path.map(entry => h('code', { text: entry })))),
    h('div', { class: 'store-f' }, source, h('span', { class: 'sp' }), h('span', { class: 'store-ask', text: t('guide.setupPrompt') }), copyButton(() => prompt(), t('copyLabel', { label: t('guide.setupPrompt') }))));
}

function guideView() {
  const keys = h('section', { class: 'sec step', 'aria-label': t('guide.step1Aria') },
    stepHead(1, t('guide.step1'),
      h('button', { class: 'btn verify-btn', type: 'button',
        onclick: event => void run(event.currentTarget, async () => {
          state.verification = await api('POST', '/api/setup/verify');
          updateGuide();
        }),
      }, icon('plug', 14), t('guide.testConnection'))),
    h('div', { class: 'store-cards' },
      storeCard({
        key: 'asc', platform: 'ios', title: 'App Store Connect', scope: 'iOS · macOS',
        need: t('guide.ascNeed'),
        path: ['~/.config/shipq/asc-credentials.json', 'ASC_KEY_ID · ASC_ISSUER_ID · ASC_KEY_FILEPATH'],
        prompt: ASC_PROMPT,
      }),
      storeCard({
        key: 'play', platform: 'android', title: 'Google Play', scope: 'Android',
        need: t('guide.playNeed'),
        path: ['~/.config/shipq/play-service-account.json', 'GOOGLE_PLAY_JSON_KEY'],
        prompt: PLAY_PROMPT,
      })));

  const promptText = h('p', { class: 'mcp-prompt' });
  guideRefs.prompt = promptText;
  const code = h('code', {});
  guideRefs.code = code;
  const note = h('span', { class: 'mcp-note' });
  const tabs = guideRefs.configTabs = h('div', { class: 'seg', role: 'group', 'aria-label': t('guide.configFormat') });
  const showConfig = value => {
    state.mcpConfig = value;
    const config = MCP_CONFIGS().find(([key]) => key === value) ?? MCP_CONFIGS()[0];
    const blocked = mcpBlocked();
    code.textContent = blocked ? '' : config[3]();
    note.textContent = blocked ? '' : config[2];
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.config === config[0]));
  };
  guideRefs.showConfig = () => showConfig(state.mcpConfig);
  tabs.append(...MCP_CONFIGS().map(([key, label]) => h('button', { type: 'button', 'data-config': key, onclick: () => showConfig(key) }, label)));
  const built = h('span', { class: 'mcp-built' });
  guideRefs.built = built;
  const connect = h('section', { class: 'sec step', 'aria-label': t('guide.step2Aria') },
    stepHead(2, t('guide.step2'), badge('mcp')),
    h('div', { class: 'mcp-hero' },
      h('div', { class: 'mcp-hero-h' },
        h('span', { class: 'mcp-hero-ic', 'aria-hidden': 'true' }, icon('message', 16, 2)),
        h('div', { class: 'mcp-hero-t' },
          h('h3', { text: t('guide.pasteTitle') }),
          h('span', { text: t('guide.pasteSub') })),
        guideRefs.mcpSetupCopy = copyButton(() => setupPrompt(mcpShellCommand()), t('guide.mcpSetupCopy'))),
      promptText),
    h('div', { class: 'cfg-h' }, h('span', { class: 'cfg-t' }, icon('code', 14), t('guide.manualConfig')), note, built, h('span', { class: 'sp' }), tabs,
      guideRefs.mcpConfigCopy = copyButton(() => code.textContent, t('guide.mcpConfigCopy'))),
    guideRefs.codeBlock = h('pre', { class: 'mcp-code' }, code));

  const prompts = h('section', { class: 'sec step', 'aria-label': t('guide.step3Aria') },
    stepHead(3, t('guide.step3'), h('span', { class: 'hook-l' }, icon('send', 13, 2), t('guide.webhook')), webhookBadge()),
    h('div', { class: 'mcp-cards' }, MCP_PROMPTS().map(([title, prompt]) => h('div', { class: 'mcp-card' },
      h('div', { class: 'mcp-card-h' }, h('b', { text: title }), copyButton(() => prompt, title)),
      h('p', { text: prompt })))));

  return h('div', { class: 'dbody guide' }, keys, connect, prompts);
}

function mcpEntry() {
  const path = state.setup?.mcp?.scriptPath;
  return typeof path === 'string' && path ? path : MCP_ENTRY_PLACEHOLDER;
}
function setBadge(el, ok, okText, offText) {
  const failed = !state.setup || state.setup.failed;
  el.className = `badge ${failed ? 'is-wait' : ok ? 'is-ok' : 'is-off'}`;
  el.textContent = !state.setup ? t('badge.checking') : failed ? t('badge.unknown') : ok ? okText : offText;
}
// /api/setup 값으로 배지·출처·MCP 경로만 바꾼다
function updateGuide() {
  if (!guidePanel) return;
  const setup = state.setup ?? {};
  setBadge(guideRefs.asc, setup.asc?.configured, t('badge.connected'), t('badge.notSet'));
  setBadge(guideRefs.play, setup.play?.configured, t('badge.connected'), t('badge.notSet'));
  for (const key of ['asc', 'play']) {
    const result = verificationLabel(state.verification?.[key], state.verification?.writeApproval[key]);
    if (!result) continue;
    guideRefs[key].className = `badge is-${result.tone}`;
    guideRefs[key].textContent = result.label;
    guideRefs[key + 'Access'].textContent = result.note;
  }
  const blocked = setup.mcp?.blockedReason;
  if (blocked) {
    guideRefs.mcp.className = 'badge is-off';
    guideRefs.mcp.textContent = t('badge.moveNeeded');
  } else {
    setBadge(guideRefs.mcp, setup.mcp?.ready, t('badge.serverReady'), t('badge.buildNeeded'));
  }
  guideRefs.ascSource.textContent = setup.asc?.configured ? t(SOURCE[setup.asc.source] ?? '') : '';
  const count = setup.play?.detectedAppsCount ?? 0;
  const shared = setup.play?.warnings?.[0];
  guideRefs.playSource.textContent = setup.play?.configured
    ? [setup.play.source && SOURCE[setup.play.source] ? t(SOURCE[setup.play.source]) : '', count ? t('guide.playSourceApps', { count }) : '', shared ? t('badge.sharingWarning') : ''].filter(Boolean).join(' · ') : '';
  guideRefs.playSource.title = shared
    ? [shared.code === 'PLAY_SHARED_SERVICE_ACCOUNT' ? t('warning.PLAY_SHARED_SERVICE_ACCOUNT') : shared.message, shared.projectDomain ? t('syncError.projectDomain', { domain: shared.projectDomain }) : '', t('guide.usedBy', { list: (shared.consumers ?? []).join(', ') })].filter(Boolean).join(' · ')
    : '';
  guideRefs.built.textContent = blocked ? t('guide.moveAppFirst') : setup.mcp && !setup.mcp.built ? t('guide.buildFirst') : '';
  guideRefs.prompt.textContent = blocked ? t(blocked === 'app-translocation' ? 'guide.appTranslocation' : 'guide.removableVolume') : setupPrompt(mcpShellCommand());
  for (const element of [guideRefs.mcpSetupCopy, guideRefs.mcpConfigCopy, guideRefs.configTabs]) if (element) element.hidden = Boolean(blocked);
  if (guideRefs.codeBlock) guideRefs.codeBlock.hidden = Boolean(blocked);
  // 웹훅 주소는 화면에 노출하지 않는다
  const hook = state.overview?.webhookConfigured;
  const failed = hook && state.overview.webhookFailed;
  guideRefs.webhook.className = `badge ${failed ? 'is-failed' : typeof hook !== 'boolean' ? 'is-wait' : hook ? 'is-ok' : 'is-off'}`;
  guideRefs.webhook.textContent = failed ? t('badge.sendFailed') : typeof hook !== 'boolean' ? t('badge.checking') : hook ? t('badge.connected') : t('badge.notSet');
  guideRefs.showConfig();
}

const LANG_CACHE_KEY = 'shipq-lang';

// index.html의 정적 문구를 현재 언어로 다시 쓴다
function applyStatic() {
  document.documentElement.lang = getLanguage();
  $('meta[name="description"]')?.setAttribute('content', t('html.description'));
  $('.side')?.setAttribute('aria-label', t('html.appList'));
  const search = $('#app-search');
  if (search) {
    search.placeholder = t('html.searchApps');
    search.setAttribute('aria-label', t('html.searchApps'));
  }
  $('#sort-seg')?.setAttribute('aria-label', t('html.listSort'));
  $('#scope-nav')?.setAttribute('aria-label', t('html.platformFilter'));
  $('#app-nav')?.setAttribute('aria-label', t('html.apps'));
  const settingsLabel = $('#btn-settings .nav-guide-label');
  if (settingsLabel) settingsLabel.textContent = t('head.settings');
  const guideLabel = $('#btn-guide .nav-guide-label');
  if (guideLabel) guideLabel.textContent = t('head.guide');
  const kill = $('#btn-kill');
  if (kill) {
    kill.setAttribute('aria-label', t('pause.all'));
    const killLabel = kill.querySelector('.kill-label');
    if (killLabel) killLabel.textContent = t('pause.all');
  }
  for (const [id, key] of [['#btn-console', 'html.storeConsole'], ['#btn-sync-app', 'html.syncApp'], ['#btn-sync', 'html.syncAll'], ['#btn-retry', 'html.retry']]) {
    const el = $(id);
    if (el) {
      el.setAttribute('aria-label', t(key));
      el.title = t(key);
    }
  }
  const pauseStrong = $('#pause-banner strong');
  if (pauseStrong) pauseStrong.textContent = t('html.pauseBanner');
  const resume = $('#btn-resume');
  if (resume) {
    for (const node of [...resume.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
    resume.append(t('html.resume'));
  }
  const connStrong = $('#conn-banner strong');
  if (connStrong) connStrong.textContent = t('html.connLost');
  const stale = $('#stale-banner .banner-text');
  if (stale) stale.textContent = t('html.staleBanner');
  renderSortToggle();
}

function applyLanguageValue(lang) {
  setLanguage(lang);
  try { localStorage.setItem(LANG_CACHE_KEY, lang); } catch { /* 저장 실패해도 동작에는 영향 없음 */ }
  applyStatic();
}

async function applyLanguage(language) {
  applyLanguageValue(pickLanguage(language, navigator.language));
  document.documentElement.lang = getLanguage();
  applyStatic();
  guidePanel = null;
  state.detail = null;
  if (state.overview) render();
  else renderBody();
}

function languageRow() {
  const currentValue = state.overview?.desktop?.language ?? 'system';
  const options = [['system', t('settings.languageSystem')], ['ko', t('settings.languageKo')], ['en', t('settings.languageEn')]];
  return h('div', { class: 'pref-row' },
    h('div', { class: 'pref-t' }, h('b', { text: t('settings.language') }), h('span', { text: t('settings.languageSub') })),
    h('div', { class: 'seg', role: 'group', 'aria-label': t('settings.language') },
      options.map(([value, label]) => h('button', {
        type: 'button',
        'aria-pressed': String(currentValue === value),
        onclick: event => void run(event.currentTarget, async () => {
          await api('POST', '/api/settings/desktop', { language: value });
          await applyLanguage(value);
        }, t('settings.languageChanged')),
      }, label))));
}

function generalSettings() {
  const rows = [languageRow()];
  if (window.shipqDesktop) {
    const enabled = Boolean(state.overview?.desktop?.openAtLogin);
    const label = t('settings.openAtLogin');
    rows.push(h('div', { class: 'pref-row' },
      h('div', { class: 'pref-t' }, h('b', { text: label }), h('span', { text: t('settings.openAtLoginSub') })),
      h('button', { type: 'button', class: 'pref-sw', role: 'switch', 'aria-label': label, 'aria-checked': String(enabled),
        onclick: event => void run(event.currentTarget,
          () => api('POST', '/api/settings/desktop', { openAtLogin: !enabled }),
          enabled ? t('settings.loginOff') : t('settings.loginOn')),
      }, h('span', { class: 'sw', 'aria-hidden': 'true' }))));
  }
  return h('section', { class: 'sec pref-sec', 'aria-label': t('settings.general') },
    h('div', { class: 'sec-h' }, h('h2', {}, icon('window', 14), t('settings.general'))),
    rows);
}

const NOTIFICATION_KINDS = [
  ['rejected', 'kind.rejected'], ['stalled', 'kind.stalled'], ['autoSubmit', 'kind.autoSubmit'],
  ['syncFailing', 'kind.syncFailing'], ['pendingRelease', 'kind.pendingRelease'],
];

function notificationKinds(prefs, save) {
  return h('section', { class: 'sec pref-sec', 'aria-label': t('settings.kinds') },
    h('div', { class: 'sec-h' }, h('h2', {}, icon('message', 14), t('settings.kinds'))),
    h('div', { class: 'pref-list kind-list' }, NOTIFICATION_KINDS.map(([key, labelKey]) => {
      const label = t(labelKey);
      const on = prefs.kinds?.[key] ?? true;
      return h('div', { class: 'pref-row' }, h('b', { text: label }),
        h('button', { type: 'button', class: 'pref-sw', role: 'switch',
          'aria-label': label, 'aria-checked': String(on),
          onclick: event => save(event.currentTarget, { kinds: { [key]: !on } },
            t(on ? 'settings.kindOff' : 'settings.kindOn', { label })),
        }, h('span', { class: 'sw', 'aria-hidden': 'true' })));
    })));
}

function timingSettings(prefs, save) {
  function chips(label, current, options, patch, hint) {
    return h('div', { class: 'pref-row' }, h('div', { class: 'pref-t' },
      h('b', { text: label }), hint ? h('span', { text: hint }) : null),
      h('div', { class: 'seg time-chips', role: 'group', 'aria-label': label },
        options.map(([value, text]) => h('button', {
          type: 'button', 'aria-pressed': String(current === value),
          onclick: event => save(event.currentTarget, patch(value), t('settings.chipChanged', { label, text })),
        }, text))));
  }
  function hours(label, current, choices, patch, zero, stats) {
    const values = choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);
    return chips(label, current, values.map(n => [n, n ? t('settings.hours', { hours: n }) : zero]), patch, typicalReview(stats, true));
  }
  const quiet = prefs.quietHours;
  const range = quiet ? `${quiet.start}~${quiet.end}` : null;
  const ranges = ['22:00~08:00', '23:00~08:00', '00:00~08:00'];
  if (range && !ranges.includes(range)) ranges.push(range);
  const thresholds = [6, 12, 24, 48, 72, 96];
  const repeats = [0, 12, 24, 48];
  return h('section', { class: 'sec pref-sec', 'aria-label': t('settings.timing') },
    h('div', { class: 'sec-h' }, h('h2', {}, icon('clock', 14), t('settings.timing'))),
    h('div', { class: 'pref-list timing-list' },
      hours('Apple (iOS/macOS)', prefs.stallHours?.apple ?? 48, thresholds, apple => ({ stallHours: { apple } }), null, state.overview.reviewStats?.apple),
      hours('Android', prefs.stallHours?.android ?? 72, thresholds, android => ({ stallHours: { android } }), null, state.overview.reviewStats?.android),
      hours(t('settings.stallRepeat'), prefs.stallRepeatHours ?? 0, repeats, stallRepeatHours => ({ stallRepeatHours }), t('settings.onceOnly')),
      hours(t('settings.pendingRelease'), prefs.pendingReleaseHours ?? 24, repeats, pendingReleaseHours => ({ pendingReleaseHours }), t('settings.off')),
      chips(t('settings.quietHours'), range, [[null, t('settings.off')], ...ranges.map(value => [value, value])], value => {
        if (!value) return { quietHours: null };
        const [start, end] = value.split('~');
        return { quietHours: { start, end } };
      })),
    h('div', { class: 'pref-hint', text: t('settings.quietHint') }));
}

function settingsView() {
  const prefs = state.overview?.notifications ?? {
    reviewApprovedMac: true,
    celebrationSound: 'Glass',
    celebrationEffect: 'fullscreen',
  };
  const enabled = Boolean(prefs.reviewApprovedMac);
  const save = (button, patch, message) => void run(button, () => api('POST', '/api/settings/notifications', patch), message);

  const macSwitch = h('button', {
    type: 'button',
    class: 'pref-sw',
    role: 'switch',
    'aria-checked': String(enabled),
    'aria-label': t('settings.macAria'),
    onclick: event => save(event.currentTarget, { reviewApprovedMac: !enabled },
      enabled ? t('settings.macOff') : t('settings.macOn')),
  }, h('span', { class: 'sw', 'aria-hidden': 'true' }));

  const soundSeg = h('div', { class: 'seg', role: 'group', 'aria-label': t('settings.soundAria') },
    NOTIFICATION_SOUNDS().map(([value, label]) => h('button', {
      type: 'button',
      disabled: !enabled,
      'aria-pressed': String(prefs.celebrationSound === value),
      onclick: event => save(event.currentTarget, { celebrationSound: value },
        value === 'none' ? t('settings.soundOff') : t('settings.soundChanged', { label })),
    }, label)));

  const effectSeg = h('div', { class: 'seg', role: 'group', 'aria-label': t('settings.effectAria') },
    NOTIFICATION_EFFECTS().map(([value, label]) => h('button', {
      type: 'button',
      disabled: !enabled,
      'aria-pressed': String(prefs.celebrationEffect === value),
      onclick: event => save(event.currentTarget, { celebrationEffect: value },
        value === 'none' ? t('settings.effectOff') : t('settings.effectChanged', { label })),
    }, label)));

  const testBtn = h('button', {
    type: 'button',
    class: 'btn',
    disabled: !enabled,
    onclick: event => void run(event.currentTarget, () => api('POST', '/api/settings/notifications/test'),
      () => {
        if (quietNow(prefs.quietHours)) return t('settings.testQuiet');
        if (!window.shipqDesktop && prefs.celebrationEffect !== 'none') runConfetti($('#confetti-layer'));
        return t('settings.testSent');
      }),
  }, icon('play', 14), t('settings.testButton'));

  return h('div', { class: 'dbody guide' },
    generalSettings(),
    h('section', { class: 'sec pref-sec', 'aria-label': t('settings.approved') },
      h('div', { class: 'sec-h' }, h('h2', {}, icon('settings', 14), t('settings.approved'))),
      h('div', { class: 'pref-list' },
        h('div', { class: 'pref-row' },
          h('div', { class: 'pref-t' },
            h('b', { text: t('settings.macNotification') }),
            h('span', { text: t('settings.macNotificationSub') })),
          macSwitch),
        h('div', { class: `pref-row${enabled ? '' : ' is-off'}` },
          h('div', { class: 'pref-t' },
            h('b', { text: t('settings.sound') }),
            h('span', { text: t('settings.soundSub') })),
          soundSeg),
        h('div', { class: `pref-row${enabled ? '' : ' is-off'}` },
          h('div', { class: 'pref-t' },
            h('b', { text: t('settings.effect') }),
            h('span', { text: t('settings.effectSub') })),
          effectSeg)),
      h('div', { class: 'pref-foot' },
        h('span', { class: 'pref-hint', text: enabled ? t('settings.testHintOn') : t('settings.testHintOff') }),
        h('span', { class: 'sp' }),
        testBtn)),
    notificationKinds(prefs, save),
    timingSettings(prefs, save));
}

function eventFeed() {
  return timelineSection({ withApp: true });
}

// 동기화 결과 알림
function syncToast(result, okText) {
  if (result?.status === 'busy') {
    toast(t('syncToast.busy'), 'warn', t('syncToast.retry'));
    return '';
  }
  if (result?.status === 'warning') {
    const codes = [...new Set((result.warnings ?? []).map(warning => syncWarning(warning.code) || warningText(warning.code) || warning.code))];
    toast(t('syncToast.warning', { okText, count: result.warnings?.length ?? 0 }), 'warn', codes.slice(0, 3).join(' · '));
    return '';
  }
  return okText;
}

// 연결
function hydrateIcons() {
  for (const el of document.querySelectorAll('[data-icon]')) {
    const size = el.classList.contains('ib') ? 17 : el.classList.contains('btn') ? 14 : el.closest('.kill') ? 15 : 16;
    el.prepend(icon(el.dataset.icon, size, el.closest('.kill') ? 2.2 : 1.9));
  }
}

function moveSelection(step) {
  const list = listedApps();
  if (!list.length || state.filter === 'log') return;
  const index = list.findIndex(app => app.id === state.selected);
  const next = list[Math.min(list.length - 1, Math.max(0, (index < 0 ? 0 : index) + step))];
  if (next) selectApp(next.id);
}

function bind() {
  const lockPrompt = () => t('lock.prompt');
  $('#lock-banner').append(copyButton(() => lockPrompt(), lockPrompt()));
  $('#btn-sync').addEventListener('click', event => {
    void run(event.currentTarget, () => api('POST', '/api/sync'),
      result => syncToast(result, t('sync.done', { count: result?.apps?.length ?? 0 })));
  });
  $('#btn-console').addEventListener('click', () => openConsole(currentApp()));
  $('#btn-sync-app').addEventListener('click', event => {
    const app = currentApp();
    if (!app) return;
    void run(event.currentTarget, () => api('POST', '/api/sync', { appId: app.id }), result => syncToast(result, t('sync.appDone', { slug: app.slug })));
  });
  const togglePause = event => {
    const paused = Boolean(state.overview?.globalPaused);
    if (paused && !window.confirm(t('popover.resumeConfirm'))) return;
    void run(event.currentTarget, () => api('POST', '/api/settings/global-pause', { paused: !paused }),
      paused ? t('pause.resumed') : t('pause.stopped'));
  };
  $('#btn-kill').addEventListener('click', togglePause);
  $('#btn-settings').addEventListener('click', () => {
    state.view = 'settings';
    state.autoGuide = false;
    if (state.overview) render();
    else renderBody();
    $('#body').scrollTop = 0;
  });
  $('#btn-guide').addEventListener('click', () => {
    state.view = 'guide';
    state.autoGuide = false;
    if (state.overview) render();
    else renderBody();
    $('#body').scrollTop = 0;
    void loadSetup();
  });
  $('#btn-resume').addEventListener('click', togglePause);
  $('#btn-retry').addEventListener('click', event => void run(event.currentTarget, async () => undefined));

  const search = $('#app-search');
  search.addEventListener('input', event => {
    state.query = event.target.value;
    if (state.overview) render();
  });
  search.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.target.value = '';
    state.query = '';
    if (state.overview) render();
    event.target.blur();
  });

  document.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
    if (event.key === '/') {
      event.preventDefault();
      search.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveSelection(event.key === 'ArrowDown' ? 1 : -1);
    }
  });

  // 메뉴바 팝오버에서 앱 행을 누르면 그 앱을 고른 상태로 연다
  window.addEventListener('shipq:select-app', event => selectApp(Number(event.detail?.appId)));
  window.addEventListener('shipq:celebrate', event => {
    runConfetti($('#confetti-layer'));
    const msg = typeof event.detail?.message === 'string' && event.detail.message ? event.detail.message : t('celebrate.passedSimple');
    toast(msg, 'ok');
  });

  // 화면이 보일 때만 15초마다 새로고침
  const refresh = () => {
    if (document.visibilityState !== 'visible') return;
    void load();
    void loadSetup();
  };
  setInterval(refresh, 15_000);
  document.addEventListener('visibilitychange', refresh);
}

function renderSkeletons() {
  $('#body').replaceChildren(h('div', { class: 'dbody' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })));
}

try {
  const cached = localStorage.getItem(LANG_CACHE_KEY);
  if (cached === 'ko' || cached === 'en') setLanguage(cached);
} catch { /* 캐시가 없으면 기본 ko로 시작한다 */ }
hydrateIcons();
applyStatic();
renderSkeletons();
bind();
void load();
void loadSetup();
