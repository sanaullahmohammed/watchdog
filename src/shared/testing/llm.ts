import {
  LlmProviderError,
  type LlmProviderPort,
  type LlmStructuredRequest,
  type LlmStructuredResponse,
  type LlmUsage,
} from '@/modules/ai/domain/llm-provider.port';

/**
 * The provider a test uses in place of a model. It keeps every request, hands
 * what the test answers to `output.parse`, and fails as the adapter does when
 * that throws or the signal ends. A test puts it into an app with
 * `app.diContainer.register({ llmProvider: asValue(fake) })`.
 */
export class FakeLlmProvider implements LlmProviderPort {
  readonly requests: LlmStructuredRequest<unknown>[] = [];
  /** Given with each good answer, where the test sets them. */
  usage?: LlmUsage;
  providerRequestId?: string;

  /** `answer` may be async, and may throw the failure a test wants. */
  constructor(
    public answer: (request: LlmStructuredRequest<unknown>) => unknown,
  ) {}

  async completeStructured<T>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResponse<T>> {
    this.requests.push(request);
    const answer = await untilEnded(request.signal, () => this.answer(request));

    let value: T;
    try {
      value = request.output.parse(answer);
    } catch {
      throw new LlmProviderError('wrong-shape', {
        status: 200,
        requestId: this.providerRequestId,
        usage: this.usage,
      });
    }
    return {
      value,
      ...(this.usage ? { usage: this.usage } : {}),
      ...(this.providerRequestId
        ? { providerRequestId: this.providerRequestId }
        : {}),
    };
  }
}

/** `work`, unless the signal has ended or ends while it runs. */
async function untilEnded(
  signal: AbortSignal,
  work: () => unknown,
): Promise<unknown> {
  if (signal.aborted) throw new LlmProviderError('aborted');
  let onAbort = () => {};
  const ended = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new LlmProviderError('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([Promise.resolve().then(work), ended]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
