import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { asValue } from 'awilix';
import type { FastifyInstance } from 'fastify';
import { env } from '@/config';
import type { AiCallRequest } from '@/modules/ai/application/ai-call-gate.service';
import {
  AiCallMistakeError,
  AiContentFilteredError,
  AiLimitReachedError,
  AiNotSwitchedOnError,
  AiUnavailableError,
} from '@/modules/ai/domain/ai.errors';
import {
  type LlmFailure,
  LlmProviderError,
  type LlmProviderPort,
} from '@/modules/ai/domain/llm-provider.port';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import {
  type TenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';
import {
  type AiCaller,
  type AiScope,
  aiCounts,
  aiScopeId,
  deleteAiCounts,
  AI_LIMITS as LIMITS,
  NO_AI_CALLS as NONE,
  ONE_AI_CALL as ONE,
  AI_SCOPES as SCOPES,
  setAiCount,
  setWorkerCalls,
  switchAi,
  workerCalls,
} from '@/shared/testing/ai';
import { testClock } from '@/shared/testing/clock';
import { gql } from '@/shared/testing/graphql';
import { FakeLlmProvider } from '@/shared/testing/llm';
import { holdTransaction, waitUntilWaiting } from '@/shared/testing/locks';
import { captureLogs, type LogEntry } from '@/shared/testing/logs';
import { addMember, signUpWithOrg } from '@/shared/testing/tenant';
import { watchTransactions } from '@/shared/testing/transactions';

/**
 * Story 7.3: one gate for every AI call, with the gate from the container and a
 * fake provider. The routes and fields that reach it exist only in the apps of
 * this file.
 */

const tag = `aigate-${randomBytes(4).toString('hex')}`;
const UNAVAILABLE = 'AI assistance is not available';
const NOT_ON = 'AI assistance is not switched on for this organization.';
const LIMIT_TEXTS = {
  person:
    'Your daily limit of AI calls (20) is reached. It ends at midnight UTC.',
  organization:
    "This organization's daily limit of AI calls (40) is reached. It ends at midnight UTC.",
  server:
    "This server's daily limit of AI calls (100) is reached. It ends at midnight UTC.",
};

const clock = testClock();
const logs = captureLogs();
const fake = new FakeLlmProvider(() => 'the answer');
const usual = fake.answer;
/** How often the gate has asked for the time. */
let clockReads = 0;
const userIds: string[] = [];
const orgIds: string[] = [];
// With `foundry` even where it is unset, so that putting `ai` back unsets it.
const ai = { foundry: undefined, ...env.ai };

/** What the probes hand to the gate, over what `call` fills in. */
type Probe = Partial<AiCallRequest<unknown>> & {
  orgId: string;
  userId: string;
  inside?: boolean;
};

const gateOf = (app: FastifyInstance) =>
  app.diContainer.cradle.aiCallGateService;

function call(app: FastifyInstance, { inside, ...probe }: Probe) {
  const send = () =>
    gateOf(app).call({
      purpose: 'incident-copilot',
      messages: [{ role: 'user', content: 'made up' }],
      output: { name: 'anything', schema: {}, parse: (value) => value },
      maxOutputTokens: 100,
      ...probe,
    });
  return inside ? withTenantTransaction(probe.orgId, send) : send();
}

/** An app with a REST route and a GraphQL field that call the gate. */
async function makeApp(provider: LlmProviderPort | undefined, log = logs) {
  const app = await buildApp({
    logger: { level: 'trace', stream: log.stream },
  });
  app.diContainer.register({
    clock: asValue(() => {
      clockReads += 1;
      return clock.now();
    }),
    ...(provider ? { llmProvider: asValue(provider) } : {}),
  });
  app.post('/probe', (request) => call(app, request.body as Probe));
  app.graphql.extendSchema(
    'extend type Query { aiProbe(input: String!): Int }',
  );
  app.graphql.defineResolvers({
    Query: {
      aiProbe: async (_: unknown, { input }: { input: string }) => {
        await call(app, JSON.parse(input));
        return 1;
      },
    },
  });
  await app.ready();
  return app;
}

let app: FastifyInstance;
/** Holds the unavailable provider, as a server without AI does. */
let bare: FastifyInstance;
const bareLogs = captureLogs();

async function newOperator() {
  const label = `${tag}-${randomBytes(4).toString('hex')}`;
  const operator = await signUpWithOrg(app, label);
  userIds.push(operator.userId);
  orgIds.push(operator.orgId);
  return { ...operator, email: `${label}@example.test` };
}

/** An operator whose organization has switched AI on. */
async function newCaller() {
  const operator = await newOperator();
  await switchAi(operator.orgId, true);
  return operator;
}

const counts = (caller: AiCaller) => aiCounts(clock.day(), caller);

const setCount = (scope: AiScope, caller: AiCaller, calls: number) =>
  setAiCount(clock.day(), scope, caller, calls);

/** The same call over REST and over GraphQL, as each answers it. */
async function overBoth(
  on: FastifyInstance,
  operator: AiCaller & { cookie: string },
  probe: Partial<Probe> = {},
) {
  const input = { orgId: operator.orgId, userId: operator.userId, ...probe };
  const [restId, gqlId] = [0, 1].map(
    () => `rid-${randomBytes(6).toString('hex')}`,
  );
  const rest = await on.inject({
    method: 'POST',
    url: '/probe',
    headers: { 'request-id': restId },
    payload: input,
  });
  // With a session, so that no anonymous rate limit answers instead.
  const graphql = await gql(
    on,
    'query ($input: String!) { aiProbe(input: $input) }',
    {
      cookie: operator.cookie,
      headers: { 'request-id': gqlId },
      variables: { input: JSON.stringify(input) },
    },
  );
  return { rest, graphql, ids: [restId, gqlId] };
}

async function expectBoth(
  on: FastifyInstance,
  operator: AiCaller & { cookie: string },
  status: number,
  message: string,
  probe: Partial<Probe> = {},
  retryAfter?: string,
) {
  const { rest, graphql, ids } = await overBoth(on, operator, probe);
  assert.equal(rest.statusCode, status, rest.body);
  assert.equal(JSON.parse(rest.body).message, message);
  assert.equal(rest.headers['retry-after'], retryAfter);
  assert.equal(graphql.body.errors?.[0]?.message, message);
  return ids;
}

/** The request's own line about its failure, for each of the two surfaces. */
function failureLines(entries: LogEntry[], ids: string[], msg: string) {
  return ids.map((id) => {
    const lines = entries.filter(
      (entry) => entry.correlationId === id && entry.msg === msg,
    );
    assert.equal(lines.length, 1, `${id}: ${JSON.stringify(lines)}`);
    return lines[0] as LogEntry;
  });
}

/** The gate's lines since `from`, without what differs from run to run. */
function callLines(from: number) {
  return logs
    .entries()
    .slice(from)
    .filter((entry) => entry.msg === 'AI call')
    .map(({ time, pid, hostname, durationMs, ...line }) => {
      assert.ok(Number.isInteger(durationMs) && (durationMs as number) >= 0);
      return line;
    });
}

before(async () => {
  app = await makeApp(fake);
  bare = await makeApp(undefined, bareLogs);
});

beforeEach(() => {
  clock.nextDay();
  fake.requests.length = 0;
  fake.answer = usual;
  fake.usage = undefined;
  fake.providerRequestId = undefined;
  Object.assign(env.ai, ai, {
    dailyCalls: { perPerson: 20, perOrganization: 40, total: 100 },
  });
});

after(async () => {
  Object.assign(env.ai, ai);
  try {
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

describe('what the counting rests on', () => {
  it('is a table that takes the four scopes and no other', async () => {
    const add = (scope: string) => sql`
      insert into ai_usage (scope, scope_id, day, calls)
      values (${scope}, ${tag}, ${clock.day()}, 1)
    `;
    for (const scope of ['person', 'worker', 'organization', 'server']) {
      await add(scope);
    }
    await assert.rejects(add('team'), { code: '23514' });
  });

  it('is the real time in an app whose clock no test replaced', async () => {
    const plain = await buildApp({ logger: false });
    try {
      const { clock: real } = plain.diContainer.cradle;
      assert.ok(Math.abs(real().getTime() - Date.now()) < 60_000);
    } finally {
      await plain.close();
    }
  });
});

describe('a call below all limits', () => {
  it('is counted and committed, then sent once, and returns the answer', async () => {
    const caller = await newCaller();
    fake.usage = { inputTokens: 11, outputTokens: 22 };
    fake.providerRequestId = 'request-1';
    const watch = await watchTransactions(caller.orgId);
    const atSend: unknown[] = [];
    fake.answer = async () => {
      const open = watch.anyOpen();
      atSend.push({ open, counts: await counts(caller) });
      return 'the answer';
    };

    try {
      assert.deepEqual(await call(app, caller), {
        value: 'the answer',
        usage: { inputTokens: 11, outputTokens: 22 },
        providerRequestId: 'request-1',
      });
    } finally {
      watch.restore();
    }

    assert.deepEqual(atSend, [{ open: false, counts: ONE }]);
    assert.equal(fake.requests.length, 1);
    await call(app, caller);
    assert.deepEqual(await counts(caller), {
      person: 2,
      organization: 2,
      server: 2,
    });
  });

  it('reads the clock once', async () => {
    const caller = await newCaller();
    const before = clockReads;
    await call(app, caller);
    assert.equal(clockReads - before, 1);
  });

  it('counts on the day of the clock, whatever the request says', async () => {
    const caller = await newCaller();
    const day = '2000-01-01';
    const response = await app.inject({
      method: 'POST',
      url: '/probe',
      payload: { orgId: caller.orgId, userId: caller.userId, day },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(await counts(caller), ONE);
    const [row] = await sql`
      select 1 from ai_usage where scope_id = ${caller.userId} and day = ${day}
    `;
    assert.equal(row, undefined);
  });

  it('sends no email address or secret, as plain text or inside JSON', async () => {
    const caller = await newCaller();
    const secrets: [string, string][] = [
      ['mail bob@example.com', 'bob@example.com'],
      ['mail bob%40example.com', 'bob%40'],
      ['postgres://app:hunter2@db:5432/x', 'hunter2'],
      ['Authorization: Token abc123', 'abc123'],
      ['Cookie: sid=q1w2e3', 'q1w2e3'],
      ['Bearer made-up-token', 'made-up-token'],
      ['password: swordfish', 'swordfish'],
      ['api_key=k-1234', 'k-1234'],
      ['AKIAIOSFODNN7EXAMPLE', 'AKIA'],
      [
        '-----BEGIN PRIVATE KEY-----\nMIIEowAAK\n-----END PRIVATE KEY-----',
        'MIIEow',
      ],
      ['ef95e4aebbdf0e6e1e9d023abe05eb7cbd744c93', 'ef95e4ae'],
    ];
    const plain = secrets.map(([text]) => text).join('\n');

    await call(app, {
      ...caller,
      messages: [
        { role: 'system', content: plain },
        {
          role: 'user',
          content: JSON.stringify(secrets.map(([text]) => text)),
        },
      ],
    });

    const sent = fake.requests[0]?.messages ?? [];
    assert.deepEqual(
      sent.map((message) => message.role),
      ['system', 'user'],
    );
    for (const { content } of sent) {
      for (const [, secret] of secrets) {
        assert.ok(!content.includes(secret), `${secret} in ${content}`);
      }
      assert.match(content, /\[email removed\]/);
      assert.match(content, /\[login removed\]/);
      assert.match(content, /\[secret removed\]/);
    }
    assert.equal(JSON.parse(sent[1]?.content ?? '').length, secrets.length);
  });
});

describe('a call that is refused', () => {
  it('answers 503 on a server without AI, in one info line without a stack', async () => {
    const caller = await newCaller();

    await assert.rejects(call(bare, caller), AiUnavailableError);
    const ids = await expectBoth(bare, caller, 503, UNAVAILABLE);

    for (const line of failureLines(bareLogs.entries(), ids, UNAVAILABLE)) {
      assert.equal(line.level, 30);
      assert.equal(line.statusCode, 503);
      assert.equal(line.err, undefined);
    }
    assert.ok(
      bareLogs.entries().every((entry) => entry.level < 50),
      bareLogs.lines.join(''),
    );
    assert.deepEqual(await counts(caller), NONE);
  });

  it('answers 409 where AI was never switched on, or has been switched off', async () => {
    const operator = await newOperator();
    await assert.rejects(call(app, operator), AiNotSwitchedOnError);
    await expectBoth(app, operator, 409, NOT_ON);
    assert.deepEqual(await counts(operator), NONE);
    assert.equal(fake.requests.length, 0);

    await switchAi(operator.orgId, true);
    await call(app, operator);
    await switchAi(operator.orgId, false);
    await assert.rejects(call(app, operator), AiNotSwitchedOnError);
    assert.deepEqual(await counts(operator), ONE);
    assert.equal(fake.requests.length, 1);
  });

  for (const scope of SCOPES) {
    it(`answers 429 at the ${scope}'s limit until the next UTC day, counting nothing`, async () => {
      const caller = await newCaller();
      clock.at('23:59:30.000');
      for (const other of SCOPES) await setCount(other, caller, 5);
      await setCount(scope, caller, LIMITS[scope]);
      const before = await counts(caller);
      const refused = (seconds: number) => (error: unknown) => {
        assert.ok(error instanceof AiLimitReachedError, String(error));
        assert.equal(error.message, LIMIT_TEXTS[scope]);
        assert.equal(error.retryAfterSeconds, seconds);
        return true;
      };

      await assert.rejects(call(app, caller), refused(30));
      clock.at('23:59:59.500');
      await assert.rejects(call(app, caller), refused(1));
      clock.at('00:00:00.000');
      await setCount(scope, caller, LIMITS[scope]);
      await assert.rejects(call(app, caller), refused(86_400));
      clock.at('23:59:30.000');
      // The seconds from 23:59:30 to midnight.
      await expectBoth(app, caller, 429, LIMIT_TEXTS[scope], {}, '30');
      assert.deepEqual(await counts(caller), before);
      assert.equal(fake.requests.length, 0);

      clock.nextDay();
      await call(app, caller);
      assert.deepEqual(await counts(caller), ONE);
    });
  }

  it('names the first limit reached', async () => {
    const caller = await newCaller();
    for (const scope of SCOPES) await setCount(scope, caller, LIMITS[scope]);
    await assert.rejects(call(app, caller), { message: LIMIT_TEXTS.person });
    await setCount('person', caller, 0);
    await assert.rejects(call(app, caller), {
      message: LIMIT_TEXTS.organization,
    });
  });

  it('takes the limits from the settings at each call', async () => {
    const caller = await newCaller();
    env.ai.dailyCalls = { perPerson: 1, perOrganization: 40, total: 100 };
    await call(app, caller);
    await assert.rejects(call(app, caller), {
      message:
        'Your daily limit of AI calls (1) is reached. It ends at midnight UTC.',
    });
  });
});

describe('several calls for the last place', () => {
  const RACES: [AiScope, () => Promise<AiCaller[]>][] = [
    [
      'person',
      async () => {
        const caller = await newCaller();
        return [caller, caller, caller];
      },
    ],
    [
      'organization',
      async () => {
        const owner = await newCaller();
        const members = [await newOperator(), await newOperator()];
        for (const member of members) await addMember(app, owner, member);
        return [owner, ...members].map(({ userId }) => ({
          orgId: owner.orgId,
          userId,
        }));
      },
    ],
    [
      'server',
      async () => [await newCaller(), await newCaller(), await newCaller()],
    ],
  ];

  for (const [scope, callers] of RACES) {
    it(`sends exactly one of them at the ${scope}'s limit`, async () => {
      const three = await callers();
      const first = three[0] as AiCaller;
      await setCount(scope, first, LIMITS[scope] - 1);
      const held = await holdTransaction(
        first.orgId,
        (tx) => tx`
          select 1 from ai_usage
          where scope = ${scope} and scope_id = ${aiScopeId(scope, first)}
            and day = ${clock.day()}
          for update
        `,
      );
      const calls = Promise.allSettled(three.map((one) => call(app, one)));
      try {
        await waitUntilWaiting(held.pid, 3, `the three calls for the ${scope}`);
      } finally {
        await held.commit();
      }
      const outcomes = await calls;

      assert.equal(fake.requests.length, 1);
      const refused = outcomes.flatMap((outcome) =>
        outcome.status === 'rejected' ? [outcome.reason] : [],
      );
      assert.equal(refused.length, 2);
      for (const reason of refused) {
        assert.ok(reason instanceof AiLimitReachedError, String(reason));
        assert.equal(reason.message, LIMIT_TEXTS[scope]);
      }
      // Each distinct person, organization and server, with what was there.
      const sum = async (of: AiScope) => {
        const ids = [...new Set(three.map((one) => aiScopeId(of, one)))];
        const [{ calls: total }] = await sql<{ calls: number }[]>`
          select coalesce(sum(calls), 0)::int as calls from ai_usage
          where scope = ${of} and scope_id in ${sql(ids)} and day = ${clock.day()}
        `;
        return total;
      };
      for (const of of SCOPES) {
        const expected = of === scope ? LIMITS[of] : 1;
        assert.equal(await sum(of), expected, of);
      }
    });
  }
});

describe('a request only a mistake of ours could make', () => {
  const user = (content: string) => ({ role: 'user' as const, content });

  it('sends a prompt of 40,000 bytes after cleaning', async () => {
    const caller = await newCaller();
    await call(app, { ...caller, messages: [user('a'.repeat(40_000))] });
    // Over the size as given, under it once the password is gone.
    const long = `${'a '.repeat(19_980)}password: ${'x'.repeat(100)}`;
    await call(app, { ...caller, messages: [user(long)] });
    assert.equal(fake.requests.length, 2);
  });

  it('sends an answer size of 8,000', async () => {
    const caller = await newCaller();
    await call(app, { ...caller, maxOutputTokens: 8_000 });
    assert.equal(fake.requests[0]?.maxOutputTokens, 8_000);
  });

  async function expectMistake(probe: Partial<Probe>, logged: RegExp) {
    const caller = await newCaller();
    await assert.rejects(
      call(app, { ...caller, ...probe }),
      AiCallMistakeError,
    );
    const from = logs.lines.length;
    const ids = await expectBoth(
      app,
      caller,
      500,
      'Internal Server Error',
      probe,
    );
    const entries = logs.entries().slice(from);
    for (const id of ids) {
      const [line, ...more] = entries.filter(
        (entry) => entry.correlationId === id && entry.level === 50,
      );
      assert.equal(more.length, 0);
      assert.match(line?.msg ?? '', logged);
      assert.ok(line?.err?.stack);
    }
    assert.deepEqual(await counts(caller), NONE);
    assert.equal(fake.requests.length, 0);
  }

  for (const [kind, messages] of [
    ['one byte more', [user(`${'a'.repeat(40_000)}b`)]],
    ['in two-byte letters', [user(`${'é'.repeat(20_000)}b`)]],
    [
      'spread over messages',
      [user('a'.repeat(20_000)), user(`${'a'.repeat(20_000)}b`)],
    ],
  ] as const) {
    it(`answers 500 to a prompt of 40,000 bytes, ${kind}`, () =>
      expectMistake({ messages: [...messages] }, /40001 bytes/));
  }

  for (const size of [8_001, 0, 1.5]) {
    it(`answers 500 to an answer size of ${size}`, () =>
      expectMistake({ maxOutputTokens: size }, /maxOutputTokens/));
  }

  it('refuses an answer size that is NaN or missing, counting nothing', async () => {
    const caller = await newCaller();
    for (const maxOutputTokens of [Number.NaN, undefined]) {
      await assert.rejects(
        call(app, { ...caller, maxOutputTokens }),
        AiCallMistakeError,
      );
    }
    assert.deepEqual(await counts(caller), NONE);
    assert.equal(fake.requests.length, 0);
  });

  it('answers 500 to a call from inside a tenant transaction', () =>
    expectMistake({ inside: true }, /inside a tenant transaction/));
});

describe('a call that was sent', () => {
  const PROMPT = 'PROMPTWORD';
  const ANSWER = 'ANSWERWORD';
  const KEY = 'made-up-KEYWORD-0123';
  const ERROR = 'ERRORWORD';

  beforeEach(() => {
    env.ai.foundry = {
      endpoint: 'https://made-up.services.ai.azure.com',
      apiKey: KEY,
      deploymentName: 'made-up-deployment',
    };
    fake.usage = { inputTokens: 11, outputTokens: 22 };
  });

  /** Calls over REST, and returns the answer, the request's line and the gate's. */
  async function send(caller: AiCaller) {
    const id = `rid-${randomBytes(6).toString('hex')}`;
    const from = logs.lines.length;
    const response = await app.inject({
      method: 'POST',
      url: '/probe',
      headers: { 'request-id': id },
      payload: {
        orgId: caller.orgId,
        userId: caller.userId,
        messages: [{ role: 'user', content: PROMPT }],
      },
    });
    const written = logs.lines.slice(from).join('');
    for (const word of [PROMPT, ANSWER, KEY, ERROR]) {
      assert.ok(!written.includes(word), `${word} was logged: ${written}`);
    }
    const line = {
      purpose: 'incident-copilot',
      orgId: caller.orgId,
      userId: caller.userId,
      deployment: 'made-up-deployment',
      correlationId: id,
      msg: 'AI call',
    };
    return { response, lines: callLines(from), line, id, from };
  }

  it('has one info line when it is answered', async () => {
    fake.providerRequestId = 'request-1';
    fake.answer = () => ANSWER;
    const { response, lines, line } = await send(await newCaller());

    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(lines, [
      {
        ...line,
        level: 30,
        outcome: 'answered',
        providerRequestId: 'request-1',
        inputTokens: 11,
        outputTokens: 22,
      },
    ]);
  });

  const FAILURES: LlmFailure[] = [
    'http-status',
    'too-large',
    'finish-reason',
    'empty',
    'not-json',
    'wrong-shape',
    'network',
  ];
  for (const failure of FAILURES) {
    it(`stays counted when it fails as ${failure}, was sent once, and answers 503`, async () => {
      const caller = await newCaller();
      fake.answer = () => {
        throw new LlmProviderError(failure, {
          status: 429,
          code: 'made_up_code',
          requestId: 'request-2',
          usage: { inputTokens: 3, outputTokens: 4 },
        });
      };
      const { response, lines, line, id, from } = await send(caller);

      assert.equal(response.statusCode, 503, response.body);
      assert.equal(JSON.parse(response.body).message, UNAVAILABLE);
      assert.equal(fake.requests.length, 1);
      assert.deepEqual(await counts(caller), ONE);
      assert.deepEqual(lines, [
        {
          ...line,
          level: 40,
          outcome: failure,
          status: 429,
          code: 'made_up_code',
          providerRequestId: 'request-2',
          inputTokens: 3,
          outputTokens: 4,
        },
      ]);
      const [own] = failureLines(logs.entries().slice(from), [id], UNAVAILABLE);
      assert.equal(own?.level, 30);
    });
  }

  it('is logged at error by the name alone when it fails in an unknown way', async () => {
    const caller = await newCaller();
    fake.answer = () => {
      throw new TypeError(`${ERROR} ${PROMPT} ${KEY}`);
    };
    const { response, lines, line } = await send(caller);

    assert.equal(response.statusCode, 503, response.body);
    assert.equal(fake.requests.length, 1);
    assert.deepEqual(await counts(caller), ONE);
    assert.deepEqual(lines, [
      {
        ...line,
        level: 50,
        outcome: 'unexpected-error',
        errorName: 'TypeError',
      },
    ]);
  });

  // Without a time limit the call would wait for ever, and so would the test.
  it(
    'ends after AI_CALL_TIMEOUT_MS, and its line says timeout',
    { timeout: 10_000 },
    async () => {
      const caller = await newCaller();
      env.ai.callTimeoutMs = 50;
      fake.answer = () => new Promise(() => {});
      const { response, lines, line } = await send(caller);

      assert.equal(response.statusCode, 503, response.body);
      assert.equal(fake.requests.length, 1);
      assert.deepEqual(await counts(caller), ONE);
      assert.deepEqual(lines, [{ ...line, level: 40, outcome: 'timeout' }]);
    },
  );

  it('has no line when a limit refuses it', async () => {
    const caller = await newCaller();
    await setCount('person', caller, 20);
    const { response, lines } = await send(caller);
    assert.equal(response.statusCode, 429, response.body);
    assert.deepEqual(lines, []);
  });
});

describe('a call of the worker (story 7.13)', () => {
  const work = (
    orgId: string,
    recordTry: (tx: TenantTransaction) => Promise<void> = async () => {},
  ) =>
    gateOf(app).call({
      orgId,
      userId: null,
      recordTry,
      purpose: 'weekly-digest',
      messages: [{ role: 'user', content: 'made up' }],
      output: { name: 'anything', schema: {}, parse: (value) => value },
      maxOutputTokens: 100,
    });

  it('counts the worker, the organization and the server, then records the try', async () => {
    const caller = await newCaller();
    const seen: unknown[] = [];

    await work(caller.orgId, async (tx) => {
      const own = await tx.sql`
        select scope, calls from ai_usage
        where day = ${clock.day()} and scope_id in ('', ${caller.orgId})
        order by scope
      `;
      // Counted in this transaction, and not yet for anybody else.
      seen.push([...own], await workerCalls(clock.day()));
    });

    assert.deepEqual(seen, [
      [
        { scope: 'organization', calls: 1 },
        { scope: 'server', calls: 1 },
        { scope: 'worker', calls: 1 },
      ],
      0,
    ]);
    assert.equal(await workerCalls(clock.day()), 1);
    assert.deepEqual(await counts(caller), {
      person: 0,
      organization: 1,
      server: 1,
    });
    assert.equal(fake.requests.length, 1);
  });

  it('counts nothing and sends nothing where the try cannot be recorded', async () => {
    const caller = await newCaller();
    const refusal = new Error('tried by another');

    await assert.rejects(
      work(caller.orgId, async () => {
        throw refusal;
      }),
      (error) => error === refusal,
    );

    assert.equal(await workerCalls(clock.day()), 0);
    assert.deepEqual(await counts(caller), NONE);
    assert.equal(fake.requests.length, 0);
  });

  it('names the worker first, then the organization and the server, and records no try', async () => {
    const caller = await newCaller();
    let tries = 0;
    const refused = (message: string) =>
      assert.rejects(
        work(caller.orgId, async () => {
          tries += 1;
        }),
        { message },
      );
    await setWorkerCalls(clock.day(), 50);
    for (const scope of SCOPES) await setCount(scope, caller, LIMITS[scope]);

    await refused(
      "The worker's daily limit of AI calls (50) is reached. It ends at midnight UTC.",
    );
    await setWorkerCalls(clock.day(), 49);
    await refused(LIMIT_TEXTS.organization);
    await setCount('organization', caller, 0);
    await refused(LIMIT_TEXTS.server);

    assert.equal(tries, 0);
    assert.equal(await workerCalls(clock.day()), 49);
    assert.equal(fake.requests.length, 0);
  });

  for (const failure of ['http-status', 'finish-reason'] as const) {
    it(`tells a ${failure} of the content filter apart, and a member nothing of it`, async () => {
      const caller = await newCaller();
      let code = 'content_filter';
      fake.answer = () => {
        throw new LlmProviderError(failure, { code });
      };

      await assert.rejects(work(caller.orgId), AiContentFilteredError);
      await expectBoth(app, caller, 503, UNAVAILABLE);

      code = 'something else';
      await assert.rejects(
        work(caller.orgId),
        (error) =>
          error instanceof AiUnavailableError &&
          !(error instanceof AiContentFilteredError),
      );
    });
  }
});

describe('an app that closes', () => {
  it('starts from the settings as they were', () => {
    assert.equal(env.ai.foundry, ai.foundry);
  });

  it('ends the waiting calls, sends no other, and closes with connections kept open', async () => {
    const own = captureLogs();
    const provider = new FakeLlmProvider(() => new Promise(() => {}));
    const closingApp = await makeApp(provider, own);
    const caller = await newCaller();
    const gate = gateOf(closingApp);
    // So that a broken stop cannot keep this process for long.
    env.ai.callTimeoutMs = 10_000;
    const address = await closingApp.listen({ port: 0, host: '127.0.0.1' });
    const send = async (path: string, body: object) => {
      const response = await fetch(`${address}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: caller.cookie },
        body: JSON.stringify(body),
      });
      return {
        connection: response.headers.get('connection'),
        body: await response.text(),
      };
    };
    const within = <T>(work: Promise<T>, what: string): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${what} took over 5 seconds`)),
          5_000,
        );
      });
      return Promise.race([work, late]).finally(() => clearTimeout(timer));
    };
    const probe = { orgId: caller.orgId, userId: caller.userId };

    const waiting = [
      send('/probe', probe),
      send('/graphql', {
        query: 'query ($input: String!) { aiProbe(input: $input) }',
        variables: { input: JSON.stringify(probe) },
      }),
    ];
    let held: Awaited<ReturnType<typeof holdTransaction>> | undefined;
    let closed: Promise<unknown> | undefined;
    try {
      const deadline = Date.now() + 5_000;
      while (provider.requests.length < 2) {
        assert.ok(
          Date.now() < deadline,
          'the calls never reached the provider',
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      // The third call is held where it counts.
      held = await holdTransaction(
        caller.orgId,
        (tx) => tx`
          select 1 from ai_usage
          where scope = 'person' and scope_id = ${caller.userId}
            and day = ${clock.day()}
          for update
        `,
      );
      const third = send('/probe', probe);
      await waitUntilWaiting(held.pid, 1, 'the third call');

      closed = closingApp.close();
      const first = await within(Promise.all(waiting), 'the waiting calls');
      await held.commit();
      const last = await within(third, 'the held call');
      await assert.rejects(
        within(
          gate.call({
            ...probe,
            purpose: 'incident-copilot',
            messages: [],
            output: { name: 'anything', schema: {}, parse: (value) => value },
            maxOutputTokens: 1,
          }),
          'a new call',
        ),
        AiUnavailableError,
      );
      await within(closed, 'closing');

      for (const answer of [...first, last]) {
        assert.ok(answer.body.includes(UNAVAILABLE), answer.body);
        assert.equal(answer.connection, 'close');
      }
      assert.equal(provider.requests.length, 2);
      // The two that waited and the one that was held; not the new one.
      assert.deepEqual(await counts(caller), {
        person: 3,
        organization: 3,
        server: 3,
      });
      assert.deepEqual(
        own
          .entries()
          .filter((entry) => entry.msg === 'AI call')
          .map((entry) => [entry.level, entry.outcome]),
        [
          [40, 'shutdown'],
          [40, 'shutdown'],
        ],
      );
    } finally {
      await held?.commit();
      closingApp.server.closeAllConnections();
      await Promise.allSettled([...waiting, closed ?? closingApp.close()]);
    }
  });
});
