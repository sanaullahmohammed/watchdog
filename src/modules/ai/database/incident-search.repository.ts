import type { RecordRow } from '@/modules/ai/domain/nl-query-answer';
import { confirmedIncidentInSearch } from '@/shared/db/public-page-sql';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

/**
 * What a question about incidents reads from `incident`. Tenant-scoped by RLS.
 */
export default function incidentSearchRepository() {
  return {
    /**
     * The first 50 of the confirmed incidents that were open at some moment of
     * these UTC days, the newest start first. Without ids, whatever they
     * affect. An empty list of statuses or impacts means any.
     *
     * The services are looked up in the form of `confirmedIncidentInSearch`,
     * and for its reasons.
     */
    async find(
      tx: TenantTransaction,
      {
        from,
        to,
        ids,
        statuses,
        impacts,
      }: {
        from: string;
        to: string;
        ids: string[] | null;
        statuses: string[];
        impacts: string[];
      },
    ): Promise<RecordRow[]> {
      return tx.sql<RecordRow[]>`
        select i.id, i.title, i.status, i.impact,
          i.started_at as "from", i.resolved_at as "to",
          (count(*) over ())::integer as found
        from incidents i
        where ${confirmedIncidentInSearch(tx, 'i')}
          and i.started_at < (${to}::date + 1)::timestamp at time zone 'UTC'
          and (i.resolved_at is null
            or i.resolved_at >= ${from}::date::timestamp at time zone 'UTC')
          ${
            ids
              ? tx.sql`and (i.id in (
                  select distinct incident_id from incident_service_impacts
                  where service_id = any(${ids}::uuid[])
                )) is true`
              : tx.sql``
          }
          ${statuses.length ? tx.sql`and i.status = any(${statuses}::text[])` : tx.sql``}
          ${impacts.length ? tx.sql`and i.impact = any(${impacts}::text[])` : tx.sql``}
        order by i.started_at desc, i.id
        limit 50
      `;
    },
  };
}
