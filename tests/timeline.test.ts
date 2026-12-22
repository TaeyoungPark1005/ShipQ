import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
// @ts-expect-error 브라우저용 순수 ESM 모듈(타입 선언 없음)
import * as tl from '../public/timeline.js';

const ev = (id: number, kind: string, detail = '', at = '2026-12-15T10:00:00.000Z', appId = 1, queueId: number | null = null) =>
  ({ id, kind, detail, at, appId, queueId });

test('review view hides sync warnings and unknown round trips but keeps real changes', () => {
  // 최신순 입력
  const events = [
    ev(9, 'slot_changed', 'OCCUPIED:FREE', '2026-12-16T01:32:05Z'),
    ev(8, 'slot_changed', 'UNKNOWN:OCCUPIED'),
    ev(7, 'worker_warning', 'provider_slot_unknown'),
    ev(6, 'slot_changed', 'OCCUPIED:UNKNOWN'),
    ev(5, 'slot_changed', 'UNKNOWN:REJECTED'),
    ev(4, 'slot_changed', 'FREE:UNKNOWN'),
    ev(3, 'slot_changed', 'OCCUPIED:FREE'),
    ev(2, 'slot_changed', 'UNKNOWN:OCCUPIED'),
    ev(1, 'app_added'),
  ];
  const review = tl.timelineEvents(events, 'review');
  assert.deepEqual(review.map((e: { id: number }) => e.id), [9, 8, 5, 3, 2, 1]);
  const titles = review.map((e: unknown) => tl.describeEvent(e).title);
  assert.deepEqual(titles, ['심사 완료', '재심사 시작', '심사 리젝', '심사 완료', '심사 중 확인', '앱 등록']);
  assert.equal(tl.timelineEvents([], 'review').length, 0);
  // 같은 상태로 돌아온 깜빡임만 있으면 0건
  assert.deepEqual(tl.reviewEvents([ev(3, 'slot_changed', 'UNKNOWN:OCCUPIED'), ev(2, 'worker_warning', 'x'), ev(1, 'slot_changed', 'OCCUPIED:UNKNOWN'), ev(0, 'slot_changed', 'FREE:OCCUPIED')])
    .map((e: { id: number }) => e.id), [0]);
});

test('all view keeps every event and groups consecutive warnings', () => {
  const events = [ev(4, 'slot_changed', 'UNKNOWN:OCCUPIED'), ev(3, 'worker_warning', 'provider_slot_unknown'), ev(2, 'worker_warning', 'ASC_SYNC_UNAVAILABLE'), ev(1, 'slot_changed', 'OCCUPIED:UNKNOWN')];
  const all = tl.timelineEvents(events, 'all');
  assert.equal(all.length, 3);
  const warning = tl.describeEvent(all[1], { warning: { provider_slot_unknown: '슬롯 상태를 확인하지 못함' } });
  assert.equal(warning.title, '동기화 경고 2건');
  assert.equal(warning.detail, '슬롯 상태를 확인하지 못함 · ASC_SYNC_UNAVAILABLE');
  assert.equal(tl.describeEvent(all[2]).title, '상태 확인 안 됨');
});

test('slot transitions read as review events', () => {
  const t = (from: string | null, to: string) => tl.slotTransition(from, to);
  assert.deepEqual(t('OCCUPIED', 'FREE'), { title: '심사 완료', tone: 'tone-green', icon: 'check' });
  assert.deepEqual(t('FREE', 'OCCUPIED'), { title: '심사 시작', tone: 'tone-blue', icon: 'hourglass' });
  assert.equal(t('OCCUPIED', 'REJECTED').title, '심사 리젝');
  assert.equal(t('OCCUPIED', 'REJECTED').tone, 'tone-red');
  assert.equal(t('REJECTED', 'OCCUPIED').title, '재심사 시작');
  assert.equal(t('REJECTED', 'FREE').title, '리젝 해제');
  assert.equal(t(null, 'FREE').title, '빈 슬롯 확인');
});

test('versions drop uuids from screen text and keep them for tooltips', () => {
  const uuid = 'b335ffde-81a3-4940-ad29-34ac951fe4c1';
  assert.deepEqual(tl.versionLabel('1.0.7', uuid), { text: '1.0.7', title: `1.0.7 (${uuid})` });
  assert.deepEqual(tl.versionLabel('1.0.7', '74'), { text: '1.0.7 (74)', title: '1.0.7 (74)' });
  assert.equal(tl.stripUuid(`1.0.7 (${uuid.toUpperCase()})`), '1.0.7');
  const item = { id: 1, version: '1.0.7', build: uuid };
  const view = tl.describeEvent(ev(1, 'queue_added', '', undefined, 1, 1), { queueItem: () => item });
  assert.equal(view.detail, '1.0.7');
  assert.match(view.detailTitle, new RegExp(uuid));
});

test('injected timezone day groups and clock labels', () => {
  const zone = 'Asia/Tokyo';
  const now = Date.parse('2026-12-16T03:00:00Z');
  assert.equal(tl.localDayLabel('2026-12-15T15:30:00Z', now, zone), '오늘');
  assert.equal(tl.localDayLabel('2026-12-15T14:59:00Z', now, zone), '어제');
  assert.equal(tl.localDayLabel('2026-12-13T01:00:00Z', now, zone), '12월 13일');
  assert.equal(tl.localDayLabel('2025-12-13T01:00:00Z', now, zone), '2025년 12월 13일');
  assert.equal(tl.localClock('2026-12-16T01:42:00Z', zone), '오전 10:42');
  assert.equal(tl.localClock('2026-12-15T15:05:00Z', zone), '오전 12:05');
  assert.equal(tl.localClock('2026-12-16T05:07:00Z', zone), '오후 2:07');
  const days = tl.groupByDay([ev(3, 'a', '', '2026-12-16T01:00:00Z'), ev(2, 'a', '', '2026-12-15T16:00:00Z'), ev(1, 'a', '', '2026-12-15T10:00:00Z')], now, zone);
  assert.deepEqual(days.map((d: { label: string; entries: unknown[] }) => [d.label, d.entries.length]), [['오늘', 2], ['어제', 1]]);
});

test('day labels stay calendar-based across daylight saving changes', () => {
  const zone = 'America/New_York';
  const now = Date.parse('2026-03-09T01:00:00Z');
  assert.equal(tl.localDayLabel('2026-03-08T14:30:00Z', now, zone), '오늘');
  assert.equal(tl.localDayLabel('2026-03-07T13:00:00Z', now, zone), '어제');
  assert.equal(tl.localDayLabel('2026-11-01T13:00:00Z', Date.parse('2026-11-02T05:00:00Z'), zone), '어제');
});

test('app version shows name and build once', () => {
  const v = (version: string | null, build: string | null) => tl.appVersion(version, build).text;
  assert.equal(v('1.0.7', '76'), 'v1.0.7 (76)');
  // Android는 "버전코드 (버전이름)"과 버전코드가 같이 온다
  assert.equal(v('11 (1.0.0)', '11'), 'v1.0.0 (11)');
  assert.equal(v('11 (1.0.0)', null), 'v1.0.0 (11)');
  assert.equal(v('1.0.0 (11)', null), 'v1.0.0 (11)');
  assert.equal(v('v2.1', '2.1'), 'v2.1');
  assert.equal(v('1.2.0', 'b335ffde-81a3-4940-ad29-34ac951fe4c1'), 'v1.2.0');
  assert.equal(v(null, '42'), '빌드 42');
  assert.equal(v(null, null), '');
  assert.equal(tl.appVersion('11 (1.0.0)', '11').short, 'v1.0.0');
});

test('timeline module copy follows the user copy rules', async () => {
  const source = await readFile(new URL('../public/timeline.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /—|innerHTML|document\.|\.style\b/);
  for (const [, label] of source.matchAll(/\['([^']*[가-힣][^']*)'/g)) assert.doesNotMatch(label, /\.$/, label);
});

test('notification and recovery events use Korean labels and keep operational noise out of reviews', () => {
  const notifications = {
    approved: '심사 통과 알림', rejected: '심사 리젝 알림', stalled: '심사 지연 알림',
    auto_submit_ok: '자동 제출 완료', auto_submit_failed: '자동 제출 실패',
    auto_submit_uncertain: '자동 제출 실패 · 결과 확인 필요', submission_stuck: '제출 결과 확인 알림',
    sync_failing: '스토어 조회 실패 알림',
  };
  const events = Object.entries(notifications).map(([kind, label], i) => {
    const event = ev(i, 'notified', kind);
    assert.equal(tl.describeEvent(event).title, label);
    return event;
  });
  assert.equal(tl.describeEvent(events[2], { platform: 'android' }).title, '심사 지연 알림');
  events.push(ev(8, 'submission_resolved', 'uncertain:cancelled:not_submitted'),
    ev(9, 'lock_auto_cleared'), ev(10, 'lock_cleared'), ev(11, 'events_pruned', '23'));
  assert.deepEqual(tl.reviewEvents(events).map((e: { id: number }) => e.id), [0,1,2,3,4,5,6,8]);
  assert.equal(tl.allEvents(events).length, events.length);
  assert.deepEqual(events.slice(-4).map(event => tl.describeEvent(event).title),
    ['제출 결과 해소 · 취소됨', '실행 락 자동 정리', '실행 락 정리', '오래된 기록 정리']);
  assert.equal(tl.describeEvent(events.at(-1)).detail, '23건 삭제');
  assert.equal(tl.describeEvent(ev(12, 'worker_warning', 'ASC_SYNC_UNAVAILABLE:AUTH')).detail, '스토어 키 확인 필요');
});

test('notification filter keeps only notified events, including sync failures and pending release', () => {
  const list = tl.timelineEvents([ev(4, 'notified', 'pending_release'), ev(3, 'app_added'),
    ev(2, 'notified', 'sync_failing'), ev(1, 'worker_warning')], 'notifications');
  assert.deepEqual(list.map((row: { id: number }) => row.id), [4, 2]);
  assert.equal(tl.describeEvent(list[0]).title, '출시 대기 중 알림');
  assert.deepEqual(tl.timelineEvents([], 'notifications'), []);
});

test('popover picks the newest three actionable notifications in the last 24 hours', () => {
  const now = Date.parse('2026-12-19T00:00Z');
  const row = (appId: number | null, age: number) => ({ appId, at: new Date(now - age).toISOString(), kind: 'approved' });
  const list = [row(1, 300), row(null, 0), row(2, 0), row(3, 100), row(4, 200), row(5, -1)];
  assert.deepEqual(tl.recentNotifications(list, now).map((item: { appId: number }) => item.appId), [2, 3, 4]);
  assert.deepEqual(tl.recentNotifications([row(1, 86400000), row(2, 86399999), { appId: 3, at: 'invalid' }], now),
    [row(2, 86399999)]);
});

test('popover hides recovered sync failure notifications but keeps active failures and other notices', () => {
  const now = Date.parse('2026-12-19T00:00Z');
  const row = (id: number, appId: number, kind: string, age: number) =>
    ({ id, appId, kind, at: new Date(now - age).toISOString() });
  const apps = [
    { id: 1, sync: { failCount: 0, error: null } },
    { id: 2, sync: { failCount: 2, error: 'AUTH' } },
    { id: 3, sync: { failCount: 0, error: 'AUTH' } },
  ];
  const rows = [
    row(1, 1, 'sync_failing', 5 * 60_000),
    row(2, 1, 'approved', 10 * 60_000),
    row(3, 2, 'sync_failing', 20 * 60_000),
  ];
  assert.deepEqual(tl.recentNotifications(rows, apps, now).map((item: { id: number }) => item.id), [2, 3]);
  assert.deepEqual(tl.recentNotifications([row(4, 1, 'approved', 0), row(5, 1, 'rejected', 60_000)], apps, now)
    .map((item: { id: number }) => item.id), [4, 5]);
  assert.deepEqual(tl.recentNotifications([row(6, 3, 'sync_failing', 0)], apps, now).map((item: { id: number }) => item.id), [6]);
  assert.deepEqual(tl.recentNotifications(rows, now).map((item: { id: number }) => item.id), [1, 2, 3]);
  const recoveredTopThree = [
    row(7, 1, 'sync_failing', 5 * 60_000), row(8, 1, 'sync_failing', 10 * 60_000),
    row(9, 1, 'sync_failing', 15 * 60_000), row(10, 1, 'approved', 20 * 60_000),
  ];
  assert.deepEqual(tl.recentNotifications(recoveredTopThree, apps, now), []);
});
