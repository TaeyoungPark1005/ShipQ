import assert from 'node:assert/strict';
import test from 'node:test';
import { blockers } from '../src/core/blockers.js';
import { Repository } from '../src/db/repository.js';

test('blockers follow display priority and distinguish manual and automatic heads', () => {
  const ready = { globalPaused: false, appPaused: false, slot: 'FREE', active: false, autoSubmit: true,
    headUnapproved: false, hasApproved: true, notesMissing: false, writeEnabled: true,
    platform: 'ios', releaseType: 'AFTER_APPROVAL' } as const;
  assert.deepEqual(blockers(ready), []);
  assert.deepEqual(blockers({ ...ready, preflightFailed: true }), ['preflight_failed']);
  assert.deepEqual(blockers({ ...ready, globalPaused: true, appPaused: true, slot: 'OCCUPIED', active: true,
    headUnapproved: true, hasApproved: false, notesMissing: true, writeEnabled: false,
    platform: 'android', releaseType: 'MANUAL' }), ['global_paused','app_paused','slot_occupied',
    'active_submission','head_unapproved','no_approved_item','notes_missing','write_approval_missing','play_manual_unsupported']);
  assert.deepEqual(blockers({ ...ready, slot: 'UNKNOWN', platform: 'android' }), ['slot_unknown']);
  assert.deepEqual(blockers({ ...ready, slot: 'REJECTED', autoSubmit: false, headUnapproved: true }),
    ['slot_rejected', 'auto_submit_off']);
});

test('overview selects the manual candidate or shows the blocked automatic head', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const { id } = repo.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const head = repo.addQueue({ appId: id, version: '1', build: '1' });
  const next = repo.addQueue({ appId: id, version: '2', build: '2', notes: { ko: '개선' }, keepQueued: true }, true);
  assert.equal(repo.app(id).next.itemId, next.id);
  repo.patchApp(id, { autoSubmit: true });
  assert.deepEqual(repo.overview().apps[0].next, { itemId: head.id, version: '1', lastOutcome: null,
    lastOutcomeAt: null, blockers: ['slot_unknown','head_unapproved','notes_missing','write_approval_missing'] });
});
