import sql from '@/shared/db/postgres';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

export type AiUsageCount = {
  scope: 'person' | 'worker' | 'organization' | 'server';
  /** The user's or the organization's id; empty for the worker and the server. */
  scopeId: string;
  /** The UTC day, as `2026-12-25`. */
  day: string;
  limit: number;
};

export default function aiUsageRepository() {
  return {
    /**
     * Raises one count by one, unless it is at its limit, and says whether it
     * did. One statement, so that two calls cannot both take the last place.
     * `ai_usage` is not tenant-scoped; the transaction is the caller's, so that
     * several counts go up together or not at all.
     */
    async count(
      tx: TenantTransaction,
      { scope, scopeId, day, limit }: AiUsageCount,
    ): Promise<boolean> {
      const rows = await tx.sql`
        insert into ai_usage (scope, scope_id, day, calls)
        values (${scope}, ${scopeId}, ${day}, 1)
        on conflict (scope, scope_id, day)
          do update set calls = ai_usage.calls + 1
          where ai_usage.calls < ${limit}
        returning calls
      `;
      return rows.length > 0;
    },

    /**
     * Deletes the counts of the UTC days that ended `days` days ago or
     * earlier, of everybody, and says how many.
     */
    async prune(days: number): Promise<number> {
      const { count } = await sql`
        delete from ai_usage
        where day < (now() at time zone 'UTC')::date - ${days}::int
      `;
      return count;
    },
  };
}
