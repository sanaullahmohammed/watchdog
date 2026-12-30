import type { UptimeRow } from '@/modules/ai/domain/nl-query-answer';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

/**
 * What a question about uptime reads: the services of `service` and the daily
 * counts of `monitoring`. Tenant-scoped by RLS.
 */
export default function uptimeSearchRepository() {
  return {
    /**
     * For each name, the services whose name or slug holds it, archived ones
     * too. `strpos`, so that every character is taken as it is.
     */
    async findByNames(
      tx: TenantTransaction,
      names: readonly string[],
    ): Promise<{ asked: string; id: string }[]> {
      return tx.sql<{ asked: string; id: string }[]>`
        select n.name as asked, s.id
        from unnest(${names as string[]}::text[]) as n(name)
        join services s
          on strpos(lower(s.name), lower(n.name)) > 0
          or strpos(s.slug, lower(n.name)) > 0
      `;
    },

    /**
     * The first 50 of the services with these ids, or of the live ones without
     * any: the lowest uptime first, those without data last. Sums come as
     * `float8`, because Postgres returns its own as texts.
     *
     * Each service adds up its own days, and the sums keep Postgres from
     * turning this into a join. As a plain join it took 9 seconds instead of
     * 0.1, with 500 services, 400 days and statistics that were out of date.
     */
    async uptime(
      tx: TenantTransaction,
      { from, to, ids }: { from: string; to: string; ids: string[] | null },
    ): Promise<UptimeRow[]> {
      return tx.sql<UptimeRow[]>`
        select s.id, s.name, s.archived_at is not null as archived,
          r."from", r."to",
          coalesce(r.total, 0)::float8 as total,
          coalesce(r.failed, 0)::float8 as failed,
          (count(*) over ())::integer as found
        from services s
        cross join lateral (
          select min(day)::text as "from", max(day)::text as "to",
            sum(total_checks) as total, sum(failed_checks) as failed
          from uptime_rollups
          where service_id = s.id and day between ${from}::date and ${to}::date
        ) r
        where ${ids ? tx.sql`s.id = any(${ids}::uuid[])` : tx.sql`s.archived_at is null`}
        order by r.failed::numeric / nullif(r.total, 0) desc nulls last,
          s.name, s.id
        limit 50
      `;
    },
  };
}
