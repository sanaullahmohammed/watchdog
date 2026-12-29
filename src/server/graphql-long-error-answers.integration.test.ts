import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { createService } from '@/shared/testing/fixtures';
import { type GraphqlOptions, gqlResponse } from '@/shared/testing/graphql';
import { captureLogs, type LogEntry, logsOf } from '@/shared/testing/logs';
import { signUpWithOrg } from '@/shared/testing/tenant';

/**
 * A wrong GraphQL request gets a short answer, whatever the caller sent, and
 * the log holds nothing that GraphQL quotes from it (ARCHITECTURE 5.4.1).
 *
 * An app of its own: a caller without a session may send 120 requests a minute.
 */

const tag = `gqllong-${randomBytes(4).toString('hex')}`;

let app: FastifyInstance;
let userId = '';
let orgId = '';
let cookie = '';
const logs = captureLogs();

const CREATE =
  'mutation ($input: CreateIncidentPayload!) { createIncident(input: $input) }';
const TWO_IDS =
  '($a: ID!, $b: ID!) { a: incident(id: $a) { id } b: incident(id: $b) { id } }';
const NULL_IN_INPUT = `mutation ($impact: IncidentImpact = minor) { createIncident(input: { title: "${'Q'.repeat(3000)}", impact: $impact }) }`;
const SAVE =
  'mutation ($id: ID!, $input: SavePostmortemPayload!) { savePostmortem(id: $id, input: $input) }';

/** A query of `n` lines. */
const lines = (n: number, end = '\n') => `{${end.repeat(n - 1)}__typename }`;

/** An alias of `a` letters on a field, and one of `b` letters inside it. */
const nested = (a: number, b: number) =>
  `{ ${'Q'.repeat(a)}: __schema { ${'W'.repeat(b)}: queryType { name } } }`;

/** `count` fields that no input type has. */
const unknownFields = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, n) => [`q${n}`, 1]));

const LINES_REFUSED = 'query may have at most 1000 lines';
const ALIASES_REFUSED =
  'query may use at most 1000 characters for aliases, counting a fragment each time it is used';
const FIELDS_REFUSED =
  'query may select at most 300 fields, counting a fragment each time it is used';

const at = (...columns: number[]) =>
  columns.map((column) => ({ line: 1, column }));

/** The whole answer to one request. */
async function ask(query: string, options?: GraphqlOptions) {
  const response = await gqlResponse(app, query, options);
  return { status: response.statusCode, body: response.json() };
}

/** A refusal of one mistake, with nothing run. */
const refusal = (status: number, message: string, columns?: number[]) => ({
  status,
  body: {
    data: null,
    errors: [{ message, ...(columns && { locations: at(...columns) }) }],
  },
});

/** Runs `run` while every service is read with `changes` over it. */
async function withServices<T>(changes: object, run: () => Promise<T>) {
  const repository = app.diContainer.resolve('serviceRepository' as never) as {
    list: (...args: unknown[]) => Promise<object[]>;
  };
  const { list } = repository;
  repository.list = async (...args) =>
    (await list.apply(repository, args)).map((service) => ({
      ...service,
      ...changes,
    }));
  try {
    return await run();
  } finally {
    repository.list = list;
  }
}

const post = (payload: object, session = cookie): InjectOptions => ({
  method: 'POST',
  url: '/graphql',
  headers: { 'content-type': 'application/json', cookie: session },
  payload,
});

/** What each line said, and whether it carried a stack. */
const summary = (entries: LogEntry[]) =>
  entries.map((entry) => ({
    level: entry.level,
    msg: entry.msg,
    stack: Boolean(entry.err?.stack),
  }));

describe('A wrong GraphQL request gets a short answer', () => {
  before(async () => {
    app = await buildApp({ logger: { level: 'info', stream: logs.stream } });
    await app.ready();
    ({ userId, orgId, cookie } = await signUpWithOrg(app, tag));
    await createService(app, cookie);
    await createService(app, cookie);
  });

  after(async () => {
    await sql`delete from "organization" where "id" = ${orgId}`;
    await sql`delete from "user" where "id" = ${userId}`;
    await app.close();
    await sql.end({ timeout: 5 });
  });

  describe('mistakes in the variables', () => {
    it('answers one wrong field as before, word for word', async () => {
      const input = { title: 't', impact: 'minor', zzNope: 1 };
      assert.deepEqual(
        await ask(CREATE, { variables: { input } }),
        refusal(
          400,
          'Variable "$input" got invalid value { title: "t", impact: "minor", zzNope: 1 }; Field "zzNope" is not defined by type "CreateIncidentPayload".',
          [11],
        ),
      );
    });

    it('answers one missing variable as before, however variables is sent', async () => {
      const query = 'query ($id: ID!) { incident(id: $id) { id } }';
      const message = 'Variable "$id" of required type "ID!" was not provided.';
      assert.deepEqual(
        await ask(query, { variables: {} }),
        refusal(400, message, [8]),
      );
      assert.deepEqual(
        await ask(query, { variables: null }),
        refusal(400, message, [8]),
      );
      assert.deepEqual(await ask(query), refusal(200, message, [8]));
    });

    it('answers only the first of two wrong fields', async () => {
      const input = { title: 't', impact: 'minor', zzOne: 1, zzTwo: 2 };
      assert.deepEqual(
        await ask(CREATE, { variables: { input } }),
        refusal(
          400,
          'Variable "$input" got invalid value { title: "t", impact: "minor", zzOne: 1, zzTwo: 2 }; Field "zzOne" is not defined by type "CreateIncidentPayload".',
          [11],
        ),
      );
    });

    it('answers only the first of two missing variables, however variables is sent', async () => {
      const first = refusal(
        400,
        'Variable "$a" of required type "ID!" was not provided.',
        [8],
      );
      const query = `query ${TWO_IDS}`;
      assert.deepEqual(await ask(query, { variables: {} }), first);
      assert.deepEqual(await ask(query, { variables: null }), first);
      assert.deepEqual(await ask(query), first);
    });

    it('answers only the first mistake of 1 MB, without a session and signed in', async () => {
      const long = 'Q'.repeat(1_000_000);
      const floods = [
        {
          query: CREATE,
          variables: {
            input: { title: long, impact: 'minor', ...unknownFields(60) },
          },
          start: `Variable "$input" got invalid value { title: "${'Q'.repeat(204)} [...] `,
          end: 'q59: 1 }; Field "q0" is not defined by type "CreateIncidentPayload".',
          column: 11,
        },
        {
          query:
            'query ($filter: IncidentFilter) { incidents(filter: $filter) { id } }',
          variables: { filter: { ...unknownFields(60), q0: long } },
          start: `Variable "$filter" got invalid value { q0: "${'Q'.repeat(206)} [...] `,
          end: 'q59: 1 }; Field "q0" is not defined by type "IncidentFilter".',
          column: 8,
        },
      ];
      for (const { query, variables, start, end, column } of floods) {
        for (const session of [undefined, cookie]) {
          const response = await gqlResponse(app, query, {
            variables,
            cookie: session,
          });
          assert.equal(response.statusCode, 400);
          assert.ok(response.body.length < 4096, `${response.body.length}`);
          const [error, ...more] = response.json().errors;
          assert.equal(more.length, 0);
          assert.ok(error.message.startsWith(start), error.message);
          assert.ok(error.message.endsWith(end), error.message);
          assert.deepEqual(error.locations, at(column));
        }
      }
    });

    it('cuts a long value in the middle, and keeps the place and the reason', async () => {
      const input = { title: { value: 'Q'.repeat(3000) }, impact: 'minor' };
      assert.deepEqual(
        await ask(CREATE, { variables: { input } }),
        refusal(
          400,
          `Variable "$input" got invalid value { value: "${'Q'.repeat(204)} [...] ${'Q'.repeat(228)}" } at "input.title"; String cannot represent a non string value: { value: "${'Q'.repeat(196)} [...] ${'Q'.repeat(247)}" }`,
          [11],
        ),
      );
    });

    it('leaves no half of a surrogate pair at any of the four cuts', async () => {
      const face = (n: number) => '🙂'.repeat(n);
      const half = '\ufffd';
      const cases = [
        {
          value: face(1500),
          place: `${face(102)} [...] ${face(114)}`,
          reason: `${face(98)} [...] ${half}${face(123)}`,
        },
        {
          value: `a${face(1500)}b`,
          place: `a${face(101)}${half} [...] ${half}${face(113)}b`,
          reason: `a${face(97)}${half} [...] ${face(123)}b`,
        },
      ];
      for (const { value, place, reason } of cases) {
        const input = { title: { value }, impact: 'minor' };
        assert.deepEqual(
          await ask(CREATE, { variables: { input } }),
          refusal(
            400,
            `Variable "$input" got invalid value { value: "${place}" } at "input.title"; String cannot represent a non string value: { value: "${reason}" }`,
            [11],
          ),
        );
      }
    });

    it('runs the named operation although the variables of another are wrong', async () => {
      assert.deepEqual(
        await ask(`query A${TWO_IDS} query B { __typename }`, {
          variables: {},
          operationName: 'B',
        }),
        { status: 200, body: { data: { __typename: 'Query' } } },
      );
    });

    it('answers the first mistake of the operation that runs', async () => {
      assert.deepEqual(
        await ask(`query A { __typename } query B${TWO_IDS}`, {
          variables: {},
          operationName: 'B',
        }),
        refusal(
          400,
          'Variable "$a" of required type "ID!" was not provided.',
          [32],
        ),
      );
    });

    it('answers a null where none may be before anything runs, once', async () => {
      const cases = [
        {
          query: 'query ($id: ID = "x") { incident(id: $id) { id } }',
          name: 'id',
          type: 'ID!',
          column: 38,
        },
        {
          query: NULL_IN_INPUT,
          name: 'impact',
          type: 'IncidentImpact!',
          column: 3089,
        },
        {
          query:
            'query ($v: Boolean = true) { __schema { types { fields { ...F } } } } fragment F on __Field { name @include(if: $v) isDeprecated @skip(if: $v) }',
          name: 'v',
          type: 'Boolean!',
          column: 113,
        },
      ];
      for (const { query, name, type, column } of cases) {
        assert.deepEqual(
          await ask(query, { variables: { [name]: null } }),
          refusal(
            400,
            `Variable "$${name}" of non-null type "${type}" must not be null.`,
            [column],
          ),
        );
      }
    });

    it('answers a variable whose value JavaScript loses in the same way', async () => {
      assert.deepEqual(
        await ask(
          'query ($__proto__: Boolean = true) { __schema { types { fields { name @include(if: $__proto__) } } } }',
        ),
        refusal(
          400,
          'Variable "$__proto__" of non-null type "Boolean!" must not be null.',
          [84],
        ),
      );
    });

    it('answers a null where null is allowed, and a variable left to its default', async () => {
      const query =
        'query ($a: Boolean = true, $b: Boolean = true) { __type(name: "Query") { fields(includeDeprecated: $a) { __typename @skip(if: $b) } kind } }';
      const { status, body } = await ask(query, { variables: { a: null } });
      assert.equal(status, 200);
      assert.equal(body.errors, undefined);
      assert.equal(body.data.__type.kind, 'OBJECT');
    });

    it("answers only the query's mistake when the query is wrong too", async () => {
      assert.deepEqual(
        await ask(
          'query ($a: ID!, $b: ID!) { a: incident(id: $a) { zzNope } b: incident(id: $b) { id } }',
          { variables: {} },
        ),
        refusal(
          400,
          'Cannot query field "zzNope" on type "IncidentDetail".',
          [50],
        ),
      );
    });
  });

  describe('long messages about the query and the operation', () => {
    const operations = `query A${TWO_IDS} query B { __typename }`;
    const unknown = (name: string) =>
      `Cannot query field "${name}" on type "Query".`;
    /** The same for a long name of one letter. */
    const cut = (letter: string) =>
      unknown(`${letter.repeat(230)} [...] ${letter.repeat(232)}`);

    it('answers a request that names no operation as before', async () => {
      const message =
        'Must provide operation name if query contains multiple operations.';
      assert.deepEqual(
        await ask(operations, { variables: {} }),
        refusal(400, message),
      );
      assert.deepEqual(await ask(operations), refusal(200, message));
    });

    it('cuts a long unknown operationName', async () => {
      const operationName = 'Q'.repeat(900_000);
      const message = `Unknown operation named "${'Q'.repeat(225)} [...] ${'Q'.repeat(248)}".`;
      assert.deepEqual(
        await ask(operations, { variables: {}, operationName }),
        refusal(400, message),
      );
      assert.deepEqual(
        await ask(operations, { operationName }),
        refusal(200, message),
      );
    });

    it('leaves a message of 500 characters whole, and cuts one of 501', async () => {
      const name = 'Q'.repeat(500 - unknown('').length);
      assert.deepEqual(
        await ask(`{ ${name} }`),
        refusal(400, unknown(name), [3]),
      );
      assert.deepEqual(await ask(`{ ${name}Q }`), refusal(400, cut('Q'), [3]));
    });

    it('cuts every long message about the query, and answers as many as before', async () => {
      assert.deepEqual(
        await ask(`{ ${'Q'.repeat(3000)} ${'W'.repeat(3000)} }`),
        {
          status: 200,
          body: {
            data: null,
            errors: [
              { message: cut('Q'), locations: at(3) },
              { message: cut('W'), locations: at(3004) },
            ],
          },
        },
      );
      assert.deepEqual(
        await ask(`{ a } ${'Q'.repeat(3000)}`),
        refusal(
          400,
          `Syntax Error: Unexpected Name "${'Q'.repeat(219)} [...] ${'Q'.repeat(248)}".`,
          [7],
        ),
      );
    });
  });

  describe('lines and aliases', () => {
    const run = { status: 200, body: { data: { __typename: 'Query' } } };

    it('answers a query of 1,000 lines', async () => {
      assert.deepEqual(await ask(lines(1000)), run);
      assert.deepEqual(await ask(lines(1000, '\r\n')), run);
    });

    it('refuses a query of 1,001 lines', async () => {
      assert.deepEqual(await ask(lines(1001)), refusal(400, LINES_REFUSED));
    });

    it('tells a query over both limits about its lines first', async () => {
      assert.deepEqual(
        await ask(`${lines(1001)} query B { ${'__typename '.repeat(301)}}`),
        refusal(400, LINES_REFUSED),
      );
    });

    it('answers aliases of 1,000 characters together', async () => {
      assert.deepEqual(await ask(nested(500, 500)), {
        status: 200,
        body: {
          data: {
            ['Q'.repeat(500)]: { ['W'.repeat(500)]: { name: 'Query' } },
          },
        },
      });
    });

    it('refuses aliases of 1,001 characters together', async () => {
      assert.deepEqual(
        await ask(nested(500, 501)),
        refusal(400, ALIASES_REFUSED),
      );
    });

    it('counts the aliases of a fragment each time it is used', async () => {
      assert.deepEqual(
        await ask(
          `{ ...F ...F } fragment F on Query { ${'Q'.repeat(501)}: __typename }`,
        ),
        refusal(400, ALIASES_REFUSED),
      );
    });

    it('tells a query over both limits about its fields first', async () => {
      assert.deepEqual(
        await ask(`{ ${'Q'.repeat(1001)}: ${'__typename '.repeat(301)}}`),
        refusal(400, FIELDS_REFUSED),
      );
    });
  });

  describe('our own failures and refusals', () => {
    it('masks and logs a failure of ours that GraphQL words', async () => {
      const cases = [
        {
          field: 'displayOrder',
          changes: { displayOrder: 'zz' },
          status: 500,
          logged: ['Int cannot represent non-integer value: "zz"'],
        },
        {
          field: 'description',
          changes: { description: { zz: 1 } },
          status: 200,
          logged: Array(2).fill('String cannot represent value: { zz: 1 }'),
        },
      ];
      for (const { field, changes, status, logged } of cases) {
        const { response, entries } = await withServices(changes, () =>
          logsOf(app, logs, post({ query: `{ services { ${field} } }` })),
        );
        assert.equal(response.statusCode, status, response.body);
        assert.deepEqual(
          response
            .json()
            .errors.map((error: { message: string }) => error.message),
          logged.map(() => 'Internal Server Error'),
        );
        assert.deepEqual(
          summary(entries),
          logged.map((msg) => ({ level: 50, msg, stack: true })),
        );
      }
    });

    it('leaves a long refusal of ours word for word', async () => {
      const timeline = Array.from({ length: 50 }, (_, n) => ({
        incidentUpdateId: null,
        at: '2026-01-01T00:00:00Z',
        description: n < 30 ? `Line ${n}.` : ' ',
      }));
      const input = {
        summary: 's',
        impact: 'i',
        rootCause: null,
        resolution: 'r',
        followUps: [],
        timeline,
      };
      assert.deepEqual(
        await ask(SAVE, { variables: { id: randomUUID(), input }, cookie }),
        {
          status: 400,
          body: {
            data: null,
            errors: [
              {
                message: `Invalid input. ${Array.from({ length: 10 }, (_, n) => `timeline/${n + 30}/description: must match pattern "\\S"`).join('; ')}; and 10 more`,
                locations: at(55),
                path: ['savePostmortem'],
              },
            ],
          },
        },
      );
    });
  });

  describe('the log of a refused request', () => {
    const long = 'Q'.repeat(3000);
    const refusals: [string, object, string?][] = [
      [
        'a wrong variable',
        { query: CREATE, variables: { input: { [long]: 1 } } },
      ],
      ['a variable that was not sent', { query: `query ${TWO_IDS}` }],
      ['a query that is wrong twice', { query: `{ ${long} ${long}2 }` }],
      ['a syntax error', { query: `{ a } ${long}` }],
      [
        'an unknown operationName',
        { query: '{ __typename }', variables: {}, operationName: long },
      ],
      [
        'an unknown operationName without variables',
        { query: '{ __typename }', operationName: long },
      ],
      [
        'a null where none may be',
        { query: NULL_IN_INPUT, variables: { impact: null } },
      ],
      ['too many lines', { query: lines(1001) }, LINES_REFUSED],
      ['too long aliases', { query: nested(500, 501) }, ALIASES_REFUSED],
    ];
    for (const [name, payload, msg = 'Graphql validation error'] of refusals) {
      it(`is one info line without the caller's text for ${name}`, async () => {
        for (const session of ['', cookie]) {
          const { entries, lines: written } = await logsOf(
            app,
            logs,
            post(payload, session),
          );
          assert.deepEqual(summary(entries), [
            { level: 30, msg, stack: false },
          ]);
          for (const line of written) assert.ok(!line.includes('QQQ'), line);
        }
      });
    }
  });
});
