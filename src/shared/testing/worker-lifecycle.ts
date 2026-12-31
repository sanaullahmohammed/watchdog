import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '@/server/build-app';
import sql, { closeDbConnection } from '@/shared/db/postgres';
import type { WorkerHealthRecord } from '@/worker-health';
import { createService } from './fixtures';
import { signUpWithOrg } from './tenant';
import {
  type FakeAi,
  type ScopedWorker,
  spawnScopedWorker,
} from './worker-process';

/**
 * What the suites `src/worker-lifecycle*.integration.test.ts` share. They are
 * three files because Node runs files side by side, and the tests in one file
 * in turn.
 */

/** How often `childEnv` lets each loop go round. */
export const INTERVAL_MS = 1_000;

export type LifecycleOrg = {
  cookie: string;
  orgId: string;
  userId: string;
  serviceId: string;
};

/**
 * One suite's app, organizations, child processes and folder for heartbeat
 * files. `start` belongs into its `before`, `stop` into its `after`.
 */
export function lifecycleSuite() {
  const tag = `life-${randomBytes(4).toString('hex')}`;
  const directory = mkdtempSync(join(tmpdir(), 'watchdog-lifecycle-'));
  const orgs: { orgId: string; userId: string }[] = [];
  const children: ScopedWorker[] = [];
  let app: FastifyInstance | undefined;
  let counter = 0;

  async function start() {
    app = await buildApp({ logger: false });
    await app.ready();
    return app;
  }

  async function newOrg(): Promise<LifecycleOrg> {
    if (!app) throw new Error('newOrg() needs start() first');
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

  function startChild(orgIds: string[], env: NodeJS.ProcessEnv, ai?: FakeAi) {
    const worker = spawnScopedWorker(orgIds, env, ai);
    children.push(worker);
    return worker;
  }

  /**
   * Ends what the suite started. Each step of the loop is taken, also after one
   * that failed, and the failures are reported at the end.
   */
  async function stop(cleanUp?: () => Promise<unknown>) {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }
    rmSync(directory, { recursive: true, force: true });
    const failures: unknown[] = [];
    for (const step of [
      cleanUp,
      () => app?.eventBus.drain(),
      deleteOrgs,
      () => app?.close(),
      closeDbConnection,
    ]) {
      try {
        await step?.();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'the cleanup failed');
    }
  }

  return { tag, directory, start, newOrg, deleteOrgs, startChild, stop };
}

export function childEnv(heartbeatPath: string, overdueMs: number) {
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

export function readHeartbeat(path: string): WorkerHealthRecord | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as WorkerHealthRecord;
  } catch {
    return null;
  }
}

export async function waitFor<T>(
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

export async function exitWithin(worker: ScopedWorker, ms: number) {
  const guard = setTimeout(() => worker.child.kill('SIGKILL'), ms);
  try {
    return await worker.exit;
  } finally {
    clearTimeout(guard);
  }
}
