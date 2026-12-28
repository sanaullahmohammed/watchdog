import type {
  IncidentContext,
  MonitorContext,
  ServiceContext,
} from '@/modules/ai/domain/incident-context.types';
import {
  publicTimelineEntry,
  visibleService,
} from '@/shared/db/public-page-sql';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';
import { monitorStateOf } from '@/shared/domain/monitor-state';
import type {
  IncidentImpact,
  IncidentStatus,
  ServiceStatus,
} from '@/shared/domain/status-inputs';

/** The most timeline entries a prompt is written from (AI.md 3.1). */
const LATEST_ENTRIES = 20;

interface IncidentRow {
  id: string;
  title: string;
  status: IncidentStatus;
  impact: IncidentImpact;
  started_at: Date;
  resolved_at: Date | null;
}

interface ServiceRow {
  id: string;
  name: string;
  last_known_status: ServiceStatus;
  impact: IncidentImpact | null;
  visible: boolean;
  archived: boolean;
}

interface MonitorRow {
  id: string;
  service_id: string;
  type: string;
  enabled: boolean;
  archived: boolean;
  last_checked_at: Date | null;
  consecutive_failures: number;
  failure_threshold: number;
  check_result_id: string | null;
  error_code: string | null;
}

async function findIncident(
  tx: TenantTransaction,
  incidentId: string,
): Promise<IncidentContext['incident'] | undefined> {
  const [row] = await tx.sql<IncidentRow[]>`
    select id, title, status, impact, started_at, resolved_at
    from incidents
    where id = ${incidentId}
  `;
  return (
    row && {
      id: row.id,
      title: row.title,
      status: row.status,
      impact: row.impact,
      startedAt: row.started_at,
      resolvedAt: row.resolved_at,
    }
  );
}

async function latestPublicEntries(
  tx: TenantTransaction,
  incidentId: string,
): Promise<IncidentContext['entries']> {
  const rows = await tx.sql<
    {
      id: string;
      status: IncidentStatus;
      message: string;
      created_at: Date;
    }[]
  >`
    select u.id, u.status, u.message, u.created_at
    from incident_updates u
    where u.incident_id = ${incidentId}
      and ${publicTimelineEntry(tx, 'u')}
    order by u.sequence desc
    limit ${LATEST_ENTRIES}
  `;
  return rows.reverse().map((row) => ({
    id: row.id,
    status: row.status,
    message: row.message,
    at: row.created_at,
  }));
}

function toMonitor(row: MonitorRow): MonitorContext {
  return {
    id: row.id,
    type: row.type,
    state: row.archived
      ? null
      : monitorStateOf({
          enabled: row.enabled,
          lastCheckedAt: row.last_checked_at,
          consecutiveFailures: row.consecutive_failures,
          failureThreshold: row.failure_threshold,
        }),
    consecutiveFailures: row.consecutive_failures,
    lastError:
      row.check_result_id && row.error_code
        ? { checkResultId: row.check_result_id, code: row.error_code }
        : null,
  };
}

/** The monitors of every live service, and of an archived one that is affected. */
function findMonitors(tx: TenantTransaction, incidentId: string) {
  return tx.sql<MonitorRow[]>`
    select m.id, m.service_id, m.type, m.enabled,
      s.archived_at is not null as archived,
      m.last_checked_at, m.consecutive_failures, m.failure_threshold,
      failed.id as check_result_id, failed.error_code
    from services s
    join monitors m on m.service_id = s.id
    left join lateral (
      select c.id, c.error_code
      from check_results c
      where c.org_id = m.org_id
        and c.monitor_id = m.id
        and c.status = 'failure'
        and m.consecutive_failures > 0
      order by c.checked_at desc, c.id desc
      limit 1
    ) failed on true
    where s.archived_at is null
      or s.id in (
        select i.service_id from incident_service_impacts i
        where i.incident_id = ${incidentId}
      )
  `;
}

/** Every service of the organization, each in the one list it belongs to. */
async function findServices(
  tx: TenantTransaction,
  incidentId: string,
): Promise<
  Pick<
    IncidentContext,
    'affectedServices' | 'otherServices' | 'archivedNotAffectedNames'
  >
> {
  const services = await tx.sql<ServiceRow[]>`
    select s.id, s.name, s.last_known_status, i.impact,
      ${visibleService(tx, 's')} as visible,
      s.archived_at is not null as archived
    from services s
    left join incident_service_impacts i
      on i.service_id = s.id and i.incident_id = ${incidentId}
  `;
  const monitors = Map.groupBy(
    await findMonitors(tx, incidentId),
    (monitor) => monitor.service_id,
  );
  const toService = (row: ServiceRow): ServiceContext => ({
    id: row.id,
    name: row.name,
    status: row.last_known_status,
    shownOnPublicPage: row.visible,
    monitors: (monitors.get(row.id) ?? []).map(toMonitor),
  });
  return {
    affectedServices: services.flatMap((row) =>
      row.impact === null ? [] : [{ ...toService(row), impact: row.impact }],
    ),
    otherServices: services
      .filter((row) => row.impact === null && !row.archived)
      .map(toService),
    archivedNotAffectedNames: services
      .filter((row) => row.impact === null && row.archived)
      .map((row) => row.name),
  };
}

export default function incidentContextRepository() {
  return {
    /** Several reads: the caller's transaction makes them one snapshot. */
    async find(
      tx: TenantTransaction,
      incidentId: string,
    ): Promise<IncidentContext | undefined> {
      const incident = await findIncident(tx, incidentId);
      if (!incident) return undefined;
      return {
        incident,
        entries: await latestPublicEntries(tx, incidentId),
        ...(await findServices(tx, incidentId)),
      };
    },
  };
}
