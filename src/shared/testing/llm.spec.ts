import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LlmProviderError,
  type LlmStructuredRequest,
} from '@/modules/ai/domain/llm-provider.port';
import { FakeLlmProvider } from './llm';

function request(
  overrides: Partial<LlmStructuredRequest<unknown>> = {},
): LlmStructuredRequest<unknown> {
  return {
    purpose: 'connection-check',
    messages: [{ role: 'user', content: 'made up' }],
    output: { name: 'anything', schema: {}, parse: (value) => value },
    maxOutputTokens: 100,
    signal: new AbortController().signal,
    ...overrides,
  };
}

const failsAs = (failure: string) => (error: unknown) => {
  assert.ok(error instanceof LlmProviderError, String(error));
  assert.equal(error.failure, failure);
  return true;
};

describe('the fake provider', () => {
  it('keeps every request and answers through `output.parse`', async () => {
    const fake = new FakeLlmProvider(async () => 'answer');
    const output = {
      name: 'upper',
      schema: {},
      parse: (value: unknown) => String(value).toUpperCase(),
    };
    const first = request({ output });
    const second = request({ output });

    assert.deepEqual(await fake.completeStructured(first), {
      value: 'ANSWER',
    });
    fake.usage = { inputTokens: 1, outputTokens: 2 };
    fake.providerRequestId = 'request-1';
    assert.deepEqual(await fake.completeStructured(second), {
      value: 'ANSWER',
      usage: { inputTokens: 1, outputTokens: 2 },
      providerRequestId: 'request-1',
    });
    assert.deepEqual(fake.requests, [first, second]);
  });

  it('fails as `wrong-shape` when `parse` throws', async () => {
    const output = {
      name: 'picky',
      schema: {},
      parse: () => {
        throw new Error('no');
      },
    };
    const fake = new FakeLlmProvider(() => 1);
    fake.providerRequestId = 'request-1';
    fake.usage = { inputTokens: 1, outputTokens: 2 };
    await assert.rejects(
      fake.completeStructured(request({ output })),
      (error: unknown) => {
        assert.ok(error instanceof LlmProviderError, String(error));
        assert.equal(error.failure, 'wrong-shape');
        assert.equal(error.status, 200);
        assert.equal(error.requestId, 'request-1');
        assert.deepEqual(error.usage, { inputTokens: 1, outputTokens: 2 });
        return true;
      },
    );
  });

  it('passes on the failure a test throws', async () => {
    const fake = new FakeLlmProvider(() => {
      throw new LlmProviderError('empty');
    });
    await assert.rejects(fake.completeStructured(request()), failsAs('empty'));
  });

  it('fails as `aborted` when the signal ended before the call', async () => {
    let answered = false;
    const fake = new FakeLlmProvider(() => {
      answered = true;
    });
    await assert.rejects(
      fake.completeStructured(request({ signal: AbortSignal.abort() })),
      failsAs('aborted'),
    );
    assert.equal(answered, false);
    assert.equal(fake.requests.length, 1);
  });

  it('fails as `aborted` when the signal ends while it waits', async () => {
    const controller = new AbortController();
    const fake = new FakeLlmProvider(() => {
      setImmediate(() => controller.abort());
      return new Promise(() => {});
    });
    await assert.rejects(
      fake.completeStructured(request({ signal: controller.signal })),
      failsAs('aborted'),
    );
  });
});
