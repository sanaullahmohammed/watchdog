/**
 * The only way WatchDog reaches a language model (story 7.1, AI.md 2.2). Our
 * own port, so a provider's types and request shapes stay in its adapter.
 */

export type LlmPurpose =
  | 'incident-copilot'
  | 'postmortem-draft'
  | 'nl-query'
  | 'weekly-digest'
  | 'connection-check';

export interface LlmMessage {
  role: 'system' | 'user';
  content: string;
}

export interface LlmUsage {
  inputTokens?: number;
  /** Reasoning included. */
  outputTokens?: number;
}

export interface StructuredOutputSchema<T> {
  name: string;

  /**
   * Runtime validation remains mandatory.
   * The concrete implementation may use TypeBox, JSON Schema, or another
   * schema representation consistent with the rest of the codebase.
   */
  schema: unknown;

  parse(value: unknown): T;
}

export interface LlmStructuredRequest<T> {
  purpose: LlmPurpose;
  messages: LlmMessage[];
  output: StructuredOutputSchema<T>;

  /** For a reasoning model this bounds reasoning and answer together. */
  maxOutputTokens: number;
  /** A hint. Adapters whose models reject it drop it; see AI.md 2.0. */
  temperature?: number;
  /** Ends the call: the time limit, or the process stopping. */
  signal: AbortSignal;
}

export interface LlmStructuredResponse<T> {
  value: T;
  usage?: LlmUsage;
  providerRequestId?: string;
}

export interface LlmProviderPort {
  completeStructured<T>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResponse<T>>;
}

/** Our own fixed texts: a provider's error text may repeat the prompt. */
const FAILURE_MESSAGES = {
  'http-status': 'The AI provider answered with an error status',
  'too-large': "The AI provider's answer was too large",
  'finish-reason': 'The AI provider stopped before the answer was complete',
  empty: "The AI provider's answer was empty",
  'not-json': "The AI provider's answer was not JSON",
  'wrong-shape': "The AI provider's answer did not have the shape asked for",
  network: 'The connection to the AI provider failed',
  aborted: 'The call to the AI provider was ended before it finished',
} as const;

export type LlmFailure = keyof typeof FAILURE_MESSAGES;

export interface LlmFailureDetails {
  status?: number;
  /** `error.code`, the `finish_reason`, or Node's code for the connection. */
  code?: string;
  requestId?: string;
  /** What the failed call cost, where the answer said: it is paid all the same. */
  usage?: LlmUsage;
}

/**
 * Every failure of a call. It never has a `cause`, because an error of `fetch`
 * can quote the key, and no field is named `statusCode` or `severity`, which the
 * error handlers and the log scrub read as something else.
 */
export class LlmProviderError extends Error {
  readonly failure: LlmFailure;
  readonly status?: number;
  readonly code?: string;
  readonly requestId?: string;
  readonly usage?: LlmUsage;

  constructor(failure: LlmFailure, details: LlmFailureDetails = {}) {
    super(FAILURE_MESSAGES[failure]);
    this.name = 'LlmProviderError';
    this.failure = failure;
    this.status = details.status;
    this.code = details.code;
    this.requestId = details.requestId;
    this.usage = details.usage;
  }
}
