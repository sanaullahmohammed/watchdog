import type {
  IncidentContext,
  MonitorContext,
  PostmortemContext,
  PostmortemIncident,
  PostmortemMonitorContext,
  PostmortemServiceContext,
  ServiceContext,
} from '@/modules/ai/domain/incident-context.types';
import {
  confirmedIncident,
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

/** The most a postmortem is written from. Even the shortest do not all fit. */
const POSTMORTEM_ENTRIES = 500;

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

/**
 * What is public is the end of a timeline, so the rule is asked of the latest
 * entries alone. Asked of all of them, it looks through the earlier ones for
 * each, which took seconds for an incident with thousands.
 */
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
    from (
      select * from incident_updates
      where incident_id = ${incidentId} and status <> 'draft'
      order by sequence desc
      limit ${LATEST_ENTRIES}
    ) u
    where ${publicTimelineEntry(tx, 'u')}
    order by u.sequence desc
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

/**
 * The services an incident affects, archived ones too, with the failed checks
 * of each monitor from the incident's start to its end. A monitor opens an
 * incident after its failures, so for that one they count from its last
 * success before the start, or from its creation if none is stored.
 */
async function findPostmortemServices(
  tx: TenantTransaction,
  { id, startedAt, resolvedAt, originMonitorId }: PostmortemContext['incident'],
): Promise<PostmortemServiceContext[]> {
  const services = await tx.sql<Omit<PostmortemServiceContext, 'monitors'>[]>`
    select s.id, s.name, i.impact
    from incident_service_impacts i
    join services s on s.id = i.service_id
    where i.incident_id = ${id}
  `;
  const monitors = Map.groupBy(
    await tx.sql<(PostmortemMonitorContext & { serviceId: string })[]>`
      select w.id, w.service_id as "serviceId", w.counted_from as "countedFrom",
        coalesce((
          select json_agg(
            json_build_object('errorCode', f.error_code, 'count', f.count)
            order by f.count desc, f.error_code
          )
          from (
            select c.error_code, count(*) as count
            from check_results c
            where c.org_id = w.org_id
              and c.monitor_id = w.id
              and c.status = 'failure'
              and c.checked_at between w.counted_from and ${resolvedAt}
            group by c.error_code
          ) f
        ), '[]'::json) as "failedChecks"
      from (
        select m.id, m.org_id, m.service_id, greatest(m.created_at,
          case when m.id = ${originMonitorId} then (
            select max(c.checked_at)
            from check_results c
            where c.org_id = m.org_id
              and c.monitor_id = m.id
              and c.status = 'success'
              and c.checked_at < ${startedAt}
          ) else ${startedAt} end
        ) as counted_from
        from incident_service_impacts i
        join monitors m on m.service_id = i.service_id
        where i.incident_id = ${id}
          and m.created_at <= ${resolvedAt}
      ) w
    `,
    ({ serviceId }) => serviceId,
  );
  return services.map((service) => ({
    ...service,
    monitors: monitors.get(service.id) ?? [],
  }));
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

    async findPostmortemIncident(
      tx: TenantTransaction,
      incidentId: string,
    ): Promise<PostmortemIncident | undefined> {
      const [row] = await tx.sql<PostmortemIncident[]>`
        select i.id, i.title, i.impact, i.started_at as "startedAt",
          i.resolved_at as "resolvedAt",
          i.origin_monitor_id as "originMonitorId",
          ${confirmedIncident(tx, 'i')} as confirmed
        from incidents i
        where i.id = ${incidentId}
      `;
      return row;
    },

    /** The rest, in the same snapshot, once the incident has ended. */
    async findPostmortem(
      tx: TenantTransaction,
      incident: PostmortemContext['incident'],
    ): Promise<PostmortemContext> {
      const entries = await tx.sql<
        (PostmortemContext['entries'][number] & { total: number })[]
      >`
        select id, status, message, created_at as at,
          count(*) over ()::int as total
        from incident_updates
        where incident_id = ${incident.id}
        order by sequence desc
        limit ${POSTMORTEM_ENTRIES}
      `;
      const [kept] = await tx.sql<{ day: string | null }[]>`
        select public.check_results_retained_from()::text as day
      `;
      return {
        incident,
        entries: entries.reverse(),
        entryCount: entries[0]?.total ?? 0,
        affectedServices: await findPostmortemServices(tx, incident),
        checksKeptFrom: kept.day,
      };
    },
  };
}
