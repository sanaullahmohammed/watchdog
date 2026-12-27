import type { FastifyBaseLogger, FastifyError } from 'fastify';
import { logMessageOf } from '@/shared/db/sql-debug';
import { ExceptionBase } from '@/shared/exceptions';

/**
 * How loudly a failed request is logged, decided by who caused it. REST's
 * error handler and GraphQL's error formatter both log through this.
 *
 * A server fault, 5xx, is logged at `error` with its stack: something broke
 * and someone should look. A caller's mistake, 4xx, is logged at `info`, or
 * `warn` for a refused credential (401, 403), with no stack: nothing in the
 * server broke, and on a public route anyone can cause one at will. Every miss
 * was once logged at `error` with a stack, so an anonymous caller could write
 * level-50 lines on demand (Epic 3 retrospective, AV-9, R-7). A 5xx an
 * exception declares `expected` is logged like the 4xx: the server answers as
 * it was set up to, such as one without AI (story 7.3).
 *
 * The line's message is never a database error's own text, which can quote a
 * value such as a subscriber's address: a 5xx caused by one says `Database
 * error <code>`. Fastify's own refusal of a request (`FST_ERR_...`) logs its
 * code, because its message can quote the request: a malformed JSON body's
 * parse error quotes part of the body. The response is not affected.
 *
 * Not a Fastify plugin, so it lives outside `src/server/plugins`, which
 * autoload evaluates at boot.
 */
export function logFailure(
  log: FastifyBaseLogger,
  error: Error,
  statusCode: number,
  correlationId: string,
): void {
  if (
    statusCode >= 500 &&
    !(error instanceof ExceptionBase && error.expected)
  ) {
    log.error({ err: error, correlationId }, logMessageOf(error));
    return;
  }

  const level = statusCode === 401 || statusCode === 403 ? 'warn' : 'info';
  const { code } = error as { code?: unknown };
  const message =
    typeof code === 'string' && code.startsWith('FST_ERR_')
      ? code
      : logMessageOf(error);
  log[level]({ statusCode, correlationId }, message);
}

/** What `logSocketErrors` needs of a WebSocket. */
export type SocketErrorSource = {
  on(
    event: 'error',
    listener: (error: Error & { code?: unknown }) => void,
  ): unknown;
  removeAllListeners(event: 'error'): unknown;
};

/**
 * Logs a WebSocket's errors in place of `@fastify/websocket`, which logs every
 * one at `error` with its stack. A message `ws` cannot read, whose code starts
 * `WS_ERR_`, is the caller's doing, and anyone can send one. `log` is the
 * upgrade request's logger, so the line names the request it belongs to.
 */
export function logSocketErrors(
  socket: SocketErrorSource,
  log: FastifyBaseLogger,
): void {
  socket.removeAllListeners('error');
  socket.on('error', (error) => {
    const { code } = error;
    if (typeof code === 'string' && code.startsWith('WS_ERR_')) {
      log.info({ code }, 'WebSocket closed on a message it could not read');
      return;
    }
    log.error(error);
  });
}

/**
 * The request itself being refused: a Fastify error with a 4xx status, or a
 * client that hung up in the middle of its body, which Node reports as
 * `ECONNRESET` and Fastify stamps 400. A database or mail connection that
 * resets has the same code and no status.
 *
 * It reads a code and a status, which any error can copy, so it cannot tell
 * that no handler threw the error. Its caller must know that by other means,
 * as GraphQL does by `path`. REST's error handler has no such mark, and relies
 * on no handler throwing an error shaped like this.
 */
export function isRequestRefusal(
  error: FastifyError | Error,
): error is FastifyError & { statusCode: number } {
  const { code, statusCode } = error as Partial<FastifyError>;
  if (code === 'ECONNRESET') return statusCode === 400;
  return (
    typeof code === 'string' &&
    code.startsWith('FST_ERR_') &&
    typeof statusCode === 'number' &&
    statusCode >= 400 &&
    statusCode < 500
  );
}
