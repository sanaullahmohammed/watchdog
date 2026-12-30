import type { DigestProgress } from '@/modules/ai/domain/digest-due';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

/**
 * The organization's one row of `ai_digest_progress`. Tenant-scoped by RLS.
 * Each write names the state it expects and says whether it changed a row, so
 * that of two workers only one goes on.
 */
export default function aiDigestProgressRepository() {
  const select = (tx: TenantTransaction, lock = false) => tx.sql<
    DigestProgress[]
  >`
    select week_start::text as "weekStart", attempts,
      next_attempt_at as "nextAttemptAt"
    from ai_digest_progress
    ${lock ? tx.sql`for update` : tx.sql``}
  `;

  return {
    async find(tx: TenantTransaction): Promise<DigestProgress | undefined> {
      const [row] = await select(tx);
      return row;
    },

    /**
     * Gives the row the week `weekStart`, with no tries and a next one that may
     * start at `now`, unless it has that week or a later one. `old` is the row
     * as it was. Undefined if nothing changed.
     */
    async takeUp(
      tx: TenantTransaction,
      weekStart: string,
      now: Date,
    ): Promise<{ old: DigestProgress | undefined } | undefined> {
      const [old] = await select(tx, true);
      const taken = await tx.sql`
        insert into ai_digest_progress as p
          (org_id, week_start, attempts, next_attempt_at)
        values (${tx.orgId}, ${weekStart}, 0, ${now})
        on conflict (org_id) do update set
          week_start = excluded.week_start, attempts = 0,
          next_attempt_at = excluded.next_attempt_at, updated_at = now()
          where p.week_start < excluded.week_start
        returning 1
      `;
      return taken.length > 0 ? { old } : undefined;
    },

    /** Counts the try after `seen`, of a week that is not finished. */
    async recordTry(
      tx: TenantTransaction,
      weekStart: string,
      seen: number,
      next: Date,
    ): Promise<boolean> {
      const rows = await tx.sql`
        update ai_digest_progress set
          attempts = ${seen + 1}, next_attempt_at = ${next}, updated_at = now()
        where week_start = ${weekStart} and attempts = ${seen}
          and next_attempt_at is not null
        returning 1
      `;
      return rows.length > 0;
    },

    /** Finishes a week that has had `tries` tries and no more. */
    async finish(
      tx: TenantTransaction,
      weekStart: string,
      tries: number,
    ): Promise<boolean> {
      const rows = await tx.sql`
        update ai_digest_progress set next_attempt_at = null, updated_at = now()
        where week_start = ${weekStart} and attempts = ${tries}
          and next_attempt_at is not null
        returning 1
      `;
      return rows.length > 0;
    },
  };
}
