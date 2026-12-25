import type { LlmProviderPort } from '@/modules/ai/domain/llm-provider.port';

declare global {
  export interface Dependencies {
    /**
     * The model provider (story 7.1): the Azure adapter, or the unavailable
     * one. Registered in `src/server/di/index.ts`, because its files match none
     * of the container's `loadModules` globs.
     */
    llmProvider: LlmProviderPort;
  }
}
