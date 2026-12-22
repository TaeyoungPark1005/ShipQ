import assert from 'node:assert/strict';
import test from 'node:test';
import { Repository } from '../src/db/repository.js';
import { tick } from '../src/core/worker.js';
import type { Adapter } from '../src/types.js';

const input = { slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' };
for (const [error, threshold] of Object.entries({
  AUTH: 1, NOT_FOUND: 1, RATE_LIMIT: 6, SERVER: 6, TIMEOUT: 6, UNEXPECTED: 3, NETWORK: Infinity,
})) test(error + ' counts failures, alerts once per outage and resets on policy UNKNOWN', async t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const { id, sync } = repo.addApp(input);
  assert.deepEqual(sync, { lastAt: null, lastOkAt: null, failCount: 0, error: null, stale: false });
  let failed = true;
  let count = 0;
  const adapter: Adapter = {
    async syncApp() {
      if (failed && error === 'UNEXPECTED') throw Error('private text');
      return { slot: 'UNKNOWN', state: 'UNKNOWN', ...(failed ? { error } : {}) };
    },
    async submitVersion() { assert.fail(); },
  };
  const run = () => tick(repo, { syncOnly: true, notify: async (_, __, ___, meta) => {
    count++;
    assert.equal(meta?.kind, 'sync_failing');
    assert.equal(repo.eventsByApp(id)[0].detail, 'sync_failing');
  } }, adapter);
  for (let i = 1; i <= 7; i++) {
    await run();
    assert.equal(count, Number(i >= threshold));
    assert.partialDeepStrictEqual(repo.app(id).sync, { failCount: i, error, stale: true, lastOkAt: null });
  }
  failed = false;
  await run();
  const ok = repo.app(id).sync;
  assert.ok(ok.lastOkAt && ok.lastAt === ok.lastOkAt);
  assert.partialDeepStrictEqual(ok, { error: null, stale: false, failCount: 0 });
  failed = true;
  for (let i = 0; i < Math.min(threshold, 7); i++) await run();
  assert.equal(count, threshold === Infinity ? 0 : 2);
  assert.equal(repo.app(id).sync.lastOkAt, ok.lastOkAt);
  assert.equal(repo.app(id).next.lastOutcome, null);
  assert.doesNotMatch(JSON.stringify(repo.events()), /private text/);
});

test('stale is strictly older than 3 hours for idle apps and syncOnly preserves the last tick outcome', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const { id } = repo.addApp(input);
  const adapter: Adapter = { async syncApp() { return { slot: 'FREE', state: 'AVAILABLE' }; }, async submitVersion() { assert.fail(); } };
  await tick(repo, {}, adapter);
  const next = repo.app(id).next;
  assert.equal(next.lastOutcome, 'empty');
  assert.ok(next.lastOutcomeAt);
  t.mock.timers.tick(10_800_000);
  assert.equal(repo.app(id).sync.stale, false);
  t.mock.timers.tick(1);
  assert.equal(repo.app(id).sync.stale, true);
  await tick(repo, { syncOnly: true }, adapter);
  assert.deepEqual(repo.app(id).next, next);
  assert.equal(repo.app(id).sync.stale, false);
});
