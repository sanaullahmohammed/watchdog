import type { Week } from '@/modules/ai/domain/digest-week';
import {
  type Listed,
  MOST_NAMES,
  MOST_ROWS,
  type WeekHistory,
  type WeekIncident,
  type WeekService,
  type WeekWindow,
} from '@/modules/ai/domain/week-history';
import { confirmedIncidentInSearch } from '@/shared/db/public-page-sql';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';
import { INCIDENT_IMPACTS } from '@/shared/domain/status-inputs';

/** A row of a week's incidents or windows, before its services are one value. */
type Row<Item> = Omit<Item, 'affectedServices'> & {
  found: number;
  affected: number;
  named: { id: string; name: string }[];
};

function listed<Item>(rows: readonly Row<Item>[]) {
  return {
    count: rows[0]?.found ?? 0,
    list: rows.map(({ found, affected, named, ...row }) => ({
      ...row,
      affectedServices: { count: affected, list: named },
    })),
  } as Listed<Item>;
}

/**
 * What a weekly digest reads of its week, from `incident`, `maintenance`,
 * `service` and `monitoring`. Tenant-scoped by RLS. None of them reads a
 * timeline's texts or authors, a monitor or a check (AI.md 4.4).
 */
export default function weekHistoryRepository() {
  return {
    /** The last day the worker has counted, or null before its first count. */
    async refreshedThrough(tx: TenantTransaction): Promise<string | null> {
      const [row] = await tx.sql<{ day: string }[]>`
        select refreshed_through::text as day from uptime_rollup_progress
      `;
      return row?.day ?? null;
    },

    /**
     * The first incidents, windows and services with a failed check of the
     * week, each with the number of all. The rows come first, and only then
     * their services and updates, so that those are not looked up for all.
     */
    async find(
      tx: TenantTransaction,
      { from, to }: Week,
    ): Promise<WeekHistory> {
      const start = tx.sql`${from}::date::timestamp at time zone 'UTC'`;
      const end = tx.sql`(${to}::date + 1)::timestamp at time zone 'UTC'`;
      const impacts = tx.sql`${[...INCIDENT_IMPACTS]}::text[]`;

      // The worst first, then the longest open within the week: `least` leaves
      // out a null, so an open incident counts to the end of it.
      const incidents = await tx.sql<Row<WeekIncident>[]>`
        select w.id, w.title, w.status, w.impact,
          w.started_at as "startedAt", w.resolved_at as "resolvedAt", w.found,
          (select count(*) from incident_updates u
            where u.incident_id = w.id)::integer as updates,
          (select count(*) from incident_service_impacts a
            where a.incident_id = w.id)::integer as affected,
          to_json(array(
            select json_build_object('id', s.id, 'name', s.name)
            from incident_service_impacts a
            join services s on s.id = a.service_id
            where a.incident_id = w.id
            order by array_position(${impacts}, a.impact) desc, s.name, s.id
            limit ${MOST_NAMES}
          )) as named
        from (
          select i.id, i.title, i.status, i.impact, i.started_at,
            i.resolved_at, (count(*) over ())::integer as found,
            row_number() over (
              order by array_position(${impacts}, i.impact) desc,
                least(i.resolved_at, ${end})
                  - greatest(i.started_at, ${start}) desc,
                i.started_at, i.id
            ) as place
          from incidents i
          where ${confirmedIncidentInSearch(tx, 'i')}
            and i.started_at < ${end}
            and (i.resolved_at is null or i.resolved_at >= ${start})
          order by place
          limit ${MOST_ROWS}
        ) w
        order by w.place
      `;

      const windows = await tx.sql<Row<WeekWindow>[]>`
        select w.id, w.title, w.status,
          w.scheduled_start_at as "scheduledStartAt",
          w.scheduled_end_at as "scheduledEndAt", w.found,
          (select count(*) from maintenance_services a
            where a.maintenance_id = w.id)::integer as affected,
          to_json(array(
            select json_build_object('id', s.id, 'name', s.name)
            from maintenance_services a
            join services s on s.id = a.service_id
            where a.maintenance_id = w.id
            order by s.name, s.id
            limit ${MOST_NAMES}
          )) as named
        from (
          select m.id, m.title, m.status, m.scheduled_start_at,
            m.scheduled_end_at, (count(*) over ())::integer as found
          from maintenance m
          where m.scheduled_start_at < ${end}
            and m.scheduled_end_at > ${start}
          order by m.scheduled_start_at, m.id
          limit ${MOST_ROWS}
        ) w
        order by w.scheduled_start_at, w.id
      `;

      // Each service adds up its own days, as in `uptime-search.repository.ts`
      // and for its reason. One without a failed check has a ratio of 1, so
      // those come last.
      const services = await tx.sql<
        (WeekService & { found: number; clean: number })[]
      >`
        select s.id, s.name, r.total::float8 as "totalChecks",
          r.failed::float8 as "failedChecks",
          (count(*) filter (where r.failed > 0) over ())::integer as found,
          (count(*) filter (where r.failed = 0) over ())::integer as clean
        from services s
        cross join lateral (
          select sum(total_checks) as total, sum(failed_checks) as failed
          from uptime_rollups
          where service_id = s.id and day between ${from}::date and ${to}::date
        ) r
        where r.total > 0
        order by (r.total - r.failed)::numeric / r.total, s.name, s.id
        limit ${MOST_ROWS}
      `;

      return {
        incidents: listed<WeekIncident>(incidents),
        maintenance: listed<WeekWindow>(windows),
        services: {
          count: services[0]?.found ?? 0,
          list: services
            .filter(({ failedChecks }) => failedChecks > 0)
            .map(({ found, clean, ...service }) => service),
        },
        servicesWithoutFailedChecks: services[0]?.clean ?? 0,
      };
    },
  };
}
