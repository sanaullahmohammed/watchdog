import { getRequestId } from '@/shared/app/app-request-context';
import { serializeError } from '@/shared/db/sql-debug';

export interface SerializedException {
  message: string;
  error: string;
  correlationId: string;
  statusCode?: number;
  stack?: string;
  cause?: string;
  metadata?: unknown;
}

export abstract class ExceptionBase extends Error {
  abstract error: string;
  abstract statusCode: number;

  public readonly correlationId: string;

  /**
   * Whether a 5xx of this kind is the server working as it was set up, such
   * as one without AI answering a call for it. Nothing broke, so `logFailure`
   * logs an expected 5xx as it logs a caller's mistake: one `info` line and
   * no stack.
   */
  readonly expected: boolean = false;

  /**
   * @param {string} message
   * @param cause
   * @param {Object} [metadata={}]
   * **BE CAREFUL** not to include sensitive info in 'metadata'
   * to prevent leaks since all exception's data will end up
   * in application's log files. Only include non-sensitive
   * info that may help with debugging.
   */
  constructor(
    readonly message: string,
    readonly cause?: Error,
    readonly metadata?: unknown,
  ) {
    super(message);

    this.correlationId = getRequestId();
  }

  /**
   * By default in NodeJS Error objects are not
   * serialized properly when sending plain objects
   * to external processes. This method is a workaround.
   * Keep in mind not to return a stack trace to user when in production.
   * https://iaincollins.medium.com/error-handling-in-javascript-a6172ccdf9af
   */
  toJSON(): SerializedException {
    return {
      message: this.message,
      error: this.error,
      statusCode: this.statusCode,
      stack: this.stack,
      correlationId: this.correlationId,
      // Scrubbed as a logger would: a database error as the cause would
      // otherwise print the values its fields quote.
      cause: JSON.stringify(serializeError(this.cause)),
      metadata: this.metadata,
    };
  }
}
