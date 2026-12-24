import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';

/**
 * Tells whether this process has a transaction open on the application's pool,
 * for a test that something happens outside one. A transaction counts from its
 * `begin` until its commit is answered. Call `restore` when done.
 *
 * It first proves on a transaction of its own that it sees one, so a test
 * cannot pass because nothing was watched.
 */
export async function watchTransactions(orgId: string) {
  const original = sql.begin;
  const begin = original as unknown as (...args: unknown[]) => Promise<unknown>;
  let open = 0;

  sql.begin = (async (...args: unknown[]) => {
    open += 1;
    try {
      return await begin(...args);
    } finally {
      open -= 1;
    }
  }) as unknown as typeof sql.begin;

  const restore = () => {
    sql.begin = original;
  };
  if (!(await withTenantTransaction(orgId, async () => open > 0))) {
    restore();
    throw new Error('the transactions of this process are not being watched');
  }
  return { anyOpen: () => open > 0, restore };
}
