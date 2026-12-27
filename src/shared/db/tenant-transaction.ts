import { AsyncLocalStorage } from 'node:async_hooks';
import type { Sql } from 'postgres';
import sql from '@/shared/db/postgres';

/**
 * Tenant scoping for every repository operation.
 *
 * `SET LOCAL` is transaction-scoped, so tenant-scoped SQL must run inside a
 * transaction or the GUC is absent. That failure is silent but safe, though not
 * for the reason it first appears.
 *
 * `current_setting(..., true)` yields NULL only on a connection that has never
 * set the GUC. Once any transaction has set it, the value reverts to the
 * setting's reset value, which for a custom GUC never given a global value is
 * the empty string. Under a connection pool either is possible, so the observed
 * value depends on pool state.
 *
 * Both fail closed - `org_id = NULL` is NULL, `org_id = ''` is false, and
 * neither matches a row - but the distinction is a rule rather than a footnote:
 * a policy must never treat unset as unrestricted. No `is null` branch, no
 * `coalesce` over the GUC.
 *
 * See ARCHITECTURE.md section 6 and DOMAIN.md's GUC contract.
 */
export const CURRENT_ORG_GUC = 'app.current_org_id';

/**
 * Better Auth generates 32-character alphanumeric ids by default, and can be
 * configured to emit UUIDs instead. Hyphen and underscore are allowed so that
 * switching `advanced.database.generateId` does not silently start rejecting
 * every request. Deliberately not a UUID regex; see ARCHITECTURE.md section 3.
 */
const BETTER_AUTH_ID_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;

export class InvalidOrganizationIdError extends Error {
  constructor(orgId: unknown) {
    super(
      `Resolved organization id is not a valid Better Auth id: ${JSON.stringify(orgId)}`,
    );
    this.name = 'InvalidOrganizationIdError';
  }
}

export function assertValidBetterAuthOrgId(
  orgId: unknown,
): asserts orgId is string {
  if (typeof orgId !== 'string' || !BETTER_AUTH_ID_PATTERN.test(orgId)) {
    throw new InvalidOrganizationIdError(orgId);
  }
}

/**
 * The transaction handle handed to repositories.
 *
 * Typed as `Sql` rather than postgres.js's `TransactionSql`, which is declared
 * as `Omit<Sql, ...>`; `Omit` maps over properties and so drops the tagged
 * template call signature, leaving `tx\`select ...\`` untyped even though it
 * works at runtime. Absorbing the cast here keeps every repository free of it
 * and preserves the `sql<Row[]>\`...\`` generic form.
 *
 * The trade-off: `begin`, `listen` and `end` appear available on this type but
 * must not be used inside a tenant transaction. Nesting belongs in
 * `savepoint`, and listening belongs on a connection of its own.
 */
export type TenantTransaction = {
  sql: Sql;
  orgId: string;
};

/**
 * How a tenant transaction reads. Omitted, it is Postgres's default, READ
 * COMMITTED, read write: every statement sees what had committed when that
 * statement began, so two reads in one transaction can disagree. Sharing a
 * transaction does not make them one answer (Epic 3 retrospective, R-3), just
 * as it does not serialize a read-check-write.
 */
export type TenantTransactionOptions = {
  /**
   * `repeatable read` gives every statement the snapshot taken at the
   * transaction's first, so several reads describe one instant. A read-only
   * one never fails with a serialization error; it has nothing to conflict.
   */
  isolation?: 'read committed' | 'repeatable read';
  readOnly?: boolean;
};

/** The `begin` options, built only from the values the type admits. */
function beginOptions({ isolation, readOnly }: TenantTransactionOptions) {
  return [isolation && `isolation level ${isolation}`, readOnly && 'read only']
    .filter(Boolean)
    .join(' ');
}

type OpenState = { open: boolean; outer?: OpenState };

/** The transaction of each call chain that entered one. */
const openTransaction = new AsyncLocalStorage<OpenState>();

/**
 * Runs `work` inside a transaction scoped to `orgId`.
 *
 * The id is validated before the transaction opens so that a resolution bug
 * fails loudly here rather than surfacing downstream as an inexplicably empty
 * tenant. Handlers must never take the organization from user input; it comes
 * from the request context.
 */
export async function withTenantTransaction<T>(
  orgId: string,
  work: (tx: TenantTransaction) => Promise<T>,
  options: TenantTransactionOptions = {},
): Promise<T> {
  assertValidBetterAuthOrgId(orgId);

  // Marked closed as soon as the transaction has ended, so work started
  // inside it and asked about later is not taken for still within it.
  const state: OpenState = { open: true, outer: openTransaction.getStore() };
  return openTransaction.run(state, async () => {
    try {
      return (await sql.begin(beginOptions(options), async (tx) => {
        const scoped = tx as unknown as Sql;
        await scoped`select set_config(${CURRENT_ORG_GUC}, ${orgId}, true)`;
        return work({ sql: scoped, orgId });
      })) as Promise<T>;
    } finally {
      state.open = false;
    }
  });
}

/**
 * Whether the code asking runs inside a `withTenantTransaction`: its own, or
 * one still open higher up its call chain. A call to a paid model holds a
 * database connection until it answers, so the AI call gate refuses one made
 * from here.
 */
export function insideTenantTransaction(): boolean {
  for (let state = openTransaction.getStore(); state; state = state.outer) {
    if (state.open) return true;
  }
  return false;
}
