import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { inspect } from 'node:util';
import { gzipSync } from 'node:zlib';
import pino from 'pino';
import {
  LlmProviderError,
  type LlmStructuredRequest,
  type LlmUsage,
} from '@/modules/ai/domain/llm-provider.port';
import { logFailure } from '@/server/error-logging';
import { scrubbedLoggerOptions } from '@/shared/db/sql-debug';
import {
  completion,
  json,
  type LlmStub,
  startLlmStub,
} from '@/shared/testing/llm-stub';
import { captureLogs } from '@/shared/testing/logs';
import { closedPort } from '@/shared/testing/smtp-stub';
import { AzureAiFoundryLlmProvider } from './azure-ai-foundry-provider';

/**
 * Story 7.1: the adapter against a local stub. Every case checks the whole
 * error and how many requests reached the stub, because each request is paid.
 */

// Shaped like a code and an id, so only the check for the key can drop it.
const KEY = 'made-up-key-0123456789';
const PROMPT = 'the database of Northwind is down';
/** The counts as the stub's answers give them, and as the adapter does. */
const WIRE_USAGE = { prompt_tokens: 11, completion_tokens: 22 };
const USAGE = { inputTokens: 11, outputTokens: 22 };

let stub: LlmStub;
let elsewhere: LlmStub;

before(async () => {
  stub = await startLlmStub();
  elsewhere = await startLlmStub();
});
after(async () => {
  await stub.close();
  await elsewhere.close();
});
beforeEach(() => {
  stub.requests.length = 0;
  elsewhere.requests.length = 0;
});

const provider = (endpoint = stub.origin, apiKey = KEY) =>
  new AzureAiFoundryLlmProvider({
    endpoint,
    apiKey,
    deploymentName: 'made-up-deployment',
  });

function request(
  overrides: Partial<LlmStructuredRequest<unknown>> = {},
): LlmStructuredRequest<unknown> {
  return {
    purpose: 'connection-check',
    messages: [
      { role: 'system', content: 'Answer in JSON.' },
      { role: 'user', content: PROMPT },
    ],
    output: { name: 'anything', schema: {}, parse: (value) => value },
    maxOutputTokens: 100,
    signal: AbortSignal.timeout(20_000),
    ...overrides,
  };
}

async function failureOf(call: Promise<unknown>): Promise<LlmProviderError> {
  try {
    await call;
  } catch (error) {
    assert.ok(error instanceof LlmProviderError, inspect(error));
    return error;
  }
  assert.fail('the call did not fail');
}

/** The whole of what a failure holds. A field not named must be unset. */
function assertFailure(
  error: LlmProviderError,
  expected: {
    failure: string;
    status?: number;
    code?: string;
    requestId?: string;
    usage?: LlmUsage;
  },
) {
  const { failure, status, code, requestId, usage } = error;
  assert.deepEqual(
    { failure, status, code, requestId, usage },
    {
      status: undefined,
      code: undefined,
      requestId: undefined,
      usage: undefined,
      ...expected,
    },
  );
  assert.ok(!('cause' in error), 'the error has a cause');
}

/** A failure of an answer with the stub's usual status and id. */
const answered = (failure: string, code?: string) => ({
  failure,
  status: 200,
  requestId: 'request-1',
  code,
});

describe('a good answer', () => {
  it('gives the value, the token counts and the id, without the reasoning', async () => {
    stub.answer = completion('{"ok":true}', {
      message: { reasoning_content: 'thinking aloud' },
      // Beside the stub's `apim-request-id`, which is the one to take.
      headers: { 'x-request-id': 'second-choice' },
    });
    const result = await provider().completeStructured(request());

    assert.deepEqual(result, {
      value: { ok: true },
      usage: { inputTokens: 11, outputTokens: 22 },
      providerRequestId: 'request-1',
    });
    assert.ok(!JSON.stringify(result).includes('thinking aloud'));
    assert.equal(stub.requests.length, 1);
  });

  it('sends one POST with the key in the Authorization header only', async () => {
    stub.answer = completion('{}');
    await provider().completeStructured(request());

    const [sent] = stub.requests;
    assert.equal(sent.method, 'POST');
    assert.equal(sent.path, '/openai/v1/chat/completions');
    assert.equal(sent.headers.authorization, `Bearer ${KEY}`);
    assert.equal(sent.headers['content-type'], 'application/json');
    assert.equal(
      sent.headers['content-length'],
      String(Buffer.byteLength(sent.body)),
    );
    assert.equal(sent.headers['transfer-encoding'], undefined);
    const { authorization: _, ...headers } = sent.headers;
    assert.ok(!JSON.stringify([headers, sent.path, sent.body]).includes(KEY));
  });

  it('sends four fields only, whatever hint the request gives', async () => {
    stub.answer = completion('{}');
    // A message with more than its role and content, as a caller's row may be.
    const messages = [{ role: 'user' as const, content: PROMPT, name: 'Ana' }];
    await provider().completeStructured(
      request({ messages, temperature: 0.2 }),
    );

    assert.deepEqual(JSON.parse(stub.requests[0].body), {
      model: 'made-up-deployment',
      messages: [{ role: 'user', content: PROMPT }],
      response_format: { type: 'json_object' },
      max_completion_tokens: 100,
    });
  });

  it('takes x-request-id when there is no apim-request-id', async () => {
    stub.answer = (response) =>
      response.writeHead(200, { 'x-request-id': 'second-choice' }).end(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '1' } }],
        }),
      );
    assert.deepEqual(await provider().completeStructured(request()), {
      value: 1,
      providerRequestId: 'second-choice',
    });
  });

  it('takes x-request-id when apim-request-id does not look like an id', async () => {
    stub.answer = completion('1', {
      headers: {
        'apim-request-id': 'not an id',
        'x-request-id': 'second-choice',
      },
    });
    const result = await provider().completeStructured(request());
    assert.equal(result.providerRequestId, 'second-choice');
  });

  it('leaves out a token count that is not a whole number from 0', async () => {
    for (const bad of [-1, 1.5, '11', null]) {
      stub.answer = completion('1', {
        usage: { prompt_tokens: bad, completion_tokens: 0 },
      });
      const { usage } = await provider().completeStructured(request());
      assert.deepEqual(usage, { outputTokens: 0 }, String(bad));
    }
  });
});

describe('a refusal', () => {
  for (const status of [201, 204, 400, 401, 404, 421, 429, 500, 503]) {
    it(`sends one request for a ${status}`, async () => {
      stub.answer = json(status, {
        error: { code: 'made_up_code' },
        usage: WIRE_USAGE,
      });
      assertFailure(await failureOf(provider().completeStructured(request())), {
        failure: 'http-status',
        status,
        // A 204 has no body to read a code from.
        code: status === 204 ? undefined : 'made_up_code',
        requestId: 'request-1',
      });
      assert.equal(stub.requests.length, 1);
    });
  }

  it('keeps the status when the body is not JSON', async () => {
    stub.answer = json(502, '<html>bad gateway</html>');
    assertFailure(await failureOf(provider().completeStructured(request())), {
      failure: 'http-status',
      status: 502,
      requestId: 'request-1',
    });
    assert.equal(stub.requests.length, 1);
  });

  it('leaves out a code or an id that does not look like one', async () => {
    stub.answer = json(
      400,
      { error: { code: 'x'.repeat(65) } },
      { 'apim-request-id': 'y'.repeat(129) },
    );
    assertFailure(await failureOf(provider().completeStructured(request())), {
      failure: 'http-status',
      status: 400,
    });
    assert.equal(stub.requests.length, 1);
  });

  /** A refusal whose body is bad still says what was refused. */
  async function assertRefused(signal = AbortSignal.timeout(5_000)) {
    assertFailure(
      await failureOf(provider().completeStructured(request({ signal }))),
      { failure: 'http-status', status: 500, requestId: 'request-1' },
    );
    assert.equal(stub.requests.length, 1);
  }

  it('cuts off a body that never ends', async () => {
    let closed: Promise<unknown> | undefined;
    stub.answer = (response) => {
      closed = once(response, 'close');
      response.writeHead(500, { 'apim-request-id': 'request-1' });
      // Past the cap, and never ended.
      response.write('x'.repeat(2_000_000));
    };
    const signal = AbortSignal.timeout(5_000);
    await assertRefused(signal);
    assert.equal(signal.aborted, false, 'only the signal ended the reading');
    await closed;
  });

  it('keeps the status when the body breaks off', async () => {
    stub.answer = half((response) => response.socket?.destroy(), 500);
    await assertRefused();
  });

  it('keeps the status when the signal ends during the body', async () => {
    const controller = new AbortController();
    stub.answer = half(() => controller.abort(), 500);
    await assertRefused(controller.signal);
  });

  for (const status of [301, 302, 303, 307, 308]) {
    it(`follows no ${status}`, async () => {
      stub.answer = json(status, '', {
        location: `${elsewhere.origin}/openai/v1/chat/completions`,
      });
      assertFailure(await failureOf(provider().completeStructured(request())), {
        failure: 'http-status',
        status,
        requestId: 'request-1',
      });
      assert.equal(stub.requests.length, 1);
      assert.equal(elsewhere.requests.length, 0);
    });
  }
});

/** A good answer of exactly `size` bytes. */
function sized(size: number) {
  const of = (reasoning: string) =>
    JSON.stringify({
      choices: [
        {
          finish_reason: 'stop',
          message: { content: '1', reasoning_content: reasoning },
        },
      ],
    });
  const body = of('r'.repeat(size - of('').length));
  assert.equal(Buffer.byteLength(body), size);
  return body;
}

describe('a very long answer', () => {
  it('reads 1,000,000 bytes', async () => {
    stub.answer = json(200, sized(1_000_000));
    const { value } = await provider().completeStructured(request());
    assert.equal(value, 1);
  });

  it('refuses one byte more', async () => {
    stub.answer = json(200, sized(1_000_001));
    assertFailure(
      await failureOf(provider().completeStructured(request())),
      answered('too-large'),
    );
    assert.equal(stub.requests.length, 1);
  });

  it('counts the bytes after unpacking', async () => {
    stub.answer = (response) =>
      response
        .writeHead(200, {
          'content-encoding': 'gzip',
          'apim-request-id': 'request-1',
        })
        .end(gzipSync(sized(1_000_001)));
    assertFailure(
      await failureOf(provider().completeStructured(request())),
      answered('too-large'),
    );
    assert.equal(stub.requests.length, 1);
  });

  it('cuts off one that never ends', async () => {
    let closed: Promise<unknown> | undefined;
    stub.answer = (response) => {
      closed = once(response, 'close');
      response.writeHead(200, { 'apim-request-id': 'request-1' });
      const chunk = 'x'.repeat(64 * 1024);
      const write = () => {
        while (!response.destroyed && response.write(chunk));
      };
      response.on('drain', write);
      write();
    };
    assertFailure(
      await failureOf(provider().completeStructured(request())),
      answered('too-large'),
    );
    await closed;
    assert.equal(stub.requests.length, 1);
  });
});

describe('an answer that stopped early', () => {
  for (const [reason, code] of [
    ['length', 'length'],
    ['content_filter', 'content_filter'],
    [null, undefined],
    ['not a code', undefined],
    [KEY, undefined],
  ] as const) {
    it(`refuses the finish_reason ${reason}`, async () => {
      stub.answer = completion('{}', { finishReason: reason });
      assertFailure(await failureOf(provider().completeStructured(request())), {
        ...answered('finish-reason', code),
        usage: USAGE,
      });
      assert.equal(stub.requests.length, 1);
    });
  }
});

describe('an answer with nothing in it', () => {
  for (const [label, answer, usage] of [
    ['no choices and no counts', json(200, {}), undefined],
    [
      'an empty list of choices',
      json(200, { choices: [], usage: WIRE_USAGE }),
      USAGE,
    ],
    ['a body that is null', json(200, 'null'), undefined],
    ['no content', completion(undefined), USAGE],
    ['content null', completion(null), USAGE],
    ['content empty', completion(''), USAGE],
    ['content blank', completion(' \n '), USAGE],
  ] as const) {
    it(`refuses ${label}`, async () => {
      stub.answer = answer;
      assertFailure(await failureOf(provider().completeStructured(request())), {
        ...answered('empty'),
        usage,
      });
      assert.equal(stub.requests.length, 1);
    });
  }
});

describe('an answer that is not JSON', () => {
  for (const [label, answer, usage] of [
    ['an HTML body', json(200, '<html>hello</html>'), undefined],
    ['a sentence as content', completion('The database is down.'), USAGE],
  ] as const) {
    it(`refuses ${label}`, async () => {
      stub.answer = answer;
      assertFailure(await failureOf(provider().completeStructured(request())), {
        ...answered('not-json'),
        usage,
      });
      assert.equal(stub.requests.length, 1);
    });
  }
});

describe('an answer of the wrong shape', () => {
  it('is refused without the answer in the error', async () => {
    stub.answer = completion('{"secret":"what the model said"}');
    const output = {
      name: 'picky',
      schema: {},
      parse: (value: unknown) => {
        throw new Error(`not this: ${JSON.stringify(value)}`);
      },
    };
    const error = await failureOf(
      provider().completeStructured(request({ output })),
    );
    assertFailure(error, { ...answered('wrong-shape'), usage: USAGE });
    assert.ok(!inspect(error, { depth: 9 }).includes('what the model said'));
    assert.equal(stub.requests.length, 1);
  });
});

describe('connection trouble', () => {
  it('is a network failure when the connection is refused', async () => {
    const endpoint = `http://127.0.0.1:${await closedPort()}`;
    assertFailure(
      await failureOf(provider(endpoint).completeStructured(request())),
      { failure: 'network', code: 'ECONNREFUSED' },
    );
    assert.equal(stub.requests.length, 0);
  });

  it('sends once when the server hangs up before the answer', async () => {
    stub.answer = (response) => response.socket?.destroy();
    assertFailure(await failureOf(provider().completeStructured(request())), {
      failure: 'network',
      code: 'UND_ERR_SOCKET',
    });
    assert.equal(stub.requests.length, 1);
  });

  it('sends once on a connection an earlier call left open', async () => {
    const llm = provider();
    stub.answer = completion('1');
    await llm.completeStructured(request());
    stub.answer = (response) => response.socket?.destroy();
    assertFailure(await failureOf(llm.completeStructured(request())), {
      failure: 'network',
      code: 'UND_ERR_SOCKET',
    });
    assert.equal(stub.requests.length, 2);
  });

  it('is a network failure when it hangs up in the middle', async () => {
    stub.answer = half((response) => response.socket?.destroy());
    assertFailure(
      await failureOf(provider().completeStructured(request())),
      answered('network', 'UND_ERR_SOCKET'),
    );
    assert.equal(stub.requests.length, 1);
  });

  it('is a network failure when the body cannot be unpacked', async () => {
    stub.answer = json(200, 'not gzip at all', { 'content-encoding': 'gzip' });
    assertFailure(
      await failureOf(provider().completeStructured(request())),
      answered('network', 'Z_DATA_ERROR'),
    );
    assert.equal(stub.requests.length, 1);
  });

  // What a proxy that opens TLS, or a missing root certificate, usually gives.
  it('keeps a Node code as long as UNABLE_TO_GET_ISSUER_CERT_LOCALLY', async (t) => {
    const code = 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY';
    t.mock.method(globalThis, 'fetch', async () => {
      throw new TypeError('fetch failed', { cause: { code } });
    });
    assertFailure(await failureOf(provider().completeStructured(request())), {
      failure: 'network',
      code,
    });
  });

  it('keeps a key that `fetch` quotes out of the error', async () => {
    // Config refuses such a key. `fetch` names it in what it throws.
    const error = await failureOf(
      provider(stub.origin, 'two\nlines-of-key').completeStructured(request()),
    );
    assertFailure(error, { failure: 'network' });
    assert.ok(!inspect(error, { depth: 9 }).includes('lines-of-key'));
    assert.equal(stub.requests.length, 0);
  });
});

/** Sends the head and the start of a body, then does `then`. */
function half(then: (response: ServerResponse) => void, status = 200) {
  return (response: ServerResponse) => {
    response.writeHead(status, {
      'content-length': '1000',
      'apim-request-id': 'request-1',
    });
    response.write('{"choices":', () => setTimeout(() => then(response), 50));
  };
}

describe('a call ended by its signal', () => {
  it('sends nothing when it ended before the call', async () => {
    assertFailure(
      await failureOf(
        provider().completeStructured(request({ signal: AbortSignal.abort() })),
      ),
      { failure: 'aborted' },
    );
    assert.equal(stub.requests.length, 0);
  });

  it('ends while it waits for the answer', async () => {
    const controller = new AbortController();
    stub.answer = () => controller.abort();
    assertFailure(
      await failureOf(
        provider().completeStructured(request({ signal: controller.signal })),
      ),
      { failure: 'aborted' },
    );
    assert.equal(stub.requests.length, 1);
  });

  it('ends in the middle of the answer', async () => {
    const controller = new AbortController();
    stub.answer = half(() => controller.abort());
    assertFailure(
      await failureOf(
        provider().completeStructured(request({ signal: controller.signal })),
      ),
      answered('aborted'),
    );
    assert.equal(stub.requests.length, 1);
  });
});

describe('a provider that repeats the prompt and the key', () => {
  const repeated = `${PROMPT} ${KEY}`;

  for (const [label, code] of [
    ['both in error.code', repeated],
    ['the key alone in error.code', KEY],
  ] as const) {
    it(`leaves no trace of either, with ${label}`, async () => {
      stub.answer = json(
        400,
        { error: { code, message: repeated } },
        { 'apim-request-id': KEY, 'x-request-id': repeated },
      );
      const error = await failureOf(provider().completeStructured(request()));
      assertFailure(error, { failure: 'http-status', status: 400 });
      assert.equal(stub.requests.length, 1);

      // As the api writes it, then as a worker step does.
      const logs = captureLogs();
      const log = pino(scrubbedLoggerOptions('info'), logs.stream);
      logFailure(log, error, 500, 'correlation-1');
      log.error({ err: error, orgId: 'org-1' }, 'The step failed');
      assert.equal(logs.lines.length, 2);

      const everywhere = [
        error.message,
        error.stack,
        inspect(error, { depth: 9, showHidden: true }),
        ...logs.lines,
      ].join('\n');
      assert.ok(!everywhere.includes(KEY), everywhere);
      assert.ok(!everywhere.includes(PROMPT), everywhere);
    });
  }

  it('shows no key when the provider itself is printed', () => {
    const text = inspect(provider(), { depth: 9, showHidden: true });
    assert.ok(!text.includes(KEY), text);
    assert.equal(JSON.stringify(provider()), '{}');
  });
});
