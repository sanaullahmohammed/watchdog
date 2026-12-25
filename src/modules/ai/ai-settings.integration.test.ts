import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { asValue } from 'awilix';
import type { FastifyInstance } from 'fastify';
import { AI_DATA_NOTICE } from '@/modules/ai/domain/ai-data-notice';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { type GraphqlResult, gql } from '@/shared/testing/graphql';
import { FakeLlmProvider } from '@/shared/testing/llm';
import { holdTransaction, waitUntilBlockedBy } from '@/shared/testing/locks';
import { addMember, signUpWithOrg, TEST_ORIGIN } from '@/shared/testing/tenant';

const tag = `aiset-${randomBytes(4).toString('hex')}`;
const FIELDS =
  'available enabled enabledAt enabledByUserId weeklyDigestEnabled weeklyDigestEnabledAt';
const QUERY = `query { aiSettings { ${FIELDS} } }`;
const MUTATION = `mutation ($input: UpdateAiSettingsPayload!) { updateAiSettings(input: $input) { ${FIELDS} } }`;
const QUERY_COLUMN = QUERY.indexOf('aiSettings') + 1;
const MUTATION_COLUMN = MUTATION.indexOf('updateAiSettings') + 1;
const INPUT_COLUMN = MUTATION.indexOf('$input') + 1;
const DIGEST_NEEDS_AI = 'The weekly digest needs AI assistance.';

type StoredRow = {
  org_id: string;
  enabled_at: Date | null;
  enabled_by_user_id: string | null;
  weekly_digest_enabled_at: Date | null;
  updated_at: Date;
};

type Answer = {
  available: boolean;
  enabled: boolean;
  enabledAt: string | null;
  enabledByUserId: string | null;
  weeklyDigestEnabled: boolean;
  weeklyDigestEnabledAt: string | null;
};

type Operator = {
  cookie: string;
  userId: string;
  orgId: string;
  name: string;
  email: string;
};

let app: FastifyInstance;
let secondApp: FastifyInstance | undefined;
const operators: Operator[] = [];

function answerFromRow(row: StoredRow | undefined, available: boolean): Answer {
  return {
    available,
    enabled: row?.enabled_at != null,
    enabledAt: row?.enabled_at?.toISOString() ?? null,
    enabledByUserId: row?.enabled_by_user_id ?? null,
    weeklyDigestEnabled: row?.weekly_digest_enabled_at != null,
    weeklyDigestEnabledAt: row?.weekly_digest_enabled_at?.toISOString() ?? null,
  };
}

const storedRows = (orgId: string) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => {
    const rows = await tx<StoredRow[]>`
      select * from ai_settings where org_id = ${orgId}
    `;
    return [...rows];
  });

async function existingRow(orgId: string): Promise<StoredRow> {
  const [row] = await storedRows(orgId);
  assert.ok(row, `no ai_settings row for ${orgId}`);
  return row;
}

function restGet(appInstance: FastifyInstance, cookie?: string) {
  return appInstance.inject({
    method: 'GET',
    url: '/api/v1/ai/settings',
    headers: cookie ? { cookie, origin: TEST_ORIGIN } : {},
  });
}

function restPatch(
  appInstance: FastifyInstance,
  cookie: string | undefined,
  payload: object,
) {
  return appInstance.inject({
    method: 'PATCH',
    url: '/api/v1/ai/settings',
    headers: cookie ? { cookie, origin: TEST_ORIGIN } : {},
    payload,
  });
}

function queryGql(
  appInstance: FastifyInstance,
  cookie?: string,
): Promise<GraphqlResult> {
  return gql(appInstance, QUERY, cookie ? { cookie } : {});
}

function updateGql(
  appInstance: FastifyInstance,
  cookie: string | undefined,
  input: object,
): Promise<GraphqlResult> {
  return gql(appInstance, MUTATION, {
    ...(cookie ? { cookie } : {}),
    variables: { input },
  });
}

async function expectApiAnswer(
  responsePromise: Promise<{ statusCode: number; body: string }>,
  expected: Answer,
) {
  const response = await responsePromise;
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(JSON.parse(response.body), expected);
}

async function expectGqlAnswer(
  resultPromise: Promise<GraphqlResult>,
  key: 'aiSettings' | 'updateAiSettings',
  expected: Answer,
) {
  const result = await resultPromise;
  assert.equal(result.statusCode, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body, { data: { [key]: expected } });
}

function gqlErrorBody(
  message: string,
  field: string,
  column: number,
  extensions?: object,
) {
  return {
    data: null,
    errors: [
      {
        message,
        locations: [{ line: 1, column }],
        path: [field],
        ...(extensions ? { extensions } : {}),
      },
    ],
  };
}

function expectRestError(
  response: { statusCode: number; body: string },
  expected: { statusCode: number; message: string; error: string },
) {
  assert.equal(response.statusCode, expected.statusCode, response.body);
  const body = JSON.parse(response.body) as Record<string, unknown>;
  const { correlationId, ...rest } = body;
  assert.equal(typeof correlationId, 'string');
  assert.ok(String(correlationId).length > 0, 'correlationId is empty');
  assert.deepEqual(rest, expected);
}

function withTimeout<T>(
  promise: Promise<T>,
  what: string,
  ms = 10_000,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not finish within ${ms}ms`)),
      ms,
    );
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function newOperator(label: string): Promise<Operator> {
  const unique = `${tag}-${label}-${randomBytes(3).toString('hex')}`;
  const created = await signUpWithOrg(app, unique);
  const operator = {
    ...created,
    email: `${unique}@example.test`,
  };
  operators.push(operator);
  return operator;
}

async function activate(
  appInstance: FastifyInstance,
  cookie: string,
  orgId: string,
) {
  const response = await appInstance.inject({
    method: 'POST',
    url: '/api/auth/organization/set-active',
    headers: { cookie, origin: TEST_ORIGIN },
    payload: { organizationId: orgId },
  });
  assert.equal(response.statusCode, 200, response.body);
}

async function secondMember(owner: Operator, label: string): Promise<Operator> {
  const member = await newOperator(label);
  await addMember(app, owner, { cookie: member.cookie, email: member.email });
  await activate(app, member.cookie, owner.orgId);
  return member;
}

type Work = (tx: typeof sql) => Promise<unknown>;

const lockRow =
  (orgId: string): Work =>
  (tx) =>
    tx`select 1 from ai_settings where org_id = ${orgId} for no key update`;

/**
 * Holds a transaction open after `lock`, starts the request, proves with
 * `pg_blocking_pids` that the request waits on it, and only then makes the
 * `change` and commits. A request that reads the row before it waits would act
 * on what it was before the change.
 */
async function withHeldRow<T>(
  orgId: string,
  what: string,
  { lock, change }: { lock: Work; change?: Work },
  start: () => Promise<T>,
): Promise<T> {
  let held!: typeof sql;
  const holder = await holdTransaction(orgId, async (tx) => {
    held = tx;
    await lock(tx);
  });
  let committed = false;
  let pending: Promise<T> | undefined;
  try {
    pending = start();
    await waitUntilBlockedBy(holder.pid, what);
    await change?.(held);
    await holder.commit();
    committed = true;
    return await withTimeout(pending, what);
  } finally {
    pending?.catch(() => {});
    if (!committed) await holder.commit().catch(() => {});
  }
}

before(async () => {
  app = await buildApp({ logger: false });
  await app.ready();
});

after(async () => {
  try {
    await app?.eventBus.drain();
    await secondApp?.eventBus.drain();
    for (const { orgId, userId } of operators) {
      await sql`delete from "organization" where "id" = ${orgId}`;
      await sql`delete from "user" where "id" = ${userId}`;
    }
  } finally {
    try {
      if (secondApp) await secondApp.close();
    } finally {
      try {
        await app?.close();
      } finally {
        await sql.end({ timeout: 5 });
      }
    }
  }
});

describe('Story 7.2: switching AI settings for an organization', () => {
  it('never touched reads all off over both surfaces and stores no row', async () => {
    const operator = await newOperator('never');
    const expected = answerFromRow(undefined, false);

    await expectApiAnswer(restGet(app, operator.cookie), expected);
    await expectGqlAnswer(
      queryGql(app, operator.cookie),
      'aiSettings',
      expected,
    );
    assert.deepEqual(await storedRows(operator.orgId), []);
  });

  it('switching AI off, or sending nothing, where it was never on answers all off', async () => {
    const operator = await newOperator('never-on');
    const allOff = answerFromRow(undefined, false);

    await expectApiAnswer(
      restPatch(app, operator.cookie, { enabled: false }),
      allOff,
    );
    await expectGqlAnswer(
      updateGql(app, operator.cookie, {}),
      'updateAiSettings',
      allOff,
    );
    await expectApiAnswer(restGet(app, operator.cookie), allOff);
  });

  it('switching AI on over REST stores this person and a time; GraphQL does in another organization', async () => {
    const restOperator = await newOperator('on-rest');
    const restResponse = await restPatch(app, restOperator.cookie, {
      enabled: true,
    });
    assert.equal(restResponse.statusCode, 200, restResponse.body);

    const restRow = await existingRow(restOperator.orgId);
    const enabledAt = restRow.enabled_at;
    assert.ok(enabledAt instanceof Date);
    assert.deepEqual(restRow, {
      org_id: restOperator.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: restOperator.userId,
      weekly_digest_enabled_at: null,
      updated_at: restRow.updated_at,
    });
    assert.deepEqual(enabledAt, restRow.updated_at);
    assert.deepEqual(JSON.parse(restResponse.body), {
      available: false,
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      enabledByUserId: restOperator.userId,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    } satisfies Answer);

    const gqlOperator = await newOperator('on-graphql');
    const gqlResult = await updateGql(app, gqlOperator.cookie, {
      enabled: true,
    });
    assert.equal(gqlResult.statusCode, 200, JSON.stringify(gqlResult.body));

    const gqlRow = await existingRow(gqlOperator.orgId);
    const gqlEnabledAt = gqlRow.enabled_at;
    assert.ok(gqlEnabledAt instanceof Date);
    assert.deepEqual(gqlRow, {
      org_id: gqlOperator.orgId,
      enabled_at: gqlEnabledAt,
      enabled_by_user_id: gqlOperator.userId,
      weekly_digest_enabled_at: null,
      updated_at: gqlRow.updated_at,
    });
    assert.deepEqual(gqlEnabledAt, gqlRow.updated_at);
    assert.deepEqual(gqlResult.body, {
      data: {
        updateAiSettings: {
          available: false,
          enabled: true,
          enabledAt: gqlEnabledAt.toISOString(),
          enabledByUserId: gqlOperator.userId,
          weeklyDigestEnabled: false,
          weeklyDigestEnabledAt: null,
        },
      },
    });
  });

  it('a second member switching on again and sending nothing change no column, updated_at included', async () => {
    const owner = await newOperator('noop-owner');
    const on = await restPatch(app, owner.cookie, { enabled: true });
    assert.equal(on.statusCode, 200, on.body);
    const beforeRow = await existingRow(owner.orgId);
    const before = [beforeRow];

    const member = await secondMember(owner, 'noop-member');
    const again = await restPatch(app, member.cookie, { enabled: true });
    assert.equal(again.statusCode, 200, again.body);
    assert.deepEqual(JSON.parse(again.body), answerFromRow(beforeRow, false));
    assert.deepEqual(await storedRows(owner.orgId), before);

    const empty = await updateGql(app, member.cookie, {});
    assert.equal(empty.statusCode, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body, {
      data: { updateAiSettings: answerFromRow(beforeRow, false) },
    });
    assert.deepEqual(await storedRows(owner.orgId), before);
    assert.deepEqual(await storedRows(member.orgId), []);
  });

  it('both on share one time; digest alone changes keep AI person and time', async () => {
    const operator = await newOperator('both');
    const both = await restPatch(app, operator.cookie, {
      enabled: true,
      weeklyDigestEnabled: true,
    });
    assert.equal(both.statusCode, 200, both.body);
    const bothRow = await existingRow(operator.orgId);
    const enabledAt = bothRow.enabled_at;
    const digestAt = bothRow.weekly_digest_enabled_at;
    assert.ok(enabledAt instanceof Date);
    assert.ok(digestAt instanceof Date);
    assert.deepEqual(bothRow, {
      org_id: operator.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: operator.userId,
      weekly_digest_enabled_at: digestAt,
      updated_at: bothRow.updated_at,
    });
    assert.deepEqual(enabledAt, digestAt);
    assert.deepEqual(enabledAt, bothRow.updated_at);
    assert.deepEqual(JSON.parse(both.body), {
      available: false,
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      enabledByUserId: operator.userId,
      weeklyDigestEnabled: true,
      weeklyDigestEnabledAt: digestAt.toISOString(),
    } satisfies Answer);

    const digestOff = await updateGql(app, operator.cookie, {
      weeklyDigestEnabled: false,
    });
    assert.equal(digestOff.statusCode, 200, JSON.stringify(digestOff.body));
    const offRow = await existingRow(operator.orgId);
    assert.deepEqual(offRow, {
      org_id: operator.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: operator.userId,
      weekly_digest_enabled_at: null,
      updated_at: offRow.updated_at,
    });
    assert.deepEqual(digestOff.body, {
      data: {
        updateAiSettings: {
          available: false,
          enabled: true,
          enabledAt: enabledAt.toISOString(),
          enabledByUserId: operator.userId,
          weeklyDigestEnabled: false,
          weeklyDigestEnabledAt: null,
        },
      },
    });

    const digestOn = await restPatch(app, operator.cookie, {
      weeklyDigestEnabled: true,
    });
    assert.equal(digestOn.statusCode, 200, digestOn.body);
    const onRow = await existingRow(operator.orgId);
    const newDigestAt = onRow.weekly_digest_enabled_at;
    assert.ok(newDigestAt instanceof Date);
    assert.deepEqual(onRow, {
      org_id: operator.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: operator.userId,
      weekly_digest_enabled_at: newDigestAt,
      updated_at: onRow.updated_at,
    });
    assert.deepEqual(JSON.parse(digestOn.body), {
      available: false,
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      enabledByUserId: operator.userId,
      weeklyDigestEnabled: true,
      weeklyDigestEnabledAt: newDigestAt.toISOString(),
    } satisfies Answer);
  });

  it('digest without AI answers 409 over both surfaces and changes or leaves no row', async () => {
    const conflict = {
      statusCode: 409,
      message: DIGEST_NEEDS_AI,
      error: 'Conflict',
    };
    const gqlConflict = gqlErrorBody(
      DIGEST_NEEDS_AI,
      'updateAiSettings',
      MUTATION_COLUMN,
    );

    const noRow = await newOperator('refuse-no-row');
    expectRestError(
      await restPatch(app, noRow.cookie, { weeklyDigestEnabled: true }),
      conflict,
    );
    assert.deepEqual(await storedRows(noRow.orgId), []);

    const noRowGql = await updateGql(app, noRow.cookie, {
      weeklyDigestEnabled: true,
    });
    assert.deepEqual(noRowGql, { statusCode: 409, body: gqlConflict });
    assert.deepEqual(await storedRows(noRow.orgId), []);

    const offRow = await newOperator('refuse-off-row');
    const on = await restPatch(app, offRow.cookie, { enabled: true });
    assert.equal(on.statusCode, 200, on.body);
    const off = await restPatch(app, offRow.cookie, { enabled: false });
    assert.equal(off.statusCode, 200, off.body);
    const offStored = await existingRow(offRow.orgId);
    const offRows = [offStored];
    assert.deepEqual(offStored, {
      org_id: offRow.orgId,
      enabled_at: null,
      enabled_by_user_id: null,
      weekly_digest_enabled_at: null,
      updated_at: offStored.updated_at,
    });

    expectRestError(
      await restPatch(app, offRow.cookie, { weeklyDigestEnabled: true }),
      conflict,
    );
    assert.deepEqual(await storedRows(offRow.orgId), offRows);

    const offRowGql = await updateGql(app, offRow.cookie, {
      weeklyDigestEnabled: true,
    });
    assert.deepEqual(offRowGql, { statusCode: 409, body: gqlConflict });
    assert.deepEqual(await storedRows(offRow.orgId), offRows);

    const both = await newOperator('refuse-both');
    const bothOn = await restPatch(app, both.cookie, {
      enabled: true,
      weeklyDigestEnabled: true,
    });
    assert.equal(bothOn.statusCode, 200, bothOn.body);
    const bothRows = await storedRows(both.orgId);
    assert.equal(bothRows.length, 1);

    expectRestError(
      await restPatch(app, both.cookie, {
        enabled: false,
        weeklyDigestEnabled: true,
      }),
      conflict,
    );
    assert.deepEqual(await storedRows(both.orgId), bothRows);

    const bothGql = await updateGql(app, both.cookie, {
      enabled: false,
      weeklyDigestEnabled: true,
    });
    assert.deepEqual(bothGql, { statusCode: 409, body: gqlConflict });
    assert.deepEqual(await storedRows(both.orgId), bothRows);
  });

  it('switching AI off clears both and the person; another member switching on leaves the digest off', async () => {
    const owner = await newOperator('off-on');
    const both = await restPatch(app, owner.cookie, {
      enabled: true,
      weeklyDigestEnabled: true,
    });
    assert.equal(both.statusCode, 200, both.body);

    const off = await updateGql(app, owner.cookie, { enabled: false });
    assert.equal(off.statusCode, 200, JSON.stringify(off.body));
    const offRow = await existingRow(owner.orgId);
    assert.deepEqual(offRow, {
      org_id: owner.orgId,
      enabled_at: null,
      enabled_by_user_id: null,
      weekly_digest_enabled_at: null,
      updated_at: offRow.updated_at,
    });
    assert.deepEqual(off.body, {
      data: {
        updateAiSettings: {
          available: false,
          enabled: false,
          enabledAt: null,
          enabledByUserId: null,
          weeklyDigestEnabled: false,
          weeklyDigestEnabledAt: null,
        },
      },
    });

    const member = await secondMember(owner, 'off-on-member');
    const onAgain = await restPatch(app, member.cookie, { enabled: true });
    assert.equal(onAgain.statusCode, 200, onAgain.body);
    const row = await existingRow(owner.orgId);
    const enabledAt = row.enabled_at;
    assert.ok(enabledAt instanceof Date);
    assert.deepEqual(row, {
      org_id: owner.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: member.userId,
      weekly_digest_enabled_at: null,
      updated_at: row.updated_at,
    });
    assert.deepEqual(JSON.parse(onAgain.body), {
      available: false,
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      enabledByUserId: member.userId,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    } satisfies Answer);
  });

  it('held AI-off then a digest request waits, answers 409, and both stay off', async () => {
    const operator = await newOperator('race-a');
    const on = await restPatch(app, operator.cookie, { enabled: true });
    assert.equal(on.statusCode, 200, on.body);

    let heldRow: StoredRow | undefined;
    const result = await withHeldRow(
      operator.orgId,
      'the digest request',
      {
        lock: lockRow(operator.orgId),
        change: async (tx) => {
          const [{ at }] = await tx<{ at: Date }[]>`
          select date_trunc('milliseconds', now()) as at
        `;
          const [row] = await tx<StoredRow[]>`
          update ai_settings
          set enabled_at = null,
              enabled_by_user_id = null,
              weekly_digest_enabled_at = null,
              updated_at = ${at}
          where org_id = ${operator.orgId}
          returning *
        `;
          heldRow = row;
        },
      },
      () => restPatch(app, operator.cookie, { weeklyDigestEnabled: true }),
    );
    assert.ok(heldRow);
    const row = heldRow;
    assert.ok(row.updated_at instanceof Date);
    assert.deepEqual(row, {
      org_id: operator.orgId,
      enabled_at: null,
      enabled_by_user_id: null,
      weekly_digest_enabled_at: null,
      updated_at: row.updated_at,
    });
    expectRestError(result, {
      statusCode: 409,
      message: DIGEST_NEEDS_AI,
      error: 'Conflict',
    });
    assert.deepEqual(await storedRows(operator.orgId), [row]);
  });

  it('held digest-on then an AI-off request waits, answers 200, and both end off', async () => {
    const operator = await newOperator('race-b');
    const on = await restPatch(app, operator.cookie, { enabled: true });
    assert.equal(on.statusCode, 200, on.body);
    const before = await existingRow(operator.orgId);
    const enabledAt = before.enabled_at;
    assert.ok(enabledAt instanceof Date);

    let heldRow: StoredRow | undefined;
    const result = await withHeldRow(
      operator.orgId,
      'the AI-off request',
      {
        lock: lockRow(operator.orgId),
        change: async (tx) => {
          const [{ at }] = await tx<{ at: Date }[]>`
          select date_trunc('milliseconds', now()) as at
        `;
          const [row] = await tx<StoredRow[]>`
          update ai_settings
          set weekly_digest_enabled_at = ${at},
              updated_at = ${at}
          where org_id = ${operator.orgId}
          returning *
        `;
          heldRow = row;
        },
      },
      () => updateGql(app, operator.cookie, { enabled: false }),
    );
    assert.ok(heldRow);
    const row = heldRow;
    const digestAt = row.weekly_digest_enabled_at;
    assert.ok(digestAt instanceof Date);
    assert.deepEqual(row, {
      org_id: operator.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: operator.userId,
      weekly_digest_enabled_at: digestAt,
      updated_at: row.updated_at,
    });
    assert.deepEqual(digestAt, row.updated_at);

    assert.equal(result.statusCode, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body, {
      data: {
        updateAiSettings: {
          available: false,
          enabled: false,
          enabledAt: null,
          enabledByUserId: null,
          weeklyDigestEnabled: false,
          weeklyDigestEnabledAt: null,
        },
      },
    });
    const afterRow = await existingRow(operator.orgId);
    assert.ok(afterRow.updated_at instanceof Date);
    assert.deepEqual(afterRow, {
      org_id: operator.orgId,
      enabled_at: null,
      enabled_by_user_id: null,
      weekly_digest_enabled_at: null,
      updated_at: afterRow.updated_at,
    });
  });

  it('with no row, a held first switch-on by A makes B answer 200 with A and A’s time', async () => {
    const owner = await newOperator('race-c');
    const member = await secondMember(owner, 'race-c-member');
    assert.deepEqual(await storedRows(owner.orgId), []);

    let heldRow: StoredRow | undefined;
    const result = await withHeldRow(
      owner.orgId,
      'the second switch-on request',
      {
        lock: async (tx) => {
          const [{ at }] = await tx<{ at: Date }[]>`
          select date_trunc('milliseconds', now()) as at
        `;
          const [row] = await tx<StoredRow[]>`
          insert into ai_settings (
            org_id, enabled_at, enabled_by_user_id, updated_at
          ) values (${owner.orgId}, ${at}, ${owner.userId}, ${at})
          returning *
        `;
          heldRow = row;
        },
      },
      () => restPatch(app, member.cookie, { enabled: true }),
    );
    assert.ok(heldRow);
    const row = heldRow;
    const enabledAt = row.enabled_at;
    assert.ok(enabledAt instanceof Date);
    assert.deepEqual(row, {
      org_id: owner.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: owner.userId,
      weekly_digest_enabled_at: null,
      updated_at: row.updated_at,
    });
    assert.deepEqual(enabledAt, row.updated_at);

    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(JSON.parse(result.body), {
      available: false,
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      enabledByUserId: owner.userId,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    } satisfies Answer);
    assert.deepEqual(await storedRows(owner.orgId), [row]);
    assert.deepEqual(await storedRows(member.orgId), []);
  });

  it('ten concurrent AI-off and digest-on pairs answer 200 or 409 and end off', async () => {
    const operator = await newOperator('race-d');
    const offAnswer = {
      available: false,
      enabled: false,
      enabledAt: null,
      enabledByUserId: null,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    } satisfies Answer;

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const reset = await restPatch(app, operator.cookie, {
        enabled: true,
        weeklyDigestEnabled: false,
      });
      assert.equal(reset.statusCode, 200, `reset ${attempt}: ${reset.body}`);
      const resetRow = await existingRow(operator.orgId);
      const aiOnAnswer = answerFromRow(resetRow, false);

      const [offResponse, digestResult] = await withTimeout(
        Promise.all([
          restPatch(app, operator.cookie, { enabled: false }),
          updateGql(app, operator.cookie, { weeklyDigestEnabled: true }),
        ]),
        `concurrent pair ${attempt}`,
      );

      assert.equal(
        offResponse.statusCode,
        200,
        `off ${attempt}: ${offResponse.body}`,
      );
      assert.deepEqual(JSON.parse(offResponse.body), offAnswer);
      assert.ok(
        digestResult.statusCode === 200 || digestResult.statusCode === 409,
        `digest ${attempt}: ${digestResult.statusCode} ${JSON.stringify(digestResult.body)}`,
      );
      if (digestResult.statusCode === 200) {
        const { updateAiSettings } = digestResult.body.data as {
          updateAiSettings: Answer;
        };
        const { weeklyDigestEnabledAt } = updateAiSettings;
        assert.equal(typeof weeklyDigestEnabledAt, 'string');
        assert.deepEqual(updateAiSettings, {
          ...aiOnAnswer,
          weeklyDigestEnabled: true,
          weeklyDigestEnabledAt,
        });
      } else {
        assert.deepEqual(digestResult.body, {
          data: null,
          errors: [
            {
              message: DIGEST_NEEDS_AI,
              locations: [{ line: 1, column: MUTATION_COLUMN }],
              path: ['updateAiSettings'],
            },
          ],
        });
      }

      const row = await existingRow(operator.orgId);
      assert.ok(row.updated_at instanceof Date);
      assert.deepEqual(row, {
        org_id: operator.orgId,
        enabled_at: null,
        enabled_by_user_id: null,
        weekly_digest_enabled_at: null,
        updated_at: row.updated_at,
      });
      await expectApiAnswer(restGet(app, operator.cookie), offAnswer);
    }
  });

  it('GraphQL null for either field answers 400 naming it and changes no row', async () => {
    const operator = await newOperator('null-gql');
    const on = await restPatch(app, operator.cookie, { enabled: true });
    assert.equal(on.statusCode, 200, on.body);
    const before = await existingRow(operator.orgId);

    for (const [field, input] of [
      ['enabled', { enabled: null }],
      ['weeklyDigestEnabled', { weeklyDigestEnabled: null }],
    ] as const) {
      const result = await updateGql(app, operator.cookie, input);
      assert.deepEqual(result, {
        statusCode: 400,
        body: gqlErrorBody(
          `Invalid input. ${field}: must be boolean`,
          'updateAiSettings',
          MUTATION_COLUMN,
        ),
      });
      assert.deepEqual(await storedRows(operator.orgId), [before]);
    }
  });

  it('REST refuses a value that is no boolean with 400 naming the field, and changes no row', async () => {
    const operator = await newOperator('value-rest');
    const on = await restPatch(app, operator.cookie, { enabled: true });
    assert.equal(on.statusCode, 200, on.body);
    const before = await storedRows(operator.orgId);

    for (const field of ['enabled', 'weeklyDigestEnabled']) {
      const refused = await restPatch(app, operator.cookie, { [field]: 'yes' });
      assert.equal(refused.statusCode, 400, refused.body);
      const { subErrors } = JSON.parse(refused.body);
      assert.deepEqual(subErrors, [
        { path: `/${field}`, message: 'must be boolean' },
      ]);
      assert.deepEqual(await storedRows(operator.orgId), before);
    }
  });

  it('no session answers REST 401 and GraphQL UNAUTHENTICATED, changing no row', async () => {
    const operator = await newOperator('anonymous');
    const restOn = await restPatch(app, operator.cookie, { enabled: true });
    assert.equal(restOn.statusCode, 200, restOn.body);
    const before = await storedRows(operator.orgId);
    const restUnauthorized = {
      statusCode: 401,
      message: 'Authentication required',
      error: 'Unauthorized',
    };

    expectRestError(await restGet(app), restUnauthorized);
    assert.deepEqual(await storedRows(operator.orgId), before);
    expectRestError(
      await restPatch(app, undefined, { enabled: false }),
      restUnauthorized,
    );
    assert.deepEqual(await storedRows(operator.orgId), before);

    const queryUnauth = await queryGql(app);
    assert.deepEqual(queryUnauth, {
      statusCode: 200,
      body: gqlErrorBody(
        'Authentication required',
        'aiSettings',
        QUERY_COLUMN,
        { code: 'UNAUTHENTICATED' },
      ),
    });
    assert.deepEqual(await storedRows(operator.orgId), before);

    const mutationUnauth = await updateGql(app, undefined, {
      enabled: false,
    });
    assert.deepEqual(mutationUnauth, {
      statusCode: 200,
      body: gqlErrorBody(
        'Authentication required',
        'updateAiSettings',
        MUTATION_COLUMN,
        { code: 'UNAUTHENTICATED' },
      ),
    });
    assert.deepEqual(await storedRows(operator.orgId), before);
  });

  it('another organization’s ids in a REST body change only this organization; GraphQL refuses orgId', async () => {
    const a = await newOperator('two-a');
    const b = await newOperator('two-b');
    const aOn = await restPatch(app, a.cookie, { enabled: true });
    assert.equal(aOn.statusCode, 200, aOn.body);
    const aBefore = await storedRows(a.orgId);
    assert.equal(aBefore.length, 1);

    const bRead = await restGet(app, b.cookie);
    assert.equal(bRead.statusCode, 200, bRead.body);
    assert.deepEqual(JSON.parse(bRead.body), answerFromRow(undefined, false));
    assert.deepEqual(await storedRows(b.orgId), []);

    const refused = await updateGql(app, b.cookie, {
      enabled: false,
      orgId: a.orgId,
    });
    assert.deepEqual(refused, {
      statusCode: 400,
      body: {
        data: null,
        errors: [
          {
            message:
              `Variable "$input" got invalid value { enabled: false, orgId: "${a.orgId}" }; ` +
              'Field "orgId" is not defined by type "UpdateAiSettingsPayload".',
            locations: [{ line: 1, column: INPUT_COLUMN }],
          },
        ],
      },
    });
    assert.deepEqual(await storedRows(a.orgId), aBefore);
    assert.deepEqual(await storedRows(b.orgId), []);

    const changed = await restPatch(app, b.cookie, {
      enabled: true,
      orgId: a.orgId,
      userId: a.userId,
    });
    assert.equal(changed.statusCode, 200, changed.body);
    const aAfter = await storedRows(a.orgId);
    assert.deepEqual(aAfter, aBefore);

    const bRow = await existingRow(b.orgId);
    const bEnabledAt = bRow.enabled_at;
    assert.ok(bEnabledAt instanceof Date);
    assert.deepEqual(bRow, {
      org_id: b.orgId,
      enabled_at: bEnabledAt,
      enabled_by_user_id: b.userId,
      weekly_digest_enabled_at: null,
      updated_at: bRow.updated_at,
    });
    const bAnswer: Answer = {
      available: false,
      enabled: true,
      enabledAt: bEnabledAt.toISOString(),
      enabledByUserId: b.userId,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    };
    assert.deepEqual(JSON.parse(changed.body), bAnswer);
    await expectApiAnswer(restGet(app, b.cookie), bAnswer);
  });

  it('raw SQL in one organization neither sees nor changes another one’s row', async () => {
    const a = await newOperator('raw-a');
    const b = await newOperator('raw-b');
    const untouched = await newOperator('raw-c');
    for (const { cookie } of [a, b]) {
      const on = await restPatch(app, cookie, { enabled: true });
      assert.equal(on.statusCode, 200, on.body);
    }
    const aBefore = await storedRows(a.orgId);

    await withTenantTransaction(b.orgId, async ({ sql: tx }) => {
      const seen = await tx`select org_id from ai_settings`;
      assert.deepEqual([...seen], [{ org_id: b.orgId }]);
      const changed = await tx`
        update ai_settings set enabled_at = null
        where org_id = ${a.orgId} returning org_id
      `;
      assert.equal(changed.length, 0);
    });
    await assert.rejects(
      withTenantTransaction(
        b.orgId,
        ({ sql: tx }) =>
          tx`insert into ai_settings (org_id) values (${untouched.orgId})`,
      ),
      (error: { code?: string }) => error.code === '42501',
    );
    assert.deepEqual(await storedRows(a.orgId), aBefore);
    assert.deepEqual(await storedRows(untouched.orgId), []);
  });

  it('deleting the person who switched AI on keeps it on and clears enabledByUserId', async () => {
    const owner = await newOperator('deleted-owner');
    const member = await secondMember(owner, 'deleted-member');
    const both = await restPatch(app, owner.cookie, {
      enabled: true,
      weeklyDigestEnabled: true,
    });
    assert.equal(both.statusCode, 200, both.body);
    const before = await existingRow(owner.orgId);
    const enabledAt = before.enabled_at;
    const digestAt = before.weekly_digest_enabled_at;
    assert.ok(enabledAt instanceof Date);
    assert.ok(digestAt instanceof Date);
    assert.deepEqual(before, {
      org_id: owner.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: owner.userId,
      weekly_digest_enabled_at: digestAt,
      updated_at: before.updated_at,
    });

    await sql`delete from "user" where "id" = ${owner.userId}`;

    const afterRow = await existingRow(owner.orgId);
    assert.deepEqual(afterRow, {
      org_id: owner.orgId,
      enabled_at: enabledAt,
      enabled_by_user_id: null,
      weekly_digest_enabled_at: digestAt,
      updated_at: before.updated_at,
    });
    await expectApiAnswer(restGet(app, member.cookie), {
      available: false,
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      enabledByUserId: null,
      weeklyDigestEnabled: true,
      weeklyDigestEnabledAt: digestAt.toISOString(),
    });
  });

  it('a second app with a fake provider reads available true, and switching on works in both', async () => {
    const second = await buildApp({ logger: false });
    secondApp = second;
    second.diContainer.register({
      llmProvider: asValue(new FakeLlmProvider(() => ({}))),
    });
    await second.ready();

    const firstOrg = await newOperator('fake-first');
    await expectApiAnswer(
      restGet(app, firstOrg.cookie),
      answerFromRow(undefined, false),
    );
    await expectApiAnswer(
      restGet(second, firstOrg.cookie),
      answerFromRow(undefined, true),
    );
    await expectGqlAnswer(
      queryGql(second, firstOrg.cookie),
      'aiSettings',
      answerFromRow(undefined, true),
    );

    const firstOn = await restPatch(app, firstOrg.cookie, { enabled: true });
    assert.equal(firstOn.statusCode, 200, firstOn.body);
    const firstRow = await existingRow(firstOrg.orgId);
    const firstEnabledAt = firstRow.enabled_at;
    assert.ok(firstEnabledAt instanceof Date);
    assert.deepEqual(JSON.parse(firstOn.body), {
      available: false,
      enabled: true,
      enabledAt: firstEnabledAt.toISOString(),
      enabledByUserId: firstOrg.userId,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    } satisfies Answer);
    await expectApiAnswer(restGet(second, firstOrg.cookie), {
      available: true,
      enabled: true,
      enabledAt: firstEnabledAt.toISOString(),
      enabledByUserId: firstOrg.userId,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    });

    const secondOrg = await newOperator('fake-second');
    const secondOn = await restPatch(second, secondOrg.cookie, {
      enabled: true,
    });
    assert.equal(secondOn.statusCode, 200, secondOn.body);
    const secondRow = await existingRow(secondOrg.orgId);
    const secondEnabledAt = secondRow.enabled_at;
    assert.ok(secondEnabledAt instanceof Date);
    assert.deepEqual(secondRow, {
      org_id: secondOrg.orgId,
      enabled_at: secondEnabledAt,
      enabled_by_user_id: secondOrg.userId,
      weekly_digest_enabled_at: null,
      updated_at: secondRow.updated_at,
    });
    const secondAnswer: Answer = {
      available: true,
      enabled: true,
      enabledAt: secondEnabledAt.toISOString(),
      enabledByUserId: secondOrg.userId,
      weeklyDigestEnabled: false,
      weeklyDigestEnabledAt: null,
    };
    assert.deepEqual(JSON.parse(secondOn.body), secondAnswer);
    await expectApiAnswer(restGet(app, secondOrg.cookie), {
      ...secondAnswer,
      available: false,
    });
  });

  it('raw SQL that sets the digest without AI is refused with 23514', async () => {
    const operator = await newOperator('raw-check');
    await assert.rejects(
      withTenantTransaction(
        operator.orgId,
        ({ sql: tx }) =>
          tx`
          insert into ai_settings (org_id, weekly_digest_enabled_at)
          values (${operator.orgId}, date_trunc('milliseconds', now()))
        `,
      ),
      (error: { code?: string; constraint_name?: string }) => {
        assert.equal(error.code, '23514');
        assert.equal(
          error.constraint_name,
          'ai_settings_weekly_digest_needs_ai_ck',
        );
        return true;
      },
    );
    assert.deepEqual(await storedRows(operator.orgId), []);
  });

  it('Swagger and GraphQL carry the exact AI_DATA_NOTICE naming every text sent', () => {
    const document = app.swagger() as {
      paths?: Record<string, { patch?: { description?: string } }>;
    };
    assert.equal(
      document.paths?.['/api/v1/ai/settings']?.patch?.description,
      AI_DATA_NOTICE,
    );
    const mutation = app.graphql.schema.getMutationType();
    assert.ok(mutation);
    assert.equal(
      mutation.getFields().updateAiSettings?.description,
      AI_DATA_NOTICE,
    );

    const sent = [
      'Microsoft Azure',
      'texts of this organization',
      'whenever a member uses AI',
      'every Monday while the weekly digest is on',
      'incident titles',
      'statuses',
      'impacts',
      'times',
      'numbers of updates',
      'timeline texts',
      'the internal notes among them for a postmortem',
      'service names, states, uptime',
      'whether the public page shows them',
      'maintenance windows',
      'monitor types and states',
      'check counts',
      'error codes',
      'what members type as a note or a question',
    ];
    for (const item of sent) {
      assert.ok(AI_DATA_NOTICE.includes(item), `AI_DATA_NOTICE omits ${item}`);
    }
  });
});
