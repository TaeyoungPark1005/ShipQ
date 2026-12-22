import assert from 'node:assert/strict';
import test from 'node:test';
import { backfillCycles, reviewStats, type ReviewCycle } from '../src/core/review-stats.js';

const iso = (h: number) => new Date(h * 3_600_000).toISOString();
const sample = (hours: number, overrides: Partial<ReviewCycle> = {}) => ({
  startedAt: iso(0), endedAt: iso(hours), approvedAt: null, outcome: 'approved' as const,
  startedSource: 'store' as const, ...overrides,
});

test('empty and small samples suppress values and exclude invalid, withdrawn, unknown and open cycles', () => {
  assert.deepEqual(reviewStats([]), { sampleCount: 0, observedOnly: false, observedCount: 0,
    medianHours: null, minHours: null, maxHours: null, rejectionRate: null });
  assert.deepEqual(reviewStats([sample(1), sample(3), sample(5, { endedAt: null }), sample(-1),
    sample(4, { approvedAt: iso(5) }), sample(3, { startedAt: 'bad' }), sample(3, { outcome: 'unknown' }),
    sample(4, { outcome: 'withdrawn' })]), { sampleCount: 2, observedOnly: false, observedCount: 0,
    medianHours: null, minHours: null, maxHours: null, rejectionRate: null });
});

test('median measures time to decision, with mixed sources and a rejection fraction', () => {
  const samples = [sample(100, { approvedAt: iso(2) }), sample(4, { outcome: 'rejected', startedSource: 'backfill' }),
    sample(6, { startedSource: 'observed' })];
  assert.deepEqual(reviewStats(samples), { medianHours: 4, minHours: 2, maxHours: 6, rejectionRate: 1/3,
    sampleCount: 3, observedOnly: false, observedCount: 2 });
  assert.equal(reviewStats([...samples, sample(9)]).medianHours, 5);
});

test('range is limited to ten newest decisions, median uses all eligible reviews', () => {
  const rows = Array.from({ length: 11 }, (_, i) => sample(i + 1, { startedSource: 'observed' }));
  assert.deepEqual(reviewStats(rows), { medianHours: 6, minHours: 2, maxHours: 11, rejectionRate: 0,
    sampleCount: 11, observedOnly: true, observedCount: 11 });
});

test('backfill follows independent apps across missing observations and never infers approval from FREE', () => {
  const event = (appId: number, h: number, detail: string) => ({ appId, at: iso(h), detail });
  assert.deepEqual(backfillCycles([event(2, 0, 'UNKNOWN:FREE'), event(1, 1, 'FREE:OCCUPIED'),
    event(1, 2, 'OCCUPIED:UNKNOWN'), event(2, 3, 'UNKNOWN:OCCUPIED'), event(1, 4, 'UNKNOWN:OCCUPIED'),
    event(1, 5, 'OCCUPIED:FREE'), event(2, 6, 'OCCUPIED:REJECTED'), event(2, 7, 'REJECTED:OCCUPIED'),
    { appId: 2, at: 'bad', detail: 'OCCUPIED:FREE' }, event(1, 8, 'invalid')]), [
    { appId: 1, startedAt: iso(1), endedAt: iso(5), outcome: 'unknown' },
    { appId: 2, startedAt: iso(3), endedAt: iso(6), outcome: 'rejected' },
    { appId: 2, startedAt: iso(7), endedAt: null, outcome: null },
  ]);
});
