// 심사 타임라인 순수 함수: DOM 없이 이벤트를 걸러 사람 말로 바꾸고 시스템 시간대의 날짜로 묶는다
// app.js와 tests/timeline.test.ts가 같은 함수를 쓴다

import { syncWarning } from './ui.js';
import { t, clockTime, dayMonth } from './i18n.js';

export const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SHORT_BUILD = 12;

// 화면 텍스트에서 UUID를 지운다. 원문은 title 툴팁에만 남긴다
export function stripUuid(text) {
  return String(text ?? '').replace(UUID_PATTERN, '').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim();
}

export function versionLabel(version, build) {
  const v = stripUuid(version);
  const b = stripUuid(build);
  const full = build ? `${version ?? ''} (${build})`.trim() : String(version ?? '');
  const text = b && b.length <= SHORT_BUILD ? (v ? `${v} (${b})` : b) : v;
  return { text, title: full };
}

// 앱 현재 버전 표시: iOS "1.0.7" + "76" → v1.0.7 (76)
// Android는 "11 (1.0.0)" + "11"처럼 버전 코드가 겹쳐 오므로 v1.0.0 (11)로 한 번만 쓴다
export function appVersion(version, build) {
  let name = stripUuid(version);
  let code = stripUuid(build);
  const pair = /^(.+?)\s*\((.+)\)$/.exec(name);
  if (pair) {
    const [outer, inner] = [pair[1].trim(), pair[2].trim()];
    const outerIsCode = /^\d+$/.test(outer) && (!/^\d+$/.test(inner) || outer === code);
    name = outerIsCode ? inner : outer;
    if (!code) code = outerIsCode ? outer : inner;
  }
  name = name.replace(/^v(?=\d)/i, '');
  if (code.length > SHORT_BUILD || code === name) code = '';
  const short = name ? `v${name}` : code ? t('build.only', { code }) : '';
  const text = name && code ? `${short} (${code})` : short;
  const title = [version, build].filter(Boolean).join(' · ');
  return { text, short, title };
}

// 슬롯 상태 이름은 src/types.ts의 FREE, OCCUPIED, REJECTED, UNKNOWN과 같다
export function slotTransition(from, to) {
  if (to === 'REJECTED') return { title: t('transition.rejected'), tone: 'tone-red', icon: 'octx' };
  if (from === 'REJECTED' && to === 'OCCUPIED') return { title: t('transition.resubmit'), tone: 'tone-blue', icon: 'hourglass' };
  if (from === 'REJECTED' && to === 'FREE') return { title: t('transition.rejectionCleared'), tone: 'tone-green', icon: 'check' };
  if (from === 'OCCUPIED' && to === 'FREE') return { title: t('transition.reviewComplete'), tone: 'tone-green', icon: 'check' };
  if (from === 'FREE' && to === 'OCCUPIED') return { title: t('transition.reviewStarted'), tone: 'tone-blue', icon: 'hourglass' };
  if (to === 'UNKNOWN') return { title: t('transition.stateUnknown'), tone: 'tone-gray', icon: 'help' };
  if (from === 'UNKNOWN' || from === null) {
    // 앞선 상태를 모르는 최초 확인
    if (to === 'OCCUPIED') return { title: t('transition.occupiedFound'), tone: 'tone-blue', icon: 'hourglass' };
    if (to === 'FREE') return { title: t('transition.freeFound'), tone: 'tone-green', icon: 'check' };
  }
  return { title: t('transition.changed'), tone: 'tone-gray', icon: 'activity' };
}

export function parseSlotDetail(detail) {
  if (typeof detail !== 'string' || !detail.includes(':')) return undefined;
  const [from, to] = detail.split(':');
  return { from, to };
}

// 같은 앱의 연속된 동기화 경고는 한 줄로 묶는다
export function groupWarnings(list) {
  const out = [];
  for (const event of list) {
    const last = out[out.length - 1];
    if (last && event.kind === 'worker_warning' && last.kind === event.kind && last.appId === event.appId
      && localDayKey(last.at) === localDayKey(event.at)) {
      last.count += 1;
      last.details.add(event.detail);
      continue;
    }
    out.push({ ...event, count: 1, details: new Set([event.detail]) });
  }
  return out;
}

// 심사 보기: 동기화 경고를 빼고, 미확인 상태로 갔다 같은 상태로 돌아온 깜빡임을 접는다
// 미확인을 사이에 두고 실제로 상태가 바뀌었으면 그 변화(이전 확인 상태 → 새 상태)를 남긴다
export function reviewEvents(events) {
  const lastKnown = new Map();
  const kept = [];
  for (const event of [...events].reverse()) {
    if (['worker_warning', 'lock_cleared', 'lock_auto_cleared', 'events_pruned'].includes(event.kind)) continue;
    if (event.kind === 'notified' && event.detail === 'sync_failing') continue;
    if (event.kind !== 'slot_changed') {
      kept.push({ ...event });
      continue;
    }
    const move = parseSlotDetail(event.detail);
    if (!move) continue;
    const key = event.appId ?? 0;
    if (move.to === 'UNKNOWN') continue;
    if (move.from === 'UNKNOWN') {
      const before = lastKnown.get(key);
      lastKnown.set(key, move.to);
      if (before === move.to) continue;
      kept.push({ ...event, transition: { from: before ?? null, to: move.to } });
      continue;
    }
    lastKnown.set(key, move.to);
    kept.push({ ...event, transition: move });
  }
  return kept.reverse().map(event => ({ ...event, count: 1, details: new Set([event.detail]) }));
}

export function allEvents(events) {
  return groupWarnings(events.map(event => {
    const move = event.kind === 'slot_changed' ? parseSlotDetail(event.detail) : undefined;
    return move ? { ...event, transition: move } : event;
  }));
}

export function timelineEvents(events, filter) {
  if (filter === 'notifications') return allEvents(events.filter(event => event.kind === 'notified'));
  return filter === 'all' ? allEvents(events) : reviewEvents(events);
}

export function recentNotifications(entries, appsOrNow, maybeNow) {
  const apps = Array.isArray(appsOrNow) ? appsOrNow : undefined;
  const now = typeof maybeNow === 'number' ? maybeNow : typeof appsOrNow === 'number' ? appsOrNow : Date.now();
  const byId = apps ? new Map(apps.map(app => [app.id, app])) : undefined;
  const recent = entries.filter(entry => {
    const age = now - Date.parse(entry.at);
    return Number.isSafeInteger(entry.appId) && entry.appId > 0 && age >= 0 && age < 86_400_000;
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 3);
  if (!byId) return recent;
  return recent.filter(entry => {
    if (entry.kind !== 'sync_failing') return true;
    const app = byId.get(entry.appId);
    return !(app && app.sync?.failCount === 0 && !app.sync?.error);
  });
}

// 로컬 시간대 날짜·시각
function localParts(iso, timeZone) {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return undefined;
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}), year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(ms);
  const value = type => parts.find(part => part.type === type)?.value;
  return { y: Number(value('year')), m: Number(value('month')), d: Number(value('day')),
    h: Number(value('hour')) % 24, min: Number(value('minute')) };
}

export function localDayKey(iso, timeZone) {
  const p = localParts(iso, timeZone);
  return p ? `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : 'unknown';
}

function previousDayKey(now, timeZone) {
  const today = localDayKey(new Date(now).toISOString(), timeZone);
  for (let hours = 1; hours <= 30; hours += 1) {
    const key = localDayKey(new Date(now - hours * 60 * 60 * 1000).toISOString(), timeZone);
    if (key !== today) return key;
  }
  return today;
}

export function localDayLabel(iso, now = Date.now(), timeZone) {
  const p = localParts(iso, timeZone);
  if (!p) return t('day.none');
  const key = localDayKey(iso, timeZone);
  const today = localDayKey(new Date(now).toISOString(), timeZone);
  if (key === today) return t('day.today');
  if (key === previousDayKey(now, timeZone)) return t('day.yesterday');
  const thisYear = localParts(new Date(now).toISOString(), timeZone).y;
  return dayMonth(p.y, p.m, p.d, p.y !== thisYear);
}

export function localClock(iso, timeZone) {
  const p = localParts(iso, timeZone);
  if (!p) return '';
  return clockTime(p.h, p.min);
}

// 최신순 목록을 로컬 시간대 날짜별로 묶는다
export function groupByDay(entries, now = Date.now(), timeZone) {
  const days = [];
  for (const entry of entries) {
    const key = localDayKey(entry.at, timeZone);
    const last = days[days.length - 1];
    if (last && last.key === key) last.entries.push(entry);
    else days.push({ key, label: localDayLabel(entry.at, now, timeZone), entries: [entry] });
  }
  return days;
}

const NOTIFIED = {
  pending_release: ['notified.pending_release', 'tone-blue', 'clock'],
  stalled: ['notified.stalled', 'tone-amber', 'clock'],
  test: ['notified.test', 'tone-gray', 'info'],
  approved: ['notified.approved', 'tone-green', 'check'],
  rejected: ['notified.rejected', 'tone-red', 'octx'],
  auto_submit_ok: ['notified.auto_submit_ok', 'tone-green', 'send'],
  auto_submit_failed: ['notified.auto_submit_failed', 'tone-red', 'alert'],
  auto_submit_uncertain: ['notified.auto_submit_uncertain', 'tone-amber', 'alert'],
  sync_failing: ['notified.sync_failing', 'tone-amber', 'alert'],
  submission_stuck: ['notified.submission_stuck', 'tone-amber', 'alert'],
};
const KIND = {
  notified: ['kind.notified', 'tone-gray', 'info'],
  lock_cleared: ['kind.lock_cleared', 'tone-gray', 'check'],
  lock_auto_cleared: ['kind.lock_auto_cleared', 'tone-gray', 'check'],
  submission_stuck: ['kind.submission_stuck', 'tone-amber', 'alert'],
  submission_resolved: ['kind.submission_resolved', 'tone-green', 'check'],
  events_pruned: ['kind.events_pruned', 'tone-gray', 'list'],
  app_added: ['kind.app_added', 'tone-gray', 'plus'],
  app_updated: ['kind.app_updated', 'tone-gray', 'settings'],
  queue_added: ['kind.queue_added', 'tone-gray', 'plus'],
  queue_approve: ['kind.queue_approve', 'tone-green', 'check'],
  queue_unapprove: ['kind.queue_unapprove', 'tone-gray', 'x'],
  queue_cancel: ['kind.queue_cancel', 'tone-gray', 'xcircle'],
  queue_reorder: ['kind.queue_reorder', 'tone-gray', 'list'],
  queue_notes_updated: ['kind.queue_notes_updated', 'tone-gray', 'list'],
  queue_deleted: ['kind.queue_deleted', 'tone-gray', 'xcircle'],
  global_paused: ['kind.global_paused', 'tone-red', 'pause'],
  global_resumed: ['kind.global_resumed', 'tone-green', 'play'],
  submission_reconciled: ['kind.submission_reconciled', 'tone-blue', 'activity'],
  app_rejected_paused: ['kind.app_rejected_paused', 'tone-red', 'octx'],
  worker_warning: ['kind.worker_warning', 'tone-amber', 'alert'],
  submit_started: ['kind.submit_started', 'tone-accent', 'send'],
  submit_confirmed: ['kind.submit_confirmed', 'tone-green', 'check'],
  submit_uncertain: ['kind.submit_uncertain', 'tone-red', 'alert'],
  submit_preflight_failed: ['kind.submit_preflight_failed', 'tone-amber', 'alert'],
};
const RECONCILED = {
  submitted: ['reconciled.submitted', 'tone-blue', 'hourglass'],
  complete: ['reconciled.complete', 'tone-green', 'check'],
  rejected: ['reconciled.rejected', 'tone-red', 'octx'],
  uncertain: ['reconciled.uncertain', 'tone-amber', 'alert'],
  cancelled: ['reconciled.cancelled', 'tone-gray', 'xcircle'],
};

// 화면 한 줄에 필요한 값: 제목, 색, 아이콘, 보조 문구, 툴팁
// labels: { warning: 경고 코드 문구표, queueItem: id → 큐 항목 }
export function describeEvent(event, { warning = {}, queueItem = () => undefined } = {}) {
  let [titleKey, tone, iconName] = KIND[event.kind] ?? ['kind.fallback', 'tone-gray', 'activity'];
  let title = '';
  let detail = '';
  let detailTitle = '';
  if (event.kind === 'slot_changed') {
    const move = event.transition ?? parseSlotDetail(event.detail) ?? { from: null, to: null };
    ({ title, tone, icon: iconName } = slotTransition(move.from, move.to));
  } else if (event.kind === 'notified') {
    [titleKey, tone, iconName] = NOTIFIED[event.detail] ?? KIND.notified;
  } else if (event.kind === 'events_pruned') {
    detail = t('eventsPruned.detail', { detail: event.detail });
  } else if (event.kind === 'submission_resolved') {
    const status = event.detail.split(':')[1];
    if (RECONCILED[status]) titleKey += `|${RECONCILED[status][0]}`;
  } else if (event.kind === 'worker_warning') {
    detail = [...(event.details ?? [event.detail])].map(code => syncWarning(code) || warning[code] || stripUuid(code)).join(' · ');
  } else if (event.kind === 'submission_reconciled' && RECONCILED[event.detail]) {
    [titleKey, tone, iconName] = RECONCILED[event.detail];
  }
  if (!title) {
    const [base, extra] = titleKey.split('|');
    title = t(base);
    if (extra) title += ` · ${t(extra)}`;
  }
  if (event.kind === 'worker_warning' && event.count > 1) title = t('warning.count', { title, count: event.count });
  const item = event.queueId ? queueItem(event.queueId) : undefined;
  if (item) {
    const label = versionLabel(item.version, item.build);
    detail = label.text;
    detailTitle = label.title;
  } else if (event.kind === 'queue_deleted' && event.detail) {
    detail = `#${stripUuid(event.detail)}`;
  } else if (event.queueId && !detail) {
    detail = `#${event.queueId}`;
  }
  return { title, tone, icon: iconName, detail, detailTitle: detailTitle || detail };
}
