import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { env } from '@/config';
import {
  type PruneAiDraftsCommandResult,
  pruneAiDraftsCommand,
} from '@/modules/ai/commands/prune-ai-drafts/prune-ai-drafts.handler';
import {
  type PruneAiUsageCommandResult,
  pruneAiUsageCommand,
} from '@/modules/ai/commands/prune-ai-usage/prune-ai-usage.handler';
import {
  type WriteDueWeeklyDigestCommandResult,
  writeDueWeeklyDigestCommand,
} from '@/modules/ai/commands/write-due-weekly-digest/write-due-weekly-digest.handler';
import {
  type CreateDraftFromMonitorCommandResult,
  createDraftFromMonitorCommand,
} from '@/modules/incident/commands/create-draft-from-monitor/create-draft-from-monitor.handler';
import { transitionDueMaintenanceCommand } from '@/modules/maintenance/commands/transition-due-maintenance/transition-due-maintenance.handler';
import {
  checkLimiter,
  checkRegistry,
} from '@/modules/monitoring/checks/process-check-limiter';
import {
  type MaintainCheckResultPartitionsCommandResult,
  maintainCheckResultPartitionsCommand,
} from '@/modules/monitoring/commands/maintain-check-result-partitions/maintain-check-result-partitions.handler';
import {
  type QueueDueMonitorChecksCommandResult,
  queueDueMonitorChecksCommand,
} from '@/modules/monitoring/commands/queue-due-monitor-checks/queue-due-monitor-checks.handler';
import {
  type RefreshUptimeRollupsCommandResult,
  refreshUptimeRollupsCommand,
} from '@/modules/monitoring/commands/refresh-uptime-rollups/refresh-uptime-rollups.handler';
import {
  type ListMonitorsAtThresholdQueryResult,
  listMonitorsAtThresholdQuery,
} from '@/modules/monitoring/queries/list-monitors-at-threshold/list-monitors-at-threshold.handler';
import {
  type PruneNotificationsCommandResult,
  pruneNotificationsCommand,
} from '@/modules/notification/commands/prune-notifications/prune-notifications.handler';
import {
  type QueueEmailNotificationCommandResult,
  queueEmailNotificationCommand,
} from '@/modules/notification/commands/queue-email-notifications/queue-email-notifications.handler';
import {
  type SendQueuedEmailCommandResult,
  sendQueuedEmailCommand,
} from '@/modules/notification/commands/send-queued-email/send-queued-email.handler';
import {
  type RecomputeServiceStatusCommandResult,
  recomputeServiceStatusCommand,
} from '@/modules/service/commands/recompute-service-status/recompute-service-status.event-handler';
import { buildApp } from '@/server/build-app';
import sql, { closeDbConnection } from '@/shared/db/postgres';
import { assertTenantBoundRole } from '@/shared/db/runtime-role';
import { listOrganizationIds } from '@/shared/db/tenants';
import { singleFlight } from '@/shared/utils/single-flight';
import { dispatchBudgetMs } from '@/worker-dispatch-budget';
import { createWorkerHealth, type WorkerHealth } from '@/worker-health';

const HEARTBEAT_INTERVAL_MS = 15_000;
/** How long an AI pass goes on beside its one call. ARCHITECTURE 5.7. */
const AI_PASS_BUDGET_MS = 5_000;
const AI_LOOP = 'ai';
const MAINTENANCE_LOOP = 'maintenance';
const MONITOR_LOOP = 'monitor';
const NOTIFICATION_LOOP = 'notification';

/**
 * One step of a pass for one organization. A step that throws is logged under
 * `failureMessage` with the organization's id. A step that already logged a
 * failure of its own and carried on returns true. Either way the organization
 * counts as failed, once, however many of its steps fail.
 */
type OrganizationStep = {
  failureMessage: string;
  run: (
    app: FastifyInstance,
    logger: FastifyBaseLogger,
    orgId: string,
  ) => Promise<boolean>;
};

/**
 * The work that is due, then reconciliation. Status recomputation is
 * event-driven and the events are one-shot, so a handler that failed - a
 * transient database error, a process that died mid-flight - leaves
 * last_known_status wrong with nothing to re-trigger it. This is the same
 * recomputation, idempotent and silent when nothing moved. DOMAIN.md, Status
 * recomputation. The two share one step, so a failed transition skips the
 * organization's reconciliation.
 */
const transitionMaintenanceAndReconcileStatus: OrganizationStep = {
  failureMessage: 'worker pass failed for organization',
  async run(app, logger, orgId) {
    const moved = await app.commandBus.execute<
      Promise<{ started: number; completed: number }>
    >(transitionDueMaintenanceCommand({ orgId }));

    if (moved.started > 0 || moved.completed > 0) {
      logger.info({ orgId, ...moved }, 'maintenance windows transitioned');
    }

    const corrected =
      await app.commandBus.execute<RecomputeServiceStatusCommandResult>(
        recomputeServiceStatusCommand({ orgId }),
      );

    if (corrected.length > 0) {
      // Worth a warning rather than an info: a correction means an event was
      // lost somewhere, and the pass is covering for it.
      logger.warn(
        {
          orgId,
          corrected: corrected.map(
            (change) => `${change.slug}: ${change.from} -> ${change.to}`,
          ),
        },
        'reconciled service status that had drifted from its inputs',
      );
    }
    return false;
  },
};

/**
 * Draft reconciliation. A breach draft is opened by an event, and events are
 * one-shot; an edit that moves a monitor into failing emits none. The command
 * is idempotent and returns null when a draft or incident exists. One monitor's
 * failure is logged and the rest still run. DOMAIN.md, Consecutive-failure to
 * draft-incident rule, step 6.
 */
const reconcileMonitorDrafts: OrganizationStep = {
  failureMessage: 'draft reconciliation failed for organization',
  async run(app, logger, orgId) {
    const atThreshold =
      await app.queryBus.execute<ListMonitorsAtThresholdQueryResult>(
        listMonitorsAtThresholdQuery({ orgId }),
      );
    let failed = false;
    const opened: string[] = [];
    for (const monitor of atThreshold) {
      try {
        const incidentId =
          await app.commandBus.execute<CreateDraftFromMonitorCommandResult>(
            createDraftFromMonitorCommand({
              orgId,
              monitorId: monitor.id,
              serviceId: monitor.serviceId,
              monitorName: monitor.name,
              failureEpisode: monitor.failureEpisode,
            }),
          );
        if (incidentId !== null) opened.push(monitor.id);
      } catch (error) {
        failed = true;
        logger.error(
          {
            orgId,
            monitorId: monitor.id,
            failureEpisode: monitor.failureEpisode,
            err: error,
          },
          'reconciling a monitor draft failed',
        );
      }
    }
    if (opened.length > 0) {
      logger.warn(
        { orgId, opened },
        'opened monitor drafts no breach event had opened',
      );
    }
    return failed;
  },
};

/**
 * The uptime rollup refresh. It runs inside the organization loop, before the
 * partition maintenance that follows the loop, so a day is rolled up before
 * retention can drop its raw results. It touches only this organization, so a
 * scoped pass runs it too.
 */
const refreshUptimeRollups: OrganizationStep = {
  failureMessage: 'uptime rollup refresh failed for organization',
  async run(app, logger, orgId) {
    const lost =
      await app.commandBus.execute<RefreshUptimeRollupsCommandResult>(
        refreshUptimeRollupsCommand({ orgId }),
      );
    if (lost) {
      logger.warn(
        { orgId, from: lost.from, to: lost.to },
        'uptime rollups lost to retention before they could be computed',
      );
    }
    return false;
  },
};

/**
 * Every organization runs these in order, each in its own try, so a failed
 * step does not skip the next one. A new per-organization task is one more
 * entry here. Order matters: a step that relies on another's work goes after
 * it, and partition maintenance runs after the whole loop, so the rollup step
 * must stay in it. Every entry joins the "every organization failed" rule: a
 * step that fails for every organization, say because a dependency is down,
 * rejects the pass and turns the healthcheck red, even when the other steps
 * succeeded.
 */
const ORGANIZATION_STEPS: readonly OrganizationStep[] = [
  transitionMaintenanceAndReconcileStatus,
  reconcileMonitorDrafts,
  refreshUptimeRollups,
];

/** Runs one organization's steps. Resolves true when any of them failed. */
async function runOrganizationSteps(
  app: FastifyInstance,
  logger: FastifyBaseLogger,
  orgId: string,
): Promise<boolean> {
  let orgFailed = false;
  for (const step of ORGANIZATION_STEPS) {
    try {
      if (await step.run(app, logger, orgId)) orgFailed = true;
    } catch (error) {
      orgFailed = true;
      logger.error({ orgId, err: error }, step.failureMessage);
    }
  }
  return orgFailed;
}

/**
 * Check result partition maintenance: global DDL, after the organization loop,
 * whose rollup step must come first so a day is rolled up before its raw rows
 * are dropped. ARCHITECTURE.md 6.1. Resolves true when it failed.
 */
async function runPartitionMaintenance(
  app: FastifyInstance,
  logger: FastifyBaseLogger,
): Promise<boolean> {
  try {
    const result =
      await app.commandBus.execute<MaintainCheckResultPartitionsCommandResult>(
        maintainCheckResultPartitionsCommand({
          retentionDays: env.monitor.checkResultsRetentionDays,
        }),
      );
    if (result.created > 0 || result.dropped > 0) {
      logger.info(result, 'check result partitions maintained');
    }
    return false;
  } catch (error) {
    logger.error({ err: error }, 'check result partition maintenance failed');
    return true;
  }
}

/**
 * One pass across every tenant: each organization's ORGANIZATION_STEPS, then
 * partition maintenance.
 *
 * Discovery and work are separate steps because the worker has no request and
 * therefore no organization: it learns which tenants exist from Better Auth's
 * table, which is outside WatchDog's RLS, then does the work under each
 * tenant's own transaction. See ARCHITECTURE.md 6.0.
 *
 * One tenant's failure is logged and the pass continues. Abandoning the rest
 * because a single organization errored would let one bad row stop the clock
 * for everyone.
 *
 * A pass that did no work rejects, so the loop does not count it as completed
 * and the healthcheck can see a worker cut off from its database. No work means
 * discovery failed, or at least one organization was visited and every one
 * failed. A pass over no organizations, or where some succeed, resolves. A pass
 * also rejects when check result partition maintenance failed, after the
 * organization work has run. Every rejection carries no cause: a nested
 * database error would escape log redaction.
 */
export async function runWorkerPass(
  app: FastifyInstance,
  logger: FastifyBaseLogger,
  // Tests pass their own organizations. A pass reconciles every service of
  // every tenant it visits and opens drafts for every at-threshold monitor of
  // every tenant it visits, so an unscoped one reaches into whatever another
  // test file is asserting at that moment. The worker never passes this.
  options: {
    orgIds?: readonly string[];
    // Partition maintenance is global DDL. A scoped pass skips it unless a
    // test asks, because the suites share one database. The worker passes neither.
    maintainPartitions?: boolean;
  } = {},
): Promise<void> {
  let orgIds: readonly string[];
  try {
    orgIds = options.orgIds ?? (await listOrganizationIds());
  } catch (error) {
    // Discovery is the one query outside the per-tenant loop. Log it where it
    // happens, then reject: startLoop catches the rejection, so it costs this
    // pass only and the pass is not counted as completed.
    logger.error({ err: error }, 'tenant discovery failed; skipping this pass');
    throw new Error('tenant discovery failed');
  }

  let failed = 0;
  for (const orgId of orgIds) {
    if (await runOrganizationSteps(app, logger, orgId)) failed += 1;
  }

  let maintenanceFailed = false;
  if (options.orgIds === undefined || options.maintainPartitions === true) {
    maintenanceFailed = await runPartitionMaintenance(app, logger);
  }

  if (orgIds.length > 0 && failed === orgIds.length) {
    throw new Error(`every organization failed (${orgIds.length})`);
  }
  if (maintenanceFailed) {
    throw new Error('check result partition maintenance failed');
  }
}

/**
 * One monitor tick: every organization's due monitors, queued and not awaited.
 * Each organization's listing runs in parallel and queues its monitors that are
 * not already queued or running; the process-wide limiter admits them
 * round-robin by organization, and the checks finish detached. The tick
 * completes once its listings are done, so one organization's slow targets
 * cannot hold up the next tick for the others. ARCHITECTURE 6.0.1.
 *
 * It rejects, with no cause, when discovery failed, when every visited
 * organization's listing failed, or when work is unsettled (checks queued or
 * running, or a check failed since the last settle) and no check has been
 * recorded or rightly skipped for WORKER_PASS_OVERDUE_MS: a stall, process-wide,
 * so health is red only when nothing at all is saved. A backlog alone is not
 * one, and neither is shutdown. It never maintains partitions or reconciles.
 */
export async function runMonitorPass(
  app: FastifyInstance,
  logger: FastifyBaseLogger,
  // Tests pass their own organizations. The worker never passes this.
  // Tests pass their own `overdueMs` too; the worker never does.
  options: { orgIds?: readonly string[]; overdueMs?: number } = {},
): Promise<void> {
  let orgIds: readonly string[];
  try {
    orgIds = options.orgIds ?? (await listOrganizationIds());
  } catch (error) {
    logger.error({ err: error }, 'tenant discovery failed; skipping this pass');
    throw new Error('tenant discovery failed');
  }

  const settled = await Promise.allSettled(
    orgIds.map((orgId) =>
      app.commandBus.execute<QueueDueMonitorChecksCommandResult>(
        queueDueMonitorChecksCommand({ orgId }),
      ),
    ),
  );

  let failed = 0;
  let due = 0;
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      due += result.value.queued + result.value.skipped;
    } else {
      failed += 1;
      logger.error(
        { orgId: orgIds[index], err: result.reason },
        'monitor pass failed for organization',
      );
    }
  });

  if (orgIds.length > 0 && failed === orgIds.length) {
    throw new Error(`every organization failed (${orgIds.length})`);
  }
  // Nothing due, nothing registered: a failure still pending is moot.
  if (failed === 0 && due === 0) checkRegistry.idle();
  // Shutdown drops queued checks on purpose; that is not a stall.
  if (
    !checkLimiter.closed &&
    checkRegistry.stalled(options.overdueMs ?? env.worker.passOverdueMs)
  ) {
    // startLoop logs the rejection as `monitor pass failed`.
    throw new Error('monitor checks stalled');
  }
}

// Advances once per pass so the rounds start one organization further along
// each time, and every organization gets its turn even when the budget allows
// one claim a pass. Process-wide, like the check registry.
let dispatchTurn = 0;

/**
 * One notification pass. First each organization's
 * QueueEmailNotificationCommand, which works out who is owed each public
 * change recorded since its cursor and writes the ledger (story 6.6). Then
 * dispatch (story 6.7): SendQueuedEmailCommand round-robin, one row per
 * organization per round, so one organization's backlog cannot hold the rest
 * back. An organization leaves the rounds when it has nothing due or its
 * command threw. ARCHITECTURE 5.6, run as 6.0's per-organization loop.
 *
 * Dispatch stops claiming when its budget is spent, checked before every
 * claim and measured with `performance.now()` because the WSL clock steps
 * back, and when `signal` aborts; a send in flight finishes and is recorded.
 * The time limit wins over one send per organization, but a pass makes at
 * least one claim, and each pass starts one organization further along.
 *
 * One organization's failure is logged and the rest still run. The pass
 * rejects, with no cause, only when discovery failed or every visited
 * organization failed, the rule runWorkerPass applies. startLoop keeps it from
 * overlapping itself.
 */
export async function runNotificationPass(
  app: FastifyInstance,
  logger: FastifyBaseLogger,
  // Tests pass their own organizations and budget. The worker passes only the
  // signal.
  options: {
    orgIds?: readonly string[];
    dispatchBudgetMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  // The dispatch budget counts from here, so queueing time is inside it.
  const started = performance.now();
  let orgIds: readonly string[];
  try {
    orgIds = options.orgIds ?? (await listOrganizationIds());
  } catch (error) {
    logger.error({ err: error }, 'tenant discovery failed; skipping this pass');
    throw new Error('tenant discovery failed');
  }

  const failed = new Set<string>();
  const pruned = { deliveries: 0, unsubscribed: 0, neverConfirmed: 0 };
  for (const orgId of orgIds) {
    try {
      const { queued } =
        await app.commandBus.execute<QueueEmailNotificationCommandResult>(
          queueEmailNotificationCommand({ orgId }),
        );
      if (queued > 0) {
        logger.info({ orgId, queued }, 'notification emails queued');
      }
    } catch (error) {
      failed.add(orgId);
      logger.error(
        { orgId, err: error },
        'notification pass failed for organization',
      );
    }
    // Retention (story 6.9), before dispatch so its time counts inside the
    // dispatch budget. Its own try: a failure here is not a queueing failure.
    if (options.signal?.aborted) continue;
    try {
      const result =
        await app.commandBus.execute<PruneNotificationsCommandResult>(
          pruneNotificationsCommand({ orgId }),
        );
      pruned.deliveries += result.deliveries;
      pruned.unsubscribed += result.unsubscribed;
      pruned.neverConfirmed += result.neverConfirmed;
    } catch (error) {
      failed.add(orgId);
      logger.error(
        { orgId, err: error },
        'notification prune failed for organization',
      );
    }
  }

  // Dispatch visits every organization, including one whose queueing failed:
  // its earlier rows are still owed.
  const budgetMs =
    options.dispatchBudgetMs ??
    dispatchBudgetMs(
      env.worker.notificationIntervalMs,
      env.worker.passOverdueMs,
    );
  const diagnostics = {
    retrying: new Map<string, number>(),
    abandoned: new Map<string, number>(),
    failed: new Map<string, number>(),
  };
  const counts = { sent: 0, failed: 0, abandoned: 0, dropped: 0 };
  const offset = orgIds.length > 0 ? dispatchTurn % orgIds.length : 0;
  dispatchTurn += 1;
  let active = [...orgIds.slice(offset), ...orgIds.slice(0, offset)];
  // Claims that found work. A pass makes at least one, however small the
  // budget: the time limit is checked before every later claim.
  let worked = 0;
  rounds: while (active.length > 0) {
    const next: string[] = [];
    for (const orgId of active) {
      if (options.signal?.aborted) break rounds;
      if (worked > 0 && performance.now() - started >= budgetMs) break rounds;
      try {
        const result =
          await app.commandBus.execute<SendQueuedEmailCommandResult>(
            sendQueuedEmailCommand({ orgId }),
          );
        if (result.outcome === 'none') continue;
        worked += 1;
        if (
          result.diagnostic !== undefined &&
          (result.outcome === 'retrying' ||
            result.outcome === 'abandoned' ||
            result.outcome === 'failed')
        ) {
          const group = diagnostics[result.outcome];
          group.set(result.diagnostic, (group.get(result.diagnostic) ?? 0) + 1);
        }
        if (
          result.outcome === 'sent' ||
          result.outcome === 'failed' ||
          result.outcome === 'abandoned' ||
          result.outcome === 'dropped'
        ) {
          counts[result.outcome] += 1;
        }
        // 'stale' keeps the organization in the rounds: it may have more due.
        next.push(orgId);
      } catch (error) {
        failed.add(orgId);
        logger.error(
          { orgId, err: error },
          'notification dispatch failed for organization',
        );
      }
    }
    active = next;
  }

  // One line for the pass, never one per row, and never an address: a wrong
  // SMTP setting shows here once. Counts per diagnostic, by what became of the
  // rows: retried later, given up on, or refused for good.
  const summary = Object.fromEntries(
    Object.entries(diagnostics)
      .filter(([, group]) => group.size > 0)
      .map(([name, group]) => [name, Object.fromEntries(group)]),
  );
  if (Object.keys(summary).length > 0) {
    logger.warn(summary, 'notification emails not accepted');
  }
  if (counts.sent + counts.failed + counts.abandoned + counts.dropped > 0) {
    logger.info(counts, 'notification emails dispatched');
  }
  if (pruned.deliveries + pruned.unsubscribed + pruned.neverConfirmed > 0) {
    logger.info(pruned, 'notification records pruned');
  }

  if (orgIds.length > 0 && failed.size === orgIds.length) {
    throw new Error(`every organization failed (${orgIds.length})`);
  }
}

// The organization the AI pass visited last, where the next one goes on.
// Process-wide, like the check registry.
let lastAiVisit: string | undefined;

/**
 * One AI pass (stories 7.13 and 7.14, ARCHITECTURE 5.7). First the old counts of
 * calls, for everybody. Then, for each organization in turn after the one
 * visited last, PruneAiDraftsCommand and WriteDueWeeklyDigestCommand, until one
 * call was sent, the budget is spent, every organization was visited once or
 * `signal` aborts. The time is looked at between two visits, so a pass makes at
 * least one.
 *
 * A limit does not end the pass, which still takes up and finishes weeks. One
 * organization's failure, in either command, is logged and the rest still run.
 * The pass rejects, with no cause, only when discovery failed, or when it sent
 * no call and every organization it visited failed: a provider that is down is
 * no failure.
 */
export async function runAiPass(
  app: FastifyInstance,
  logger: FastifyBaseLogger,
  // Tests pass their own organizations and budget. The worker passes only the
  // signal.
  options: {
    orgIds?: readonly string[];
    budgetMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  const started = performance.now();
  const budgetMs = options.budgetMs ?? AI_PASS_BUDGET_MS;
  let orgIds: readonly string[];
  try {
    orgIds = options.orgIds ?? (await listOrganizationIds());
  } catch (error) {
    logger.error({ err: error }, 'tenant discovery failed; skipping this pass');
    throw new Error('tenant discovery failed');
  }

  const pruned = { drafts: 0, counts: 0 };
  try {
    pruned.counts = await app.commandBus.execute<PruneAiUsageCommandResult>(
      pruneAiUsageCommand({ retentionDays: env.ai.draftRetentionDays }),
    );
  } catch (error) {
    logger.error({ err: error }, 'AI call count prune failed');
  }

  // From the oldest if the one visited last is gone, or there was none.
  const next = lastAiVisit ? orgIds.indexOf(lastAiVisit) + 1 : 0;
  let visited = 0;
  const failed = new Set<string>();
  let sent = false;
  for (const orgId of [...orgIds.slice(next), ...orgIds.slice(0, next)]) {
    if (options.signal?.aborted) break;
    if (visited > 0 && performance.now() - started >= budgetMs) break;
    lastAiVisit = orgId;
    visited += 1;
    // The drafts before the digest, because a sent call ends the pass.
    try {
      pruned.drafts += await app.commandBus.execute<PruneAiDraftsCommandResult>(
        pruneAiDraftsCommand({ orgId }),
      );
    } catch (error) {
      failed.add(orgId);
      logger.error(
        { orgId, err: error },
        'AI draft prune failed for organization',
      );
    }
    try {
      ({ sent } =
        await app.commandBus.execute<WriteDueWeeklyDigestCommandResult>(
          writeDueWeeklyDigestCommand({ orgId }),
        ));
    } catch (error) {
      failed.add(orgId);
      logger.error({ orgId, err: error }, 'AI pass failed for organization');
    }
    if (sent) break;
  }

  if (pruned.drafts + pruned.counts > 0) {
    logger.info(pruned, 'old AI drafts and call counts pruned');
  }

  if (!sent && visited > 0 && failed.size === visited) {
    throw new Error(`every organization failed (${visited})`);
  }
}

/**
 * The closing steps of shutdown. Never rejects: a failed app.close() is logged
 * and the pool is still ended, so the process can exit.
 */
export async function closeWorker(
  app: Pick<FastifyInstance, 'close'>,
  logger: FastifyBaseLogger,
): Promise<void> {
  try {
    await app.close();
  } catch (error) {
    logger.error({ err: error }, 'closing the app failed');
  }
  try {
    await closeDbConnection();
  } catch (error) {
    logger.error({ err: error }, 'closing the database connection failed');
  }
}

/**
 * One recurring loop. A pass that outlasts its interval must not overlap the
 * next one: two passes contend on the same rows, fan out duplicate
 * recomputations, and pile up on the connection pool. The gate also gives
 * shutdown something to await. A pass counts as completed only when its
 * promise fulfils; one that rejects does not, which is how runWorkerPass
 * reports a pass that did no work. The monitor loop's pass is a tick that only
 * queues checks, so it is short; its checks outlive it and are guarded by the
 * registry, not by this gate.
 */
export function startLoop(options: {
  name: string;
  pass: () => Promise<void>;
  intervalMs: number;
  health: WorkerHealth;
  logger: FastifyBaseLogger;
}) {
  const { name, pass, intervalMs, health, logger } = options;
  // An unregistered loop would be absent from the record, so the healthcheck
  // could never see it stop.
  if (!health.has(name)) {
    throw new Error(
      `worker loop ${name} is not registered with the health record`,
    );
  }
  const gate = singleFlight(async () => {
    health.started(name);
    await pass();
    health.completed(name);
  });
  const tick = () => {
    if (gate.inFlight) {
      logger.warn(`${name} pass still running; skipping this tick`);
      return;
    }
    // A rejected pass is logged here, not left unhandled, which would end the
    // process.
    gate.run().catch((error) => {
      logger.error({ err: error }, `${name} pass failed`);
    });
  };
  const timer = setInterval(tick, intervalMs);

  // Run once at startup rather than waiting a whole interval, so a restart
  // does not leave a window sitting past its time.
  tick();

  return {
    stop() {
      clearInterval(timer);
    },
    get inFlight(): Promise<void> | null {
      return gate.inFlight;
    },
  };
}

/**
 * Background entrypoint. Four loops share the process: maintenance
 * (runWorkerPass: ORGANIZATION_STEPS for each organization, then partition
 * maintenance), the monitor loop (due checks), the notification loop (who is
 * owed each public change) and the AI loop (the weekly digests, and the old
 * drafts and counts). One image, two commands, separate processes that share no
 * memory.
 */
export async function startWorker(
  // Only the test seam passes these; src/index.ts passes nothing. `prepare`
  // may replace parts of the app before any handler is built from them.
  options: {
    orgIds?: readonly string[];
    prepare?: (app: FastifyInstance) => void;
  } = {},
) {
  // The worker builds the same instance the api does, without listening. That
  // is what registers the command handlers in the DI container; the dependency
  // graph is identical across both entrypoints by design.
  //
  // Its logger is the app's, not a second pino instance. Built with
  // `logger: false`, the container handed every handler a no-op logger, so a
  // status recomputation that failed here logged nowhere at all (Epic 2
  // retrospective, R-6).
  const app = await buildApp(
    { logger: { level: env.log.level } },
    { realAiProvider: true },
  );
  options.prepare?.(app);
  await app.ready();
  const logger = app.log;

  // Before any pass: a role exempt from RLS would reach every tenant's rows.
  try {
    await assertTenantBoundRole(sql);
  } catch (error) {
    logger.fatal(error);
    process.exit(1);
  }

  const health = createWorkerHealth({
    path: env.worker.heartbeatPath,
    loops: [MAINTENANCE_LOOP, MONITOR_LOOP, NOTIFICATION_LOOP, AI_LOOP],
    logger,
  });
  health.write();
  // Deliberately not unref'd: this timer is what holds the event loop open
  // until a signal arrives. A pending promise is not a ref'd handle. One timer
  // per process writes the record; a future loop adds no second writer.
  const heartbeat = setInterval(() => health.write(), HEARTBEAT_INTERVAL_MS);

  const maintenance = startLoop({
    name: MAINTENANCE_LOOP,
    pass: () => runWorkerPass(app, logger, { orgIds: options.orgIds }),
    intervalMs: env.worker.maintenanceIntervalMs,
    health,
    logger,
  });
  const monitor = startLoop({
    name: MONITOR_LOOP,
    pass: () => runMonitorPass(app, logger, { orgIds: options.orgIds }),
    intervalMs: env.worker.monitorIntervalMs,
    health,
    logger,
  });
  // Aborted first in shutdown: the dispatch phase claims nothing more and the
  // AI pass begins no other visit; the send or the call in flight finishes and
  // is recorded before the pass resolves.
  const stopClaiming = new AbortController();
  const notification = startLoop({
    name: NOTIFICATION_LOOP,
    pass: () =>
      runNotificationPass(app, logger, {
        orgIds: options.orgIds,
        signal: stopClaiming.signal,
      }),
    intervalMs: env.worker.notificationIntervalMs,
    health,
    logger,
  });

  const ai = startLoop({
    name: AI_LOOP,
    pass: () =>
      runAiPass(app, logger, {
        orgIds: options.orgIds,
        signal: stopClaiming.signal,
      }),
    intervalMs: env.worker.aiIntervalMs,
    health,
    logger,
  });

  if (
    dispatchBudgetMs(
      env.worker.notificationIntervalMs,
      env.worker.passOverdueMs,
    ) === 0
  ) {
    logger.warn(
      'WORKER_PASS_OVERDUE_MS leaves no time beside NOTIFICATION_PASS_INTERVAL_MS for a send: the notification pass will try one delivery per pass',
    );
  }

  logger.info('Worker is ready');

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Worker is shutting down');
    stopClaiming.abort();
    maintenance.stop();
    monitor.stop();
    notification.stop();
    ai.stop();
    // Stop taking new work: checks still waiting for a slot are dropped and
    // stay due for the next worker; checks already running finish.
    checkLimiter.close();

    // Finish the pass in flight, then close. app.close() drains the event bus,
    // so the recomputations a just-committed transition triggered are not cut
    // off by the pool closing underneath them.
    const inFlight = [
      ['maintenance', maintenance.inFlight],
      ['monitor', monitor.inFlight],
      ['notification', notification.inFlight],
      ['ai', ai.inFlight],
    ] as const;
    for (const [name, pending] of inFlight) {
      if (pending) {
        logger.info(`waiting for the ${name} pass in flight`);
      }
    }
    await Promise.all(
      inFlight.map(([, pending]) => pending?.catch(() => undefined)),
    );
    // Checks finish detached from the tick: wait for the running ones and
    // their records before the app and the pool close.
    if (checkRegistry.size > 0) logger.info('waiting for checks in flight');
    await checkRegistry.drain();
    clearInterval(heartbeat);

    await closeWorker(app, logger);
    // No process.exit: both intervals are cleared and every pool is closed, so
    // the process ends once its last handle has.
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}
