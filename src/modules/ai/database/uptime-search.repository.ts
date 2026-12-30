import type { UptimeRow } from '@/modules/ai/domain/nl-query-answer';
import {
  type FoundService,
  WHITE_SPACE,
} from '@/modules/ai/domain/nl-query-intent';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

/**
 * What a question reads about services, and for uptime the daily counts of
 * `monitoring`. Tenant-scoped by RLS.
 */
export default function uptimeSearchRepository() {
  return {
    /**
     * For each name, the services whose name or slug holds it, archived ones
     * too, by name and then by `id`. `strpos`, so that every character is taken
     * as it is. A stored name is compared in the form of the asked ones: with
     * single spaces, and each accent part of its letter.
     */
    async findByNames(
      tx: TenantTransaction,
      names: readonly string[],
    ): Promise<(FoundService & { asked: string })[]> {
      return tx.sql<(FoundService & { asked: string })[]>`
        select n.name as asked, s.id, s.name,
          s.archived_at is not null as archived
        from unnest(${names as string[]}::text[]) as n(name)
        join services s
          on strpos(
            lower(normalize(regexp_replace(s.name, ${WHITE_SPACE}, ' ', 'g'), NFC)),
            lower(n.name)
          ) > 0
          or strpos(s.slug, lower(n.name)) > 0
        order by s.name, s.id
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
