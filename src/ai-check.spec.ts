import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type * as AiCheckModule from '@/ai-check';
import { LlmProviderError } from '@/modules/ai/domain/llm-provider.port';
import { FakeLlmProvider } from '@/shared/testing/llm';

// Emptied before the file is imported: if it ever made its call on import, the
// call would have no key to pay with.
process.env.AZURE_AI_FOUNDRY_ENDPOINT = '';
process.env.AZURE_AI_FOUNDRY_API_KEY = '';
const { runAiCheck } = require('@/ai-check') as typeof AiCheckModule;

const FOUNDRY = {
  endpoint: 'https://made-up-resource.services.ai.azure.com',
  apiKey: 'made-up-key-0123456789',
  deploymentName: 'made-up-deployment',
};

const DRAFT = {
  message: 'what the model wrote',
  status: 'investigating',
  suggestedImpact: { value: 'major', rationale: 'payments fail' },
  suggestedServices: [
    { serviceId: 'service-1', confidence: 'high', rationale: 'it is down' },
  ],
  caveats: [],
};

async function check(fake: FakeLlmProvider, foundry = true) {
  const lines: string[] = [];
  let created = 0;
  const code = await runAiCheck({
    foundry: foundry ? FOUNDRY : undefined,
    callTimeoutMs: 1_000,
    createProvider: () => {
      created += 1;
      return fake;
    },
    print: (line) => lines.push(line),
  });
  return { code, output: lines.join('\n'), created };
}

/** Neither a setting that is secret, nor the question, nor the answer. */
function assertQuotesNothing(output: string, fake: FakeLlmProvider) {
  for (const value of [
    FOUNDRY.apiKey,
    FOUNDRY.endpoint,
    'made-up-resource',
    'what the model wrote',
    ...fake.requests.flatMap(({ messages }) => messages.map((m) => m.content)),
  ]) {
    assert.ok(!output.includes(value), output);
  }
}

describe('the connection check', () => {
  it('exits 0 on the right shape and prints what the call cost', async () => {
    const fake = new FakeLlmProvider(() => DRAFT);
    fake.usage = { inputTokens: 321, outputTokens: 654 };
    fake.providerRequestId = 'request-1';
    const { code, output } = await check(fake);

    assert.equal(code, 0, output);
    assert.match(output, /^Deployment: made-up-deployment$/m);
    assert.match(output, /^Seconds: \d+\.\d$/m);
    assert.match(output, /^Tokens in: 321$/m);
    assert.match(output, /^Tokens out: 654$/m);
    assert.match(output, /^Request id: request-1$/m);
    assert.match(output, /^The shape asked for: yes$/m);
    assertQuotesNothing(output, fake);
    assert.equal(fake.requests.length, 1);
  });

  it('asks for an incident update draft, with 8,000 output tokens', async () => {
    const fake = new FakeLlmProvider(() => DRAFT);
    await check(fake);

    const [request] = fake.requests;
    assert.equal(request.purpose, 'connection-check');
    assert.equal(request.output.name, 'IncidentUpdateDraft');
    assert.equal(request.maxOutputTokens, 8_000);
    // JSON mode needs the word, and the shape.
    assert.match(request.messages[0].content, /JSON/);
    for (const field of Object.keys(DRAFT)) {
      assert.ok(request.messages[0].content.includes(`"${field}"`), field);
    }
  });

  it('sends one incident, which is made up in its code, and no other', async () => {
    const fake = new FakeLlmProvider(() => DRAFT);
    await check(fake);

    const [, sent, ...more] = fake.requests[0].messages;
    assert.deepEqual(more, []);
    assert.equal(sent.role, 'user');
    // Word for word, so that nothing of anybody's can come to stand in it.
    const incident = {
      title: 'Checkout requests are failing',
      status: 'investigating',
      impact: 'major',
      startedAt: '2026-01-05T09:12:00Z',
      timeline: [
        {
          status: 'investigating',
          message: 'We are looking into failed payments at checkout.',
          at: '2026-01-05T09:20:00Z',
        },
      ],
      services: [
        { serviceId: 'service-1', name: 'Checkout', status: 'major_outage' },
        { serviceId: 'service-2', name: 'Search', status: 'operational' },
      ],
      note: 'A bad configuration change was rolled back at 09:31.',
    };
    assert.equal(sent.content, `Incident data:\n${JSON.stringify(incident)}`);
  });

  it('exits 1 on the wrong shape and still prints the tokens', async () => {
    for (const answer of [
      { ...DRAFT, status: 'fixed' },
      { ...DRAFT, suggestedImpact: undefined },
      { message: 'what the model wrote' },
      'what the model wrote',
    ]) {
      const fake = new FakeLlmProvider(() => answer);
      fake.usage = { inputTokens: 321, outputTokens: 654 };
      const { code, output } = await check(fake);

      assert.equal(code, 1, output);
      assert.match(output, /^Tokens out: 654$/m);
      assert.match(output, /^The shape asked for: no$/m);
      assertQuotesNothing(output, fake);
      assert.equal(fake.requests.length, 1);
    }
  });

  it('exits 1 on a failed call and says what failed', async () => {
    const fake = new FakeLlmProvider(() => {
      throw new LlmProviderError('http-status', {
        status: 401,
        code: 'made_up_code',
        requestId: 'request-1',
      });
    });
    const { code, output } = await check(fake);

    assert.equal(code, 1);
    assert.match(
      output,
      /The call failed: .*\(http-status\), status 401, code made_up_code, request id request-1/,
    );
    // No counts came with it.
    assert.doesNotMatch(output, /Tokens/);
    assertQuotesNothing(output, fake);
    assert.equal(fake.requests.length, 1);
  });

  it('prints the tokens of a failed call that has them', async () => {
    const fake = new FakeLlmProvider(() => {
      throw new LlmProviderError('finish-reason', {
        status: 200,
        code: 'length',
        usage: { inputTokens: 321, outputTokens: 8_000 },
      });
    });
    const { code, output } = await check(fake);

    assert.equal(code, 1);
    assert.match(output, /^Tokens in: 321$/m);
    assert.match(output, /^Tokens out: 8000$/m);
    assert.match(output, /The call failed: .*\(finish-reason\)/);
    assertQuotesNothing(output, fake);
  });

  it('prints no text of an error that is not ours', async () => {
    const fake = new FakeLlmProvider(() => {
      throw new Error(`quoting ${FOUNDRY.apiKey}`);
    });
    const { code, output } = await check(fake);

    assert.equal(code, 1);
    assert.match(output, /The call failed: an unexpected error/);
    assertQuotesNothing(output, fake);
  });

  it('ends the call after AI_CALL_TIMEOUT_MS', async (t) => {
    const timeout = t.mock.method(AbortSignal, 'timeout');
    const fake = new FakeLlmProvider(() => new Promise(() => {}));
    // The signal's own timer does not hold the process open.
    const hold = setTimeout(() => {}, 30_000);
    const { code, output } = await check(fake);
    clearTimeout(hold);

    assert.equal(code, 1);
    assert.match(output, /\(aborted\)/);
    assert.deepEqual(
      timeout.mock.calls.map((call) => call.arguments),
      [[1_000]],
    );
    assert.equal(fake.requests[0].signal, timeout.mock.calls[0].result);
  });

  it('exits 1 without the settings, names them, and makes no call', async () => {
    const fake = new FakeLlmProvider(() => DRAFT);
    const { code, output, created } = await check(fake, false);

    assert.equal(code, 1);
    assert.match(output, /AZURE_AI_FOUNDRY_ENDPOINT/);
    assert.match(output, /AZURE_AI_FOUNDRY_API_KEY/);
    assert.equal(created, 0);
    assert.equal(fake.requests.length, 0);
  });
});
