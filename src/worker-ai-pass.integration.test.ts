import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import { asValue } from 'awilix';
import type { FastifyInstance } from 'fastify';
import { env } from '@/config';
import type { DigestProgress } from '@/modules/ai/domain/digest-due';
import { LlmProviderError } from '@/modules/ai/domain/llm-provider.port';
import { createDraftFromMonitorCommand } from '@/modules/incident/commands/create-draft-from-monitor/create-draft-from-monitor.handler';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import {
  insideTenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';
import { addDays } from '@/shared/domain/utc-day';
import { aiWeeklyDigestDraftedEvent } from '@/shared/events/ai.events';
import {
  aiCounts,
  deleteAiCounts,
  digestProgress,
  insertAiDraft,
  setAiCount,
  setDigestProgress,
  setWorkerCalls,
  switchDigest,
  workerCalls,
} from '@/shared/testing/ai';
import { testClock } from '@/shared/testing/clock';
import { emitted } from '@/shared/testing/events';
import {
  createMonitor,
  createService,
  insertConfirmedSubscriber,
  insertIncidents,
  setRollupProgress,
} from '@/shared/testing/fixtures';
import { FakeLlmProvider } from '@/shared/testing/llm';
import { holdTransaction, waitUntilWaiting } from '@/shared/testing/locks';
import { captureLogs } from '@/shared/testing/logs';
import {
  rowsOf,
  rowsOfEach,
  signUpWithOrg,
  TEST_ORIGIN,
} from '@/shared/testing/tenant';
import { watchTransactions } from '@/shared/testing/transactions';
import { runAiPass } from './worker';

/**
 * Story 7.13: the worker's AI pass, with a fake provider and passes for the
 * test's own organizations. Each test has a Monday of its own, four weeks
 * before the one of the test before it, from a random far day. The week that
 * ended there runs from `day(0)` to `day(6)`. A process that is killed or told
 * to stop is in `worker-lifecycle-ai.integration.test.ts`.
 */

const tag = `aipass-${randomBytes(4).toString('hex')}`;
const BAD_ORG = 'not a valid id!';

const GIVEN_UP = 'weekly digest given up after its third try';
const FILTERED = 'weekly digest given up: the content filter refused it';
const NOT_STORED = 'weekly digest could not be stored';
const PASS_FAILED = 'AI pass failed for organization';
const LOST = 'a week ended without its weekly digest';

const ANSWER = {
  summary: 'MARKER-SUMMARY the week had one incident.',
  highlights: ['MARKER-HIGHLIGHT'],
  recommendedFollowUps: [],
  caveats: [],
};

const clock = testClock();
const logs = captureLogs();
const fake = new FakeLlmProvider(() => ANSWER);
// With `foundry` even where it is unset, so that putting `ai` back unsets it.
const ai = { foundry: undefined, ...env.ai };
const retentionDays = env.monitor.rollupRetentionDays;

/** What the app's clock reads next, before it reads `clock`. */
let readings: Date[] = [];
/** Runs at each reading of the app's clock: once for each visit, at least. */
let onReading = () => {};

const userIds: string[] = [];
const orgIds: string[] = [];
let app: FastifyInstance;
/** Holds the unavailable provider, as a server without AI does. */
let bare: FastifyInstance;
/** Every digest that was announced: in a transaction, and readable by then? */
const announced: {
  orgId: string;
  draftId: string;
  inside: boolean;
  stored: boolean;
}[] = [];

async function makeApp(provider?: FakeLlmProvider) {
  const made = await buildApp({
    logger: { level: 'trace', stream: logs.stream },
  });
  made.diContainer.register({
    clock: asValue(() => {
      onReading();
      return readings.shift() ?? clock.now();
    }),
    ...(provider ? { llmProvider: asValue(provider) } : {}),
  });
  await made.ready();
  return made;
}

/** The Monday before the clock's first day. */
const FIRST_MONDAY = addDays(
  clock.day(),
  -((new Date(`${clock.day()}T00:00:00Z`).getUTCDay() + 6) % 7),
);
let tests = 0;
/** The Monday on which the test's week has ended. */
let monday: string;

const day = (n: number) => addDays(monday, n - 7);
const iso = (on: string, time: string) => `${on}T${time}Z`;
function at(on: string, time = '01:00:00.000') {
  clock.on(on);
  clock.at(time);
}

before(async () => {
  app = await makeApp(fake);
  bare = await makeApp();
  app.eventBus.on(aiWeeklyDigestDraftedEvent.type, async (event) => {
    const { orgId, draftId } = event.payload as {
      orgId: string;
      draftId: string;
    };
    const inside = insideTenantTransaction();
    const rows = await rowsOf(orgId, 'ai_drafts');
    announced.push({
      orgId,
      draftId,
      inside,
      stored: rows.some(({ id }) => id === draftId),
    });
  });
});

beforeEach(() => {
  tests += 1;
  monday = addDays(FIRST_MONDAY, -28 * tests);
  at(monday);
  readings = [];
  onReading = () => {};
  logs.lines.length = 0;
  fake.requests.length = 0;
  fake.answer = () => ANSWER;
  fake.usage = undefined;
  fake.providerRequestId = undefined;
  env.monitor.rollupRetentionDays = 400;
  Object.assign(env.ai, ai, {
    foundry: {
      endpoint: 'https://made-up.services.ai.azure.com',
      apiKey: 'made-up-key',
      deploymentName: 'made-up-deployment',
    },
    dailyCalls: { perPerson: 20, perOrganization: 40, total: 100 },
    draftRetentionDays: 90,
  });
});

after(async () => {
  Object.assign(env.ai, ai);
  env.monitor.rollupRetentionDays = retentionDays;
  try {
    await app.eventBus.drain();
    await deleteAiCounts(clock.days);
    for (const id of orgIds)
      await sql`delete from "organization" where "id" = ${id}`;
    for (const id of userIds) await sql`delete from "user" where "id" = ${id}`;
  } finally {
    await bare?.close();
    await app?.close();
    await sql.end({ timeout: 5 });
  }
});

const countedThrough = (orgId: string, last: string) =>
  setRollupProgress(orgId, new Date(last));

/** An incident that is open from a day of the test's week on. */
async function incidentIn(orgId: string, title: string, n = 2) {
  const [id] = await insertIncidents(orgId, [
    { title, startedAt: iso(day(n), '12:00:00.000') },
  ]);
  return id as string;
}

/**
 * An organization whose digest of the test's week is due: switched on a month
 * before, its uptime counted through the Sunday, and an incident in the week.
 */
async function newOrg({
  since = iso(day(-30), '12:00:00.000'),
  counted = day(6) as string | null,
  incident = true,
} = {}) {
  const label = `${tag}-${randomBytes(4).toString('hex')}`;
  const operator = await signUpWithOrg(app, label);
  userIds.push(operator.userId);
  orgIds.push(operator.orgId);
  await switchDigest(operator.orgId, since);
  if (counted) await countedThrough(operator.orgId, counted);
  const title = `MARKER-TITLE ${label}`;
  const incidentId = incident ? await incidentIn(operator.orgId, title) : '';
  return { ...operator, title, incidentId };
}
type Org = Awaited<ReturnType<typeof newOrg>>;
/** One in whose week nothing happened, so a visit finishes it without a call. */
const quietOrg = () => newOrg({ incident: false });

const pass = (
  orgs: (Org | string)[],
  options: Parameters<typeof runAiPass>[2] = {},
) =>
  runAiPass(app, app.log, {
    orgIds: orgs.map((one) => (typeof one === 'string' ? one : one.orgId)),
    ...options,
  });

const progressOf = ({ orgId }: Org) => digestProgress(orgId);
const setProgress = (
  { orgId }: Org,
  week: string,
  attempts: number,
  next: string | null,
) => setDigestProgress(orgId, week, attempts, next);

const dropProgress = ({ orgId }: Org) =>
  withTenantTransaction(
    orgId,
    ({ sql: tx }) => tx`delete from ai_digest_progress`,
  );

const digests = ({ orgId }: Org) =>
  withTenantTransaction(orgId, async ({ sql: tx }) => [
    ...(await tx`
        select id, kind, incident_id, week_start::text as week,
          requested_by_user_id, content, sources, provider, deployment,
          provider_request_id, input_tokens, output_tokens
        from ai_drafts order by created_at, id
      `),
  ]);
const weeksOf = async (org: Org) => (await digests(org)).map((one) => one.week);

/** The lines with this text that name the organization. */
const said = (msg: string, { orgId }: Org) =>
  logs
    .entries()
    .filter((entry) => entry.msg === msg && entry.orgId === orgId)
    .map(({ level, weekStart }) => ({ level, weekStart }));
const errorLines = () => logs.entries().filter((entry) => entry.level >= 50);

/** Replaces one method of a repository while `run` runs. */
async function replaced<T extends object, K extends keyof T>(
  target: T,
  method: K,
  by: (real: T[K]) => T[K],
  run: () => Promise<void>,
) {
  const real = target[method];
  target[method] = by(real);
  try {
    await run();
  } finally {
    target[method] = real;
  }
}
const repositories = () => app.diContainer.cradle;

describe('a digest that is due', () => {
  it('is written once on Monday, without a person, and sent to nobody', async () => {
    const org = await newOrg({ incident: false });
    const serviceId = await createService(app, org.cookie, {
      name: 'MARKER-SERVICE',
    });
    const [incidentId] = await insertIncidents(org.orgId, [
      {
        title: org.title,
        startedAt: iso(day(2), '12:00:00.000'),
        serviceIds: [serviceId],
      },
    ]);
    await insertConfirmedSubscriber(org.orgId, '-1 day');
    fake.usage = { inputTokens: 5, outputTokens: 6 };
    fake.providerRequestId = 'request-1';
    const watch = await watchTransactions(org.orgId);
    const open: boolean[] = [];
    fake.answer = () => {
      open.push(watch.anyOpen());
      return ANSWER;
    };
    logs.lines.length = 0;
    const mail = mock.method(app.diContainer.cradle.emailSender, 'send');
    let events: string[];

    try {
      ({ seen: events } = await emitted(app, () => pass([org])));
    } finally {
      watch.restore();
      mail.mock.restore();
    }
    await app.eventBus.drain();
    const stored = await digests(org);
    await pass([org]);

    const [draft, ...more] = stored;
    assert.equal(more.length, 0);
    assert.deepEqual(await digests(org), stored);
    const { id, ...row } = draft as Record<string, unknown>;
    assert.deepEqual(row, {
      kind: 'weekly_digest',
      incident_id: null,
      week: day(0),
      requested_by_user_id: null,
      content: {
        weekStart: day(0),
        weekEnd: day(6),
        summary: 'MARKER-SUMMARY the week had one incident.',
        highlights: ['MARKER-HIGHLIGHT'],
        recommendedFollowUps: [],
        incidents: [
          {
            incidentId,
            title: org.title,
            status: 'investigating',
            impact: 'minor',
            startedAt: iso(day(2), '12:00:00.000'),
            resolvedAt: null,
          },
        ],
        maintenance: [],
        uptime: [],
        caveats: [],
      },
      sources: [
        { type: 'incident', id: incidentId },
        { type: 'service', id: serviceId },
      ],
      provider: 'azure-ai-foundry',
      deployment: 'made-up-deployment',
      provider_request_id: 'request-1',
      input_tokens: 5,
      output_tokens: 6,
    });
    assert.deepEqual(events, ['ai/weekly_digest_drafted']);
    assert.equal(mail.mock.callCount(), 0);
    assert.deepEqual(open, [false]);
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0]?.purpose, 'weekly-digest');
    assert.equal(fake.requests[0]?.maxOutputTokens, 8000);
    assert.deepEqual(await aiCounts(monday, org), {
      person: 0,
      organization: 1,
      server: 1,
    });
    assert.equal(await workerCalls(monday), 1);
    assert.deepEqual(await progressOf(org), {
      week: day(0),
      attempts: 1,
      next: null,
    });
    assert.deepEqual(
      announced.filter((one) => one.orgId === org.orgId),
      [{ orgId: org.orgId, draftId: id, inside: false, stored: true }],
    );
    assert.deepEqual(await rowsOfEach(org.orgId, ['notification_deliveries']), [
      [],
    ]);
    for (const text of [org.title, 'MARKER-']) {
      assert.ok(!logs.lines.some((line) => line.includes(text)), text);
    }
  });

  it('is written beside the one a member asked for, from the same prompt', async () => {
    const org = await newOrg();
    // More than the 50 a digest holds, so that WatchDog adds a note of its own.
    await insertIncidents(
      org.orgId,
      Array.from({ length: 50 }, (_, n) => ({
        title: `incident ${n}`,
        startedAt: iso(day(3), '12:00:00.000'),
      })),
    );
    const asked = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/weekly-digest-drafts',
      headers: { cookie: org.cookie, origin: TEST_ORIGIN },
      payload: {},
    });
    assert.equal(asked.statusCode, 201, asked.body);
    const [own] = await digests(org);

    await pass([org]);

    const stored = await digests(org);
    assert.equal(stored.length, 2);
    const members = stored.find((one) => one.id === own?.id);
    const workers = stored.find((one) => one.id !== own?.id);
    assert.deepEqual(members, own);
    assert.equal(members?.requested_by_user_id, org.userId);
    assert.equal(workers?.requested_by_user_id, null);
    assert.equal(fake.requests.length, 2);
    assert.deepEqual(fake.requests[1]?.messages, fake.requests[0]?.messages);
    assert.equal(members?.content.caveats.length, 1);
    assert.deepEqual(workers?.content, members?.content);
    assert.deepEqual(workers?.sources, members?.sources);
    assert.deepEqual(await aiCounts(monday, org), {
      person: 1,
      organization: 2,
      server: 2,
    });
    assert.equal(await workerCalls(monday), 1);
  });
});

describe('the clock and the week', () => {
  const ZONES = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'];

  for (const zone of ZONES) {
    it(`has every edge in UTC, with the process and the session in ${zone}`, async () => {
      const org = await newOrg();
      await insertIncidents(org.orgId, [
        {
          title: 'the week before',
          startedAt: iso(day(-5), '12:00:00.000'),
          resolvedAt: iso(day(-4), '12:00:00.000'),
        },
      ]);
      const other = await newOrg();
      const history = repositories().weekHistoryRepository;
      const { refreshedThrough, find } = history;
      const local = process.env.TZ;
      try {
        process.env.TZ = zone;
        history.refreshedThrough = async (tx) => {
          await tx.sql.unsafe(`set local timezone = '${zone}'`);
          return refreshedThrough(tx);
        };
        history.find = async (tx, week) => {
          await tx.sql.unsafe(`set local timezone = '${zone}'`);
          return find(tx, week);
        };
        // The week before is finished.
        await setProgress(org, day(-7), 1, null);
        at(day(6), '23:59:59.999');
        await pass([org]);
        at(monday, '00:59:59.999');
        await pass([org]);
        assert.equal(fake.requests.length, 0);
        assert.deepEqual(await progressOf(org), {
          week: day(-7),
          attempts: 1,
          next: null,
        });

        at(monday, '01:00:00.000');
        await pass([org]);
        assert.deepEqual(await weeksOf(org), [day(0)]);

        at(addDays(monday, 2), '12:00:00.000');
        await pass([other]);
        assert.deepEqual(await weeksOf(other), [day(0)]);

        // Without its finished row the Sunday gives the week before.
        await dropProgress(org);
        at(day(6), '23:59:59.999');
        await pass([org]);
        assert.deepEqual(await weeksOf(org), [day(0), day(-7)]);
      } finally {
        history.refreshedThrough = refreshedThrough;
        history.find = find;
        if (local === undefined) Reflect.deleteProperty(process.env, 'TZ');
        else process.env.TZ = local;
      }
    });
  }

  it('judges a whole visit by its first reading of the clock', async () => {
    const org = await newOrg();
    const reading = (on: string, time: string) => new Date(iso(on, time));
    at(monday, '01:00:00.000');

    // Too early at the first reading, though not later.
    readings = [
      reading(monday, '00:59:59.999'),
      reading(monday, '01:00:00.000'),
    ];
    await pass([org]);
    assert.equal(fake.requests.length, 0);

    // Still the running week at the first reading, though not later.
    await insertIncidents(org.orgId, [
      { title: 'earlier', startedAt: iso(day(-5), '12:00:00.000') },
    ]);
    readings = [
      reading(day(6), '23:59:59.999'),
      reading(monday, '01:00:00.000'),
    ];
    await pass([org]);
    assert.deepEqual(await weeksOf(org), [day(-7)]);

    // The next try is an hour after the first reading, not a later one.
    const down = await newOrg();
    fake.answer = () => {
      throw new LlmProviderError('network');
    };
    at(monday, '05:00:00.000');
    readings = [reading(monday, '01:00:00.000')];
    await pass([down]);
    assert.equal((await progressOf(down))?.next, iso(monday, '02:00:00.000'));
  });

  it('wants the digest switched on before the week ended', async () => {
    const late = await newOrg({ since: iso(day(6), '23:59:59.999') });
    const tooLate = await newOrg({ since: iso(monday, '00:00:00.000') });

    await pass([late]);
    await pass([tooLate]);

    assert.deepEqual(await weeksOf(late), [day(0)]);
    assert.deepEqual(await weeksOf(tooLate), []);
    assert.equal(await progressOf(tooLate), undefined);

    const next = addDays(monday, 7);
    await countedThrough(tooLate.orgId, addDays(monday, 6));
    at(next);
    await pass([tooLate]);
    assert.deepEqual(await weeksOf(tooLate), [monday]);
  });

  for (const [label, digestSince, aiSince] of [
    ['the digest off', null, 'on'],
    ['AI off', null, null],
  ] as const) {
    it(`writes nothing with ${label}`, async () => {
      const org = await newOrg();
      const since = iso(day(-30), '12:00:00.000');
      await switchDigest(org.orgId, digestSince, aiSince && since);

      await pass([org]);

      assert.equal(fake.requests.length, 0);
      assert.equal(await progressOf(org), undefined);
      await switchDigest(org.orgId, since);
      await pass([org]);
      assert.deepEqual(await weeksOf(org), [day(0)]);
    });
  }

  it('writes nothing for a week in which the digest was switched off and on again, and warns of nothing', async () => {
    const tuesday = addDays(monday, 1);
    const org = await newOrg({ since: iso(tuesday, '12:00:00.000') });
    await setProgress(org, day(-7), 1, iso(monday, '01:00:00.000'));

    at(addDays(monday, 2));
    await pass([org]);
    assert.equal(fake.requests.length, 0);

    await countedThrough(org.orgId, addDays(monday, 6));
    at(addDays(monday, 7));
    await pass([org]);
    assert.deepEqual(await weeksOf(org), [monday]);
    assert.deepEqual(said(LOST, org), []);
  });

  it('waits for the uptime of the week, all of which has to be kept', async () => {
    const org = await newOrg({ counted: null });
    const nothing = async () => {
      await pass([org]);
      assert.equal(fake.requests.length, 0);
      assert.equal(await progressOf(org), undefined);
    };

    await nothing();
    await countedThrough(org.orgId, day(5));
    await nothing();
    await countedThrough(org.orgId, day(6));
    env.monitor.rollupRetentionDays = 6;
    await nothing();

    env.monitor.rollupRetentionDays = 7;
    await pass([org]);
    assert.deepEqual(await weeksOf(org), [day(0)]);
  });

  it('finishes a week in which nothing happened without a call', async () => {
    const org = await quietOrg();

    await pass([org]);

    assert.equal(fake.requests.length, 0);
    assert.deepEqual(await progressOf(org), {
      week: day(0),
      attempts: 0,
      next: null,
    });
    assert.equal(await workerCalls(monday), 0);
    await incidentIn(org.orgId, 'after all');
    await dropProgress(org);
    await pass([org]);
    assert.deepEqual(await weeksOf(org), [day(0)]);
  });

  it('finishes a week that is quiet after a try that failed', async () => {
    const org = await quietOrg();
    await setProgress(org, day(0), 1, iso(monday, '01:00:00.000'));

    await pass([org]);

    assert.equal(fake.requests.length, 0);
    assert.deepEqual(await progressOf(org), {
      week: day(0),
      attempts: 1,
      next: null,
    });
  });

  it('leaves a row of a later week as it is', async () => {
    const org = await newOrg();
    const later = iso(monday, '00:00:00.000');
    await setProgress(org, monday, 0, later);

    await pass([org]);

    assert.equal(fake.requests.length, 0);
    assert.deepEqual(await progressOf(org), {
      week: monday,
      attempts: 0,
      next: later,
    });
    await dropProgress(org);
    await pass([org]);
    assert.deepEqual(await weeksOf(org), [day(0)]);
  });
});

describe('the turn of the organizations', () => {
  /** Which of them have a row, so which a pass has visited. */
  async function visited(orgs: Org[]) {
    const found: boolean[] = [];
    for (const org of orgs) found.push((await progressOf(org)) !== undefined);
    return found;
  }
  const three = async () => [
    await quietOrg(),
    await quietOrg(),
    await quietOrg(),
  ];

  it('sends one call in each pass, the older organization first', async () => {
    const older = await newOrg();
    const newer = await newOrg();

    await pass([older, newer]);
    assert.deepEqual(await weeksOf(older), [day(0)]);
    assert.deepEqual(await weeksOf(newer), []);
    assert.equal(fake.requests.length, 1);

    await pass([older, newer]);
    assert.deepEqual(await weeksOf(newer), [day(0)]);
    assert.equal(fake.requests.length, 2);
  });

  it('sends one call in each pass, also where the provider fails', async () => {
    const older = await newOrg();
    const newer = await newOrg();
    fake.answer = () => {
      throw new LlmProviderError('network');
    };

    await pass([older, newer]);

    assert.equal(fake.requests.length, 1);
    assert.equal((await progressOf(older))?.attempts, 1);
    assert.equal(await progressOf(newer), undefined);
  });

  it('visits every organization once where it sends no call', async () => {
    const orgs = await three();
    let visits = 0;
    onReading = () => {
      visits += 1;
    };

    await pass(orgs);

    assert.deepEqual(await visited(orgs), [true, true, true]);
    assert.equal(visits, 3);
  });

  it('makes one visit where no time is left, and goes on from there', async () => {
    const orgs = await three();

    for (const expected of [
      [true, false, false],
      [true, true, false],
      [true, true, true],
    ]) {
      await pass(orgs, { budgetMs: 0 });
      assert.deepEqual(await visited(orgs), expected);
    }

    for (const org of orgs) await dropProgress(org);
    await pass(orgs, { budgetMs: 0 });
    assert.deepEqual(await visited(orgs), [true, false, false]);
  });

  it('begins no visit once 5 seconds have passed', async () => {
    const orgs = await three();
    let time = 0;
    const times = [4999.999, 5000];
    onReading = () => {
      time = times.shift() ?? time;
    };
    const measured = mock.method(performance, 'now', () => time);
    try {
      await pass(orgs);
    } finally {
      measured.mock.restore();
    }

    assert.deepEqual(await visited(orgs), [true, true, false]);
  });

  it('begins with the oldest where the one visited last is gone', async () => {
    const [a, b, c] = (await three()) as [Org, Org, Org];
    await pass([a, b, c], { budgetMs: 0 });
    await pass([a, b, c], { budgetMs: 0 });
    await dropProgress(a);
    await sql`delete from "organization" where "id" = ${b.orgId}`;

    await pass([a, c], { budgetMs: 0 });

    assert.deepEqual(await visited([a, c]), [true, false]);
  });

  it('begins no other visit once told to stop, and ends the one begun', async () => {
    const off = await newOrg();
    await switchDigest(off.orgId, null);
    const due = await newOrg();
    const stop = new AbortController();
    onReading = () => stop.abort();

    await pass([off, due], { signal: stop.signal });
    assert.equal(fake.requests.length, 0);

    onReading = () => {};
    const later = new AbortController();
    fake.answer = () => {
      later.abort();
      return ANSWER;
    };
    await pass([off, due], { signal: later.signal });
    assert.deepEqual(await weeksOf(due), [day(0)]);
  });

  it('makes one call between two passes at the same moment', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 0, iso(monday, '01:00:00.000'));
    await setWorkerCalls(monday, 0);
    const held = await holdTransaction(
      org.orgId,
      (tx) => tx`
        select 1 from ai_usage
        where scope = 'worker' and day = ${monday} for update
      `,
    );
    const passes = Promise.all([pass([org]), pass([org])]);
    try {
      await waitUntilWaiting(held.pid, 2, 'the two passes');
    } finally {
      await held.commit();
    }
    await passes;

    assert.equal(fake.requests.length, 1);
    assert.deepEqual(await progressOf(org), {
      week: day(0),
      attempts: 1,
      next: null,
    });
    assert.equal((await digests(org)).length, 1);
    assert.deepEqual(await aiCounts(monday, org), {
      person: 0,
      organization: 1,
      server: 1,
    });
    assert.equal(await workerCalls(monday), 1);
    assert.deepEqual(errorLines(), []);
  });
});

describe('the three tries', () => {
  const DOWN: [string, () => unknown][] = [
    [
      'fails',
      () => {
        throw new LlmProviderError('http-status', {
          status: 400,
          code: 'invalid_prompt',
        });
      },
    ],
    ['takes too long', () => new Promise(() => {})],
    ['answers nonsense', () => 'nonsense'],
    [
      'answers without a summary',
      () => ({ highlights: [], recommendedFollowUps: [], caveats: [] }),
    ],
  ];

  for (const [label, answer] of DOWN) {
    it(`are all there are where the provider ${label}: an hour, then a day later`, async () => {
      const org = await newOrg();
      const tuesday = addDays(monday, 1);
      fake.answer = answer;
      if (label === 'takes too long') env.ai.callTimeoutMs = 50;
      const visit = async (
        on: string,
        time: string,
        calls: number,
        attempts: number,
        next: string | null,
      ) => {
        at(on, time);
        await pass([org]);
        assert.equal(fake.requests.length, calls, `${on} ${time}`);
        assert.deepEqual(
          await progressOf(org),
          { week: day(0), attempts, next },
          `${on} ${time}`,
        );
      };
      const second = iso(monday, '02:00:00.000');
      const third = iso(tuesday, '02:00:00.000');

      await visit(monday, '01:00:00.000', 1, 1, second);
      await visit(monday, '01:59:59.999', 1, 1, second);
      assert.deepEqual(errorLines(), []);
      await visit(monday, '02:00:00.000', 2, 2, third);
      await visit(tuesday, '01:59:59.999', 2, 2, third);
      await visit(tuesday, '02:00:00.000', 3, 3, null);
      for (const n of [2, 3]) {
        await visit(addDays(monday, n), '02:00:00.000', 3, 3, null);
      }

      assert.deepEqual(said(GIVEN_UP, org), [{ level: 50, weekStart: day(0) }]);
      assert.equal(errorLines().length, 1);
      assert.deepEqual(said(PASS_FAILED, org), []);
      assert.deepEqual(await digests(org), []);
      assert.equal(await workerCalls(monday), 2);
      assert.equal(await workerCalls(tuesday), 1);
    });
  }

  it('end a week whose worker died during the third call, without a call', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 3, iso(monday, '01:00:00.001'));
    await pass([org]);
    assert.equal((await progressOf(org))?.next, iso(monday, '01:00:00.001'));

    at(monday, '01:00:00.001');
    await pass([org]);
    await pass([org]);

    assert.equal(fake.requests.length, 0);
    assert.deepEqual(await progressOf(org), {
      week: day(0),
      attempts: 3,
      next: null,
    });
    assert.deepEqual(said(GIVEN_UP, org), [{ level: 50, weekStart: day(0) }]);
  });

  for (const [label, fail] of [
    [
      'the week cannot be read',
      async () => {
        throw new Error('no week');
      },
    ],
    [
      'the prompt cannot be built',
      async () => ({
        incidents: { count: 1, list: [{ startedAt: new Date(Number.NaN) }] },
        maintenance: { count: 0, list: [] },
        services: { count: 0, list: [] },
        servicesWithoutFailedChecks: 0,
      }),
    ],
  ] as const) {
    it(`count a failure without a call, where ${label}`, async () => {
      const tuesday = addDays(monday, 1);
      const bad = await newOrg();
      const good = await newOrg();
      const history = repositories().weekHistoryRepository;
      await replaced(
        history,
        'find',
        (real) => async (tx, week) =>
          tx.orgId === bad.orgId ? ((await fail()) as never) : real(tx, week),
        async () => {
          await pass([bad, good]);
          assert.deepEqual(await weeksOf(good), [day(0)]);
          assert.equal(said(PASS_FAILED, bad).length, 1);
          assert.deepEqual(await progressOf(bad), {
            week: day(0),
            attempts: 1,
            next: iso(monday, '02:00:00.000'),
          });

          // Nothing is tried, so nothing fails.
          at(monday, '01:59:59.999');
          await pass([bad]);
          at(monday, '02:00:00.000');
          await assert.rejects(pass([bad]), {
            message: 'every organization failed (1)',
          });
          assert.deepEqual(await progressOf(bad), {
            week: day(0),
            attempts: 2,
            next: iso(tuesday, '02:00:00.000'),
          });

          at(tuesday, '01:59:59.999');
          await pass([bad]);
          at(tuesday, '02:00:00.000');
          await assert.rejects(pass([bad]));
        },
      );

      assert.deepEqual(await progressOf(bad), {
        week: day(0),
        attempts: 3,
        next: null,
      });
      assert.deepEqual(said(GIVEN_UP, bad), [{ level: 50, weekStart: day(0) }]);
      assert.equal(fake.requests.length, 1);
      assert.equal((await aiCounts(monday, bad)).organization, 0);
    });
  }

  for (const [way, failure, details] of [
    ['the prompt', 'http-status', { status: 400 }],
    ['the answer', 'finish-reason', { status: 200 }],
  ] as const) {
    for (const nth of [1, 2, 3]) {
      it(`end at once where the content filter refuses ${way}, on try ${nth}`, async () => {
        const org = await newOrg();
        if (nth > 1) {
          await setProgress(org, day(0), nth - 1, iso(monday, '01:00:00.000'));
        }
        fake.answer = () => {
          throw new LlmProviderError(failure, {
            ...details,
            code: 'content_filter',
          });
        };

        await pass([org]);
        at(addDays(monday, 2));
        await pass([org]);

        assert.equal(fake.requests.length, 1);
        assert.deepEqual(await progressOf(org), {
          week: day(0),
          attempts: nth,
          next: null,
        });
        assert.deepEqual(said(FILTERED, org), [
          { level: 50, weekStart: day(0) },
        ]);
        assert.equal(errorLines().length, 1);
      });
    }
  }

  for (const [label, breaks] of [
    [
      'the digest cannot be stored',
      (run: () => Promise<void>) =>
        replaced(
          repositories().aiDraftRepository,
          'insert',
          () => async () => {
            throw new Error('not stored');
          },
          run,
        ),
    ],
    [
      'finishing the week fails',
      (run: () => Promise<void>) =>
        replaced(
          repositories().aiDigestProgressRepository,
          'finish',
          () => async () => {
            throw new Error('not finished');
          },
          run,
        ),
    ],
  ] as const) {
    it(`store neither the digest nor its week where ${label}`, async () => {
      const org = await newOrg();
      const behind = await newOrg();

      await breaks(() => pass([org, behind]));
      await app.eventBus.drain();

      // The call was sent, so the pass ended with it.
      assert.equal(fake.requests.length, 1);
      assert.equal(await progressOf(behind), undefined);
      assert.deepEqual(await digests(org), []);
      assert.deepEqual(await progressOf(org), {
        week: day(0),
        attempts: 1,
        next: iso(monday, '02:00:00.000'),
      });
      assert.deepEqual(said(NOT_STORED, org), [
        { level: 50, weekStart: day(0) },
      ]);
      assert.deepEqual(
        announced.filter((one) => one.orgId === org.orgId),
        [],
      );

      at(monday, '02:00:00.000');
      await pass([org]);
      assert.deepEqual(await weeksOf(org), [day(0)]);
      assert.equal((await progressOf(org))?.next, null);
    });
  }

  it('end after a third try whose digest cannot be stored', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 2, iso(monday, '01:00:00.000'));

    await replaced(
      repositories().aiDraftRepository,
      'insert',
      () => async () => {
        throw new Error('not stored');
      },
      () => pass([org]),
    );

    assert.equal((await progressOf(org))?.next, null);
    assert.equal(said(NOT_STORED, org).length, 1);
    assert.equal(said(GIVEN_UP, org).length, 1);
  });

  for (const [label, week, attempts, finished] of [
    ['finished the week', 0, 1, true],
    ['tried it again', 0, 2, false],
    ['taken up the next week', 1, 1, false],
  ] as const) {
    it(`store no digest where another worker has ${label} during the call`, async () => {
      const org = await newOrg();
      const theirs = {
        week: week ? monday : day(0),
        attempts,
        next: finished ? null : iso(addDays(monday, 9), '12:00:00.000'),
      };
      fake.answer = async () => {
        await setProgress(org, theirs.week, theirs.attempts, theirs.next);
        return ANSWER;
      };

      await pass([org]);
      await app.eventBus.drain();

      assert.deepEqual(await digests(org), []);
      assert.deepEqual(await progressOf(org), theirs);
      assert.equal(said(NOT_STORED, org).length, 1);
      assert.deepEqual(
        announced.filter((one) => one.orgId === org.orgId),
        [],
      );
    });
  }

  /** What a visit's first look saw, though the row has changed since. */
  const stale = (seen: DigestProgress | undefined, run: () => Promise<void>) =>
    replaced(
      repositories().aiDigestProgressRepository,
      'find',
      () => async () => seen,
      run,
    );

  // What another pass has made of the row: its week, 0 for the same and 1 for
  // the next, its tries, and whether it is open. `seen` is the number of tries
  // at the first look, or undefined where there was no row yet.
  for (const [label, seen, real] of [
    ['has just made the try', 0, [0, 1, true]],
    ['is at its third call', 2, [0, 3, true]],
    ['has finished it', 0, [0, 0, false]],
    ['has given it up', 3, [0, 3, false]],
    ['has taken up the next week', 0, [1, 0, true]],
    ['has finished it, before the row was seen', undefined, [0, 1, false]],
    ['has a later week, before the row was seen', undefined, [1, 0, true]],
  ] as const) {
    it(`send and count nothing where another pass ${label}`, async () => {
      const org = await newOrg();
      const [later, attempts, open] = real;
      const theirs = {
        week: later ? monday : day(0),
        attempts,
        next: open ? iso(monday, '01:00:00.000') : null,
      };
      await setProgress(org, theirs.week, theirs.attempts, theirs.next);
      const first =
        seen === undefined
          ? undefined
          : { weekStart: day(0), attempts: seen, nextAttemptAt: clock.now() };

      await stale(first, () => pass([org]));

      assert.equal(fake.requests.length, 0);
      assert.deepEqual(await progressOf(org), theirs);
      assert.equal(await workerCalls(monday), 0);
      assert.equal((await aiCounts(monday, org)).organization, 0);
      assert.deepEqual(errorLines(), []);
    });
  }

  it('leave the week open where this pass fails while another makes the third call', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 2, iso(monday, '01:00:00.000'));
    const theirs = {
      week: day(0),
      attempts: 3,
      next: iso(monday, '02:00:00.000'),
    };

    await replaced(
      repositories().weekHistoryRepository,
      'find',
      () => async () => {
        await setProgress(org, theirs.week, theirs.attempts, theirs.next);
        throw new Error('no week');
      },
      async () => {
        await assert.rejects(pass([org]));
      },
    );

    assert.deepEqual(await progressOf(org), theirs);
    assert.deepEqual(said(GIVEN_UP, org), []);
  });

  it('judge a lost week by the row as it is taken up, not as it was first seen', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 1, null);
    await countedThrough(org.orgId, addDays(monday, 6));
    at(addDays(monday, 7));

    await stale(
      { weekStart: day(0), attempts: 1, nextAttemptAt: clock.now() },
      () => pass([org]),
    );

    assert.deepEqual(said(LOST, org), []);
    assert.deepEqual(await weeksOf(org), [monday]);
  });

  it('judge a lost week by the row that another worker is just finishing', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 1, iso(monday, '01:00:00.000'));
    await countedThrough(org.orgId, addDays(monday, 6));
    at(addDays(monday, 7));
    const held = await holdTransaction(
      org.orgId,
      (tx) => tx`update ai_digest_progress set next_attempt_at = null`,
    );
    const passed = pass([org]);
    try {
      await waitUntilWaiting(held.pid, 1, 'the pass');
    } finally {
      await held.commit();
    }
    await passed;

    assert.deepEqual(said(LOST, org), []);
    assert.deepEqual(await weeksOf(org), [monday]);
  });

  it('are not used where AI is switched off before the call', async () => {
    const org = await newOrg();
    const history = repositories().weekHistoryRepository;

    await replaced(
      history,
      'find',
      (real) => async (tx, week) => {
        await switchDigest(org.orgId, null);
        return real(tx, week);
      },
      () => pass([org]),
    );

    assert.equal(fake.requests.length, 0);
    assert.equal((await progressOf(org))?.attempts, 0);
    assert.equal(await workerCalls(monday), 0);
    assert.deepEqual(said(PASS_FAILED, org), []);
    await switchDigest(org.orgId, iso(day(-30), '12:00:00.000'));
    await pass([org]);
    assert.deepEqual(await weeksOf(org), [day(0)]);
  });

  it('leave no trace of an organization deleted during the call', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 2, iso(monday, '01:00:00.000'));
    fake.answer = async () => {
      await sql`delete from "organization" where "id" = ${org.orgId}`;
      return ANSWER;
    };

    await pass([org]);

    assert.equal(fake.requests.length, 1);
    assert.deepEqual(await digests(org), []);
    assert.deepEqual(errorLines(), []);
  });
});

describe('the limits', () => {
  for (const [scope, fill] of [
    ['organization', (org: Org) => setAiCount(monday, 'organization', org, 40)],
    ['server', (org: Org) => setAiCount(monday, 'server', org, 100)],
    ['worker', () => setWorkerCalls(monday, 50)],
  ] as const) {
    it(`of the ${scope} refuses the call and no visit, until the next day`, async () => {
      const limited = await newOrg();
      // Only the organization's own limit leaves another one its call.
      const next = scope === 'organization' ? await newOrg() : await quietOrg();
      await fill(limited);
      const counts = async () => [
        await aiCounts(monday, limited),
        await workerCalls(monday),
      ];

      await pass([limited, next]);
      assert.equal((await progressOf(next))?.next, null);
      const afterwards = await counts();
      await pass([limited, next]);
      await pass([limited, next]);

      assert.deepEqual(await counts(), afterwards);
      assert.equal(fake.requests.length, scope === 'organization' ? 1 : 0);
      assert.deepEqual(await progressOf(limited), {
        week: day(0),
        attempts: 0,
        next: iso(monday, '01:00:00.000'),
      });
      assert.deepEqual(said(PASS_FAILED, limited), []);

      at(addDays(monday, 1));
      await pass([limited]);
      assert.deepEqual(await weeksOf(limited), [day(0)]);
    });
  }

  for (const [total, share] of [
    [100, 50],
    [5, 3],
    [1, 1],
  ] as const) {
    it(`leave the worker ${share} of ${total} calls`, async () => {
      env.ai.dailyCalls.total = total;
      const first = await newOrg();
      const second = await newOrg();
      await setWorkerCalls(monday, share - 1);

      await pass([first, second]);
      await pass([first, second]);

      assert.equal(fake.requests.length, 1);
      assert.deepEqual(await weeksOf(first), [day(0)]);
      assert.equal(await workerCalls(monday), share);
    });
  }

  it("count the worker's calls and people's apart", async () => {
    const org = await newOrg();
    await setWorkerCalls(monday, 50);
    const asked = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/weekly-digest-drafts',
      headers: { cookie: org.cookie, origin: TEST_ORIGIN },
      payload: {},
    });
    assert.equal(asked.statusCode, 201, asked.body);

    await setWorkerCalls(monday, 0);
    await setAiCount(monday, 'server', org, 50);
    await pass([org]);
    assert.equal((await digests(org)).length, 2);
  });
});

describe('a week that ended without its digest', () => {
  const rows = [
    ['of that week, not finished', 0, true, true],
    ['of the week before it, not finished', -7, true, true],
    ['of the week before it, finished', -7, false, true],
    ['of that week, finished', 0, false, false],
    ['missing', null, false, false],
  ] as const;

  for (const [label, from, open, warns] of rows) {
    it(`is ${warns ? '' : 'not '}warned of once where the row is ${label}`, async () => {
      const org = await newOrg();
      if (from !== null) {
        await setProgress(
          org,
          day(from),
          1,
          open ? iso(monday, '01:00:00.000') : null,
        );
      }
      await countedThrough(org.orgId, addDays(monday, 6));
      at(addDays(monday, 7));

      await pass([org]);
      await pass([org]);

      assert.deepEqual(
        said(LOST, org),
        warns ? [{ level: 40, weekStart: day(0) }] : [],
      );
      assert.deepEqual(await weeksOf(org), [monday]);
    });
  }

  it('is warned of once, though a limit refuses the call of the new week', async () => {
    const org = await newOrg();
    await setProgress(org, day(0), 1, iso(monday, '01:00:00.000'));
    await countedThrough(org.orgId, addDays(monday, 6));
    const next = addDays(monday, 7);
    at(next);
    await setAiCount(next, 'organization', org, 40);

    await pass([org]);
    await pass([org]);

    assert.equal(said(LOST, org).length, 1);
    assert.equal(fake.requests.length, 0);
  });
});

describe('what goes wrong', () => {
  it('fails the pass only where no call was sent and every visit failed', async () => {
    const good = await newOrg();
    const quiet = await quietOrg();
    const down = await newOrg();

    await pass([BAD_ORG, good]);
    assert.deepEqual(await weeksOf(good), [day(0)]);
    const [line] = logs.entries().filter((entry) => entry.msg === PASS_FAILED);
    assert.equal(line?.orgId, BAD_ORG);
    assert.equal(line?.level, 50);
    assert.ok(line?.err?.stack);

    for (const ids of [[BAD_ORG], [BAD_ORG, `${BAD_ORG} too`]]) {
      await assert.rejects(pass(ids), (error: Error) => {
        assert.equal(
          error.message,
          `every organization failed (${ids.length})`,
        );
        assert.equal(error.cause, undefined);
        return true;
      });
    }
    await pass([BAD_ORG, quiet]);
    fake.answer = () => {
      throw new LlmProviderError('network');
    };
    await pass([BAD_ORG, down]);
    assert.equal(fake.requests.length, 2);
  });

  it('makes no AI call for the draft incident a monitor opens', async () => {
    const org = await newOrg({ incident: false });
    const serviceId = await createService(app, org.cookie);
    const monitorId = await createMonitor(app, org.cookie, serviceId);

    const incidentId = await app.commandBus.execute(
      createDraftFromMonitorCommand({
        orgId: org.orgId,
        monitorId,
        serviceId,
        monitorName: 'made up',
        failureEpisode: 1,
      }),
    );
    assert.ok(incidentId);
    await app.eventBus.drain();
    // Nor is the draft a reason to write about the week.
    await pass([org]);

    assert.equal(fake.requests.length, 0);
    assert.equal(await workerCalls(monday), 0);
  });

  it('writes no digest on a server without AI', async () => {
    const org = await newOrg();
    const { cradle } = bare.diContainer;
    const reads = [
      mock.method(cradle.aiSettingsRepository, 'find'),
      mock.method(cradle.aiDigestProgressRepository, 'find'),
      mock.method(cradle.weekHistoryRepository, 'refreshedThrough'),
    ];

    try {
      await runAiPass(bare, bare.log, { orgIds: [org.orgId] });
      assert.deepEqual(
        reads.map((read) => read.mock.callCount()),
        [0, 0, 0],
      );
    } finally {
      for (const read of reads) read.mock.restore();
    }

    assert.equal(await progressOf(org), undefined);
    await pass([org]);
    assert.deepEqual(await weeksOf(org), [day(0)]);
  });
});

describe('the retention beside the digest', () => {
  const PRUNE_FAILED = 'AI draft prune failed for organization';

  /** A digest that nobody used, older than the setting, of `week`. */
  const oldDigest = ({ orgId }: Org, week = day(-70)) =>
    insertAiDraft(orgId, {
      kind: 'weekly_digest',
      week_start: week,
      created_at: sql`now() - 91 * interval '24 hours'`,
    });

  /** Every deletion of this organization's drafts fails. */
  function failDeletion({ orgId }: Org) {
    const { aiDraftRepository } = app.diContainer.cradle;
    const { deleteUnused } = aiDraftRepository;
    return mock.method(
      aiDraftRepository,
      'deleteUnused',
      async (...args: Parameters<typeof deleteUnused>) => {
        if (args[0].orgId === orgId) throw new Error('made up');
        return deleteUnused(...args);
      },
    );
  }

  it('deletes old drafts and writes the digest in one visit', async () => {
    const org = await newOrg();
    await oldDigest(org);

    await pass([org]);

    assert.deepEqual(await weeksOf(org), [day(0)]);
  });

  it('writes the digest where the deletion fails, there and in the next organization', async () => {
    const failing = await newOrg();
    const next = await newOrg();
    await oldDigest(failing);
    await oldDigest(next);
    const failed = failDeletion(failing);
    try {
      await pass([failing, next]);
      assert.deepEqual(await weeksOf(failing), [day(-70), day(0)]);
      assert.deepEqual(await weeksOf(next), [day(-70)]);

      await pass([failing, next]);
      assert.deepEqual(await weeksOf(next), [day(0)]);
    } finally {
      failed.mock.restore();
    }
    assert.deepEqual(
      said(PRUNE_FAILED, failing).map(({ level }) => level),
      [50],
    );
  });

  it('deletes old drafts where the digest fails', async () => {
    const org = await newOrg();
    await oldDigest(org);
    const reading = mock.method(
      app.diContainer.cradle.weekHistoryRepository,
      'find',
      async () => {
        throw new Error('made up');
      },
    );
    try {
      await assert.rejects(pass([org]), {
        message: 'every organization failed (1)',
      });
    } finally {
      reading.mock.restore();
    }

    assert.deepEqual(await weeksOf(org), []);
    assert.equal(said(PASS_FAILED, org).length, 1);
    assert.equal(fake.requests.length, 0);
  });

  it('does not write a deleted digest again', async () => {
    const org = await newOrg();
    await oldDigest(org, day(0));
    await setProgress(org, day(0), 1, null);

    await pass([org]);

    assert.deepEqual(await weeksOf(org), []);
    assert.equal(fake.requests.length, 0);
  });
});

describe('two organizations', () => {
  it('see and change only their own rows and drafts', async () => {
    const a = await newOrg();
    const b = await newOrg();

    await pass([a, b]);
    await pass([a, b]);

    for (const [own, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const [digest] = await digests(own);
      assert.deepEqual(
        (digest?.content.incidents as { title: string }[]).map((i) => i.title),
        [own.title],
      );
      const sent = fake.requests.filter((request) =>
        request.messages[1]?.content.includes(own.title),
      );
      assert.equal(sent.length, 1);
      assert.ok(!sent[0]?.messages[1]?.content.includes(other.title));
      await withTenantTransaction(own.orgId, async ({ sql: tx }) => {
        const seen = await tx`select org_id from ai_digest_progress`;
        assert.deepEqual([...seen], [{ org_id: own.orgId }]);
        const changed = await tx`
          update ai_digest_progress set attempts = 9
          where org_id = ${other.orgId} returning 1
        `;
        assert.equal(changed.length, 0);
      });
      await assert.rejects(
        withTenantTransaction(
          own.orgId,
          ({ sql: tx }) => tx`
            insert into ai_digest_progress (org_id, week_start, attempts)
            values (${other.orgId}, ${day(0)}, 0)
          `,
        ),
        { code: '42501' },
      );
    }
    assert.deepEqual([...(await sql`select 1 from ai_digest_progress`)], []);
  });

  it("has DOMAIN's table, with row security forced", async () => {
    const columns = await sql`
      select column_name, data_type, is_nullable
      from information_schema.columns
      where table_name = 'ai_digest_progress' order by ordinal_position
    `;
    assert.deepEqual(
      columns.map((c) => [c.column_name, c.data_type, c.is_nullable]),
      [
        ['org_id', 'text', 'NO'],
        ['week_start', 'date', 'NO'],
        ['attempts', 'integer', 'NO'],
        ['next_attempt_at', 'timestamp with time zone', 'YES'],
        ['updated_at', 'timestamp with time zone', 'NO'],
      ],
    );
    const keys = await sql<{ definition: string }[]>`
      select pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid = 'ai_digest_progress'::regclass order by contype
    `;
    assert.deepEqual(
      keys.map((key) => key.definition),
      [
        'FOREIGN KEY (org_id) REFERENCES organization(id) ON DELETE CASCADE',
        'PRIMARY KEY (org_id)',
      ],
    );
    const [rls] = await sql`
      select relrowsecurity, relforcerowsecurity from pg_class
      where oid = 'ai_digest_progress'::regclass
    `;
    assert.deepEqual(
      { ...rls },
      { relrowsecurity: true, relforcerowsecurity: true },
    );
  });
});
