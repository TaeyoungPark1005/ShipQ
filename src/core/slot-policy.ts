import type { QueueItem, Slot, Snapshot } from '../types.js';

const rejectedVersions = new Set([
  'REJECTED', 'METADATA_REJECTED', 'DEVELOPER_REJECTED', 'INVALID_BINARY',
]);
const busyVersions = new Set([
  'WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE',
  'WAITING_FOR_EXPORT_COMPLIANCE', 'PROCESSING_FOR_APP_STORE', 'PROCESSING_FOR_DISTRIBUTION', 'ACCEPTED',
  'READY_FOR_REVIEW', 'PENDING_CONTRACT', 'PREORDER_READY_FOR_SALE',
]);
const freeVersions = new Set([
  'PREPARE_FOR_SUBMISSION', 'READY_FOR_SALE', 'READY_FOR_DISTRIBUTION',
  'DEVELOPER_REMOVED_FROM_SALE', 'REMOVED_FROM_SALE', 'REPLACED_WITH_NEW_VERSION',
]);
const busyReviews = new Set([
  'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'CANCELING', 'COMPLETING',
]);

export function appleSlot(version: string, reviews: string[]): Slot {
  if (rejectedVersions.has(version) || reviews.includes('UNRESOLVED_ISSUES')) return 'REJECTED';
  if (busyVersions.has(version) || reviews.some(state => busyReviews.has(state))) return 'OCCUPIED';
  if (freeVersions.has(version) && reviews.every(state => state === 'COMPLETE' || state === 'CANCELED')) return 'FREE';
  return 'UNKNOWN';
}

export function playSlot(state: string): Slot {
  switch (state) {
    case 'AVAILABLE':
    case 'PUBLISHED': return 'FREE';
    case 'APPROVED':
    case 'IN_REVIEW': return 'OCCUPIED';
    case 'REJECTED': return 'REJECTED';
    default: return 'UNKNOWN';
  }
}

/** Queue position is per app. A stable tie break keeps repeated runs deterministic. */
export function nextApproved(items: readonly QueueItem[]): QueueItem | undefined {
  return items.filter(item => item.status === 'queued' && item.approved)
    .sort((a, b) => a.position - b.position || a.id - b.id)[0];
}

/** Match immutable artifact identity before clearing a potentially submitted item. */
export function observedOutcome(item: QueueItem, snapshot: Snapshot): 'submitted' | 'complete' | 'rejected' | undefined {
  if (item.version !== snapshot.version || item.build !== (snapshot.artifactId === undefined ? snapshot.build : snapshot.artifactId)) return undefined;
  if (snapshot.slot === 'REJECTED') return 'rejected';
  if (snapshot.slot === 'FREE' && /^(READY_FOR_DISTRIBUTION|READY_FOR_SALE|AVAILABLE|PUBLISHED)$/.test(snapshot.state)) return 'complete';
  if (snapshot.slot === 'OCCUPIED' && /^(WAITING_FOR_REVIEW|IN_REVIEW|ACCEPTED|PENDING_DEVELOPER_RELEASE|PENDING_APPLE_RELEASE|PROCESSING_FOR_APP_STORE|PROCESSING_FOR_DISTRIBUTION|APPROVED)$/.test(snapshot.state)) return 'submitted';
  return undefined;
}
