import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';

/**
 * What a suite that calls the AI needs: the switch, and the counts of its
 * clock's days (`testClock`), whose rows it deletes afterwards.
 */

/** The daily limits as the config sets them by default. */
export const AI_LIMITS = { person: 20, organization: 40, server: 100 };
export type AiScope = keyof typeof AI_LIMITS;
export const AI_SCOPES = Object.keys(AI_LIMITS) as AiScope[];

export const NO_AI_CALLS = { person: 0, organization: 0, server: 0 };
export const ONE_AI_CALL = { person: 1, organization: 1, server: 1 };

export type AiCaller = { orgId: string; userId: string };

export const switchAi = (orgId: string, on: boolean) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => {
    await tx`
      insert into ai_settings (org_id, enabled_at)
      values (${orgId}, ${on ? new Date() : null})
      on conflict (org_id) do update set enabled_at = excluded.enabled_at
    `;
  });

/** Whose count of a scope is the caller's. */
export const aiScopeId = (scope: AiScope, { orgId, userId }: AiCaller) =>
  ({ person: userId, organization: orgId, server: '' })[scope];

/** The three counts of `day`; 0 where there is no row. */
export async function aiCounts(day: string, caller: AiCaller) {
  const found = { ...NO_AI_CALLS };
  for (const scope of AI_SCOPES) {
    const [row] = await sql<{ calls: number }[]>`
      select calls from ai_usage
      where scope = ${scope} and scope_id = ${aiScopeId(scope, caller)}
        and day = ${day}
    `;
    found[scope] = row?.calls ?? 0;
  }
  return found;
}

export async function setAiCount(
  day: string,
  scope: AiScope,
  caller: AiCaller,
  calls: number,
) {
  await sql`
    insert into ai_usage (scope, scope_id, day, calls)
    values (${scope}, ${aiScopeId(scope, caller)}, ${day}, ${calls})
    on conflict (scope, scope_id, day) do update set calls = excluded.calls
  `;
}

/** Both switches: on since a time, or off; AI can stay on without the digest. */
export const switchDigest = (
  orgId: string,
  digestSince: string | null,
  aiSince = digestSince,
) =>
  withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx`
      insert into ai_settings (org_id, enabled_at, weekly_digest_enabled_at)
      values (${orgId}, ${aiSince}, ${digestSince})
      on conflict (org_id) do update set
        enabled_at = excluded.enabled_at,
        weekly_digest_enabled_at = excluded.weekly_digest_enabled_at
    `,
  );

/** How far the worker is with the organization, or nothing. */
export async function digestProgress(orgId: string) {
  const [row] = await withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx<
      { week: string; attempts: number; next_attempt_at: Date | null }[]
    >`
      select week_start::text as week, attempts, next_attempt_at
      from ai_digest_progress
    `,
  );
  return (
    row && {
      week: row.week,
      attempts: row.attempts,
      next: row.next_attempt_at?.toISOString() ?? null,
    }
  );
}

export const setDigestProgress = (
  orgId: string,
  week: string,
  attempts: number,
  next: string | null,
) =>
  withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx`
      insert into ai_digest_progress
        (org_id, week_start, attempts, next_attempt_at)
      values (${orgId}, ${week}, ${attempts}, ${next})
      on conflict (org_id) do update set week_start = excluded.week_start,
        attempts = excluded.attempts,
        next_attempt_at = excluded.next_attempt_at
    `,
  );

/** The worker's count of `day`; 0 where there is no row. */
export async function workerCalls(day: string) {
  const [row] = await sql<{ calls: number }[]>`
    select calls from ai_usage
    where scope = 'worker' and scope_id = '' and day = ${day}
  `;
  return row?.calls ?? 0;
}

export async function setWorkerCalls(day: string, calls: number) {
  await sql`
    insert into ai_usage (scope, scope_id, day, calls)
    values ('worker', '', ${day}, ${calls})
    on conflict (scope, scope_id, day) do update set calls = excluded.calls
  `;
}

export async function deleteAiCounts(days: ReadonlySet<string>) {
  await sql`delete from ai_usage where day::text in ${sql([...days])}`;
}

/**
 * A draft row as `watchdog_app` would write it, with `row`'s columns. Returns
 * its id. postgres.js asks the server for each column's type, so an object is
 * stored as jsonb without `tx.json`.
 */
export async function insertAiDraft(orgId: string, row: object) {
  const [draft] = await withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx<{ id: string }[]>`
      insert into ai_drafts ${tx({
        org_id: orgId,
        content: {},
        sources: [],
        provider: 'azure-ai-foundry',
        deployment: 'made-up',
        ...row,
      })}
      returning id
    `,
  );
  return draft.id;
}
