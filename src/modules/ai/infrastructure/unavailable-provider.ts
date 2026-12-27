import { AiUnavailableError } from '@/modules/ai/domain/ai.errors';
import type {
  LlmProviderPort,
  LlmStructuredResponse,
} from '@/modules/ai/domain/llm-provider.port';

/**
 * What an app holds without a provider: on a server with no endpoint and key,
 * and in every app that did not ask for the real one.
 */
export class UnavailableLlmProvider implements LlmProviderPort {
  async completeStructured<T>(): Promise<LlmStructuredResponse<T>> {
    throw new AiUnavailableError();
  }
}

/** True for anything but the placeholder provider. */
export function isAiAvailable(provider: LlmProviderPort): boolean {
  return !(provider instanceof UnavailableLlmProvider);
}
