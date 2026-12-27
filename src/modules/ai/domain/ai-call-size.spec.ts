import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AiCallMistakeError } from './ai.errors';
import { assertCallSize } from './ai-call-size';

const user = (content: string) => ({ role: 'user' as const, content });

describe('the size of an AI call', () => {
  it('allows 40,000 bytes over all messages, in letters of any width', () => {
    assertCallSize([user('a'.repeat(40_000))], 1);
    assertCallSize([user('é'.repeat(20_000))], 8_000);
    assertCallSize([user('a'.repeat(20_000)), user('a'.repeat(20_000))], 1);
  });

  it('refuses one byte more, naming the size and never the text', () => {
    for (const messages of [
      [user(`${'a'.repeat(40_000)}b`)],
      [user(`${'é'.repeat(20_000)}b`)],
      [user('a'.repeat(20_000)), user(`${'a'.repeat(20_000)}b`)],
    ]) {
      assert.throws(
        () => assertCallSize(messages, 1),
        new AiCallMistakeError(
          'A prompt of 40001 bytes is over the limit of 40000',
        ),
      );
    }
  });

  it('refuses an answer size that is not a whole number from 1 to 8,000', () => {
    for (const size of [8_001, 0, -1, 1.5, Number.NaN, undefined]) {
      assert.throws(
        () => assertCallSize([], size as number),
        AiCallMistakeError,
        `${size}`,
      );
    }
  });
});
