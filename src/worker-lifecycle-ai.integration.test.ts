import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { addDays } from '@/shared/domain/utc-day';
import {
  aiCounts,
  deleteAiCounts,
  digestProgress,
  setDigestProgress,
  setWorkerCalls,
  switchDigest,
  workerCalls,
} from '@/shared/testing/ai';
import { testClock } from '@/shared/testing/clock';
import { insertIncidents, setRollupProgress } from '@/shared/testing/fixtures';
import { holdTransaction, waitUntilWaiting } from '@/shared/testing/locks';
import {
  childEnv,
  exitWithin,
  lifecycleSuite,
  readHeartbeat,
  waitFor,
} from '@/shared/testing/worker-lifecycle';
import {
  FAKE_AI_CALL,
  type FakeAi,
  type ScopedWorker,
} from '@/shared/testing/worker-process';

/**
 * The AI loop of a real worker in a child process. It stood in
 * `worker-lifecycle.integration.test.ts`, the slowest test file, and runs
 * beside it now.
 */

const suite = lifecycleSuite();
const { directory, newOrg, startChild } = suite;

/** A Monday far from every other suite's days, a week on at each call. */
const aiClock = testClock();
const aiMondays = new Set<string>();
function aiMonday() {
  const first = aiClock.day();
  const weekday = new Date(`${first}T00:00:00Z`).getUTCDay();
  const monday = addDays(
    first,
    -((weekday + 6) % 7) - 7 * (aiMondays.size + 1),
  );
  aiMondays.add(monday);
  return monday;
}

/**
 * An organization whose digest of the week before `monday` is due then. Without
 * the incident nothing happened in that week.
 */
async function newDigestOrg(monday: string, { incident = true } = {}) {
  const org = await newOrg();
  await switchDigest(org.orgId, `${addDays(monday, -37)}T12:00:00.000Z`);
  await setRollupProgress(org.orgId, new Date(addDays(monday, -1)));
  if (incident) {
    await insertIncidents(org.orgId, [
      { title: 'made up', startedAt: `${addDays(monday, -5)}T12:00:00.000Z` },
    ]);
  }
  return org;
}

const draftsOf = (orgId: string) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => [
    ...(await tx`
      select week_start::text as week, content->>'summary' as summary
      from ai_drafts
    `),
  ]);

const callsIn = (worker: ScopedWorker) =>
  worker.output().split(FAKE_AI_CALL).length - 1;

describe('Story 7.13: the AI loop of a spawned worker', () => {
  before(() => suite.start());
  after(() => suite.stop(() => deleteAiCounts(aiMondays)));

  const aiEnv = (name: string) => childEnv(join(directory, name), 20_000);

  it('waits on SIGTERM for the call in flight, and begins no other', async () => {
    const monday = aiMonday();
    const first = await newDigestOrg(monday);
    const second = await newDigestOrg(monday);
    const worker = startChild([first.orgId, second.orgId], aiEnv('ai-stop'), {
      now: `${monday}T01:00:00.000Z`,
      answers: 'after-sigterm',
    });
    await waitFor('the call', () => callsIn(worker) === 1);

    worker.child.kill('SIGTERM');

    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
    assert.match(worker.output(), /waiting for the ai pass in flight/);
    assert.doesNotMatch(worker.output(), /"level":50/);
    assert.equal(callsIn(worker), 1);
    assert.deepEqual(await draftsOf(first.orgId), [
      { week: addDays(monday, -7), summary: 'Written by the fake.' },
    ]);
    assert.equal((await digestProgress(first.orgId))?.next, null);
    assert.equal(await digestProgress(second.orgId), undefined);
  });

  it('begins no other visit after SIGTERM, where the one begun sends no call', async () => {
    const monday = aiMonday();
    const quiet = await newDigestOrg(monday, { incident: false });
    const due = await newDigestOrg(monday);
    const now = `${monday}T01:00:00.000Z`;
    await setDigestProgress(quiet.orgId, addDays(monday, -7), 0, now);
    // The first visit cannot finish its week before this ends.
    const held = await holdTransaction(
      quiet.orgId,
      (tx) => tx`select 1 from ai_digest_progress for update`,
    );
    const worker = startChild(
      [quiet.orgId, due.orgId],
      aiEnv('ai-stop-between'),
      { now, answers: 'at-once' },
    );
    try {
      await waitFor('the worker to be ready', () =>
        worker.output().includes('"msg":"Worker is ready"'),
      );
      await waitUntilWaiting(held.pid, 1, 'the first visit');
      worker.child.kill('SIGTERM');
      await waitFor('the shutdown to begin', () =>
        worker.output().includes('Worker is shutting down'),
      );
    } finally {
      await held.commit();
    }

    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
    assert.equal((await digestProgress(quiet.orgId))?.next, null);
    assert.equal(callsIn(worker), 0);
    assert.equal(await digestProgress(due.orgId), undefined);
  });

  it('goes round at its own interval', async () => {
    const { orgId } = await newOrg();
    const path = join(directory, 'ai-interval');
    const worker = startChild([orgId], {
      ...childEnv(path, 120_000),
      WORKER_MAINTENANCE_INTERVAL_MS: '60000',
      WORKER_MONITOR_INTERVAL_MS: '60000',
      NOTIFICATION_PASS_INTERVAL_MS: '60000',
    });
    const first = await waitFor(
      'the first pass',
      () => readHeartbeat(path)?.loops.ai?.lastCompletedAt ?? null,
    );
    await waitFor('another pass', () => {
      const last = readHeartbeat(path)?.loops.ai?.lastCompletedAt;
      return last != null && last !== first;
    });
    worker.child.kill('SIGTERM');
    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
  });

  for (const nth of [1, 3]) {
    it(`has used try ${nth} when it is killed during the call`, async () => {
      const monday = aiMonday();
      const week = addDays(monday, -7);
      const org = await newDigestOrg(monday);
      if (nth > 1) {
        await setDigestProgress(
          org.orgId,
          week,
          nth - 1,
          `${monday}T01:00:00.000Z`,
        );
      }
      const worker = startChild([org.orgId], aiEnv(`ai-dies-${nth}`), {
        now: `${monday}T01:00:00.000Z`,
        answers: 'never',
      });
      await waitFor('the call', () => callsIn(worker) === 1);
      worker.child.kill('SIGKILL');
      await worker.exit;
      assert.deepEqual(await digestProgress(org.orgId), {
        week,
        attempts: nth,
        next: `${monday}T02:00:00.000Z`,
      });
      assert.equal(await workerCalls(monday), 1);

      const later = startChild([org.orgId], aiEnv(`ai-after-${nth}`), {
        now: `${monday}T02:00:00.000Z`,
        answers: 'at-once',
      });
      await waitFor(
        'the week to be finished',
        async () => (await digestProgress(org.orgId))?.next === null,
      );
      later.child.kill('SIGTERM');
      assert.equal(await exitWithin(later, 20_000), 0, later.output());

      // After the third try there is none left, and the week is given up.
      assert.equal(callsIn(later), nth === 3 ? 0 : 1);
      assert.equal(
        later.output().includes('weekly digest given up after its third try'),
        nth === 3,
      );
      assert.equal((await draftsOf(org.orgId)).length, nth === 3 ? 0 : 1);
    });
  }

  it('makes one call between two workers at the same moment', async () => {
    const monday = aiMonday();
    const week = addDays(monday, -7);
    const org = await newDigestOrg(monday);
    // Taken up already, so that both get as far as counting.
    await setDigestProgress(org.orgId, week, 0, `${monday}T01:00:00.000Z`);
    await setWorkerCalls(monday, 0);
    const held = await holdTransaction(
      org.orgId,
      (tx) => tx`
        select 1 from ai_usage
        where scope = 'worker' and day = ${monday} for update
      `,
    );
    const ai: FakeAi = {
      now: `${monday}T01:00:00.000Z`,
      answers: 'at-once',
    };
    const workers = ['ai-one', 'ai-two'].map((name) =>
      startChild([org.orgId], aiEnv(name), ai),
    );
    try {
      for (const worker of workers) {
        await waitFor('a worker to be ready', () =>
          worker.output().includes('"msg":"Worker is ready"'),
        );
      }
      await waitUntilWaiting(held.pid, 2, 'the two workers');
    } finally {
      await held.commit();
    }
    await waitFor(
      'the week to be finished',
      async () => (await digestProgress(org.orgId))?.next === null,
    );
    for (const worker of workers) {
      worker.child.kill('SIGTERM');
      assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
      assert.doesNotMatch(worker.output(), /"level":50/);
    }

    assert.equal(
      workers.reduce((sum, worker) => sum + callsIn(worker), 0),
      1,
    );
    assert.equal((await digestProgress(org.orgId))?.attempts, 1);
    assert.equal((await draftsOf(org.orgId)).length, 1);
    assert.equal(await workerCalls(monday), 1);
    assert.deepEqual(await aiCounts(monday, org), {
      person: 0,
      organization: 1,
      server: 1,
    });
  });
});
