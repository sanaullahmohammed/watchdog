import type {
  LlmProviderPort,
  LlmStructuredResponse,
} from '@/modules/ai/domain/llm-provider.port';
import { ServiceUnavailableException } from '@/shared/exceptions/exceptions';

/**
 * What an app holds without a provider: on a server with no endpoint and key,
 * and in every app that did not ask for the real one.
 */
export class UnavailableLlmProvider implements LlmProviderPort {
  async completeStructured<T>(): Promise<LlmStructuredResponse<T>> {
    throw new ServiceUnavailableException('AI assistance is not available');
  }
}

/** True for anything but the placeholder provider. */
export function isAiAvailable(provider: LlmProviderPort): boolean {
  return !(provider instanceof UnavailableLlmProvider);
}
