import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { GraphQLError, getIntrospectionQuery, parse } from 'graphql';
import { env } from '@/config';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { gqlResponse } from '@/shared/testing/graphql';
import { signUpWithOrg } from '@/shared/testing/tenant';

/**
 * Epic 3 retrospective, action item 7 (R-6): GraphQL tells a caller what REST
 * does when something fails, and no more.
 */

const tag = `gqlerr-${randomBytes(4).toString('hex')}`;

/** What a database connection failure says, host and port included. */
const INTERNAL = 'connect ECONNREFUSED 10.20.30.40:5432 (db.internal)';

let app: FastifyInstance;
let userId = '';
let orgId = '';
let cookie = '';
const logLines: string[] = [];

const PAGE_QUERY =
  'query ($slug: ID!) { publicStatusPage(orgSlug: $slug) { overallStatus } }';

/** Makes the page's first read fail the way a lost database would. */
async function withBrokenPage<T>(run: () => Promise<T>): Promise<T> {
  const repository = app.diContainer.resolve(
    'publicStatusRepository' as never,
  ) as { listPublicServices: () => Promise<unknown> };
  const listPublicServices = repository.listPublicServices;
  repository.listPublicServices = async () => {
    throw new Error(INTERNAL);
  };
  try {
    return await run();
  } finally {
    repository.listPublicServices = listPublicServices;
  }
}

/** An `AggregateError` built the way Node builds one when every address refuses. */
function buildAggregate(): AggregateError {
  const member = (address: string) =>
    Object.assign(new Error(`connect ECONNREFUSED ${address}:6543`), {
      code: 'ECONNREFUSED',
      errno: -111,
      syscall: 'connect',
      address,
      port: 6543,
    });
  const aggregate = new AggregateError([
    member('10.20.30.40'),
    member('fd00::40'),
  ]);
  return Object.assign(aggregate, { code: 'ECONNREFUSED' });
}

const LEAKS = [
  '10.20.30.40',
  'fd00::40',
  '6543',
  'ECONNREFUSED',
  'AggregateError',
];

function assertNoLeak(body: string) {
  for (const leak of LEAKS) {
    assert.ok(!body.includes(leak), `body leaks ${leak}: ${body}`);
  }
}

/** Makes one method of a DI singleton throw `error`, and restores it. */
async function withBroken<T>(
  repositoryName: string,
  method: string,
  error: Error,
  run: () => Promise<T>,
): Promise<T> {
  const repository = app.diContainer.resolve(repositoryName as never) as Record<
    string,
    unknown
  >;
  const original = repository[method];
  repository[method] = async () => {
    throw error;
  };
  try {
    return await run();
  } finally {
    repository[method] = original;
  }
}

function loggedUnder(correlationId: string) {
  return logLines
    .map((line) => JSON.parse(line))
    .find((entry) => entry.correlationId === correlationId);
}

function assertMaskedGraphql(result: { statusCode: number; body: string }) {
  assert.equal(result.statusCode, 500, result.body);
  assertNoLeak(result.body);
  const body = JSON.parse(result.body);
  assert.equal(body.errors.length, 1);
  assert.equal(body.errors[0].message, 'Internal Server Error');
  const correlationId = body.errors[0].extensions?.correlationId;
  assert.match(correlationId, /^[0-9a-f-]{36}$/);
  const logged = loggedUnder(correlationId);
  assert.ok(logged, 'the original is logged under the correlation id');
  assert.equal(logged.level, 50);
  assert.ok(logged.err.stack, 'with its stack, since the server broke');
  return { body, logged };
}

function assertAggregateLogged(logged: {
  msg: string;
  err: { aggregateErrors?: unknown[] };
}) {
  assert.equal(logged.err.aggregateErrors?.length, 2);
  for (const leak of LEAKS) {
    assert.ok(!logged.msg.includes(leak), `log msg leaks ${leak}`);
  }
}

function assertMaskedRest(response: { statusCode: number; body: string }) {
  assert.equal(response.statusCode, 500, response.body);
  assertNoLeak(response.body);
  const parsed = JSON.parse(response.body);
  assert.equal(parsed.message, 'Internal Server Error');
  assert.match(parsed.correlationId, /^[0-9a-f-]{36}$/);
}

describe('GraphQL errors, masked the way REST masks them (retrospective R-6)', () => {
  before(async () => {
    app = await buildApp({
      logger: {
        level: 'info',
        stream: { write: (line: string) => logLines.push(line) },
      },
    });
    await app.ready();
    app.graphql.extendSchema('extend type Query { dbErrorProbe: String! }');
    app.graphql.defineResolvers({
      Query: {
        dbErrorProbe: async () => {
          const [row] = await sql`select 'x'::uuid as value`;
          return String(row.value);
        },
      },
    });
    ({ userId, orgId, cookie } = await signUpWithOrg(app, tag));
  });

  after(async () => {
    await sql`delete from "organization" where "id" = ${orgId}`;
    await sql`delete from "user" where "id" = ${userId}`;
    await app.close();
    await sql.end({ timeout: 5 });
  });

  it('masks an unexpected failure and logs the original under the id it returns', async () => {
    const result = await withBrokenPage(() =>
      gqlResponse(app, PAGE_QUERY, { variables: { slug: tag } }),
    );

    assert.equal(result.statusCode, 500, result.body);
    const body = JSON.parse(result.body);
    const correlationId = body.errors?.[0]?.extensions?.correlationId;
    assert.match(correlationId, /^[0-9a-f-]{36}$/);
    // The whole body: the fault's text, host and port are nowhere in it.
    assert.deepEqual(body, {
      data: null,
      errors: [
        {
          message: 'Internal Server Error',
          locations: [
            { line: 1, column: PAGE_QUERY.indexOf('publicStatusPage') + 1 },
          ],
          path: ['publicStatusPage'],
          extensions: { correlationId },
        },
      ],
    });

    // What was hidden from the caller is in the log, findable by that id.
    const logged = logLines
      .map((line) => JSON.parse(line))
      .find((entry) => entry.correlationId === correlationId);
    assert.ok(logged, 'the original is logged under the correlation id');
    assert.equal(logged.level, 50);
    assert.equal(logged.err.message, INTERNAL);
    assert.ok(logged.err.stack, 'with its stack, since the server broke');
  });

  it('answers the same failure over REST the same way', async () => {
    const response = await withBrokenPage(() =>
      app.inject({ method: 'GET', url: `/status/${tag}` }),
    );

    assert.equal(response.statusCode, 500, response.body);
    const { correlationId, ...rest } = JSON.parse(response.body);
    assert.deepEqual(rest, {
      statusCode: 500,
      message: 'Internal Server Error',
      error: 'Internal Server Error',
    });
    assert.match(correlationId, /^[0-9a-f-]{36}$/);
  });

  it("passes the application's own exceptions through", async () => {
    const result = await gqlResponse(app, PAGE_QUERY, {
      variables: { slug: `${tag}-nobody` },
    });

    assert.equal(result.statusCode, 404, result.body);
    assert.deepEqual(
      JSON.parse(result.body).errors.map(
        (error: { message: string; extensions?: unknown }) => [
          error.message,
          error.extensions,
        ],
      ),
      [['Status page not found', undefined]],
    );
  });

  it("passes a resolver's own GraphQL error through, extensions and all", async () => {
    // How every authenticated resolver refuses an anonymous caller.
    const result = await gqlResponse(app, 'query { services { id } }');

    assert.deepEqual(
      JSON.parse(result.body).errors.map(
        (error: { message: string; extensions?: unknown }) => [
          error.message,
          error.extensions,
        ],
      ),
      [['Authentication required', { code: 'UNAUTHENTICATED' }]],
    );
  });

  it("passes GraphQL's own errors about the query through", async () => {
    const result = await gqlResponse(
      app,
      'query ($slug: ID!) { publicStatusPage(orgSlug: $slug) { nope } }',
      { variables: { slug: tag } },
    );

    assert.equal(result.statusCode, 400, result.body);
    assert.match(
      JSON.parse(result.body).errors[0].message,
      /^Cannot query field "nope"/,
    );
  });

  it('masks a genuine database error and logs the original under the id it returns', async () => {
    // A test-only field, defined on this app instance alone, runs SQL that
    // Postgres refuses. The driver's own PostgresError reaches the real
    // GraphQL error path, with no dependence on a product bug. It is
    // non-null, because mercurius answers 500 only when `data` is null.
    const result = await gqlResponse(app, 'query { dbErrorProbe }');

    assert.equal(result.statusCode, 500, result.body);
    assert.ok(!result.body.includes('invalid input syntax'), result.body);
    const body = JSON.parse(result.body);
    assert.equal(body.data, null);
    assert.equal(body.errors.length, 1);
    assert.equal(body.errors[0].message, 'Internal Server Error');
    const correlationId = body.errors[0].extensions?.correlationId;
    assert.match(correlationId, /^[0-9a-f-]{36}$/);

    const logged = logLines
      .map((line) => JSON.parse(line))
      .find((entry) => entry.correlationId === correlationId);
    assert.ok(logged, 'the original is logged under the correlation id');
    assert.equal(logged.level, 50);
    // Story 6.1: a database error's text can quote a value, so the line names
    // it by its code and the serializer redacts its message.
    assert.equal(logged.msg, 'Database error 22P02');
    assert.equal(logged.err.code, '22P02');
    assert.equal(logged.err.message, '[Redacted]');
    assert.ok(logged.err.stack, 'with its stack, since the server broke');
  });

  it('masks an aggregate error from the anonymous page', async () => {
    const result = await withBroken(
      'publicStatusRepository',
      'listPublicServices',
      buildAggregate(),
      () => gqlResponse(app, PAGE_QUERY, { variables: { slug: tag } }),
    );
    const { body, logged } = assertMaskedGraphql(result);
    const correlationId = body.errors[0].extensions.correlationId;
    assert.deepEqual(body, {
      data: null,
      errors: [
        {
          message: 'Internal Server Error',
          locations: [
            { line: 1, column: PAGE_QUERY.indexOf('publicStatusPage') + 1 },
          ],
          path: ['publicStatusPage'],
          extensions: { correlationId },
        },
      ],
    });
    assertAggregateLogged(logged);
  });

  it('masks the same aggregate over REST', async () => {
    const response = await withBroken(
      'publicStatusRepository',
      'listPublicServices',
      buildAggregate(),
      () => app.inject({ method: 'GET', url: `/status/${tag}` }),
    );
    assertMaskedRest(response);
  });

  it('masks an aggregate error from an authenticated resolver', async () => {
    const result = await withBroken(
      'serviceRepository',
      'list',
      buildAggregate(),
      () => gqlResponse(app, 'query { services { id } }', { cookie }),
    );
    assertAggregateLogged(assertMaskedGraphql(result).logged);
  });

  it('masks the same aggregate over authenticated REST', async () => {
    const response = await withBroken(
      'serviceRepository',
      'list',
      buildAggregate(),
      () =>
        app.inject({
          method: 'GET',
          url: '/api/v1/services',
          headers: { cookie },
        }),
    );
    assertMaskedRest(response);
  });

  it('masks an error that merely copies the validation code', async () => {
    const fake = Object.assign(new Error('boom'), {
      code: 'MER_ERR_GQL_VALIDATION',
      errors: [new Error('connect ECONNREFUSED 10.20.30.40:6543')],
    });
    const result = await withBroken(
      'publicStatusRepository',
      'listPublicServices',
      fake,
      () => gqlResponse(app, PAGE_QUERY, { variables: { slug: tag } }),
    );
    assertMaskedGraphql(result);
  });

  it('masks an empty aggregate, a GraphQLError-only aggregate and copied codes', async () => {
    const leaky = () => new Error('connect ECONNREFUSED 10.20.30.40:6543');
    const faults: Error[] = [
      new AggregateError([]),
      new AggregateError([
        new GraphQLError('connect ECONNREFUSED 10.20.30.40:6543'),
      ]),
      Object.assign(new Error('boom'), {
        code: 'MER_ERR_GQL_VALIDATION',
        errors: [],
      }),
      Object.assign(new Error('boom'), {
        code: 'MER_ERR_METHOD_NOT_ALLOWED',
        errors: [leaky()],
      }),
    ];
    for (const fault of faults) {
      const result = await withBroken(
        'publicStatusRepository',
        'listPublicServices',
        fault,
        () => gqlResponse(app, PAGE_QUERY, { variables: { slug: tag } }),
      );
      assertMaskedGraphql(result);
    }
  });

  it('still tells the caller about a bad argument type', async () => {
    const result = await gqlResponse(
      app,
      'query { services(filter: 5) { id } }',
      {
        cookie,
      },
    );
    assert.equal(result.statusCode, 400, result.body);
    assert.match(JSON.parse(result.body).errors[0].message, /ServiceFilter/);
  });

  it('still tells the caller about a bad variable', async () => {
    const result = await gqlResponse(app, PAGE_QUERY, {
      variables: { slug: {} },
    });
    assert.equal(result.statusCode, 400, result.body);
    assert.match(
      JSON.parse(result.body).errors[0].message,
      /^Variable "\$slug" got invalid value/,
    );
  });

  it('answers a mutation sent by GET with 405 and its own message', async () => {
    const result = await app.inject({
      method: 'GET',
      url: '/graphql?query=mutation{__typename}',
    });
    assert.equal(result.statusCode, 405, result.body);
    assert.equal(
      JSON.parse(result.body).errors[0].message,
      'GraphQL over HTTP takes POST only',
    );
    assert.ok(
      logLines
        .map((line) => JSON.parse(line))
        .some((entry) => entry.level === 30 && entry.statusCode === 405),
      'logged at info with the status the response carries',
    );
  });

  it("answers a bodyless POST with 400 and Fastify's own message", async () => {
    const result = await app.inject({ method: 'POST', url: '/graphql' });
    assert.equal(result.statusCode, 400, result.body);
    assert.equal(
      result.body,
      '{"data":null,"errors":[{"message":"body must be object"}]}',
    );
  });

  describe('a malformed request, refused as REST refuses it', () => {
    /** Text each refused request carries, which no log line may repeat. */
    const SECRET = `caller-input-${tag}`;

    /** Sends one request under its own id and returns what was logged. */
    async function send(request: InjectOptions) {
      const id = randomUUID();
      const response = await app.inject({
        ...request,
        headers: { ...request.headers, 'request-id': id },
      });
      const lines = logLines.filter((line) => {
        const entry = JSON.parse(line);
        return entry.reqId === id || entry.correlationId === id;
      });
      const entries = lines
        .map((line) => JSON.parse(line))
        .filter(
          (entry) =>
            !['incoming request', 'request completed'].includes(entry.msg),
        );
      return { response, entries, lines };
    }

    /** One `info` line, with no stack and none of the caller's input. */
    function assertLoggedOnce(
      { entries, lines }: Awaited<ReturnType<typeof send>>,
      statusCode: number,
    ) {
      assert.equal(entries.length, 1, JSON.stringify(entries));
      assert.equal(entries[0].level, 30);
      assert.equal(entries[0].statusCode, statusCode);
      assert.equal(entries[0].err, undefined);
      // The request line holds the URL, which is Fastify's own routine line.
      for (const line of lines) {
        const { msg } = JSON.parse(line);
        if (msg !== 'incoming request') {
          assert.ok(!line.includes(SECRET), line);
        }
      }
    }

    const post = (
      payload?: string,
      contentType: string | null = 'application/json',
      headers: Record<string, string> = {},
    ): InjectOptions => ({
      method: 'POST',
      url: '/graphql',
      headers: {
        ...(contentType === null ? {} : { 'content-type': contentType }),
        ...headers,
      },
      payload,
    });

    const oversized = JSON.stringify({ query: SECRET.repeat(40_000) });

    /** Fastify's refusals, which a REST route gives the same answer to. */
    const bodyRefusals: [string, InjectOptions, number, string][] = [
      [
        'broken JSON',
        post(`{"query": ${SECRET}`),
        400,
        "Body is not valid JSON but content-type is set to 'application/json'",
      ],
      [
        'a __proto__ key',
        post(`{"__proto__": {"a": "${SECRET}"}}`),
        400,
        "Body is not valid JSON but content-type is set to 'application/json'",
      ],
      [
        'an empty body sent as JSON',
        post(''),
        400,
        "Body cannot be empty when content-type is set to 'application/json'",
      ],
      [
        'a wrong Content-Length',
        post(`{"query":"${SECRET}"}`, 'application/json', {
          'content-length': '5',
        }),
        400,
        'Request body size did not match Content-Length',
      ],
      // Fastify names the media type in its message, so the caller reads it
      // back and the log, which holds the code alone, does not.
      [
        'an unknown media type',
        post(SECRET, `text/${SECRET}`),
        415,
        `Unsupported Media Type: text/${SECRET}`,
      ],
      [
        'an unreadable media type',
        post(SECRET, ';;;'),
        415,
        'Unsupported Media Type: %s',
      ],
      [
        'no media type',
        post(SECRET, null),
        415,
        'Unsupported Media Type: undefined',
      ],
      [
        'a body over the size limit',
        post(oversized),
        413,
        'Request body is too large',
      ],
    ];

    const REQUIRED = 'query is required';
    const NOT_JSON = 'query must be a GraphQL document, not JSON';
    const json = (body: unknown) => post(JSON.stringify(body));

    /** The refusals that are about the query, which REST has no like of. */
    const queryRefusals: [string, InjectOptions, number, string | RegExp][] = [
      ['no query', json({}), 400, REQUIRED],
      ['a null query', json({ query: null }), 400, REQUIRED],
      ['an empty query', json({ query: '' }), 400, REQUIRED],
      [
        'empty application/graphql',
        post('', 'application/graphql'),
        400,
        REQUIRED,
      ],
      ['a number', json({ query: 123 }), 400, NOT_JSON],
      ['the text {}', json({ query: '{}' }), 400, NOT_JSON],
      ['the text null', json({ query: 'null' }), 400, NOT_JSON],
      [
        'a serialized document',
        json({ query: JSON.stringify(parse('{ __typename }')) }),
        400,
        NOT_JSON,
      ],
      [
        'a JSON string as application/graphql',
        post(`"${SECRET}"`, 'application/graphql'),
        400,
        NOT_JSON,
      ],
      ['a syntax error', json({ query: '{' }), 400, /^Syntax Error/],
      ['an array body', post('[]'), 400, 'body must be object'],
      ['no body at all', post(undefined, null), 400, 'body must be object'],
    ];

    const assertRefused = async (
      request: InjectOptions,
      statusCode: number,
      message: string | RegExp,
    ) => {
      const sent = await send(request);
      const { response } = sent;
      assert.equal(response.statusCode, statusCode, response.body);
      const body = JSON.parse(response.body);
      const answered = body.errors?.[0]?.message;
      if (typeof message === 'string') assert.equal(answered, message);
      else assert.match(answered, message);
      assert.equal(body.data, null);
      assert.equal(body.errors.length, 1);
      return sent;
    };

    for (const [name, request, statusCode, message] of bodyRefusals) {
      it(`answers ${name} with ${statusCode}, as REST does`, async () => {
        const sent = await assertRefused(request, statusCode, message);
        assert.deepEqual(JSON.parse(sent.response.body), {
          data: null,
          errors: [{ message }],
        });
        assertLoggedOnce(sent, statusCode);

        const rest = await app.inject({ ...request, url: '/api/v1/services' });
        assert.equal(rest.statusCode, statusCode, rest.body);
        assert.equal(rest.json().message, message);
      });
    }

    for (const [name, request, statusCode, message] of queryRefusals) {
      it(`answers ${name} with ${statusCode}`, async () => {
        const sent = await assertRefused(request, statusCode, message);
        // GraphQL's own refusal keeps its own answer and log line.
        if (typeof message === 'string' && message !== 'body must be object') {
          assert.deepEqual(JSON.parse(sent.response.body), {
            data: null,
            errors: [{ message }],
          });
          assertLoggedOnce(sent, statusCode);
        } else {
          assert.equal(sent.entries.length, 1, JSON.stringify(sent.entries));
          assert.equal(sent.entries[0].level, 30);
          assert.equal(sent.entries[0].err, undefined);
        }
      });
    }

    it("masks a resolver's error that copies Fastify's refusal", async () => {
      const copy = Object.assign(new Error(INTERNAL), {
        code: 'FST_ERR_CTP_INVALID_JSON_BODY',
        statusCode: 400,
      });
      const result = await withBroken(
        'publicStatusRepository',
        'listPublicServices',
        copy,
        () => gqlResponse(app, PAGE_QUERY, { variables: { slug: tag } }),
      );
      assertMaskedGraphql(result);
    });

    for (const [name, url] of [
      ['a query', '/graphql?query={__typename}'],
      ['a mutation', '/graphql?query=mutation{__typename}'],
      ['bad variables', '/graphql?query={__typename}&variables={'],
      ['nothing at all', '/graphql'],
    ] as const) {
      it(`answers a GET with ${name} with 405 and Allow: POST`, async () => {
        const sent = await assertRefused(
          { method: 'GET', url },
          405,
          'GraphQL over HTTP takes POST only',
        );
        assert.equal(sent.response.headers.allow, 'POST');
        assertLoggedOnce(sent, 405);
      });
    }

    let listening: Promise<string> | undefined;
    const baseUrl = () => {
      listening ??= app.listen({ port: 0, host: '127.0.0.1' });
      return listening;
    };

    // The library writes "more that": accept it spelled right too.
    const TOO_MANY_TOKENS =
      /^Syntax Error: Document contains more tha[tn] 1000 tokens\. Parsing aborted\.$/;
    /** The braces are two tokens, and each repeat of the field one more. */
    const repeated = (fields: number) => `{ ${'__typename '.repeat(fields)}}`;

    it('answers a query of exactly 1,000 tokens as today', async () => {
      // 2 braces, 124 x 7 tokens and 124 + 6 fields: 1,000 tokens, 130 fields.
      const query = `{ ${'__typename @include(if:true) '.repeat(124)}${'__typename '.repeat(6)}}`;
      const result = await gqlResponse(app, query, { cookie });
      assert.equal(result.statusCode, 200, result.body);
      assert.deepEqual(JSON.parse(result.body), {
        data: { __typename: 'Query' },
      });
    });

    const chain = Array.from(
      { length: 10_000 },
      (_, n) => `fragment f${n} on Query { ...f${n + 1} }`,
    ).join(' ');

    for (const [name, query] of [
      [
        '1,001 tokens',
        `{ ${'__typename @include(if:true) '.repeat(124)}${'__typename '.repeat(7)}}`,
      ],
      ['20,000 open lists', `{ a(x: ${'['.repeat(20_000)}`],
      [
        'a chain of 10,000 fragments',
        `{ ...f0 } ${chain} fragment f10000 on Query { __typename }`,
      ],
    ] as const) {
      it(`answers ${name} with 400`, async () => {
        // A comment is no token, so it does not move the count.
        const sent = await assertRefused(
          json({ query: `${query} # ${SECRET}` }),
          400,
          TOO_MANY_TOKENS,
        );
        // GraphQL's own error, so it says where, as a syntax error does.
        const [error] = JSON.parse(sent.response.body).errors;
        assert.deepEqual(Object.keys(error).sort(), ['locations', 'message']);
        assertLoggedOnce(sent, 400);
      });
    }

    const TOO_MANY_FIELDS =
      'query may select at most 300 fields, counting a fragment each time it is used';
    const TOO_MANY_PAGE_FIELDS =
      'query may select at most 60 fields when it asks for publicStatusPage, counting a fragment each time it is used';

    for (const [name, query] of [
      ['300 fields', repeated(300)],
      [
        'full introspection',
        getIntrospectionQuery({
          descriptions: true,
          specifiedByUrl: true,
          directiveIsRepeatable: true,
          schemaDescription: true,
          inputValueDeprecation: true,
          oneOf: true,
        }),
      ],
    ] as const) {
      it(`answers ${name} as today`, async () => {
        const result = await gqlResponse(app, query, { cookie });
        assert.equal(result.statusCode, 200, result.body);
        assert.equal(JSON.parse(result.body).errors, undefined);
      });
    }

    /** `overallStatus` this many times, plus the page itself. */
    const pageFields = (times: number) =>
      `publicStatusPage(orgSlug: "${tag}") { ${'overallStatus '.repeat(times)}}`;

    it('answers 60 fields with the public page as today', async () => {
      const result = await gqlResponse(app, `{ ${pageFields(59)} }`);
      assert.equal(result.statusCode, 200, result.body);
      assert.equal(JSON.parse(result.body).errors, undefined);
    });

    /** Two fragments on each level, and each spreads both of the next. */
    const paired = (levels: number) => {
      let query = '{__schema{types{...f0 ...g0}}}';
      for (let i = 0; i < levels; i += 1) {
        for (const k of ['f', 'g']) {
          query += `fragment ${k}${i} on __Type{ofType{${i + 1 < levels ? `...f${i + 1} ...g${i + 1}` : 'name'}}}`;
        }
      }
      return query;
    };

    for (const [name, query, message] of [
      ['301 fields', repeated(301), TOO_MANY_FIELDS],
      // Without the limit, 20 levels take validation a quarter of a second, so
      // this fails. 38 fit in 1,000 tokens and would not come back: they are in
      // the unit spec, which validates nothing.
      ['20 levels of paired fragments', paired(20), TOO_MANY_FIELDS],
      [
        'a fragment that uses itself',
        '{ ...A } fragment A on Query { ...A }',
        TOO_MANY_FIELDS,
      ],
      [
        '61 fields with the public page',
        `{ ${pageFields(60)} }`,
        TOO_MANY_PAGE_FIELDS,
      ],
      [
        'the public page through a fragment',
        `{ ...P } fragment P on Query { ${pageFields(59)} }`,
        TOO_MANY_PAGE_FIELDS,
      ],
      [
        'page fields multiplied through nested fragments',
        `{ publicStatusPage(orgSlug: "${tag}") { ${'a: uptime { services { ...S } } '.repeat(3)}} } fragment S on PublicStatusUptimeService { ${'b: serviceId '.repeat(20)}}`,
        TOO_MANY_PAGE_FIELDS,
      ],
    ] as const) {
      it(`answers ${name} with 400`, async () => {
        const sent = await assertRefused(
          json({ query: `${query} # ${SECRET}` }),
          400,
          message,
        );
        assert.deepEqual(JSON.parse(sent.response.body), {
          data: null,
          errors: [{ message }],
        });
        assertLoggedOnce(sent, 400);
      });
    }

    it('keeps no query, so that long ones cannot fill the memory', async () => {
      // The library runs this hook only for a query it does not remember.
      let read = 0;
      app.graphql.addHook('preValidation', async (_schema, document) => {
        const [first] = document.definitions;
        if (first?.kind !== 'OperationDefinition') return;
        if (first.name?.value === 'Again') read += 1;
      });
      // It keeps what it answers and what it refuses in two places.
      for (const [query, status] of [
        ['query Again { __typename }', 200],
        ['query Again { nope }', 400],
      ] as const) {
        read = 0;
        for (let time = 0; time < 2; time += 1) {
          const result = await gqlResponse(app, query, { cookie });
          assert.equal(result.statusCode, status, result.body);
        }
        assert.equal(read, 2, query);
      }
    });

    it('checks //graphql as it checks /graphql', async () => {
      // Injected as a whole URL, or `//graphql` is read as a host name.
      const url = 'http://localhost//graphql';
      const got = await assertRefused(
        { method: 'GET', url },
        405,
        'GraphQL over HTTP takes POST only',
      );
      assert.equal(got.response.headers.allow, 'POST');
      assertLoggedOnce(got, 405);
      const posted = await assertRefused(
        { ...json({ query: '{}' }), url },
        400,
        NOT_JSON,
      );
      assertLoggedOnce(posted, 400);
    });

    /** Sends part of a body over a real socket, then hangs up. */
    async function hangUp(path: string) {
      const { hostname, port } = new URL(await baseUrl());
      const id = randomUUID();
      const logged = () =>
        logLines.filter((line) => {
          const entry = JSON.parse(line);
          return entry.reqId === id || entry.correlationId === id;
        });
      const failures = () =>
        logged().filter(
          (line) =>
            !['incoming request', 'request completed'].includes(
              JSON.parse(line).msg,
            ),
        );
      const until = async (done: () => boolean) => {
        const deadline = Date.now() + 5_000;
        while (!done()) {
          assert.ok(Date.now() < deadline, 'nothing was logged');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };

      const socket = connect(Number(port), hostname);
      try {
        socket.write(
          [
            `POST ${path} HTTP/1.1`,
            `Host: ${hostname}`,
            `request-id: ${id}`,
            'Content-Type: application/json',
            'Content-Length: 1000',
            '',
            `{"query":"${SECRET}`,
          ].join('\r\n'),
        );
        await until(() => logged().length > 0);
      } finally {
        socket.destroy();
      }
      await until(() => failures().length > 0);
      // A second line would follow the first at once.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        entries: failures().map((line) => JSON.parse(line)),
        lines: logged(),
      };
    }

    for (const path of ['/graphql', '/api/v1/services']) {
      it(`logs a hang-up on ${path} once, at info, with no stack`, async () => {
        const { entries, lines } = await hangUp(path);
        assert.equal(entries.length, 1, JSON.stringify(entries));
        assert.equal(entries[0].level, 30);
        assert.equal(entries[0].statusCode, 400);
        assert.equal(entries[0].msg, 'aborted');
        assert.equal(entries[0].err, undefined);
        for (const line of lines) assert.ok(!line.includes(SECRET), line);
      });
    }

    const createUrl = (slug: string) =>
      `/graphql?query=${encodeURIComponent(
        `mutation { createService(input: { name: "Head", slug: "${slug}" }) }`,
      )}`;

    const written = (slug: string) =>
      sql.begin(async (transaction) => {
        const tx = transaction as unknown as typeof sql;
        await tx`select set_config('app.current_org_id', ${orgId}, true)`;
        return tx`select "id" from services where slug = ${slug}`;
      });

    it('refuses a signed-in HEAD mutation, and writes nothing', async () => {
      const slug = `${tag}-head`;
      const sent = await send({
        method: 'HEAD',
        url: createUrl(slug),
        headers: { cookie },
      });

      assert.equal(sent.response.statusCode, 405);
      assert.equal(sent.response.headers.allow, 'POST');
      assert.equal(sent.response.body, '');
      assertLoggedOnce(sent, 405);
      await app.eventBus.drain();
      assert.equal((await written(slug)).length, 0);
    });

    it('refuses a signed-in HEAD that asks to upgrade, and writes nothing', async () => {
      // `@fastify/websocket` leaves the HEAD route on the query handler.
      const slug = `${tag}-head-upgrade`;
      const base = await baseUrl();
      const answer = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = httpRequest(`${base}${createUrl(slug)}`, {
          method: 'HEAD',
          agent: false,
          timeout: 5_000,
          headers: { cookie, connection: 'Upgrade', upgrade: 'websocket' },
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res);
        });
        req.on('upgrade', (res, socket) => {
          socket.destroy();
          resolve(res);
        });
        req.on('timeout', () => req.destroy(new Error('no answer')));
        req.on('error', reject);
        req.end();
      });

      assert.equal(answer.statusCode, 405);
      assert.equal(answer.headers.allow, 'POST');
      await app.eventBus.drain();
      assert.equal((await written(slug)).length, 0);
    });

    it('rations a malformed request like any anonymous one', async () => {
      const max = env.publicSurface.rateLimit.max;
      env.publicSurface.rateLimit.max = 1;
      let limited: FastifyInstance;
      try {
        limited = await buildApp({ logger: false });
      } finally {
        env.publicSurface.rateLimit.max = max;
      }
      try {
        const broken = () => limited.inject(post('{"query":'));
        assert.equal((await broken()).statusCode, 400);
        assert.equal((await broken()).statusCode, 429);
        for (const request of [
          json({}),
          { method: 'GET', url: '/graphql' } as const,
          post(SECRET, 'text/xml'),
        ]) {
          assert.equal((await limited.inject(request)).statusCode, 429);
        }
      } finally {
        await limited.close();
      }
    });
  });
});
