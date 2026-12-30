import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createDraftFromMonitorCommand } from '@/modules/incident/commands/create-draft-from-monitor/create-draft-from-monitor.handler';
import { transitionDueMaintenanceCommand } from '@/modules/maintenance/commands/transition-due-maintenance/transition-due-maintenance.handler';
import type { CheckOutcome } from '@/modules/monitoring/checks/check-outcome';
import {
  type RecordCheckResultCommandResult,
  recordCheckResultCommand,
} from '@/modules/monitoring/commands/record-check-result/record-check-result.handler';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import type {
  IncidentImpact,
  IncidentStatus,
  MaintenanceStatus,
  UptimeDayStatus,
} from '@/shared/domain/status-inputs';
import { TEST_ORIGIN } from '@/shared/testing/tenant';

/**
 * Fresh records made through the REST surface, each returning its id.
 *
 * Several mutations answer `false` when they change nothing, so a test that
 * needs a success makes its own record rather than sharing one. Slugs and
 * titles are unique per call.
 */

const HOUR = 60 * 60 * 1000;

const unique = (label: string) => `${label}-${randomBytes(4).toString('hex')}`;

async function create(
  app: FastifyInstance,
  cookie: string,
  url: string,
  payload: object,
): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1${url}`,
    headers: { cookie, origin: TEST_ORIGIN },
    payload,
  });
  assert.equal(response.statusCode, 201, response.body);
  return JSON.parse(response.body).id as string;
}

export function createService(
  app: FastifyInstance,
  cookie: string,
  overrides: object = {},
) {
  const slug = unique('svc');
  return create(app, cookie, '/services', { name: slug, slug, ...overrides });
}

export function createServiceGroup(
  app: FastifyInstance,
  cookie: string,
  overrides: object = {},
) {
  const slug = unique('grp');
  return create(app, cookie, '/service-groups', {
    name: slug,
    slug,
    ...overrides,
  });
}

export function declareIncident(
  app: FastifyInstance,
  cookie: string,
  overrides: object = {},
) {
  return create(app, cookie, '/incidents', {
    title: unique('incident'),
    impact: 'minor',
    ...overrides,
  });
}

/** A window that starts in an hour, so it stays `scheduled`. */
export function scheduleMaintenance(
  app: FastifyInstance,
  cookie: string,
  overrides: object = {},
) {
  return create(app, cookie, '/maintenance', {
    title: unique('window'),
    scheduledStartAt: new Date(Date.now() + HOUR).toISOString(),
    scheduledEndAt: new Date(Date.now() + 2 * HOUR).toISOString(),
    ...overrides,
  });
}

/**
 * An enabled http monitor on `serviceId`. The target is a TEST-NET-3 literal
 * (203.0.113.0/24), which the courtesy check accepts without a DNS lookup.
 */
export function createMonitor(
  app: FastifyInstance,
  cookie: string,
  serviceId: string,
  overrides: object = {},
) {
  return create(app, cookie, '/monitors', {
    serviceId,
    type: 'http',
    name: unique('mon'),
    target: 'https://203.0.113.10/health',
    ...overrides,
  });
}

async function post(
  app: FastifyInstance,
  cookie: string,
  serviceId: string,
  action: 'archive' | 'restore',
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/services/${serviceId}/${action}`,
    headers: { cookie, origin: TEST_ORIGIN },
  });
  assert.equal(response.statusCode, 200, response.body);
}

export const archiveService = (
  app: FastifyInstance,
  cookie: string,
  serviceId: string,
) => post(app, cookie, serviceId, 'archive');

export const restoreService = (
  app: FastifyInstance,
  cookie: string,
  serviceId: string,
) => post(app, cookie, serviceId, 'restore');

/** Changes a service through `PATCH /api/v1/services/:id`. */
export async function updateService(
  app: FastifyInstance,
  cookie: string,
  serviceId: string,
  changes: object,
) {
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/v1/services/${serviceId}`,
    headers: { cookie, origin: TEST_ORIGIN },
    payload: changes,
  });
  assert.equal(response.statusCode, 200, response.body);
}

/**
 * Writes a monitor's check counters directly, for tests that need arbitrary
 * counters; a real check goes through `RecordCheckResultCommand`.
 * `lastCheckedAt` defaults to now, so the monitor counts as checked.
 */
export async function setMonitorCheckState(
  orgId: string,
  monitorId: string,
  state: {
    consecutiveFailures: number;
    failureEpisode?: number;
    lastCheckedAt?: Date | null;
  },
) {
  await withTenantTransaction(orgId, async ({ sql }) => {
    const rows = await sql`
      update monitors set
        consecutive_failures = ${state.consecutiveFailures},
        failure_episode = coalesce(${state.failureEpisode ?? null}, failure_episode),
        last_checked_at = ${state.lastCheckedAt === undefined ? new Date() : state.lastCheckedAt}
      where id = ${monitorId}
      returning id
    `;
    assert.equal(rows.length, 1, `monitor ${monitorId} not found`);
  });
}

/**
 * Creates the `check_results` partitions from `from` (default: this month)
 * through the current month + 2. Safe under concurrent files: the function
 * takes an advisory lock and skips a partition that exists.
 */
export async function createCheckResultPartitions(from?: Date | string) {
  const fromDate =
    from instanceof Date ? from.toISOString().slice(0, 10) : (from ?? null);
  const rows = await sql<{ created: number }[]>`
    select public.create_check_result_partitions(${fromDate}::date) as created
  `;
  return rows[0].created;
}

/**
 * Stores one check result at `checkedAt`, creating its month's partition first
 * (a partition more than 13 months back is refused). Goes straight to the
 * table: the tests that need rollups want arbitrary results on arbitrary days,
 * not the counters `RecordCheckResultCommand` also moves.
 */
export async function insertCheckResult(
  orgId: string,
  result: {
    monitorId: string;
    serviceId: string;
    checkedAt: Date;
    status: 'success' | 'failure';
    latencyMs?: number | null;
    errorCode?: string;
    errorMessage?: string;
  },
) {
  await createCheckResultPartitions(result.checkedAt);
  await withTenantTransaction(orgId, async ({ sql: tx }) => {
    await tx`
      insert into check_results (
        org_id, monitor_id, service_id, checked_at, status, latency_ms,
        error_code, error_message
      ) values (
        ${orgId}, ${result.monitorId}, ${result.serviceId}, ${result.checkedAt},
        ${result.status}, ${result.latencyMs ?? null},
        ${result.errorCode ?? null}, ${result.errorMessage ?? null}
      )
    `;
  });
}

let utcTodayPromise: Promise<Date> | undefined;

/**
 * Today's UTC date as a midnight `Date`, read from the database once, so every
 * "d-n" in a file derives from one clock. A run that straddles 00:00 UTC can
 * still flake, because the handler reads `now()` itself; that is accepted.
 */
export function utcToday(): Promise<Date> {
  utcTodayPromise ??= sql<{ today: string }[]>`
    select (now() at time zone 'UTC')::date::text as today
  `.then((rows) => new Date(`${rows[0].today}T00:00:00Z`));
  return utcTodayPromise;
}

/**
 * Upserts one uptime rollup row directly, with counts consistent with its
 * ratio: 100 checks, unless `totalChecks` says otherwise. `day` is a UTC
 * midnight `Date`, usually from `utcToday()`.
 */
export async function insertUptimeRollup(
  orgId: string,
  rollup: {
    serviceId: string;
    day: Date;
    uptimeRatio: number;
    worstStatus: UptimeDayStatus;
    totalChecks?: number;
  },
) {
  const total = rollup.totalChecks ?? 100;
  const successful = Math.round(rollup.uptimeRatio * total);
  await withTenantTransaction(orgId, async ({ sql: tx }) => {
    await tx`
      insert into uptime_rollups (
        org_id, service_id, day, total_checks, successful_checks,
        failed_checks, uptime_ratio, worst_status
      ) values (
        ${orgId}, ${rollup.serviceId}, ${rollup.day.toISOString().slice(0, 10)}::date,
        ${total}, ${successful}, ${total - successful},
        ${rollup.uptimeRatio}, ${rollup.worstStatus}
      )
      on conflict (org_id, service_id, day) do update set
        total_checks = excluded.total_checks,
        successful_checks = excluded.successful_checks,
        failed_checks = excluded.failed_checks,
        uptime_ratio = excluded.uptime_ratio,
        worst_status = excluded.worst_status,
        updated_at = now()
    `;
  });
}

/** Sets an organization's rollup watermark directly, to arrange a catch-up. */
export async function setRollupProgress(orgId: string, day: Date) {
  await withTenantTransaction(orgId, async ({ sql: tx }) => {
    await tx`
      insert into uptime_rollup_progress (org_id, refreshed_through)
      values (${orgId}, ${day.toISOString().slice(0, 10)}::date)
      on conflict (org_id) do update set
        refreshed_through = excluded.refreshed_through
    `;
  });
}

/**
 * A draft with source `monitoring` and no origin monitor, inserted directly.
 * Returns its id.
 */
export async function insertDraftIncident(
  orgId: string,
  incident: { title: string; impact: IncidentImpact },
): Promise<string> {
  const [row] = await withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx<{ id: string }[]>`
      insert into incidents (org_id, title, status, impact, source)
      values (${orgId}, ${incident.title}, 'draft', ${incident.impact}, 'monitoring')
      returning id
    `,
  );
  return row.id;
}

/**
 * Incidents stored directly, in one transaction, for what no operation sets: an
 * id, a start and an end. Each has one timeline entry for each of `entries`, by
 * default the `investigating` that confirms it, and its services get its impact
 * unless `serviceImpact` says another. Returns their ids.
 */
export async function insertIncidents(
  orgId: string,
  incidents: {
    id?: string;
    title: string;
    /** Without one, `resolved` with an end and `investigating` without. */
    status?: IncidentStatus;
    impact?: IncidentImpact;
    startedAt: string;
    resolvedAt?: string;
    serviceIds?: string[];
    serviceImpact?: IncidentImpact;
    entries?: IncidentStatus[];
  }[],
): Promise<string[]> {
  const rows = incidents.map((one) => ({ id: randomUUID(), ...one }));
  await withTenantTransaction(orgId, async ({ sql: tx }) => {
    await tx`
      insert into incidents ${tx(
        rows.map((one) => ({
          id: one.id,
          org_id: orgId,
          title: one.title,
          status: one.status ?? (one.resolvedAt ? 'resolved' : 'investigating'),
          impact: one.impact ?? 'minor',
          started_at: one.startedAt,
          resolved_at: one.resolvedAt ?? null,
        })),
      )}
    `;
    const entries = rows.flatMap((one) =>
      (one.entries ?? ['investigating']).map((status) => ({
        org_id: orgId,
        incident_id: one.id,
        status,
        message: 'Stored by a test.',
      })),
    );
    await tx`insert into incident_updates ${tx(entries)}`;
    const impacts = rows.flatMap((one) =>
      (one.serviceIds ?? []).map((serviceId) => ({
        org_id: orgId,
        incident_id: one.id,
        service_id: serviceId,
        impact: one.serviceImpact ?? one.impact ?? 'minor',
      })),
    );
    if (impacts.length > 0) {
      await tx`insert into incident_service_impacts ${tx(impacts)}`;
    }
  });
  return rows.map(({ id }) => id);
}

/**
 * Maintenance windows stored directly, in one transaction, with an id, a status
 * and, for one that was done, its real times. Returns their ids.
 */
export async function insertWindows(
  orgId: string,
  windows: {
    id?: string;
    title: string;
    status?: MaintenanceStatus;
    start: string;
    end: string;
    startedAt?: string;
    completedAt?: string;
    serviceIds?: string[];
  }[],
): Promise<string[]> {
  const rows = windows.map((one) => ({ id: randomUUID(), ...one }));
  await withTenantTransaction(orgId, async ({ sql: tx }) => {
    await tx`
      insert into maintenance ${tx(
        rows.map((one) => ({
          id: one.id,
          org_id: orgId,
          title: one.title,
          status: one.status ?? 'scheduled',
          scheduled_start_at: one.start,
          scheduled_end_at: one.end,
          started_at: one.startedAt ?? null,
          completed_at: one.completedAt ?? null,
        })),
      )}
    `;
    const services = rows.flatMap((one) =>
      (one.serviceIds ?? []).map((serviceId) => ({
        org_id: orgId,
        maintenance_id: one.id,
        service_id: serviceId,
      })),
    );
    if (services.length > 0) {
      await tx`insert into maintenance_services ${tx(services)}`;
    }
  });
  return rows.map(({ id }) => id);
}

/**
 * One timeline entry inserted directly, in its own transaction, stamped
 * `now() + createdAtOffset` (an interval such as `'1 hour'` or `'-1 hour'`) so
 * a test can make the clock disagree with insert order.
 */
export async function insertIncidentUpdate(
  orgId: string,
  update: {
    incidentId: string;
    status: IncidentStatus;
    message: string;
    createdAtOffset: string;
  },
) {
  await withTenantTransaction(orgId, async ({ sql: tx }) => {
    await tx`
      insert into incident_updates (
        org_id, incident_id, status, message, created_at
      ) values (
        ${orgId}, ${update.incidentId}, ${update.status}, ${update.message},
        now() + ${update.createdAtOffset}::interval
      )
    `;
  });
}

/**
 * Records one check outcome through `RecordCheckResultCommand`, which moves
 * the monitor's counters and emits its events. Needs the month's
 * `check_results` partition (`createCheckResultPartitions`).
 */
export function recordCheckOutcome(
  app: FastifyInstance,
  orgId: string,
  monitorId: string,
  outcome: CheckOutcome<object>,
) {
  return app.commandBus.execute<RecordCheckResultCommandResult>(
    recordCheckResultCommand({ orgId, monitorId, outcome }),
  );
}

let outcomeTick = 0;
const outcomeBase = Date.now();
const nextCheckedAt = () => new Date(outcomeBase + outcomeTick++);

/** A failed http check outcome. */
export function failureOutcome(): CheckOutcome {
  return {
    status: 'failure',
    checkedAt: nextCheckedAt(),
    latencyMs: null,
    errorCode: 'timeout',
    errorMessage: 'timed out',
    metadata: { statusCode: null, redirects: 0 },
  };
}

/** A successful check outcome; `metadata` defaults to an http one. */
export function successOutcome(
  metadata: object = { statusCode: 200, redirects: 0 },
): CheckOutcome<object> {
  return {
    status: 'success',
    checkedAt: nextCheckedAt(),
    latencyMs: 12,
    errorCode: null,
    errorMessage: null,
    metadata,
  };
}

/** Moves an incident through `POST /incidents/:id/transition`. */
export async function transitionIncident(
  app: FastifyInstance,
  cookie: string,
  id: string,
  status: IncidentStatus,
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/incidents/${id}/transition`,
    headers: { cookie, origin: TEST_ORIGIN },
    payload: { status },
  });
  assert.equal(response.statusCode, 200, response.body);
}

/** Changes a monitor through `PATCH /api/v1/monitors/:id`. */
export async function updateMonitor(
  app: FastifyInstance,
  cookie: string,
  monitorId: string,
  changes: object,
) {
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/v1/monitors/${monitorId}`,
    headers: { cookie, origin: TEST_ORIGIN },
    payload: changes,
  });
  assert.equal(response.statusCode, 200, response.body);
}

/**
 * Opens a monitor draft on `serviceId` through the command the worker's event
 * handler runs (`incident.draft_created` follows). Creates its own monitor, so
 * every call is a fresh failure episode. Returns the draft's id.
 */
export async function openMonitorDraft(
  app: FastifyInstance,
  cookie: string,
  orgId: string,
  serviceId: string,
  failureEpisode = 1,
): Promise<string> {
  const monitorId = await createMonitor(app, cookie, serviceId);
  const [monitor] = await withTenantTransaction(
    orgId,
    ({ sql: tx }) =>
      tx<{ name: string }[]>`select name from monitors where id = ${monitorId}`,
  );
  const id = await app.commandBus.execute<Promise<string | null>>(
    createDraftFromMonitorCommand({
      orgId,
      monitorId,
      serviceId,
      monitorName: monitor.name,
      failureEpisode,
    }),
  );
  assert.ok(id, 'a draft was opened');
  return id;
}

/** Starts and completes `orgId`'s due maintenance windows, as the worker does. */
export function transitionDueMaintenance(app: FastifyInstance, orgId: string) {
  return app.commandBus.execute(transitionDueMaintenanceCommand({ orgId }));
}

/**
 * A confirmed subscriber inserted directly, confirmed at `now() +
 * confirmedAtOffset` (an interval such as `'-1 day'` or `'1 day'`). A day
 * either side puts the subscriber clearly before or after every change a test
 * records, whatever the clock does meanwhile, which a real confirm at `now()`
 * would not. Returns its id.
 */
export async function insertConfirmedSubscriber(
  orgId: string,
  confirmedAtOffset: string,
): Promise<string> {
  const email = `${unique('sub')}@example.test`;
  const [row] = await withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx<{ id: string }[]>`
      insert into subscribers (org_id, email, status, confirmed_at)
      values (
        ${orgId}, ${email}, 'confirmed',
        now() + ${confirmedAtOffset}::interval
      )
      returning id
    `,
  );
  return row.id;
}
