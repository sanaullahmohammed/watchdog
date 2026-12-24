import type { NotificationCursor } from '@/modules/notification/database/notification-cursor.repository';
import type { NotificationSource } from '@/modules/notification/domain/notification-email';
import {
  publicTimelineEntry,
  visibleService,
} from '@/shared/db/public-page-sql';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';
import type { AffectedService } from '@/shared/domain/public-page';
import type { NotificationSourceType } from '@/shared/events/notification.events';

/** One incident timeline entry the pass scanned. */
export type ScannedIncidentEntry = {
  id: string;
  incidentId: string;
  /** The shared `publicTimelineEntry` predicate, judged on current rows. */
  public: boolean;
  /** `created_at` as text, so it reaches SQL again with its microseconds. */
  recordedAt: string;
};

export type MaintenanceSourceType = Exclude<
  NotificationSourceType,
  'incident_update'
>;

/** One maintenance change the pass scanned: a window's own timestamp. */
export type ScannedMaintenanceChange = {
  maintenanceId: string;
  sourceType: MaintenanceSourceType;
  /** The timestamp as text, so it reaches SQL again with its microseconds. */
  recordedAt: string;
};

/** A position in the feed's order: when, which source, which change of it. */
export type ChangePosition = { at: string; sourceId: string; rank: number };

/** One public-candidate change, newest first, for the Atom feed (story 6.8). */
export type LatestChange = {
  sourceType: NotificationSourceType;
  sourceId: string;
  /** The incident or window the change belongs to, for its services. */
  ownerId: string;
  /** When it happened. */
  at: Date;
  /** Where it sits in the order, as text so SQL gets its microseconds back. */
  position: ChangePosition;
  source: NotificationSource;
};

/** A scan, and the furthest position it reached, null when it found nothing. */
export type Scan<T> = { rows: T[]; through: string | null };

/**
 * The durable history of public changes the notification pass reads: other
 * modules' tables, each on the foreign-table allowlist, as the status page
 * reads them. Takes a `TenantTransaction` per call.
 *
 * Each read covers what was recorded after the cursor, plus everything
 * recorded within the overlap before the previous read: `sequence` is insert
 * order, not commit order, and a window's timestamp is stamped before its
 * transaction commits, so a change can become visible after a later one was
 * read. A cursor that has never read has no overlap branch, so its first pass
 * reads the whole history.
 */
export default function publicHistoryRepository() {
  return {
    /**
     * What a delivery's source says now, for the email (story 6.7), and every
     * service it names, or undefined when the row is gone. One statement, so
     * an edit cannot fall between the text and the services `publishable`
     * judges it by. No lock.
     */
    async sourceContent(
      tx: TenantTransaction,
      sourceType: NotificationSourceType,
      sourceId: string,
    ): Promise<
      | { source: NotificationSource; affectedServices: AffectedService[] }
      | undefined
    > {
      if (sourceType === 'incident_update') {
        const rows = await tx.sql<
          {
            title: string;
            status: string;
            message: string;
            posted_at: Date;
            affected_services: AffectedService[];
          }[]
        >`
          select i.title, iu.status, iu.message, iu.created_at as posted_at,
                 coalesce((
                   select json_agg(json_build_object(
                     'serviceId', s.id,
                     'visible', ${visibleService(tx, 's')}
                   ))
                   from incident_service_impacts isi
                   join services s
                     on s.id = isi.service_id and s.org_id = isi.org_id
                   where isi.incident_id = i.id and isi.org_id = i.org_id
                 ), '[]'::json) as affected_services
          from incident_updates iu
          join incidents i on i.id = iu.incident_id
          where iu.id = ${sourceId} and iu.org_id = ${tx.orgId}
        `;
        const row = rows[0];
        if (!row) return undefined;
        return {
          source: {
            sourceType,
            incidentTitle: row.title,
            status: row.status,
            message: row.message,
            postedAt: row.posted_at,
          },
          affectedServices: row.affected_services,
        };
      }
      const rows = await tx.sql<
        {
          title: string;
          description: string | null;
          scheduled_start_at: Date;
          scheduled_end_at: Date;
          started_at: Date | null;
          completed_at: Date | null;
          affected_services: AffectedService[];
        }[]
      >`
        select m.title, m.description, m.scheduled_start_at,
               m.scheduled_end_at, m.started_at, m.completed_at,
               coalesce((
                 select json_agg(json_build_object(
                   'serviceId', s.id,
                   'visible', ${visibleService(tx, 's')}
                 ))
                 from maintenance_services ms
                 join services s
                   on s.id = ms.service_id and s.org_id = ms.org_id
                 where ms.maintenance_id = m.id and ms.org_id = m.org_id
               ), '[]'::json) as affected_services
        from maintenance m
        where m.id = ${sourceId} and m.org_id = ${tx.orgId}
      `;
      const row = rows[0];
      if (!row) return undefined;
      return {
        source: {
          sourceType,
          title: row.title,
          description: row.description,
          scheduledStartAt: row.scheduled_start_at,
          scheduledEndAt: row.scheduled_end_at,
          startedAt: row.started_at,
          completedAt: row.completed_at,
        },
        affectedServices: row.affected_services,
      };
    },

    /**
     * The next `limit` changes older than `before` (all of them when null),
     * newest first by `(at, source id, rank)`, rank being completed 3,
     * started 2, scheduled 1, incident update 0. Incident entries are cut by
     * `publicTimelineEntry` in SQL so a hidden one never fills a batch; a
     * window's null timestamps are not changes. Which services each names is
     * not decided here: `publishable` does that, on the caller's side.
     */
    async latestChanges(
      tx: TenantTransaction,
      before: ChangePosition | null,
      limit: number,
    ): Promise<LatestChange[]> {
      const olderIncident = before
        ? tx.sql`and (iu.created_at, iu.id, 0) < (
            ${before.at}::text::timestamptz,
            ${before.sourceId}::text::uuid,
            ${before.rank}::text::int
          )`
        : tx.sql``;
      const olderWindow = before
        ? tx.sql`and (k.at, m.id, k.rank) < (
            ${before.at}::text::timestamptz,
            ${before.sourceId}::text::uuid,
            ${before.rank}::text::int
          )`
        : tx.sql``;
      const rows = await tx.sql<
        {
          source_type: NotificationSourceType;
          source_id: string;
          owner_id: string;
          rank: number;
          at: Date;
          at_text: string;
          title: string;
          status: string | null;
          message: string | null;
          description: string | null;
          scheduled_start_at: Date | null;
          scheduled_end_at: Date | null;
          started_at: Date | null;
          completed_at: Date | null;
        }[]
      >`
        select *, at::text as at_text from (
          (
            select 'incident_update'::text as source_type,
                   iu.id as source_id, iu.incident_id as owner_id,
                   0 as rank, iu.created_at as at,
                   i.title, iu.status, iu.message,
                   null::text as description,
                   null::timestamptz as scheduled_start_at,
                   null::timestamptz as scheduled_end_at,
                   null::timestamptz as started_at,
                   null::timestamptz as completed_at
            from incident_updates iu
            join incidents i on i.id = iu.incident_id and i.org_id = iu.org_id
            where iu.org_id = ${tx.orgId}
              and ${publicTimelineEntry(tx, 'iu')}
              ${olderIncident}
            order by iu.created_at desc, iu.id desc
            limit ${limit}
          )
          union all
          (
            select k.source_type, m.id as source_id, m.id as owner_id,
                   k.rank, k.at,
                   m.title, null::text as status, null::text as message,
                   m.description, m.scheduled_start_at, m.scheduled_end_at,
                   m.started_at, m.completed_at
            from maintenance m
            cross join lateral (
              values
                ('maintenance_scheduled'::text, 1, m.created_at),
                ('maintenance_started'::text, 2, m.started_at),
                ('maintenance_completed'::text, 3, m.completed_at)
            ) as k (source_type, rank, at)
            where m.org_id = ${tx.orgId}
              and k.at is not null
              ${olderWindow}
            order by k.at desc, m.id desc, k.rank desc
            limit ${limit}
          )
        ) as changes
        order by at desc, source_id desc, rank desc
        limit ${limit}
      `;
      return rows.map((row): LatestChange => {
        const position = {
          at: row.at_text,
          sourceId: row.source_id,
          rank: row.rank,
        };
        if (row.source_type === 'incident_update') {
          return {
            sourceType: row.source_type,
            sourceId: row.source_id,
            ownerId: row.owner_id,
            at: row.at,
            position,
            source: {
              sourceType: 'incident_update',
              incidentTitle: row.title,
              status: row.status ?? '',
              message: row.message ?? '',
              postedAt: row.at,
            },
          };
        }
        return {
          sourceType: row.source_type,
          sourceId: row.source_id,
          ownerId: row.owner_id,
          at: row.at,
          position,
          source: {
            sourceType: row.source_type,
            title: row.title,
            description: row.description,
            scheduledStartAt: row.scheduled_start_at as Date,
            scheduledEndAt: row.scheduled_end_at as Date,
            startedAt: row.started_at,
            completedAt: row.completed_at,
          },
        };
      });
    },

    /**
     * Every timeline entry past the cursor or inside the overlap, public or
     * not, in sequence order. `through` is the highest sequence scanned.
     */
    async scanIncidentEntries(
      tx: TenantTransaction,
      cursor: NotificationCursor,
      overlapSeconds: number,
    ): Promise<Scan<ScannedIncidentEntry>> {
      const rows = await tx.sql<
        {
          id: string;
          incident_id: string;
          public: boolean;
          recorded_at: string;
          through: string;
        }[]
      >`
        select
          iu.id,
          iu.incident_id,
          ${publicTimelineEntry(tx, 'iu')} as public,
          iu.created_at::text as recorded_at,
          (max(iu.sequence) over ())::text as through
        from incident_updates iu
        where iu.sequence > ${cursor.incidentUpdateSequence}::text::bigint
          or iu.created_at >= ${cursor.readAt}::text::timestamptz
            - make_interval(secs => ${overlapSeconds})
        order by iu.sequence asc
      `;
      return {
        rows: rows.map((row) => ({
          id: row.id,
          incidentId: row.incident_id,
          public: row.public,
          recordedAt: row.recorded_at,
        })),
        through: rows[0]?.through ?? null,
      };
    },

    /**
     * Every maintenance change past the cursor or inside the overlap. Each of
     * a window's three timestamps is its own change and is filtered on its
     * own, so a window read for one does not bring back the others. A window
     * deleted before the pass is not here at all. Each window's changes come
     * together as scheduled, started, completed, which the queue keeps.
     * `through` is the latest timestamp scanned.
     */
    async scanMaintenanceChanges(
      tx: TenantTransaction,
      cursor: NotificationCursor,
      overlapSeconds: number,
    ): Promise<Scan<ScannedMaintenanceChange>> {
      const rows = await tx.sql<
        {
          maintenance_id: string;
          source_type: MaintenanceSourceType;
          recorded_at: string;
          through: string;
        }[]
      >`
        select
          m.id as maintenance_id,
          k.source_type,
          k.recorded_at::text as recorded_at,
          (max(k.recorded_at) over ())::text as through
        from maintenance m
        cross join lateral (
          values
            ('maintenance_scheduled', 1, m.created_at),
            ('maintenance_started', 2, m.started_at),
            ('maintenance_completed', 3, m.completed_at)
        ) as k (source_type, rank, recorded_at)
        where k.recorded_at > coalesce(
            ${cursor.maintenanceReadAt}::text::timestamptz, '-infinity'
          )
          or k.recorded_at >= ${cursor.readAt}::text::timestamptz
            - make_interval(secs => ${overlapSeconds})
        order by m.id asc, k.rank asc
      `;
      return {
        rows: rows.map((row) => ({
          maintenanceId: row.maintenance_id,
          sourceType: row.source_type,
          recordedAt: row.recorded_at,
        })),
        through: rows[0]?.through ?? null,
      };
    },

    /**
     * Every service each incident names, visible or not, by the shared
     * predicate. `publishable` decides from these, as it does for the page.
     */
    async incidentServices(
      tx: TenantTransaction,
      incidentIds: readonly string[],
    ): Promise<Map<string, AffectedService[]>> {
      if (incidentIds.length === 0) return new Map();
      const rows = await tx.sql<
        { incident_id: string; service_id: string; visible: boolean }[]
      >`
        select isi.incident_id, isi.service_id,
               ${visibleService(tx, 's')} as visible
        from incident_service_impacts isi
        join services s on s.id = isi.service_id and s.org_id = isi.org_id
        where isi.incident_id in ${tx.sql(incidentIds)}
        order by isi.service_id asc
      `;
      return groupServices(
        rows.map((row) => ({ ownerId: row.incident_id, ...row })),
      );
    },

    /** Every service each window names, visible or not. */
    async maintenanceServices(
      tx: TenantTransaction,
      maintenanceIds: readonly string[],
    ): Promise<Map<string, AffectedService[]>> {
      if (maintenanceIds.length === 0) return new Map();
      const rows = await tx.sql<
        { maintenance_id: string; service_id: string; visible: boolean }[]
      >`
        select ms.maintenance_id, ms.service_id,
               ${visibleService(tx, 's')} as visible
        from maintenance_services ms
        join services s on s.id = ms.service_id and s.org_id = ms.org_id
        where ms.maintenance_id in ${tx.sql(maintenanceIds)}
        order by ms.service_id asc
      `;
      return groupServices(
        rows.map((row) => ({ ownerId: row.maintenance_id, ...row })),
      );
    },
  };
}

function groupServices(
  rows: readonly { ownerId: string; service_id: string; visible: boolean }[],
): Map<string, AffectedService[]> {
  const grouped = new Map<string, AffectedService[]>();
  for (const row of rows) {
    const services = grouped.get(row.ownerId) ?? [];
    services.push({ serviceId: row.service_id, visible: row.visible });
    grouped.set(row.ownerId, services);
  }
  return grouped;
}
