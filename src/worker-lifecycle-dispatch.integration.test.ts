import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { scheduleMaintenance } from '@/shared/testing/fixtures';
import { startSmtpStub } from '@/shared/testing/smtp-stub';
import {
  childEnv,
  exitWithin,
  lifecycleSuite,
  waitFor,
} from '@/shared/testing/worker-lifecycle';
import { dispatchBudgetMs } from '@/worker-dispatch-budget';

/**
 * The notification loop of a real worker in a child process. It stood in
 * `worker-lifecycle.integration.test.ts`, the slowest test file, and runs
 * beside it now.
 */

const suite = lifecycleSuite();
const { tag, directory, newOrg, startChild } = suite;
let app: FastifyInstance;

/** `startWorker`'s start-up warn when the dispatch budget is 0 (story 6.7). */
const BUDGET_ZERO_WARNING =
  'WORKER_PASS_OVERDUE_MS leaves no time beside NOTIFICATION_PASS_INTERVAL_MS for a send: the notification pass will try one delivery per pass';

describe('Story 6.7: shutdown and the dispatch budget in a spawned worker', () => {
  before(async () => {
    app = await suite.start();
  });
  after(() => suite.stop());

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
        assert.deepEqual(rows.map((r) => `${r.status}:${r.attempts}`).sort(), [
          'pending:0',
          'sent:1',
        ]);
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
