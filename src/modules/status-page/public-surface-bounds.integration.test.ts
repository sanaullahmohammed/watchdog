import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { env } from '@/config';
import { buildApp } from '@/server/build-app';
import sql from '@/shared/db/postgres';
import { createService } from '@/shared/testing/fixtures';
import { gqlResponse } from '@/shared/testing/graphql';
import { signUpWithOrg, TEST_ORIGIN } from '@/shared/testing/tenant';

/**
 * Epic 3 retrospective, action item 16 (R-5, R-15): what bounds the anonymous
 * surface, wired up. The rule and the tag have their own unit specs; this is
 * about the route and the schema actually applying them.
 */

const tag = `bounds-${randomBytes(4).toString('hex')}`;

let app: FastifyInstance;
let cookie = '';
let userId = '';
let orgId = '';

const fetchPage = (headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url: `/status/${tag}`, headers });

const ORIGIN = 'https://example.test';

/** The three public headers, and never credentials. */
const assertPublicHeaders = (headers: Record<string, unknown>) => {
  assert.equal(headers['access-control-allow-origin'], '*');
  assert.equal(headers['access-control-expose-headers'], 'ETag, Retry-After');
  // Helmet's default would keep a cross-origin reader out even with CORS.
  assert.equal(headers['cross-origin-resource-policy'], 'cross-origin');
  assert.equal(
    headers['access-control-allow-credentials'],
    undefined,
    'no credentials: a public page is not read with someone else s session',
  );
};

const page = (alias: string) =>
  `${alias}: publicStatusPage(orgSlug: "${tag}") { overallStatus }`;

describe('The public surface, bounded (retrospective R-5, R-15)', () => {
  before(async () => {
    app = await buildApp({ logger: false });
    await app.ready();
    ({ cookie, userId, orgId } = await signUpWithOrg(app, tag));
  });

  after(async () => {
    await sql`delete from "organization" where "id" = ${orgId}`;
    await sql`delete from "user" where "id" = ${userId}`;
    await app.close();
    await sql.end({ timeout: 5 });
  });

  it('serves one page per GraphQL operation, and refuses a second', async () => {
    const one = await gqlResponse(app, `{ ${page('a')} }`);
    assert.equal(one.statusCode, 200, one.body);

    const two = await gqlResponse(app, `{ ${page('a')} ${page('b')} }`);
    assert.equal(two.statusCode, 400, two.body);
    assert.match(
      JSON.parse(two.body).errors[0].message,
      /publicStatusPage may be selected once per operation/,
    );

    // The measurement behind R-5 was a hundred compositions in one request.
    // A query's size stops that many now, and 30 is the most that fits in it.
    const most = await gqlResponse(
      app,
      `{ ${[...Array(30).keys()].map((n) => page(`a${n}`)).join(' ')} }`,
    );
    assert.equal(most.statusCode, 400, most.body.slice(0, 200));
    assert.match(
      JSON.parse(most.body).errors[0].message,
      /once per operation; this one selects it 30 times/,
    );
  });

  it('tells a poller when nothing has changed, and prices the answer at no body', async () => {
    const first = await fetchPage();
    assert.equal(first.statusCode, 200);
    assert.equal(
      first.headers['cache-control'],
      `public, max-age=${env.publicSurface.maxAgeSeconds}`,
    );
    const etag = first.headers.etag as string;
    assert.match(etag, /^"[\w-]+"$/);

    const again = await fetchPage();
    assert.equal(
      again.headers.etag,
      etag,
      'the same state answers the same tag, though generatedAt moved',
    );
    assert.notEqual(
      JSON.parse(again.body).generatedAt,
      JSON.parse(first.body).generatedAt,
    );

    const conditional = await fetchPage({ 'if-none-match': etag });
    assert.equal(conditional.statusCode, 304);
    assert.equal(conditional.body, '');
    assert.equal(conditional.headers['content-length'], undefined);
    assert.equal(conditional.headers.etag, etag);

    const stale = await fetchPage({ 'if-none-match': '"not-this-one"' });
    assert.equal(stale.statusCode, 200);
  });

  it('answers a new tag once the page says something new', async () => {
    const before = (await fetchPage()).headers.etag;

    await createService(app, cookie, {
      name: 'Checkout',
      slug: `${tag}-checkout`,
    });
    await app.eventBus.drain();

    assert.notEqual((await fetchPage()).headers.etag, before);
  });

  it('lets a browser on any origin read the page, and revalidate it', async () => {
    const read = await fetchPage({ origin: ORIGIN });
    assert.equal(read.statusCode, 200);
    assertPublicHeaders(read.headers);

    const notModified = await fetchPage({
      origin: ORIGIN,
      'if-none-match': read.headers.etag as string,
    });
    assert.equal(notModified.statusCode, 304);
    assertPublicHeaders(notModified.headers);

    // A miss is read by the same script, so it needs the headers too: an
    // unknown slug, and one outside the slug rule.
    for (const slug of [`${tag}-missing`, 'Not_A_Slug']) {
      const miss = await app.inject({
        method: 'GET',
        url: `/status/${slug}`,
        headers: { origin: ORIGIN },
      });
      assert.equal(miss.statusCode, 404, miss.body);
      assertPublicHeaders(miss.headers);
    }

    // `If-None-Match` is not CORS-safelisted, so revalidating is preflighted.
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: `/status/${tag}`,
      headers: {
        origin: 'https://example.test',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'if-none-match',
      },
    });
    assert.equal(preflight.statusCode, 204);
    assertPublicHeaders(preflight.headers);
    assert.match(
      preflight.headers['access-control-allow-headers'] as string,
      /if-none-match/,
    );
    assert.match(
      preflight.headers['access-control-allow-methods'] as string,
      /GET/,
    );
  });

  const headPage = (url: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'HEAD',
      url,
      headers: { origin: ORIGIN, ...headers },
    });

  it('answers HEAD with a matching tag 304, with no body and no content-length', async () => {
    const get = await fetchPage({ origin: ORIGIN });
    assert.equal(get.statusCode, 200);
    const etag = get.headers.etag as string;

    const matching = await headPage(`/status/${tag}`, {
      'if-none-match': etag,
    });
    assert.equal(matching.statusCode, 304);
    assert.equal(matching.body, '');
    assert.equal(matching.headers['content-length'], undefined);
    assert.equal(matching.headers.etag, etag);
    assertPublicHeaders(matching.headers);
  });

  it('answers HEAD with another tag like the GET, without a body', async () => {
    const get = await fetchPage({ origin: ORIGIN });
    const other = await headPage(`/status/${tag}`, {
      'if-none-match': '"not-this-one"',
    });
    assert.equal(other.statusCode, 200);
    assert.equal(other.body, '');
    assert.ok(other.headers['content-length']);
    assert.equal(
      other.headers['content-length'],
      get.headers['content-length'],
    );
    assert.equal(other.headers.etag, get.headers.etag);
    assert.equal(other.headers['cache-control'], get.headers['cache-control']);
    assertPublicHeaders(other.headers);
  });

  it('answers HEAD for an unknown slug 404, like the GET, without a body', async () => {
    for (const slug of [`${tag}-missing`, 'Not_A_Slug']) {
      const get = await app.inject({
        method: 'GET',
        url: `/status/${slug}`,
        headers: { origin: ORIGIN },
      });
      const miss = await headPage(`/status/${slug}`);
      assert.equal(miss.statusCode, 404, slug);
      assert.equal(miss.body, '', slug);
      assert.equal(
        miss.headers['content-length'],
        get.headers['content-length'],
        slug,
      );
      assertPublicHeaders(miss.headers);
    }
  });

  it('answers 304 to a weak tag, a list and *, and 404 to * on a missing page', async () => {
    const get = await fetchPage({ origin: ORIGIN });
    assert.equal(get.statusCode, 200);
    const etag = get.headers.etag as string;

    for (const method of ['GET', 'HEAD'] as const) {
      for (const header of [`W/${etag}`, `"other", W/${etag}`, '*']) {
        const res = await app.inject({
          method,
          url: `/status/${tag}`,
          headers: { origin: ORIGIN, 'if-none-match': header },
        });
        const label = `${method} ${header}`;
        assert.equal(res.statusCode, 304, label);
        assert.equal(res.body, '', label);
        assert.equal(res.headers['content-length'], undefined, label);
        assert.equal(res.headers.etag, etag, label);
        assert.equal(
          res.headers['cache-control'],
          get.headers['cache-control'],
          label,
        );
        assertPublicHeaders(res.headers);
      }

      for (const slug of [`${tag}-missing`, 'Not_A_Slug']) {
        const url = `/status/${slug}`;
        const headers = { origin: ORIGIN };
        const plain = await app.inject({ method, url, headers });
        const miss = await app.inject({
          method,
          url,
          headers: { ...headers, 'if-none-match': '*' },
        });
        const label = `${method} ${slug}`;
        assert.equal(plain.statusCode, 404, label);
        assert.equal(miss.statusCode, 404, label);
        assert.equal(
          miss.headers['content-length'],
          plain.headers['content-length'],
          label,
        );
        assert.equal(miss.headers.etag, undefined, label);
        assert.equal(
          miss.body.replace(/"correlationId":"[^"]*"/, ''),
          plain.body.replace(/"correlationId":"[^"]*"/, ''),
          label,
        );
        assertPublicHeaders(miss.headers);
      }
    }
  });

  it('rations HEAD and GET of the page from one bucket', async () => {
    const limited = await buildApp({ logger: false });
    await limited.ready();
    try {
      let lastGet: Awaited<ReturnType<typeof limited.inject>> | undefined;
      for (let sent = 0; sent <= env.publicSurface.rateLimit.max; sent += 1) {
        lastGet = await limited.inject({
          method: 'GET',
          url: `/status/${tag}`,
          headers: { origin: ORIGIN },
        });
        if (lastGet.statusCode === 429) break;
      }
      assert.equal(lastGet?.statusCode, 429);
      const head = await limited.inject({
        method: 'HEAD',
        url: `/status/${tag}`,
        headers: { origin: ORIGIN },
      });
      assert.equal(head.statusCode, 429);
      assert.equal(head.body, '');
      assert.equal(
        head.headers['content-length'],
        lastGet.headers['content-length'],
      );
      assertPublicHeaders(head.headers);
      assert.ok(head.headers['retry-after']);
    } finally {
      await limited.close();
    }
  });

  it('gives a router miss under /status the uniform miss and the public headers', async () => {
    const route = await app.inject({
      method: 'GET',
      url: `/status/${tag}-missing`,
      headers: { origin: ORIGIN },
    });
    const { correlationId: _r, ...routeBody } = route.json();
    const cases: [string, string][] = [
      ['GET', '/status/x/'],
      ['GET', '/status/a/b'],
      ['GET', '/status'],
      ['GET', '//status/x/'],
      ['POST', `/status/${tag}`],
      ['HEAD', '/status/a/b'],
      ['OPTIONS', '/status/x/'],
      ['DELETE', '/status/a/b'],
      ['PUT', '/status'],
      ['PATCH', '/status/x/'],
    ];
    for (const [method, url] of cases) {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: { origin: ORIGIN },
      });
      const label = `${method} ${url}`;
      assert.equal(res.statusCode, 404, `${label} ${res.body}`);
      assertPublicHeaders(res.headers);
      if (method === 'HEAD') {
        assert.equal(res.body, '', label);
        continue;
      }
      const { correlationId, ...body } = res.json();
      assert.ok(correlationId, label);
      assert.deepEqual(body, routeBody, label);
    }
  });

  it('rations router misses like the page', async () => {
    const limited = await buildApp({ logger: false });
    await limited.ready();
    try {
      const max = env.publicSurface.rateLimit.max;
      // Each catch-all route keeps its own bucket, so each path is flooded alone.
      for (const url of ['/status', '/status/a/b']) {
        let refused: Awaited<ReturnType<typeof app.inject>> | undefined;
        for (let sent = 1; sent <= max + 2 && !refused; sent += 1) {
          const res = await limited.inject({
            method: 'GET',
            url,
            headers: { origin: ORIGIN },
          });
          if (res.statusCode === 429) refused = res;
        }
        assert.ok(refused, `${url}: router misses were not rationed`);
        assertPublicHeaders(refused.headers);
        assert.ok(refused.headers['retry-after'], url);
      }
    } finally {
      await limited.close();
    }
  });

  it('answers a malformed URL under /status/ with a plain 400 and the public headers', async () => {
    for (const url of [
      '/status/%E0',
      '/status/%E0/events',
      '//status/%E0',
      '/status/%E0?x=1',
    ]) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { origin: ORIGIN },
      });
      assert.equal(res.statusCode, 400, `${url} ${res.body}`);
      assertPublicHeaders(res.headers);
      assert.ok(!res.body.includes('%E0'), `${url}: the path is not echoed`);
      assert.deepEqual(Object.keys(res.json()).sort(), [
        'correlationId',
        'error',
        'message',
        'statusCode',
      ]);
    }

    const head = await app.inject({
      method: 'HEAD',
      url: '/status/%E0',
      headers: { origin: ORIGIN },
    });
    assert.equal(head.statusCode, 400);
    assertPublicHeaders(head.headers);
    assert.equal(head.body, '');
  });

  it('changes nothing outside /status', async () => {
    const cases: [string, string, number][] = [
      ['GET', '/statusx', 404],
      ['GET', '/statusx%E0', 400],
      ['GET', '/api/nope', 404],
      ['GET', '/api/%E0', 400],
      ['GET', '/api/%E0?r=/status/', 400],
      ['POST', '/graphql', 400],
    ];
    for (const [method, url, status] of cases) {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: { origin: ORIGIN },
      });
      const label = `${method} ${url}`;
      assert.equal(res.statusCode, status, `${label} ${res.body}`);
      assert.equal(
        res.headers['access-control-allow-origin'],
        undefined,
        label,
      );
      assert.equal(res.body.includes('Status page not found'), false, label);
      if (status === 404 && url === '/statusx') {
        assert.equal(
          res.body,
          '{"message":"Route GET:/statusx not found","error":"Not Found","statusCode":404}',
        );
      }
      if (url === '/graphql') {
        assert.equal(
          res.body,
          '{"data":null,"errors":[{"message":"body must be object"}]}',
        );
      }
      if (url === '/api/nope') {
        assert.equal(
          res.body,
          '{"message":"Route GET:/api/nope not found","error":"Not Found","statusCode":404}',
        );
      }
      if (url.startsWith('/api/%E0') || url === '/statusx%E0') {
        assert.equal(
          res.body,
          JSON.stringify({
            error: 'Bad Request',
            code: 'FST_ERR_BAD_URL',
            message: `'${url}' is not a valid url component`,
            statusCode: 400,
          }),
          label,
        );
      }
    }
  });

  it('keeps answering after a method the router does not know', async () => {
    const exotic = ['/api/%E0', '/status/%E0'];
    for (const url of exotic) {
      const res = await app.inject({
        method: 'PROPFIND' as 'GET',
        url,
        headers: { origin: ORIGIN },
      });
      assert.equal(res.statusCode, 404, `PROPFIND ${url} ${res.body}`);
    }
    assert.equal((await fetchPage({ origin: ORIGIN })).statusCode, 200);
  });

  it('keeps the admin surface closed to other origins', async () => {
    // The global CORS setting stays `origin: false`: the page opted itself in,
    // and nothing else did.
    const admin = await app.inject({
      method: 'GET',
      url: '/api/v1/services',
      headers: { cookie, origin: 'https://example.test' },
    });
    assert.equal(admin.headers['access-control-allow-origin'], undefined);
  });

  it('answers a junk cookie normally while under the limit', async () => {
    // The shared app, never flooded: its bucket holds a handful of requests.
    const send = (query: string) =>
      gqlResponse(app, query, { headers: { cookie: 'junk=cookie' } });
    const open = await send(`{ ${page('a')} }`);
    assert.equal(open.statusCode, 200, open.body);
    assert.equal(JSON.parse(open.body).errors, undefined, open.body);
    const admin = await send('{ services { id } }');
    assert.equal(admin.statusCode, 200, admin.body);
    const errors = JSON.parse(admin.body).errors;
    assert.ok(Array.isArray(errors), admin.body);
    assert.match(JSON.stringify(errors), /UNAUTHENTICATED/);
  });

  it('rations anonymous callers by IP, on both surfaces', async () => {
    // Its own instance: the limiter counts per app, and a spent bucket would
    // otherwise answer 429 to every later test in this file.
    const limited = await buildApp({ logger: false });
    await limited.ready();
    const max = env.publicSurface.rateLimit.max;

    /** Sends the same request until it is refused, or gives up past the limit. */
    type Response = Awaited<ReturnType<typeof app.inject>>;
    const flood = async (send: () => Promise<Response>) => {
      for (let sent = 1; sent <= max + 2; sent += 1) {
        const response = await send();
        if (response.statusCode === 429) return { sent, response };
      }
      return { sent: max + 2, response: undefined };
    };

    try {
      // Each surface has its own bucket: the page's comes from its route's
      // config, and anonymous GraphQL's from the hook.
      const page = await flood(() =>
        limited.inject({
          method: 'GET',
          url: `/status/${tag}`,
          headers: { origin: ORIGIN },
        }),
      );
      assert.ok(page.response, `the page was not rationed within ${max + 2}`);
      assert.equal(page.sent, max + 1, 'refused the request after the limit');
      assertPublicHeaders(page.response.headers);
      assert.match(
        page.response.headers['access-control-expose-headers'] as string,
        /Retry-After/,
      );
      assert.equal(JSON.parse(page.response.body).error, 'Too Many Requests');
      assert.ok(
        page.response.headers['retry-after'],
        'and says when to come back',
      );

      const anonymous = await flood(() =>
        gqlResponse(limited, '{ __typename }'),
      );
      assert.ok(anonymous.response, 'anonymous GraphQL was not rationed');
      // GraphQL's own shape: mercurius formats what a hook throws for its
      // route, and the message passes through because it is an ExceptionBase.
      assert.match(
        JSON.parse(anonymous.response.body).errors[0].message,
        /Rate limit exceeded, retry in \d+ seconds/,
      );

      // The bucket is spent, so every way of arriving without a valid session
      // is refused: a junk cookie, a signed-out one, the GET and HEAD
      // transports, and a doubled slash.
      const query = encodeURIComponent('{ __typename }');
      const refused = (response: Response, withBody = true) => {
        assert.equal(response.statusCode, 429, response.body);
        assert.ok(
          response.headers['retry-after'],
          'and says when to come back',
        );
        if (!withBody) return;
        const body = JSON.parse(response.body);
        assert.match(
          body.errors?.[0]?.message ?? body.message,
          /Rate limit exceeded, retry in \d+ seconds/,
        );
      };
      const json = { 'content-type': 'application/json' };
      const post = (url: string, headers: Record<string, string>) =>
        limited.inject({
          method: 'POST',
          url,
          headers: { ...json, ...headers },
          payload: { query: '{ __typename }' },
        });

      refused(
        await gqlResponse(limited, '{ __typename }', {
          headers: { cookie: 'junk=cookie' },
        }),
      );
      refused(
        await gqlResponse(limited, '{ __typename }', {
          headers: {
            cookie: 'better-auth.session_token=forged.not-a-signature',
          },
        }),
      );

      const signedOut = await signUpWithOrg(limited, `${tag}-out`);
      try {
        const live = await gqlResponse(limited, '{ __typename }', {
          headers: { cookie: signedOut.cookie },
        });
        assert.notEqual(live.statusCode, 429, 'a live session is exempt');
        const out = await limited.inject({
          method: 'POST',
          url: '/api/auth/sign-out',
          headers: { cookie: signedOut.cookie, origin: TEST_ORIGIN, ...json },
          payload: {},
        });
        assert.equal(out.statusCode, 200, out.body);
        refused(
          await gqlResponse(limited, '{ __typename }', {
            headers: { cookie: signedOut.cookie },
          }),
        );
      } finally {
        await sql`delete from "organization" where "id" = ${signedOut.orgId}`;
        await sql`delete from "user" where "id" = ${signedOut.userId}`;
      }

      refused(
        await limited.inject({ method: 'GET', url: `/graphql?query=${query}` }),
      );
      refused(
        await limited.inject({
          method: 'HEAD',
          url: `/graphql?query=${query}`,
        }),
        false,
      );
      refused(await post('//graphql', {}));

      // An operator's request carries a session, and is not rationed with them,
      // although both buckets above are now spent.
      const operator = await gqlResponse(limited, '{ services { id } }', {
        cookie,
      });
      assert.notEqual(operator.statusCode, 429, operator.body);
    } finally {
      await limited.close();
    }
  });
});
