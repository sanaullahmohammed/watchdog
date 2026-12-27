import { performance } from 'node:perf_hooks';
import { env } from '@/config';
import {
  AiCallMistakeError,
  AiLimitReachedError,
  AiNotSwitchedOnError,
  AiUnavailableError,
} from '@/modules/ai/domain/ai.errors';
import { assertCallSize } from '@/modules/ai/domain/ai-call-size';
import { cleanPromptText } from '@/modules/ai/domain/clean-prompt-text';
import {
  LlmProviderError,
  type LlmStructuredRequest,
  type LlmStructuredResponse,
  type LlmUsage,
} from '@/modules/ai/domain/llm-provider.port';
import { isAiAvailable } from '@/modules/ai/infrastructure/unavailable-provider';
import { getRequestId } from '@/shared/app/app-request-context';
import {
  insideTenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';

/** A call to the model, and who it is for. The gate sets the signal. */
export type AiCallRequest<T> = Omit<LlmStructuredRequest<T>, 'signal'> & {
  orgId: string;
  userId: string;
};

/** The UTC day of `now`, and the seconds left of it. */
function utcDay(now: Date) {
  const midnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return {
    day: now.toISOString().slice(0, 10),
    secondsLeft: Math.ceil((midnight - now.getTime()) / 1000),
  };
}

/**
 * The one way to the model (ARCHITECTURE 5.7): no other code calls the
 * provider, so none can skip the switch, the cleaning, a limit or the log.
 */
export default function aiCallGateService({
  llmProvider,
  aiSettingsRepository,
  aiUsageRepository,
  clock,
  logger,
}: Dependencies) {
  const stopping = new AbortController();

  const assertRunning = () => {
    if (stopping.signal.aborted) throw new AiUnavailableError();
  };

  /** Counts the call for the person, the organization and the server, or not at all. */
  async function count(orgId: string, userId: string) {
    const { day, secondsLeft } = utcDay(clock());
    const { perPerson, perOrganization, total } = env.ai.dailyCalls;
    // Always in this order, so that two calls cannot deadlock.
    const counts = [
      { scope: 'person', scopeId: userId, limit: perPerson },
      { scope: 'organization', scopeId: orgId, limit: perOrganization },
      { scope: 'server', scopeId: '', limit: total },
    ] as const;
    await withTenantTransaction(orgId, async (tx) => {
      for (const one of counts) {
        if (!(await aiUsageRepository.count(tx, { ...one, day }))) {
          // Rolls back the counts before this one.
          throw new AiLimitReachedError(one.scope, one.limit, secondsLeft);
        }
      }
    });
  }

  return {
    async call<T>({
      orgId,
      userId,
      ...request
    }: AiCallRequest<T>): Promise<LlmStructuredResponse<T>> {
      if (!isAiAvailable(llmProvider)) throw new AiUnavailableError();
      const settings = await withTenantTransaction(orgId, (tx) =>
        aiSettingsRepository.find(tx),
      );
      if (!settings?.enabledAt) throw new AiNotSwitchedOnError();

      const messages = request.messages.map(({ role, content }) => ({
        role,
        content: cleanPromptText(content),
      }));
      assertCallSize(messages, request.maxOutputTokens);
      if (insideTenantTransaction()) {
        throw new AiCallMistakeError(
          'An AI call was made inside a tenant transaction',
        );
      }

      assertRunning();
      await count(orgId, userId);
      // Again, because counting can wait for a row.
      assertRunning();

      const line = {
        purpose: request.purpose,
        orgId,
        userId,
        deployment: env.ai.foundry?.deploymentName,
        correlationId: getRequestId(),
      };
      const started = performance.now();
      const ended = (usage?: LlmUsage) => ({
        durationMs: Math.round(performance.now() - started),
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
      });
      try {
        const response = await llmProvider.completeStructured({
          ...request,
          messages,
          signal: AbortSignal.any([
            stopping.signal,
            AbortSignal.timeout(env.ai.callTimeoutMs),
          ]),
        });
        logger.info(
          {
            ...line,
            ...ended(response.usage),
            outcome: 'answered',
            providerRequestId: response.providerRequestId,
          },
          'AI call',
        );
        return response;
      } catch (error) {
        if (error instanceof LlmProviderError) {
          const { failure, status, code, requestId, usage } = error;
          const cause = stopping.signal.aborted ? 'shutdown' : 'timeout';
          logger.warn(
            {
              ...line,
              ...ended(usage),
              outcome: failure === 'aborted' ? cause : failure,
              status,
              code,
              providerRequestId: requestId,
            },
            'AI call',
          );
        } else {
          // A bug of ours. Its text could quote the prompt or the key.
          logger.error(
            {
              ...line,
              ...ended(),
              outcome: 'unexpected-error',
              errorName: error instanceof Error ? error.name : typeof error,
            },
            'AI call',
          );
        }
        throw new AiUnavailableError();
      }
    },

    /** Ends the waiting calls and sends no new one. */
    stop(): void {
      stopping.abort();
    },
  };
}
