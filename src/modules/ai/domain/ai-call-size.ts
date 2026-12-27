import { AiCallMistakeError } from '@/modules/ai/domain/ai.errors';
import type { LlmMessage } from '@/modules/ai/domain/llm-provider.port';

/**
 * The most one call may send and be answered with (ARCHITECTURE 5.7). Fixed in
 * code, because what a day's calls can cost rests on both.
 */
export const MAX_PROMPT_BYTES = 40_000;
export const MAX_OUTPUT_TOKENS = 8_000;

/** Throws for a size that only a mistake of ours could ask for. */
export function assertCallSize(
  messages: readonly LlmMessage[],
  maxOutputTokens: number,
): void {
  const bytes = messages.reduce(
    (sum, { content }) => sum + Buffer.byteLength(content),
    0,
  );
  if (bytes > MAX_PROMPT_BYTES) {
    throw new AiCallMistakeError(
      `A prompt of ${bytes} bytes is over the limit of ${MAX_PROMPT_BYTES}`,
    );
  }
  if (
    !Number.isInteger(maxOutputTokens) ||
    maxOutputTokens < 1 ||
    maxOutputTokens > MAX_OUTPUT_TOKENS
  ) {
    // Through `Number`, so that a text passed by mistake is never quoted.
    throw new AiCallMistakeError(
      `maxOutputTokens must be a whole number from 1 to ${MAX_OUTPUT_TOKENS}, not ${Number(maxOutputTokens)}`,
    );
  }
}
