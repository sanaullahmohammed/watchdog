import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ServiceUnavailableException } from '@/shared/exceptions/exceptions';
import { FakeLlmProvider } from '@/shared/testing/llm';
import { isAiAvailable, UnavailableLlmProvider } from './unavailable-provider';

describe('the unavailable provider', () => {
  it('answers a call with a 503, "AI assistance is not available"', async () => {
    await assert.rejects(
      new UnavailableLlmProvider().completeStructured(),
      (error: unknown) => {
        assert.ok(error instanceof ServiceUnavailableException);
        assert.equal(error.statusCode, 503);
        assert.equal(error.message, 'AI assistance is not available');
        return true;
      },
    );
  });

  it('is the only provider reported as unavailable', () => {
    assert.equal(isAiAvailable(new UnavailableLlmProvider()), false);
    assert.equal(isAiAvailable(new FakeLlmProvider(() => ({}))), true);
  });
});
