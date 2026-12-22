export type ReviewOutcome = 'approved' | 'rejected' | 'withdrawn' | 'unknown';
export interface ReviewCycle {
  id: number;
  appId: number;
  version: string | null;
  build: string | null;
  startedAt: string;
  approvedAt: string | null;
  endedAt: string | null;
  outcome: ReviewOutcome | null;
  startedSource: 'store' | 'observed' | 'backfill';
  queueId: number | null;
}

type Sample = Pick<ReviewCycle, 'startedAt' | 'approvedAt' | 'endedAt' | 'outcome' | 'startedSource'>;

export function reviewStats(cycles: readonly Sample[]) {
  // Release waiting time is not review time. A slot becoming free alone does not prove approval.
  const samples = [];
  for (const cycle of cycles) {
    if (!cycle.endedAt || (cycle.outcome !== 'approved' && cycle.outcome !== 'rejected')) continue;
    const end = Date.parse(cycle.endedAt);
    const decision = cycle.outcome === 'approved' && cycle.approvedAt ? Date.parse(cycle.approvedAt) : end;
    const hours = (decision - Date.parse(cycle.startedAt)) / 3_600_000;
    if (Number.isFinite(hours) && hours >= 0 && decision <= end) {
      samples.push({ end, hours, rejected: cycle.outcome === 'rejected', observed: cycle.startedSource !== 'store' });
    }
  }
  const sampleCount = samples.length;
  const observedCount = samples.filter(row => row.observed).length;
  const base = { sampleCount, observedCount, observedOnly: sampleCount > 0 && observedCount === sampleCount };
  if (sampleCount < 3) return { ...base, medianHours: null, minHours: null, maxHours: null, rejectionRate: null };
  const recent = samples.sort((a, b) => b.end - a.end).slice(0, 10).map(row => row.hours);
  const hours = samples.map(row => row.hours).sort((a, b) => a - b);
  const mid = Math.floor(sampleCount / 2);
  return {
    ...base, medianHours: sampleCount % 2 ? hours[mid] : (hours[mid - 1] + hours[mid]) / 2,
    minHours: Math.min(...recent), maxHours: Math.max(...recent),
    rejectionRate: samples.filter(row => row.rejected).length / sampleCount,
  };
}

type Transition = { appId: number; at: string; detail: string };
type Restored = Pick<ReviewCycle, 'appId' | 'startedAt' | 'endedAt' | 'outcome'>;

// Input is in audit insertion order. Missing observations must never split a review.
export function backfillCycles(events: Iterable<Transition>) {
  const open = new Map<number, Restored>();
  const cycles: Restored[] = [];
  for (const { appId, at, detail } of events) {
    const move = /^(?:FREE|REJECTED|OCCUPIED|UNKNOWN):(OCCUPIED|FREE|REJECTED)$/.exec(detail);
    if (!move || !Number.isFinite(Date.parse(at))) continue;
    const cycle = open.get(appId);
    if (move[1] === 'OCCUPIED') {
      if (cycle) continue;
      const started = { appId, startedAt: at, endedAt: null, outcome: null };
      open.set(appId, started);
      cycles.push(started);
    } else if (cycle) {
      cycle.endedAt = at;
      cycle.outcome = move[1] === 'REJECTED' ? 'rejected' : 'unknown';
      open.delete(appId);
    }
  }
  return cycles;
}
