import {
  type LlmFailureDetails,
  LlmProviderError,
  type LlmProviderPort,
  type LlmStructuredRequest,
  type LlmStructuredResponse,
  type LlmUsage,
} from '@/modules/ai/domain/llm-provider.port';

export interface AzureAiFoundryConfig {
  /** The resource endpoint. The adapter calls `${endpoint}/openai/v1`. */
  endpoint: string;
  apiKey: string;
  /** Sent as `model`: the deployment name, not the catalog model id. */
  deploymentName: string;
}

/** The most bytes of an answer that are read, counted after unpacking. */
const MAX_ANSWER_BYTES = 1_000_000;

// What may be kept of the provider's words: only what looks like a code or an
// id, so that a text which repeats the prompt is left out.
const PROVIDER_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const REQUEST_ID = /^[A-Za-z0-9_.-]{1,128}$/;
const NODE_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
// Microsoft's support asks for the first. It does not document either.
const REQUEST_ID_HEADERS = ['apim-request-id', 'x-request-id'];

type Answer = {
  choices?: ({
    finish_reason?: unknown;
    message?: { content?: unknown } | null;
  } | null)[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } | null;
} | null;

/**
 * The Azure AI Foundry adapter (AI.md 2.3). One call is one request, whatever
 * comes back, because each one is paid. It takes its settings as arguments and
 * imports no config, so a spec can point it at a local stub.
 */
export class AzureAiFoundryLlmProvider implements LlmProviderPort {
  /** Private to the language, so printing the object shows no key. */
  readonly #config: AzureAiFoundryConfig;

  constructor(config: AzureAiFoundryConfig) {
    this.#config = config;
  }

  async completeStructured<T>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResponse<T>> {
    const { endpoint, apiKey, deploymentName } = this.#config;
    const { signal } = request;
    const payload = {
      model: deploymentName,
      messages: request.messages.map(({ role, content }) => ({
        role,
        content,
      })),
      response_format: { type: 'json_object' },
      max_completion_tokens: request.maxOutputTokens,
    };
    const body = Buffer.from(JSON.stringify(payload));

    let response: Response;
    try {
      response = await fetch(`${endpoint}/openai/v1/chat/completions`, {
        method: 'POST',
        // A redirect is a failure, so the key never follows one.
        redirect: 'manual',
        signal,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'content-length': String(body.byteLength),
        },
        // A stream cannot be sent twice. `fetch` sends a text again when the
        // answer is 421.
        body: new Blob([body]).stream(),
        duplex: 'half',
      });
    } catch (error) {
      throw this.#connectionError(error, signal);
    }

    const known: LlmFailureDetails = {
      status: response.status,
      requestId: this.#requestId(response.headers),
    };
    if (response.status !== 200) {
      throw new LlmProviderError('http-status', {
        ...known,
        code: await this.#errorCode(response),
      });
    }

    let text: string | undefined;
    try {
      text = await readCapped(response);
    } catch (error) {
      throw this.#connectionError(error, signal, known);
    }
    if (text === undefined) throw new LlmProviderError('too-large', known);

    const answer = parseJson(text, known) as Answer;
    // From here every failure says what the call cost.
    known.usage = usageOf(answer);
    const choice = answer?.choices?.[0];
    if (!choice) throw new LlmProviderError('empty', known);
    if (choice.finish_reason !== 'stop') {
      throw new LlmProviderError('finish-reason', {
        ...known,
        code: this.#kept(choice.finish_reason, PROVIDER_CODE),
      });
    }
    const content = choice.message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      throw new LlmProviderError('empty', known);
    }
    const parsed = parseJson(content, known);

    let value: T;
    try {
      value = request.output.parse(parsed);
    } catch {
      // What `parse` threw may quote the answer.
      throw new LlmProviderError('wrong-shape', known);
    }

    return {
      value,
      ...(known.usage ? { usage: known.usage } : {}),
      ...(known.requestId ? { providerRequestId: known.requestId } : {}),
    };
  }

  /** `value`, if it matches `pattern` and does not contain the key. */
  #kept(value: unknown, pattern: RegExp): string | undefined {
    return typeof value === 'string' &&
      pattern.test(value) &&
      !value.includes(this.#config.apiKey)
      ? value
      : undefined;
  }

  #requestId(headers: Headers): string | undefined {
    for (const name of REQUEST_ID_HEADERS) {
      const id = this.#kept(headers.get(name), REQUEST_ID);
      if (id !== undefined) return id;
    }
    return undefined;
  }

  /** The `error.code` of a refusal's body, as far as it can be read. */
  async #errorCode(response: Response): Promise<string | undefined> {
    try {
      const text = await readCapped(response);
      if (text === undefined) return undefined;
      const body = JSON.parse(text) as { error?: { code?: unknown } } | null;
      return this.#kept(body?.error?.code, PROVIDER_CODE);
    } catch {
      return undefined;
    }
  }

  /**
   * A failure of `fetch` or of reading the body. Only Node's code is taken from
   * it: its message can quote the key.
   */
  #connectionError(
    error: unknown,
    signal: AbortSignal,
    known: LlmFailureDetails = {},
  ): LlmProviderError {
    if (signal.aborted) return new LlmProviderError('aborted', known);
    const { cause } = error as { cause?: { code?: unknown } };
    return new LlmProviderError('network', {
      ...known,
      code: this.#kept(cause?.code, NODE_CODE),
    });
  }
}

/**
 * The body as text, or undefined when it is larger than the cap. Leaving the
 * loop early cancels the stream, which cuts off an answer that never ends.
 */
async function readCapped(response: Response): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_ANSWER_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseJson(text: string, known: LlmFailureDetails): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The parse error quotes the text.
    throw new LlmProviderError('not-json', known);
  }
}

/** The token counts that are whole numbers from 0; a wrong one is left out. */
function usageOf(answer: Answer): LlmUsage | undefined {
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0
      ? value
      : undefined;
  const inputTokens = count(answer?.usage?.prompt_tokens);
  const outputTokens = count(answer?.usage?.completion_tokens);
  if (inputTokens === undefined && outputTokens === undefined) return undefined;
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  };
}
