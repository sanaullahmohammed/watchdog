import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  it,
  mock,
} from 'node:test';
import { asValue } from 'awilix';
import type { FastifyInstance } from 'fastify';
import { env } from '@/config';
import { pruneAiUsageCommand } from '@/modules/ai/commands/prune-ai-usage/prune-ai-usage.handler';
import { writeDueWeeklyDigestCommand } from '@/modules/ai/commands/write-due-weekly-digest/write-due-weekly-digest.handler';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { addDays } from '@/shared/domain/utc-day';
import { deleteAiCounts, insertAiDraft } from '@/shared/testing/ai';
import { testClock } from '@/shared/testing/clock';
import { insertIncidents } from '@/shared/testing/fixtures';
import { FakeLlmProvider } from '@/shared/testing/llm';
import {
  holdTransaction,
  waitUntilBlockedBy,
  waitUntilWaiting,
} from '@/shared/testing/locks';
import { captureLogs } from '@/shared/testing/logs';
import { runAiPass } from '@/worker';

/**
 * Story 7.14: the worker's AI pass deletes old drafts and counts, here on a
 * server without AI. Every pass that can delete a draft is for the test's own
 * organizations; old counts go for everybody. Ages are written in SQL, from the
 * database's `now()`.
 */

// A zone whose date is not UTC's at this hour, for the process and for every
// session, so that a bound that takes either date is noticed.
const ZONE =
  new Date().getUTCHours() < 11 ? 'Pacific/Pago_Pago' : 'Pacific/Kiritimati';
process.env.TZ = ZONE;
(sql.options.connection as Record<string, string>).timezone = ZONE;

const tag = `prune-ai-${randomBytes(4).toString('hex')}`;
const PRUNE_FAILED = 'AI draft prune failed for organization';
const COUNTS_FAILED = 'AI call count prune failed';
const PRUNED = 'old AI drafts and call counts pruned';

const clock = testClock();
const logs = captureLogs();
const retentionDays = env.ai.draftRetentionDays;
const orgIds: string[] = [];
/** The counts of real days, which only this suite stores. */
const stored: { scope: string; scopeId: string; day: string }[] = [];
let app: FastifyInstance;

async function makeApp(provider?: FakeLlmProvider) {
  const made = await buildApp({
    logger: { level: 'trace', stream: logs.stream },
  });
  made.diContainer.register({
    clock: asValue(clock.now),
    ...(provider ? { llmProvider: asValue(provider) } : {}),
  });
  await made.ready();
  return made;
}

before(async () => {
  app = await makeApp();
});

beforeEach(() => {
  env.ai.draftRetentionDays = 90;
  logs.lines.length = 0;
});

afterEach(() => mock.restoreAll());

after(async () => {
  env.ai.draftRetentionDays = retentionDays;
  try {
    await deleteAiCounts(clock.days);
    // Row by row, because a day in use holds the counts of others too.
    for (const { scope, scopeId, day } of stored)
      await sql`
        delete from ai_usage
        where scope = ${scope} and scope_id = ${scopeId} and day = ${day}
      `;
    for (const id of orgIds)
      await sql`delete from "organization" where "id" = ${id}`;
  } finally {
    await app?.close();
    await sql.end({ timeout: 5 });
  }
});

/** An organization with a resolved incident for its drafts to belong to. */
async function newOrg() {
  const orgId = `${tag}-${randomBytes(4).toString('hex')}`;
  await sql`
    insert into "organization" ("id", "name", "slug", "createdAt")
    values (${orgId}, ${orgId}, ${orgId}, now())
  `;
  orgIds.push(orgId);
  const [incidentId] = await insertIncidents(orgId, [
    {
      title: 'made up',
      startedAt: '2026-01-01T00:00:00Z',
      resolvedAt: '2026-01-02T00:00:00Z',
    },
  ]);
  return { orgId, incidentId: incidentId as string };
}
type Org = Awaited<ReturnType<typeof newOrg>>;

/**
 * What the worker's own pass, for every organization there is, tells the command
 * bus. This bus only notes it, so nobody's rows are touched.
 */
async function passForEverybody() {
  const told: { type: string; payload: { orgId?: string } }[] = [];
  const server = {
    commandBus: {
      async execute(command: (typeof told)[number]) {
        told.push(command);
        return command.type === writeDueWeeklyDigestCommand.type
          ? { sent: false }
          : 0;
      },
    },
  } as unknown as FastifyInstance;
  await runAiPass(server, app.log, { signal: new AbortController().signal });
  return told;
}
type Kind = 'incident_update' | 'postmortem' | 'weekly_digest';

/** The setting's days ago and `minutes` more; fewer where it is negative. */
const age = (minutes: number) => sql`
  now() - ${env.ai.draftRetentionDays} * interval '24 hours'
    - ${minutes} * interval '1 minute'
`;
const old = () => age(1);
const young = () => age(-1);

const draft = (org: Org, kind: Kind, createdAt = old()) =>
  insertAiDraft(org.orgId, {
    kind,
    ...(kind === 'weekly_digest'
      ? { week_start: '2026-01-05' }
      : { incident_id: org.incidentId }),
    created_at: createdAt,
  });

/** An entry that names the draft. */
const post = (tx: typeof sql, org: Org, draftId: string) => tx`
  insert into incident_updates
    (org_id, incident_id, status, message, ai_draft_id)
  values
    (${org.orgId}, ${org.incidentId}, 'resolved', 'Accepted.', ${draftId})
`;

/** A version of the postmortem, which names the draft if it is given one. */
const save = (tx: typeof sql, org: Org, draftId: string | null) => tx`
  insert into postmortems (org_id, incident_id, content, ai_draft_id)
  values (${org.orgId}, ${org.incidentId}, '{}', ${draftId})
`;

const draftsOf = async ({ orgId }: Org) =>
  (
    await withTenantTransaction(
      orgId,
      ({ sql: tx }) => tx<{ id: string }[]>`select id from ai_drafts`,
    )
  )
    .map(({ id }) => id)
    .sort();

/** How many drafts each of them has. */
async function left(orgs: Org[]) {
  const found: number[] = [];
  for (const org of orgs) found.push((await draftsOf(org)).length);
  return found;
}

/**
 * A count of the day `back` days before the database's UTC date. One that is
 * there already stays as it is.
 */
async function countBack(back: number, scope: string, scopeId: string) {
  const [row] = await sql<{ day: string }[]>`
    insert into ai_usage (scope, scope_id, day, calls)
    values (${scope}, ${scopeId}, (now() at time zone 'UTC')::date - ${back}::int, 1)
    on conflict do nothing
    returning day::text as day
  `;
  if (row) stored.push({ scope, scopeId, day: row.day });
}

/** These owners' counts of `from` to `to` days back, as `server 30`. */
const countsBack = async (scopeIds: string[], from: number, to: number) =>
  (
    await sql<{ found: string }[]>`
      select scope || ' ' || ((now() at time zone 'UTC')::date - day) as found
      from ai_usage
      where scope_id in ${sql(scopeIds)}
        and (now() at time zone 'UTC')::date - day between ${from} and ${to}
      order by 1
    `
  ).map(({ found }) => found);

const pass = (
  orgs: (Org | string)[],
  options: Parameters<typeof runAiPass>[2] = {},
  server = app,
) =>
  runAiPass(server, server.log, {
    orgIds: orgs.map((one) => (typeof one === 'string' ? one : one.orgId)),
    ...options,
  });

const lines = (msg: string) =>
  logs.entries().filter((entry) => entry.msg === msg);
const errorLines = () => logs.entries().filter((entry) => entry.level >= 50);

/** The deletion of drafts, with `first` run in its transaction before it. */
function beforeDeletion(
  first: (
    tx: Parameters<
      typeof app.diContainer.cradle.aiDraftRepository.deleteUnused
    >[0],
  ) => unknown,
) {
  const { aiDraftRepository } = app.diContainer.cradle;
  const { deleteUnused } = aiDraftRepository;
  mock.method(
    aiDraftRepository,
    'deleteUnused',
    async (...args: Parameters<typeof deleteUnused>) => {
      await first(args[0]);
      return deleteUnused(...args);
    },
  );
}

describe('old AI drafts', () => {
  it('go unless an entry or a postmortem names them', async () => {
    const org = await newOrg();
    await draft(org, 'incident_update');
    await draft(org, 'postmortem');
    await draft(org, 'weekly_digest');
    const posted = await draft(org, 'incident_update');
    const replaced = await draft(org, 'postmortem');
    await withTenantTransaction(org.orgId, async ({ sql: tx }) => {
      await post(tx, org, posted);
      await save(tx, org, replaced);
      await save(tx, org, null);
    });

    await pass([org]);

    assert.deepEqual(await draftsOf(org), [posted, replaced].sort());
  });

  it('stay while they are young, whatever their kind', async () => {
    const org = await newOrg();
    const kept = [
      await draft(org, 'incident_update', young()),
      await draft(org, 'postmortem', young()),
      await draft(org, 'weekly_digest', young()),
    ];

    await pass([org]);

    assert.deepEqual(await draftsOf(org), kept.sort());
  });

  it('are judged by the setting', async () => {
    env.ai.draftRetentionDays = 30;
    const org = await newOrg();
    await draft(org, 'incident_update', old());
    const kept = await draft(org, 'incident_update', young());

    await pass([org]);

    assert.deepEqual(await draftsOf(org), [kept]);
  });

  it('are judged in hours where the clocks have changed', async () => {
    const org = await newOrg();
    const zone = 'America/New_York';
    // The first number of days whose way back crosses a change of the clocks.
    const [row] = await withTenantTransaction(
      org.orgId,
      async ({ sql: tx }) => {
        await tx`select set_config('timezone', ${zone}, true)`;
        return tx<{ days: number }[]>`
          select min(n)::int as days from generate_series(1, 400) n
          where now() - make_interval(days => n)
            <> now() - n * interval '24 hours'
        `;
      },
    );
    env.ai.draftRetentionDays = row?.days as number;
    await draft(org, 'incident_update', old());
    const kept = await draft(org, 'incident_update', young());
    beforeDeletion(
      (tx) => tx.sql`select set_config('timezone', ${zone}, true)`,
    );

    await pass([org]);

    assert.deepEqual(await draftsOf(org), [kept]);
  });

  it("are judged by the database's clock, as the counts are", async () => {
    const org = await newOrg();
    const kept = await draft(org, 'incident_update', young());
    const farDay = addDays(clock.day(), -365);
    clock.days.add(farDay);
    await sql`
      insert into ai_usage (scope, scope_id, day, calls)
      values ('organization', ${org.orgId}, ${farDay}, 1)
    `;

    await pass([org]);

    assert.deepEqual(await draftsOf(org), [kept]);
    const [row] = await sql<{ rows: number }[]>`
      select count(*)::int as rows from ai_usage where scope_id = ${org.orgId}
    `;
    assert.equal(row?.rows, 1);
  });

  it('go 1,000 at a time, the oldest first', async () => {
    const org = await newOrg();
    // Stored first, so that a deletion in no order would take it.
    const youngest = await draft(org, 'weekly_digest');
    await withTenantTransaction(
      org.orgId,
      ({ sql: tx }) => tx`
        insert into ai_drafts (
          org_id, kind, week_start, content, sources, provider, deployment,
          created_at
        )
        select ${org.orgId}, 'weekly_digest', '2026-01-05', '{}', '[]',
          'azure-ai-foundry', 'made-up', now() - (91 + n) * interval '24 hours'
        from generate_series(1, 1000) n
      `,
    );

    await pass([org]);
    assert.deepEqual(await draftsOf(org), [youngest]);
    await pass([org]);
    assert.deepEqual(await draftsOf(org), []);
  });

  for (const [what, kind, name] of [
    ['an entry', 'incident_update', post],
    ['a postmortem', 'postmortem', save],
  ] as const) {
    it(`wait for the next pass where ${what} names one of them meanwhile`, async () => {
      const org = await newOrg();
      const accepted = await draft(org, kind, age(2));
      const other = await draft(org, kind, age(1));
      const held = await holdTransaction(org.orgId, (tx) =>
        name(tx, org, accepted),
      );
      const passing = pass([org]);
      try {
        await waitUntilBlockedBy(held.pid, 'the deletion');
      } finally {
        await held.commit();
      }
      await passing;

      assert.deepEqual(await draftsOf(org), [accepted, other].sort());
      assert.deepEqual(errorLines(), []);
      await pass([org]);
      assert.deepEqual(await draftsOf(org), [accepted]);
    });
  }

  it('stay where the pass was not given their organization', async () => {
    const given = await newOrg();
    const other = await newOrg();
    await draft(given, 'incident_update');
    const kept = await draft(other, 'incident_update');

    await pass([given]);

    assert.deepEqual(await draftsOf(given), []);
    assert.deepEqual(await draftsOf(other), [kept]);
  });
});

describe('old counts of AI calls', () => {
  it('go in all four scopes, also in a pass for one organization', async () => {
    env.ai.draftRetentionDays = 30;
    const org = await newOrg();
    const owners = {
      person: `${tag}-person`,
      worker: '',
      organization: org.orgId,
      server: '',
    };
    for (const [scope, scopeId] of Object.entries(owners)) {
      await countBack(31, scope, scopeId);
      await countBack(30, scope, scopeId);
    }

    await pass([org]);

    assert.deepEqual(await countsBack(Object.values(owners), 30, 31), [
      'organization 30',
      'person 30',
      'server 30',
      'worker 30',
    ]);
  });

  it('go in a pass for everybody too, the one that the worker makes', async () => {
    env.ai.draftRetentionDays = 30;

    const told = await passForEverybody();

    assert.deepEqual(
      told
        .filter(({ type }) => type === pruneAiUsageCommand.type)
        .map(({ payload }) => payload),
      [{ retentionDays: 30 }],
    );
  });

  it('stay for today and yesterday with the smallest setting', async () => {
    env.ai.draftRetentionDays = 1;
    const org = await newOrg();
    for (const back of [0, 1, 2]) {
      await countBack(back, 'organization', org.orgId);
    }

    await pass([org]);

    assert.deepEqual(await countsBack([org.orgId], 0, 2), [
      'organization 0',
      'organization 1',
    ]);
  });
});

describe('the pass', () => {
  /** Organizations with one old draft each. */
  async function withDrafts<N extends 2 | 3>(number: N) {
    const orgs: Org[] = [];
    for (let i = 0; i < number; i++) {
      const org = await newOrg();
      await draft(org, 'incident_update');
      orgs.push(org);
    }
    return orgs as N extends 2 ? [Org, Org] : [Org, Org, Org];
  }

  it('handles one organization in turn where no time is left', async () => {
    const orgs = await withDrafts(3);

    for (const expected of [
      [0, 1, 1],
      [0, 0, 1],
      [0, 0, 0],
    ]) {
      await pass(orgs, { budgetMs: 0 });
      assert.deepEqual(await left(orgs), expected);
    }
  });

  it('for everybody visits the organization that has existed longer first', async () => {
    const newer = await newOrg();
    const older = await newOrg();
    for (const [{ orgId }, day] of [
      [newer, '2001-02-02'],
      [older, '2001-02-01'],
    ] as const) {
      await sql`update "organization" set "createdAt" = ${day} where "id" = ${orgId}`;
    }

    const told = await passForEverybody();

    assert.deepEqual(
      told
        .filter(({ type }) => type === writeDueWeeklyDigestCommand.type)
        .map(({ payload }) => payload.orgId)
        .filter((id) => id === newer.orgId || id === older.orgId),
      [older.orgId, newer.orgId],
    );
  });

  it('deletes each draft once beside another pass', async () => {
    const org = await newOrg();
    const first = await draft(org, 'incident_update', age(3));
    await draft(org, 'incident_update', age(2));
    await draft(org, 'incident_update', age(1));
    const held = await holdTransaction(
      org.orgId,
      (tx) => tx`delete from ai_drafts where id = ${first}`,
    );
    const passes = Promise.all([pass([org]), pass([org])]);
    try {
      await waitUntilWaiting(held.pid, 2, 'the two passes');
    } finally {
      await held.commit();
    }
    await passes;

    assert.deepEqual(await draftsOf(org), []);
    const deleted = lines(PRUNED).reduce(
      (sum, { drafts }) => sum + (drafts as number),
      0,
    );
    assert.equal(deleted, 2);
    assert.deepEqual(errorLines(), []);
  });

  it('begins no other visit once told to stop', async () => {
    const orgs = await withDrafts(2);
    const stop = new AbortController();
    beforeDeletion(() => stop.abort());

    await pass(orgs, { signal: stop.signal });
    assert.deepEqual(await left(orgs), [0, 1]);
    // Told so before it began, a pass visits nobody.
    await pass(orgs, { signal: stop.signal });
    assert.deepEqual(await left(orgs), [0, 1]);
  });

  it('writes one line with both numbers, and none where nothing went', async () => {
    env.ai.draftRetentionDays = 30;
    await pass([]);
    logs.lines.length = 0;
    const one = await newOrg();
    const two = await newOrg();
    await draft(one, 'incident_update');
    await draft(one, 'postmortem');
    await draft(two, 'weekly_digest');
    for (const [scope, scopeId] of [
      ['person', `${tag}-person`],
      ['worker', ''],
      ['organization', one.orgId],
      ['server', ''],
    ] as const) {
      await countBack(31, scope, scopeId);
    }
    const written = () =>
      lines(PRUNED).map(({ level, drafts, counts }) => ({
        level,
        drafts,
        counts,
      }));

    await pass([one, two]);
    assert.deepEqual(written(), [{ level: 30, drafts: 3, counts: 4 }]);
    await pass([one, two]);
    assert.equal(written().length, 1);
    await countBack(31, 'server', '');
    await pass([one, two]);
    assert.deepEqual(written()[1], { level: 30, drafts: 0, counts: 1 });
  });

  it('logs a deletion that fails, and goes on', async () => {
    const [failing, working] = await withDrafts(2);
    // The refusal of a key that no accepted text has is a failure too.
    beforeDeletion((tx) => {
      if (tx.orgId !== failing.orgId) return;
      throw Object.assign(new Error('made up'), {
        code: '23503',
        constraint_name: 'made_up_fkey',
      });
    });

    await pass([failing, working]);

    assert.deepEqual(await left([failing, working]), [1, 0]);
    const [line, ...more] = lines(PRUNE_FAILED);
    assert.deepEqual(more, []);
    assert.equal(line?.level, 50);
    assert.equal(line?.orgId, failing.orgId);
    assert.ok(line?.err?.stack);
  });

  it('fails where every deletion failed', async () => {
    const orgs = await withDrafts(2);
    beforeDeletion(() => {
      throw new Error('made up');
    });
    await assert.rejects(pass(orgs), {
      message: 'every organization failed (2)',
    });
    assert.deepEqual(
      lines(PRUNE_FAILED).map(({ orgId }) => orgId),
      orgs.map(({ orgId }) => orgId),
    );
    mock.restoreAll();

    // With a provider the digest reads for this id too, and fails as well.
    const BAD_ORG = 'not a valid id!';
    const withAi = await makeApp(new FakeLlmProvider(() => ({})));
    try {
      logs.lines.length = 0;
      await pass([BAD_ORG, orgs[0]], {}, withAi);
    } finally {
      await withAi.close();
    }
    assert.deepEqual(
      errorLines().map(({ msg, orgId }) => [msg, orgId]),
      [
        [PRUNE_FAILED, BAD_ORG],
        ['AI pass failed for organization', BAD_ORG],
      ],
    );
  });

  it('goes on where the counts cannot be deleted', async () => {
    const orgs = await withDrafts(2);
    mock.method(app.diContainer.cradle.aiUsageRepository, 'prune', async () => {
      throw new Error('made up');
    });

    await pass(orgs);

    assert.deepEqual(await left(orgs), [0, 0]);
    const [line, ...more] = lines(COUNTS_FAILED);
    assert.deepEqual(more, []);
    assert.equal(line?.level, 50);
    assert.ok(line?.err?.stack);
  });
});
