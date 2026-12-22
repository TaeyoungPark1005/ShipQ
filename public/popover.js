// 메뉴바 호버 팝오버 (조회 전용)
// 요약, 앱별 1줄 상태, 전체 창 열기, 전체 일시정지만 한다. 앱 행을 누르면 메인 창을 그 앱 상세로 연다

import { appVersion, describeEvent, recentNotifications } from './timeline.js';
import { pendingReleaseLabel, syncMessage, oldestSuccess, displayState, appTile, groupApps, h, icon, reviewElapsed } from './ui.js';
import { t, setLanguage, getLanguage, pickLanguage, dateLocale } from './i18n.js';

const $ = selector => document.querySelector(selector);
const RESULT_TONE = { ok: 'is-ok', warning: 'is-warn', busy: 'is-warn', failed: 'is-bad' };
const SUMMARY = [['waiting', 'summary.waiting'], ['review', 'summary.review'], ['free', 'summary.free'], ['pending', 'summary.pending'], ['rejected', 'summary.rejected'], ['unknown', 'summary.unknown']];

let overview = null;
let notifications = [];
let loading = null;

async function call(method, path, body) {
  const response = await fetch(path, body === undefined ? { method } : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}

function relTime(iso) {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const seconds = Math.round((Date.now() - ms) / 1000);
  if (seconds < 45) return t('time.justNow');
  if (seconds < 3600) return t('time.minutesAgo', { minutes: Math.max(1, Math.round(seconds / 60)) });
  if (seconds < 86400) return t('time.hoursAgo', { hours: Math.round(seconds / 3600) });
  return new Date(ms).toLocaleString(dateLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function openMain(appId) {
  window.shipqDesktop?.openMain(appId);
}

// 심사 중인 앱만 이름 아래 둘째 줄에 경과 시간. 정체면 주황 지연 칩
function elapsedLine(elapsed) {
  if (!elapsed) return null;
  return elapsed.stalled
    ? h('span', { class: 'pr-s is-stalled', title: `${elapsed.stall} · ${elapsed.text}` }, icon('alert', 10, 2.4), t('elapsed.stalledShort', { short: elapsed.short }))
    : h('span', { class: 'pr-s', title: t('review.elapsedTitle', { text: elapsed.text }), text: t('review.elapsedTitle', { text: elapsed.short }) });
}

function row(app) {
  const version = appVersion(app.version, app.build);
  const elapsed = reviewElapsed(app, overview.notifications?.stallHours);
  const pending = pendingReleaseLabel(app);
  const health = syncMessage(app.sync);
  return h('button', {
    type: 'button',
    class: 'pr',
    title: t('popover.openDetail', { slug: app.slug }),
    onclick: () => openMain(app.id),
  },
  appTile(app, 28),
  h('span', { class: 'pr-c' },
    h('span', { class: 'pr-t' },
      h('span', { class: 'nm', text: app.slug }),
      version.short ? h('span', { class: 'ver', title: version.title || null, text: version.short }) : null,
      app.paused ? h('span', { class: 'paused', title: t('app.paused'), 'aria-label': t('app.paused'), role: 'img' }, icon('pause', 11, 2.4)) : null),
    health ? h('span', { class: `pr-s health${app.sync.error ? ' is-error' : ''}`, title: health, text: health }) : pending ? h('span', { class: 'pr-s', text: pending }) : elapsedLine(elapsed)),
  h('span', { class: `pill c-${displayState(app).tone}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), displayState(app).label),
  h('span', { class: 'go', 'aria-hidden': 'true' }, icon('chev', 12, 2.4)));
}

function recentSection() {
  const recent = recentNotifications(notifications, overview?.apps);
  if (!recent.length) return [];
  return [h('section', { class: 'recent', 'aria-label': t('popover.recent') },
    h('div', { class: 'pg-h', text: t('popover.recent') }),
    recent.map(({ appId, slug, kind, at }) => {
      const view = describeEvent({ kind: 'notified', detail: kind });
      return h('button', { type: 'button', class: 'recent-row', title: `${slug} · ${view.title}`,
        onclick: () => openMain(appId) },
        h('span', { class: view.tone }, icon(view.icon, 13, 2.3)),
        h('b', { text: slug }), h('span', { class: 'recent-label', text: view.title }),
        h('time', { datetime: at, text: relTime(at) }));
    }))];
}

function render() {
  const apps = overview?.apps ?? [];
  // 같은 앱의 iOS·macOS·Android를 묶고, 묶음 위에 작은 이름표만 둔다
  const groups = groupApps(apps);
  const counts = {};
  for (const app of apps) {
    const { tone } = displayState(app);
    counts[tone] = (counts[tone] ?? 0) + 1;
  }
  const parts = SUMMARY.filter(([tone]) => counts[tone] || ['waiting', 'review', 'free'].includes(tone))
    .map(([tone, key]) => h('span', {}, `${t(key)} `, h('span', { class: `n-${tone}`, text: String(counts[tone] ?? 0) })));
  $('#sum').replaceChildren(...parts);

  const worker = overview?.worker;
  const oldest = oldestSuccess(apps);
  $('#synced').textContent = oldest ? t('syncedAt', { age: relTime(oldest) }) : t('sync.none');
  $('#sync-dot').className = `dot ${RESULT_TONE[worker?.result] ?? ''}`;

  const pause = $('#pause');
  pause.setAttribute('aria-checked', String(Boolean(overview?.globalPaused)));
  pause.title = overview?.globalPaused ? t('pause.onTitle') : t('pause.offTitle');

  $('#list').replaceChildren(...recentSection(), ...(apps.length
    ? groups.map(group => h('div', { class: 'pg', role: 'group', 'aria-label': group.label },
      h('div', { class: 'pg-h', 'aria-hidden': 'true', text: group.label }),
      group.apps.map(row)))
    : [h('div', { class: 'empty', text: t('apps.empty') })]));
}

function renderError() {
  $('#sum').textContent = t('load.failed');
  $('#synced').textContent = t('load.checkServer');
  $('#sync-dot').className = 'dot is-bad';
  if (!overview) $('#list').replaceChildren(h('div', { class: 'empty', text: t('load.appsFailed') }));
}

async function refresh() {
  if (document.hidden) return;
  if (loading) return loading;
  loading = Promise.all([call('GET', '/api/overview'), call('GET', '/api/notifications').catch(() => [])])
    .then(([data, entries]) => {
      overview = data;
      notifications = Array.isArray(entries) ? entries : [];
      render();
    }, renderError)
    .finally(() => { loading = null; });
  return loading;
}

async function busy(button, task) {
  button.disabled = true;
  button.classList.add('is-busy');
  try {
    await task();
  } catch {
    renderError();
  } finally {
    button.disabled = false;
    button.classList.remove('is-busy');
    await refresh();
  }
}

// 저장된 언어 설정을 읽어 카탈로그 언어를 정하고 정적 문구를 바꾼다
function applyStatic() {
  document.documentElement.lang = getLanguage();
  $('#sum').textContent = overview ? $('#sum').textContent : t('popover.loading');
  const refreshBtn = $('#refresh');
  refreshBtn.setAttribute('aria-label', t('sync.all'));
  refreshBtn.title = t('sync.all');
  const openBtn = $('#open');
  openBtn.replaceChildren($('#open-ic'), t('popover.openFull'));
  const pauseBtn = $('#pause');
  const sw = pauseBtn.querySelector('.sw');
  pauseBtn.replaceChildren($('#pause-ic'), t('pause.all'), sw);
}

async function initLanguage() {
  try {
    const settings = await call('GET', '/api/settings/general');
    const language = settings?.language ?? 'system';
    setLanguage(pickLanguage(language, navigator.language));
  } catch {
    setLanguage(pickLanguage('system', navigator.language));
  }
  applyStatic();
  if (overview) render();
}

$('.pf').prepend($('.synced'));
$('#refresh').append(icon('refresh', 16, 2));
$('#open-ic').append(icon('window', 15, 2));
$('#pause-ic').append(icon('power', 14, 2.2));

$('#refresh').addEventListener('click', event => void busy(event.currentTarget, () => call('POST', '/api/sync')));
$('#open').addEventListener('click', () => openMain());
$('#pause').addEventListener('click', event => {
  const paused = Boolean(overview?.globalPaused);
  if (paused && !window.confirm(t('popover.resumeConfirm'))) return;
  void busy(event.currentTarget, () => call('POST', '/api/settings/global-pause', { paused: !paused }));
});

// 보일 때만 15초마다, 그리고 다시 펼쳐질 때마다 새로 읽는다
setInterval(() => void refresh(), 15_000);
document.addEventListener('visibilitychange', () => void refresh());
window.addEventListener('focus', () => void refresh());
void initLanguage().then(() => refresh());
// 창이 숨겨진 사이 언어 설정이 바뀌었을 수 있으니 다시 표시될 때마다 읽어 온다
window.addEventListener('shipq:popover-shown', () => void initLanguage());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !window.shipqDesktop) void initLanguage();
});
