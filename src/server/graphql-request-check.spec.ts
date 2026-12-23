import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { graphqlRequestRefusal } from '@/server/graphql-request-check';

type Req = Parameters<typeof graphqlRequestRefusal>[0];

const make = ({
  url = '/graphql',
  method = 'POST',
  ws = false,
  body,
  validationError,
}: {
  url?: string;
  method?: string;
  ws?: boolean;
  body?: unknown;
  validationError?: Error;
}): Req =>
  ({
    routeOptions: { url },
    method,
    ws,
    body,
    validationError,
  }) as unknown as Req;

const refusalOf = (request: Req) => {
  const refusal = graphqlRequestRefusal(request);
  return refusal && [refusal.statusCode, refusal.message];
};

const POST_ONLY = [405, 'GraphQL over HTTP takes POST only'];
const REQUIRED = [400, 'query is required'];
const NOT_JSON = [400, 'query must be a GraphQL document, not JSON'];

describe('graphqlRequestRefusal', () => {
  it('refuses a GET that is not an upgrade, and every HEAD', () => {
    for (const request of [
      make({ method: 'GET' }),
      make({ method: 'HEAD' }),
      make({ method: 'HEAD', ws: true }),
    ]) {
      assert.deepEqual(refusalOf(request), POST_ONLY);
    }
  });

  it('refuses a missing query', () => {
    for (const body of [
      {},
      { query: '' },
      { query: 123 },
      { query: null },
      null,
      undefined,
    ]) {
      assert.deepEqual(refusalOf(make({ body })), REQUIRED);
    }
  });

  it('refuses a query that is JSON', () => {
    for (const query of [
      '123',
      '{}',
      'null',
      '"query"',
      '{"kind":"Document","definitions":[]}',
    ]) {
      assert.deepEqual(refusalOf(make({ body: { query } })), NOT_JSON, query);
    }
  });

  it('passes a GraphQL document, even one that does not parse', () => {
    for (const query of [
      '{ __typename }',
      'query { services { id } }',
      'mutation { __typename }',
      '{',
      '   ',
    ]) {
      assert.equal(graphqlRequestRefusal(make({ body: { query } })), null);
    }
  });

  it('passes another route, whatever it is sent', () => {
    for (const method of ['GET', 'HEAD', 'POST']) {
      const request = make({ url: '/status/:orgSlug', method });
      assert.equal(graphqlRequestRefusal(request), null);
    }
  });

  it('passes the WebSocket upgrade', () => {
    assert.equal(
      graphqlRequestRefusal(make({ method: 'GET', ws: true })),
      null,
    );
  });

  it('leaves a body the route schema refused to mercurius', () => {
    const request = make({
      body: [],
      validationError: new Error('body must be object'),
    });
    assert.equal(graphqlRequestRefusal(request), null);
  });
});
