import type { RecordRow } from '@/modules/ai/domain/nl-query-answer';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

/**
 * What a question about maintenance reads from `maintenance`. Tenant-scoped by
 * RLS.
 */
export default function maintenanceSearchRepository() {
  return {
    /**
     * The first 50 of the windows whose planned time touches these UTC days,
     * the nearest to `today` first: by the whole days between, 0 for one that
     * touches it, and then by the start. Without ids, whatever they affect. An
     * empty list of statuses means any.
     *
     * The services are looked up in the form of `confirmedIncidentInSearch`,
     * and for its reasons.
     */
    async find(
      tx: TenantTransaction,
      {
        from,
        to,
        today,
        ids,
        statuses,
      }: {
        from: string;
        to: string;
        today: string;
        ids: string[] | null;
        statuses: string[];
      },
    ): Promise<RecordRow[]> {
      // A window that ends at 00:00 was over the day before, so its last day
      // is that of a microsecond earlier.
      return tx.sql<RecordRow[]>`
        select m.id, m.title, m.status, null as impact,
          m.scheduled_start_at as "from", m.scheduled_end_at as "to",
          (count(*) over ())::integer as found
        from maintenance m
        where m.scheduled_start_at < (${to}::date + 1)::timestamp at time zone 'UTC'
          and m.scheduled_end_at > ${from}::date::timestamp at time zone 'UTC'
          ${
            ids
              ? tx.sql`and (m.id in (
                  select distinct maintenance_id from maintenance_services
                  where service_id = any(${ids}::uuid[])
                )) is true`
              : tx.sql``
          }
          ${statuses.length ? tx.sql`and m.status = any(${statuses}::text[])` : tx.sql``}
        order by greatest(
            (m.scheduled_start_at at time zone 'UTC')::date - ${today}::date,
            ${today}::date
              - ((m.scheduled_end_at - interval '1 microsecond') at time zone 'UTC')::date,
            0
          ),
          m.scheduled_start_at, m.id
        limit 50
      `;
    },
  };
}
