import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Repository } from '../src/db/repository.js';
import { lockStatus, resolveSubmission, tick } from '../src/core/worker.js';
import { createReviewServer } from '../src/server/index.js';
import { listen } from '../electron/runtime.js';
import type { Adapter, Snapshot } from '../src/types.js';

const free: Snapshot = { slot: 'FREE', state: 'PREPARE_FOR_SUBMISSION', version: '1' };
function setup(t: TestContext) {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const app = repo.addApp({ slug: 'app', platform: 'ios', bundleId: 'test.app', repoPath: '/repo' });
  const input = { appId: app.id, version: '1', build: 'resource' };
  const first = repo.addQueue(input, true);
  const second = repo.addQueue({ ...input, version: '2', build: 'next', keepQueued: true }, true);
  repo.recordSnapshot(app.id, free);
  assert.ok(repo.claim(app, first));
  repo.finish(first, 'uncertain');
  const reads: number[] = [];
  const adapter = (snapshot: Snapshot): Adapter => ({
    async syncApp(target) {
      reads.push(target.id);
      assert.equal(lockStatus(repo).held, true);
      return snapshot;
    },
    async submitVersion() { assert.fail('resolve must never submit'); },
  });
  return { repo, app, input, first, second, adapter, reads };
}

test('resolve rechecks only the active app, refuses errors and protects occupied artifacts', async t => {
  const { repo, app, first, second, adapter, reads } = setup(t);
  assert.equal(repo.overview().queue[0].stuck, true);
  await assert.rejects(resolveSubmission(repo, second.id, 'complete', adapter(free)), /queue_item_not_active/);
  assert.deepEqual(reads, []);
  await assert.rejects(resolveSubmission(repo, first.id, 'not_submitted',
    adapter({ slot: 'UNKNOWN', state: 'UNKNOWN', error: 'NETWORK' })), /store_state_unavailable/);
  assert.equal(repo.item(first.id).status, 'uncertain');
  await assert.rejects(resolveSubmission(repo, first.id, 'complete', adapter({ ...free, version: '2' })), /store_version_mismatch/);
  const busy: Snapshot = { slot: 'OCCUPIED', state: 'IN_REVIEW', version: '1', build: '10', artifactId: 'resource' };
  await assert.rejects(resolveSubmission(repo, first.id, 'not_submitted', adapter(busy)), /store_shows_submission/);
  assert.equal(repo.item(first.id).status, 'submitted');
  assert.equal(repo.overview().queue[0].stuck, false);
  assert.equal(lockStatus(repo).held, false);
  assert.deepEqual(reads, [app.id, app.id, app.id]);
  assert.equal(repo.events().some(e => e.kind === 'submission_resolved'), false);
  repo.recordSnapshot(app.id, free);
  assert.equal(repo.overview().queue[0].stuck, true);
});

test('cancel frees the next candidate and permits unapproved re-registration', async t => {
  const { repo, app, first, second, adapter, input } = setup(t);
  const item = await resolveSubmission(repo, first.id, 'not_submitted', adapter(free));
  assert.equal(item.status, 'cancelled');
  assert.equal(item.approved, false);
  assert.partialDeepStrictEqual(repo.events()[0], { kind: 'submission_resolved', appId: app.id,
    queueId: first.id, detail: 'uncertain:cancelled:not_submitted' });
  assert.equal(repo.candidate(app.id, true)?.id, second.id);
  assert.equal(repo.addQueue(input).approved, false);
});

test('exact completion evidence wins over cancellation and manual completion needs a matching free version', async t => {
  for (const evidence of [true, false]) {
    const { repo, first, adapter } = setup(t);
    const snapshot = evidence ? { ...free, state: 'READY_FOR_SALE', artifactId: first.build } : free;
    const outcome = evidence ? 'not_submitted' : 'complete';
    assert.equal((await resolveSubmission(repo, first.id, outcome, adapter(snapshot))).status, 'complete');
    assert.equal(repo.events()[0].detail, 'uncertain:complete:' + outcome);
  }
});

test('stuck notices are once per item and resolution cannot race another worker', async t => {
  const { repo, first, adapter } = setup(t);
  const notices: string[] = [];
  for (let i = 0; i < 2; i++) {
    await tick(repo, { syncOnly: true, notify: async (_, __, ___, meta) => { notices.push(meta!.kind); } }, {
      ...adapter(free),
      async syncApp() {
        await assert.rejects(resolveSubmission(repo, first.id, 'complete', adapter(free)), /worker_busy/);
        return free;
      },
    });
  }
  assert.deepEqual(notices, ['submission_stuck']);
});

test('serve requires strict confirmations before store reads or lock recovery', async t => {
  const { repo, first, adapter, reads } = setup(t);
  const server = createReviewServer(repo, { adapter: adapter(free) });
  const base = await listen(server, 0);
  t.after(() => server.close());
  const post = (path: string, body: object) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const path = 'api/queue/' + first.id + '/resolve';
  assert.equal((await (await fetch(base + 'api/lock')).json()).held, false);
  assert.equal((await post('api/lock/clear', { confirm: 1 })).status, 400);
  assert.equal((await post(path, { outcome: 'complete' })).status, 400);
  assert.equal((await post(path, { outcome: 'bad', confirm: true })).status, 400);
  assert.deepEqual(reads, []);
  assert.equal((await (await post(path, { outcome: 'complete', confirm: true })).json()).status, 'complete');
});
