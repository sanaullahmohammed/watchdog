import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { parseAllowedCidrs } from '@/config/allowed-cidrs';
import config from '@/config/env';
import { checkRegistry } from '@/modules/monitoring/checks/process-check-limiter';
import { buildApp } from '@/server/build-app';
import sql, { closeDbConnection } from '@/shared/db/postgres';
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
import {
  createCheckResultPartitions,
  createMonitor,
  createService,
  insertIncidents,
  scheduleMaintenance,
  setRollupProgress,
  updateMonitor,
} from '@/shared/testing/fixtures';
import { holdTransaction, waitUntilWaiting } from '@/shared/testing/locks';
import { startSmtpStub } from '@/shared/testing/smtp-stub';
import { signUpWithOrg } from '@/shared/testing/tenant';
import {
  startTestEndpoints,
  type TestEndpoints,
} from '@/shared/testing/test-endpoints';
import {
  FAKE_AI_CALL,
  type FakeAi,
  runHealthcheck,
  type ScopedWorker,
  spawnScopedWorker,
} from '@/shared/testing/worker-process';
import { dispatchBudgetMs } from '@/worker-dispatch-budget';
import { createWorkerHealth, type WorkerHealthRecord } from '@/worker-health';
import {
  runAiPass,
  runMonitorPass,
  runNotificationPass,
  startLoop,
} from './worker';

/**
 * Story 5.9: the worker runs checks on its own loop. The real worker runs in a
 * child process scoped to this file's organizations, so its healthcheck and its
 * SIGTERM are driven for real. Waits poll the heartbeat file or an endpoint;
 * nothing sleeps for a fixed time or compares a timestamp with this clock.
 */

const INTERVAL_MS = 1_000;
const BAD_ORG_ID = 'not a valid id!';
const tag = `life-${randomBytes(4).toString('hex')}`;
const directory = mkdtempSync(join(tmpdir(), 'watchdog-lifecycle-'));

let app: FastifyInstance;
let endpoints: TestEndpoints;
const savedCidrs = config.monitor.allowedCidrs;
const orgs: { orgId: string; userId: string }[] = [];
const children: ScopedWorker[] = [];
let counter = 0;

type Org = {
  cookie: string;
  orgId: string;
  userId: string;
  serviceId: string;
};

async function newOrg(): Promise<Org> {
  counter += 1;
  const { cookie, orgId, userId } = await signUpWithOrg(
    app,
    `${tag}-${counter}`,
  );
  orgs.push({ orgId, userId });
  return {
    cookie,
    orgId,
    userId,
    serviceId: await createService(app, cookie),
  };
}

async function deleteOrgs() {
  while (orgs.length > 0) {
    const { orgId, userId } = orgs[0];
    await sql`delete from "organization" where "id" = ${orgId}`;
    await sql`delete from "user" where "id" = ${userId}`;
    orgs.shift();
  }
}

const make = (org: Org, path: string, overrides: object = {}) =>
  createMonitor(app, org.cookie, org.serviceId, {
    intervalSeconds: 60,
    target: endpoints.origin + path,
    ...overrides,
  });

async function results(orgId: string, monitorId: string) {
  return withTenantTransaction(
    orgId,
    ({ sql: tx }) =>
      tx<{ status: string; error_code: string | null }[]>`
        select status, error_code from check_results
        where monitor_id = ${monitorId}
      `,
  );
}

function childEnv(heartbeatPath: string, overdueMs: number) {
  return {
    ...process.env,
    LOG_LEVEL: 'info',
    MONITOR_ALLOWED_CIDRS: '127.0.0.0/8',
    WORKER_HEARTBEAT_PATH: heartbeatPath,
    WORKER_MAINTENANCE_INTERVAL_MS: String(INTERVAL_MS),
    WORKER_MONITOR_INTERVAL_MS: String(INTERVAL_MS),
    NOTIFICATION_PASS_INTERVAL_MS: String(INTERVAL_MS),
    AI_PASS_INTERVAL_MS: String(INTERVAL_MS),
    WORKER_PASS_OVERDUE_MS: String(overdueMs),
  };
}

function readHeartbeat(path: string): WorkerHealthRecord | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as WorkerHealthRecord;
  } catch {
    return null;
  }
}

async function waitFor<T>(
  what: string,
  probe: () => Promise<T | null | false> | T | null | false,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== null && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function startChild(orgIds: string[], env: NodeJS.ProcessEnv, ai?: FakeAi) {
  const worker = spawnScopedWorker(orgIds, env, ai);
  children.push(worker);
  return worker;
}

async function exitWithin(worker: ScopedWorker, ms: number) {
  const guard = setTimeout(() => worker.child.kill('SIGKILL'), ms);
  try {
    return await worker.exit;
  } finally {
    clearTimeout(guard);
  }
}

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

const capturedLogs: Array<{ obj: unknown; msg?: string }> = [];
const capturingLogger = {
  warn() {},
  info() {},
  error(obj: unknown, msg?: string) {
    capturedLogs.push({ obj, msg });
  },
} as unknown as FastifyBaseLogger;
const quietLogger = {
  warn() {},
  error() {},
  info() {},
} as unknown as FastifyBaseLogger;

/** `startWorker`'s start-up warn when the dispatch budget is 0 (story 6.7). */
const BUDGET_ZERO_WARNING =
  'WORKER_PASS_OVERDUE_MS leaves no time beside NOTIFICATION_PASS_INTERVAL_MS for a send: the notification pass will try one delivery per pass';

describe('Story 5.9: checks run on the worker loop', () => {
  before(async () => {
    config.monitor.allowedCidrs = parseAllowedCidrs('127.0.0.0/8');
    endpoints = await startTestEndpoints();
    app = await buildApp({ logger: false });
    await app.ready();
    // A scoped worker never maintains partitions.
    await createCheckResultPartitions();
  });

  afterEach(async () => {
    // Process-wide: checks queued by an in-process tick must not outlive it.
    await checkRegistry.drain();
    checkRegistry.reset();
  });

  after(async () => {
    for (const worker of children) {
      if (worker.child.exitCode === null && worker.child.signalCode === null) {
        worker.child.kill('SIGKILL');
      }
    }
    config.monitor.allowedCidrs = savedCidrs;
    rmSync(directory, { recursive: true, force: true });
    await deleteAiCounts(aiMondays).catch(() => undefined);
    await app.eventBus.drain().catch(() => undefined);
    // Normally a no-op: the discovery test, which runs last, cleans up before it
    // closes the pool. This covers a run that stopped short of it.
    await deleteOrgs().catch(() => undefined);
    await app.close().catch(() => undefined);
    await endpoints.close();
    await closeDbConnection();
  });

  it('is healthy while both loops complete, stays scoped, and exits by itself on SIGTERM', async () => {
    const org = await newOrg();
    // Due too, but left out of the child's argv: the worker must not touch it.
    const outsider = await newOrg();
    const monitorId = await make(org, '/ok');
    const outsiderMonitorId = await make(outsider, '/ok');
    // Drift the outsider's stored status: a maintenance pass that reached it
    // would reconcile the value back.
    await withTenantTransaction(outsider.orgId, async ({ sql: tx }) => {
      await tx`
        update services set last_known_status = 'major_outage'
        where id = ${outsider.serviceId}
      `;
    });
    const path = join(directory, 'healthy');
    const env = childEnv(path, 20_000);
    const worker = startChild([org.orgId], env);

    await waitFor('every loop to complete', () => {
      const loops = readHeartbeat(path)?.loops;
      return (
        loops?.maintenance?.lastCompletedAt != null &&
        loops?.monitor?.lastCompletedAt != null &&
        loops?.notification?.lastCompletedAt != null &&
        loops?.ai?.lastCompletedAt != null
      );
    });
    await waitFor(
      'the monitor result',
      async () => (await results(org.orgId, monitorId)).length === 1,
    );
    const check = await runHealthcheck(env);
    assert.equal(check.code, 0, check.output + worker.output());

    // One more completed monitor pass after the first, so a pass that reached
    // the outsider would have recorded by now.
    const firstMaintenance =
      readHeartbeat(path)?.loops.maintenance?.lastCompletedAt;
    const firstCompleted = readHeartbeat(path)?.loops.monitor?.lastCompletedAt;
    const firstNotification =
      readHeartbeat(path)?.loops.notification?.lastCompletedAt;
    await waitFor(
      'another monitor pass to complete',
      () =>
        readHeartbeat(path)?.loops.monitor?.lastCompletedAt !== firstCompleted,
    );
    await waitFor(
      'another maintenance pass to complete',
      () =>
        readHeartbeat(path)?.loops.maintenance?.lastCompletedAt !==
        firstMaintenance,
    );
    await waitFor(
      'another notification pass to complete',
      () =>
        readHeartbeat(path)?.loops.notification?.lastCompletedAt !==
        firstNotification,
    );
    assert.equal((await results(outsider.orgId, outsiderMonitorId)).length, 0);
    // A notification pass leaves a cursor on every organization it visits.
    const cursors = async (orgId: string) =>
      (
        await withTenantTransaction(
          orgId,
          ({ sql: tx }) => tx`select org_id from notification_cursors`,
        )
      ).length;
    assert.equal(await cursors(org.orgId), 1);
    assert.equal(await cursors(outsider.orgId), 0);
    const drifted = await withTenantTransaction(
      outsider.orgId,
      ({ sql: tx }) =>
        tx<{ last_known_status: string }[]>`
          select last_known_status from services where id = ${outsider.serviceId}
        `,
    );
    assert.equal(drifted[0].last_known_status, 'major_outage');

    worker.child.kill('SIGTERM');
    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
    assert.equal((await results(org.orgId, monitorId)).length, 1);
  });

  it('does not let one organization with many slow targets delay another', async () => {
    const noisy = await newOrg();
    const quiet = await newOrg();
    endpoints.reset();
    for (let n = 0; n < 30; n += 1) {
      await make(noisy, `/silent?m=${n}`, { timeoutSeconds: 1 });
    }
    const path = join(directory, 'noisy-neighbour');
    const env = {
      ...childEnv(path, 4_000),
      MONITOR_CHECK_CONCURRENCY: '2',
    };
    const worker = startChild([noisy.orgId, quiet.orgId], env);
    const count = async (orgId: string) =>
      withTenantTransaction(
        orgId,
        ({ sql: tx }) =>
          tx<{ n: number }[]>`select count(*)::int as n from check_results`,
      ).then((rows) => rows[0].n);

    // The noisy backlog is under way (about 15 s at 2 at a time) before the
    // quiet organization's monitor exists.
    await waitFor('the backlog to be under way', () =>
      endpoints.requests.filter((r) => r.startsWith('/silent')).length >= 2
        ? true
        : null,
    );
    const quietId = await make(quiet, '/ok');

    await waitFor(
      "the quiet organization's result",
      async () => (await results(quiet.orgId, quietId)).length === 1,
      10_000,
    );
    // Probe health only once the backlog has run longer than the overdue
    // window (4 s, so about 8 of the 30 rows at 2 per second), and while it is
    // unfinished. Counted in rows, not by checked_at.
    await waitFor(
      'the backlog to outlast the overdue window',
      async () => (await count(noisy.orgId)) >= 10,
      20_000,
    );
    assert.ok((await count(noisy.orgId)) < 30);
    const completed = readHeartbeat(path)?.loops.monitor?.lastCompletedAt;
    await waitFor(
      'the monitor loop to complete another tick',
      () => {
        const next = readHeartbeat(path)?.loops.monitor?.lastCompletedAt;
        return next != null && next !== completed;
      },
      10_000,
    );
    const check = await runHealthcheck(env);
    assert.equal(check.code, 0, check.output + worker.output());

    worker.child.kill('SIGTERM');
    assert.equal(await exitWithin(worker, 60_000), 0, worker.output());
  });

  it('fails the healthcheck when checks are queued and none settles', async () => {
    const org = await newOrg();
    endpoints.reset();
    await make(org, '/silent', { timeoutSeconds: 40 });
    const path = join(directory, 'stalled');
    const env = childEnv(path, 3_000);
    const worker = startChild([org.orgId], env);

    await waitFor(
      'the tick to report the stall',
      () => worker.output().includes('monitor checks stalled'),
      30_000,
    );
    const check = await waitFor(
      'the healthcheck to fail on the monitor loop',
      async () => {
        const result = await runHealthcheck(env);
        return result.code === 1 && /loop monitor/.test(result.output)
          ? result
          : null;
      },
      30_000,
    );
    assert.match(check.output, /loop monitor/);
    // Maintenance is unaffected by the stalled checks.
    assert.doesNotMatch(check.output, /loop maintenance/);

    // The loop stopped completing: two probes a few ticks apart agree.
    const first = readHeartbeat(path)?.loops.monitor?.lastCompletedAt;
    await new Promise((resolve) => setTimeout(resolve, 3 * INTERVAL_MS));
    assert.equal(readHeartbeat(path)?.loops.monitor?.lastCompletedAt, first);

    worker.child.kill('SIGKILL');
    await worker.exit;
  });

  it('records the check running on SIGTERM as a timeout and drops the queued ones', async () => {
    const org = await newOrg();
    endpoints.reset();
    const ids = [
      await make(org, '/silent?m=1', { timeoutSeconds: 15 }),
      await make(org, '/silent?m=2', { timeoutSeconds: 15 }),
      await make(org, '/silent?m=3', { timeoutSeconds: 15 }),
    ];
    const path = join(directory, 'sigterm-timeout');
    const worker = startChild([org.orgId], {
      ...childEnv(path, 20_000),
      MONITOR_CHECK_CONCURRENCY: '1',
    });

    await waitFor('/silent to have a request in flight', () =>
      endpoints.requests.some((r) => r.startsWith('/silent')) ? true : null,
    );
    // Let the tick finish queueing before the signal.
    await waitFor(
      'the monitor tick to complete',
      () => readHeartbeat(path)?.loops.monitor?.lastCompletedAt != null,
    );
    worker.child.kill('SIGTERM');

    assert.equal(await exitWithin(worker, 60_000), 0, worker.output());
    const rows = await Promise.all(ids.map((id) => results(org.orgId, id)));
    assert.deepEqual(rows.map((r) => r.length).sort(), [0, 0, 1]);
    const recorded = rows.flat()[0];
    assert.equal(recorded.status, 'failure');
    assert.equal(recorded.error_code, 'timeout');
    const output = worker.output();
    assert.match(output, /checks not started; worker is shutting down/);
    assert.doesNotMatch(output, /"level":50/);
  });

  it('finishes and records a check in flight when SIGTERM arrives', async () => {
    const org = await newOrg();
    endpoints.reset();
    const monitorId = await make(org, '/hold?delay=1500');
    const path = join(directory, 'in-flight');
    const worker = startChild([org.orgId], childEnv(path, 20_000));

    await waitFor('/hold to have a request in flight', () =>
      endpoints.peakInFlight() >= 1 ? true : null,
    );
    worker.child.kill('SIGTERM');

    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
    const output = worker.output();
    assert.doesNotMatch(output, /closing the app failed/);
    assert.doesNotMatch(output, /closing the database connection failed/);
    const rows = await results(org.orgId, monitorId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'success');
    assert.equal(
      endpoints.requests.filter((r) => r.startsWith('/hold')).length,
      1,
    );
  });

  it('drops checks still queued on SIGTERM and finishes the one running', async () => {
    const org = await newOrg();
    endpoints.reset();
    const ids = [
      await make(org, '/hold?delay=1500&m=q1'),
      await make(org, '/hold?delay=1500&m=q2'),
      await make(org, '/hold?delay=1500&m=q3'),
    ];
    const path = join(directory, 'queued');
    const worker = startChild([org.orgId], {
      ...childEnv(path, 20_000),
      MONITOR_CHECK_CONCURRENCY: '1',
    });

    await waitFor('/hold to have a request in flight', () =>
      endpoints.peakInFlight() >= 1 ? true : null,
    );
    worker.child.kill('SIGTERM');

    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
    assert.equal(
      endpoints.requests.filter((r) => r.startsWith('/hold')).length,
      1,
    );
    const rows = await Promise.all(ids.map((id) => results(org.orgId, id)));
    assert.deepEqual(rows.map((r) => r.length).sort(), [0, 0, 1]);
    assert.equal(rows.flat()[0].status, 'success');
    const output = worker.output();
    assert.match(output, /checks not started; worker is shutting down/);
    assert.doesNotMatch(output, /monitor pass failed/);
  });

  it('runs the monitor loop on its own interval', async () => {
    const path = join(directory, 'monitor-interval');
    const org = await newOrg();
    const worker = startChild([org.orgId], {
      ...childEnv(path, 120_000),
      WORKER_MAINTENANCE_INTERVAL_MS: '60000',
      WORKER_MONITOR_INTERVAL_MS: '1000',
    });
    const maintenance = await waitFor('both loops to complete', () => {
      const loops = readHeartbeat(path)?.loops;
      return loops?.monitor?.lastCompletedAt != null &&
        loops.maintenance?.lastCompletedAt != null
        ? loops.maintenance.lastCompletedAt
        : null;
    });
    const seen = new Set<string>();
    await waitFor('two further monitor completions', () => {
      const loops = readHeartbeat(path)?.loops;
      assert.equal(loops?.maintenance?.lastCompletedAt, maintenance);
      const completed = loops?.monitor?.lastCompletedAt;
      if (completed) seen.add(completed);
      return seen.size >= 3;
    });
    worker.child.kill('SIGTERM');
    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
  });

  it('rewrites the heartbeat on its own timer', async () => {
    const path = join(directory, 'heartbeat-timer');
    const org = await newOrg();
    const worker = startChild([org.orgId], {
      ...childEnv(path, 120_000),
      WORKER_MAINTENANCE_INTERVAL_MS: '60000',
      WORKER_MONITOR_INTERVAL_MS: '60000',
      NOTIFICATION_PASS_INTERVAL_MS: '60000',
      AI_PASS_INTERVAL_MS: '60000',
    });
    const before = await waitFor('every loop to complete', () => {
      const record = readHeartbeat(path);
      return record?.loops.monitor?.lastCompletedAt != null &&
        record.loops.maintenance?.lastCompletedAt != null &&
        record.loops.notification?.lastCompletedAt != null &&
        record.loops.ai?.lastCompletedAt != null
        ? record
        : null;
    });
    await waitFor(
      'the heartbeat to be rewritten',
      () => {
        const record = readHeartbeat(path);
        if (record === null || record.writtenAt === before.writtenAt) {
          return null;
        }
        for (const name of [
          'maintenance',
          'monitor',
          'notification',
          'ai',
        ] as const) {
          assert.equal(
            record.loops[name]?.lastStartedAt,
            before.loops[name]?.lastStartedAt,
          );
          assert.equal(
            record.loops[name]?.lastCompletedAt,
            before.loops[name]?.lastCompletedAt,
          );
        }
        return true;
      },
      30_000,
    );
    worker.child.kill('SIGTERM');
    assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
  });

  describe('Story 7.13: the AI loop of a spawned worker', () => {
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

  describe('Story 6.7: shutdown and the dispatch budget in a spawned worker', () => {
    it(
      'stops claiming on SIGTERM and waits for the send in flight to be recorded',
      { timeout: 120_000 },
      async () => {
        const org = await newOrg();
        await withTenantTransaction(
          org.orgId,
          ({ sql: tx }) => tx`
      insert into subscribers (org_id, email, status, confirmed_at)
      values (${org.orgId}, ${`${tag}-shutdown@example.test`}, 'confirmed',
              now() - interval '1 day')
    `,
        );
        await scheduleMaintenance(app, org.cookie);
        await scheduleMaintenance(app, org.cookie);
        // Every reply waits 2 s, so a send takes about 14 s, and after the stub
        // receives DATA the send still needs two replies (354, then 250): about
        // 4 s for SIGTERM to land. Each reply stays well inside the 15 s socket
        // limit and the whole send inside the 45 s overall limit.
        const stub = await startSmtpStub({ replyDelayMs: 2_000 });
        try {
          const path = join(directory, 'shutdown-send');
          // The budget must outlast one slow send, so only shutdown's abort can
          // stop a second. With childEnv's 1 s interval it is 1 s, which would
          // end the pass after one send anyway.
          assert.ok(
            dispatchBudgetMs(30_000, 120_000) >= 20_000,
            'the dispatch budget leaves no room for a second send',
          );
          const worker = startChild([org.orgId], {
            ...childEnv(path, 120_000),
            NOTIFICATION_PASS_INTERVAL_MS: '30000',
            SMTP_HOST: '127.0.0.1',
            SMTP_PORT: String(stub.port),
          });
          // Long enough for the second pass, 30 s after the first: a clock that
          // steps back between a pass's queueing and its claim leaves that pass
          // with nothing due.
          await waitFor(
            'the stub to receive DATA',
            () => (stub.commands.includes('DATA') ? true : null),
            60_000,
          );
          worker.child.kill('SIGTERM');

          assert.equal(await exitWithin(worker, 30_000), 0, worker.output());
          const output = worker.output();
          assert.match(output, /waiting for the notification pass in flight/);
          assert.doesNotMatch(output, /leaves no time beside/);
          assert.doesNotMatch(output, /"level":50/);
          const rows = await withTenantTransaction(
            org.orgId,
            ({ sql: tx }) => tx<{ status: string; attempts: number }[]>`
          select status, attempts from notification_deliveries
        `,
          );
          assert.deepEqual(
            rows.map((r) => `${r.status}:${r.attempts}`).sort(),
            ['pending:0', 'sent:1'],
          );
          assert.equal(
            stub.commands.filter((c) => c.startsWith('MAIL FROM')).length,
            1,
          );
        } finally {
          await stub.close();
        }
      },
    );

    it(
      'warns at start-up when the dispatch budget is 0',
      { timeout: 60_000 },
      async () => {
        const org = await newOrg();
        const path = join(directory, 'budget-zero');
        const worker = startChild([org.orgId], childEnv(path, 20_000));
        // The warn is logged before "Worker is ready". Wait for that line, not
        // the heartbeat file, which can land before the child's stdout does.
        await waitFor('the worker to be ready', () =>
          worker.output().includes('"msg":"Worker is ready"') ? true : null,
        );
        const warning = worker
          .output()
          .split('\n')
          .map((line) => {
            try {
              return JSON.parse(line) as { level?: number; msg?: string };
            } catch {
              return null;
            }
          })
          .find((entry) => entry?.msg === BUDGET_ZERO_WARNING);
        assert.equal(warning?.level, 40, worker.output());
        worker.child.kill('SIGTERM');
        assert.equal(await exitWithin(worker, 20_000), 0, worker.output());
      },
    );
  });

  it('refuses to start a worker with no organizations', async () => {
    const worker = startChild(
      [],
      childEnv(join(directory, 'unscoped'), 20_000),
    );
    assert.equal(await exitWithin(worker, 20_000), 1, worker.output());
    assert.match(worker.output(), /refusing to start an unscoped worker/);
  });

  it('rejects when every organization fails, and the loop does not complete', async () => {
    capturedLogs.length = 0;
    await assert.rejects(
      runMonitorPass(app, capturingLogger, { orgIds: [BAD_ORG_ID] }),
      (error: Error) => {
        assert.equal(error.message, 'every organization failed (1)');
        assert.equal(error.cause, undefined);
        return true;
      },
    );
    const logged = capturedLogs.find(
      (entry) => entry.msg === 'monitor pass failed for organization',
    );
    assert.ok(logged);
    assert.equal((logged.obj as { orgId: string }).orgId, BAD_ORG_ID);
    assert.ok((logged.obj as { err: unknown }).err instanceof Error);

    const path = join(directory, 'all-fail');
    const health = createWorkerHealth({
      path,
      loops: ['monitor'],
      logger: quietLogger,
    });
    health.write();
    const loop = startLoop({
      name: 'monitor',
      pass: () =>
        runMonitorPass(app, capturingLogger, { orgIds: [BAD_ORG_ID] }),
      intervalMs: 60_000,
      health,
      logger: quietLogger,
    });
    await loop.inFlight?.catch(() => undefined);
    loop.stop();
    const loopHealth = readHeartbeat(path)?.loops.monitor;
    assert.ok(loopHealth?.lastStartedAt);
    assert.equal(loopHealth.lastCompletedAt, null);
  });

  it('rejects as stalled when every record fails for the overdue window', async () => {
    checkRegistry.reset();
    const org = await newOrg();
    await make(org, '/ok');
    const repo = app.diContainer.resolve('checkResultRepository' as never) as {
      append: () => Promise<never>;
    };
    const original = repo.append;
    repo.append = () => Promise.reject(new Error('inserts refused'));
    const overdueMs = 4_000;
    try {
      const tick = () =>
        runMonitorPass(app, capturingLogger, {
          orgIds: [org.orgId],
          overdueMs,
        });
      // Well inside the window: the failure is pending but not yet a stall.
      await tick();
      await checkRegistry.drain();
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await tick();
      await checkRegistry.drain();
      // Well past it.
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await assert.rejects(tick(), /monitor checks stalled/);
      await checkRegistry.drain();
    } finally {
      repo.append = original;
      checkRegistry.reset();
    }
  });

  it('clears a pending failure when a tick finds nothing due', async () => {
    checkRegistry.reset();
    const org = await newOrg();
    const monitorId = await make(org, '/ok');
    const repo = app.diContainer.resolve('checkResultRepository' as never) as {
      append: () => Promise<never>;
    };
    const original = repo.append;
    repo.append = () => Promise.reject(new Error('inserts refused'));
    const overdueMs = 1_500;
    const tick = (orgIds: string[]) =>
      runMonitorPass(app, quietLogger, { orgIds, overdueMs });
    try {
      await tick([org.orgId]);
      await checkRegistry.drain();
    } finally {
      repo.append = original;
    }
    await updateMonitor(app, org.cookie, monitorId, { enabled: false });
    await new Promise((resolve) => setTimeout(resolve, overdueMs + 500));

    // With a listing failing too, the tick does not count as idle: stalled.
    await assert.rejects(
      tick([org.orgId, BAD_ORG_ID]),
      /monitor checks stalled/,
    );
    // Nothing due and nothing registered: the failure is moot.
    await tick([org.orgId]);
    await tick([org.orgId]);
  });

  it('resolves when only some organizations fail, and still records the good one', async () => {
    const org = await newOrg();
    const monitorId = await make(org, '/ok');
    await runMonitorPass(app, quietLogger, {
      orgIds: [org.orgId, BAD_ORG_ID],
    });
    await checkRegistry.drain();
    assert.equal((await results(org.orgId, monitorId)).length, 1);
  });

  it('moves the service status when a real check fails', async () => {
    const org = await newOrg();
    await make(org, '/error', { failureThreshold: 1 });
    await runMonitorPass(app, quietLogger, { orgIds: [org.orgId] });
    await checkRegistry.drain();
    await app.eventBus.drain();

    const [row] = await withTenantTransaction(
      org.orgId,
      ({ sql: tx }) =>
        tx<{ last_known_status: string }[]>`
          select last_known_status from services where id = ${org.serviceId}
        `,
    );
    assert.equal(row.last_known_status, 'major_outage');
  });

  it('rejects and runs no command when tenant discovery fails', async () => {
    // Last in the file: it closes the pool, so this file's rows go first.
    await deleteOrgs();
    await closeDbConnection();
    const stubApp = {
      get commandBus(): never {
        throw new Error('discovery failure must not reach the command bus');
      },
    } as unknown as Parameters<typeof runMonitorPass>[0];
    for (const pass of [runMonitorPass, runNotificationPass, runAiPass]) {
      capturedLogs.length = 0;
      await assert.rejects(
        pass(stubApp, capturingLogger),
        /tenant discovery failed/,
      );
      assert.ok(
        capturedLogs.some(
          (entry) =>
            entry.msg === 'tenant discovery failed; skipping this pass',
        ),
        pass.name,
      );
    }
  });
});
