import assert from 'node:assert/strict';
import test from 'node:test';
import type { QueueItem, Slot } from '../src/types.js';
import { appleSlot, nextApproved, observedOutcome, playSlot } from '../src/core/slot-policy.js';

test('Apple maps every documented version-state class; unfamiliar states block', () => {
  const groups: Record<Slot, string[]> = {
    REJECTED: ['REJECTED', 'METADATA_REJECTED', 'DEVELOPER_REJECTED', 'INVALID_BINARY'],
    OCCUPIED: ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE',
      'WAITING_FOR_EXPORT_COMPLIANCE', 'PROCESSING_FOR_APP_STORE', 'PROCESSING_FOR_DISTRIBUTION', 'ACCEPTED', 'READY_FOR_REVIEW',
      'PENDING_CONTRACT', 'PREORDER_READY_FOR_SALE'],
    FREE: ['PREPARE_FOR_SUBMISSION', 'READY_FOR_SALE', 'READY_FOR_DISTRIBUTION',
      'DEVELOPER_REMOVED_FROM_SALE', 'REMOVED_FROM_SALE', 'REPLACED_WITH_NEW_VERSION'],
    UNKNOWN: ['', 'NOT_APPLICABLE', 'NEW_VERSION_STATE'],
  };
  for (const [slot, states] of Object.entries(groups)) {
    for (const state of states) assert.equal(appleSlot(state, []), slot, state);
  }
});
test('Apple review submissions can override a free version or busy version', () => {
  for (const review of ['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'CANCELING', 'COMPLETING']) {
    assert.equal(appleSlot('PREPARE_FOR_SUBMISSION', ['COMPLETE', review]), 'OCCUPIED', review);
  }
  assert.equal(appleSlot('IN_REVIEW', ['UNRESOLVED_ISSUES']), 'REJECTED');
  assert.equal(appleSlot('PREPARE_FOR_SUBMISSION', ['NEW_REVIEW_STATE']), 'UNKNOWN');
  assert.equal(appleSlot('READY_FOR_SALE', ['COMPLETE', 'CANCELED']), 'FREE');
});
test('Play accepts only explicitly trusted review and availability states', () => {
  assert.equal(playSlot('APPROVED'), 'OCCUPIED');
  assert.equal(playSlot('AVAILABLE'), 'FREE');
  assert.equal(playSlot('IN_REVIEW'), 'OCCUPIED');
  assert.equal(playSlot('REJECTED'), 'REJECTED');
  assert.equal(playSlot('PUBLISHED'), 'FREE');
  for (const state of ['DRAFT', 'PENDING', 'UNKNOWN', '']) assert.equal(playSlot(state), 'UNKNOWN', state);
});
test('FIFO skips unapproved and terminal items, and breaks position ties by original ID', () => {
  const item = (id: number, position: number, approved = true, status = 'queued'): QueueItem =>
    ({ id, position, approved, status, appId: 1, version: '1', build: String(id), notes: {} });
  assert.equal(nextApproved([item(3, 2), item(2, 2), item(4, 3), item(1, 1, false), item(5, 1, true, 'complete')])?.id, 2);
  assert.equal(nextApproved([item(1, 3), item(9, 1)])?.id, 9);
  assert.equal(nextApproved([item(1, 1, false)]), undefined);
});

test('reconciliation requires exact artifact identity and an authoritative outcome', () => {
  const item: QueueItem = { id: 1, appId: 1, version: '1', build: 'b1', notes: {}, approved: true, status: 'uncertain', position: 1 };
  const same = { version: '1', build: 'b1' };
  assert.equal(observedOutcome(item, { ...same, slot: 'FREE', state: 'PREPARE_FOR_SUBMISSION' }), undefined);
  assert.equal(observedOutcome(item, { ...same, slot: 'OCCUPIED', state: 'READY_FOR_REVIEW' }), undefined);
  assert.equal(observedOutcome(item, { ...same, slot: 'UNKNOWN', state: 'UNRECOGNIZED' }), undefined);
  assert.equal(observedOutcome(item, { ...same, slot: 'OCCUPIED', state: 'IN_REVIEW' }), 'submitted');
  assert.equal(observedOutcome(item, { ...same, slot: 'REJECTED', state: 'REJECTED' }), 'rejected');
  assert.equal(observedOutcome(item, { ...same, slot: 'FREE', state: 'PUBLISHED' }), 'complete');
  assert.equal(observedOutcome(item, { ...same, build: 'b0', slot: 'FREE', state: 'PUBLISHED' }), undefined);
  assert.equal(observedOutcome(item, { ...same, version: '0', slot: 'FREE', state: 'PUBLISHED' }), undefined);
});

test('ASC display numbers never substitute for a missing or different resource ID', () => {
  const item: QueueItem = { id: 1, appId: 1, version: '1', build: '76', approved: true, notes: {}, position: 1, status: 'submitted' };
  const seen = { version: '1', build: '76', slot: 'FREE' as const, state: 'READY_FOR_SALE' };
  assert.equal(observedOutcome(item, { ...seen, artifactId: null }), undefined);
  assert.equal(observedOutcome(item, { ...seen, artifactId: '900' }), undefined);
  assert.equal(observedOutcome({ ...item, build: '900' }, { ...seen, artifactId: '900' }), 'complete');
});
