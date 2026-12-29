import { randomUUID } from 'node:crypto';
import type { FastifyInstance, InjectOptions } from 'fastify';

/** One parsed log line, with the fields the suites read. */
export type LogEntry = {
  level: number;
  msg: string;
  reqId?: string;
  correlationId?: string;
  statusCode?: number;
  err?: Record<string, unknown> & { stack?: string };
  [key: string]: unknown;
};

/**
 * A log destination for a test: hand `stream` to a logger, as
 * `buildApp({ logger: { level, stream } })` or `pino(options, stream)`, then
 * read back what it wrote. `lines` is every raw line, in order, so a test can
 * search the exact text a log file would hold; `entries()` parses them.
 */
export function captureLogs() {
  const lines: string[] = [];
  return {
    stream: {
      write: (line: string) => {
        lines.push(line);
      },
    },
    lines,
    entries: (): LogEntry[] => lines.map((line) => JSON.parse(line)),
  };
}

/** Fastify's own two lines for every request, which say nothing of failure. */
export const ROUTINE = new Set(['incoming request', 'request completed']);

/**
 * Sends one request under its own id and returns every other line logged for
 * it: by the request logger, which binds `reqId`, or naming it as
 * `correlationId`. Matching on either is what lets a stray second line, such
 * as mercurius's default formatter logging on its own, show up here.
 */
export async function logsOf(
  app: FastifyInstance,
  logs: ReturnType<typeof captureLogs>,
  request: InjectOptions,
) {
  const id = randomUUID();
  const response = await app.inject({
    ...request,
    headers: { ...request.headers, 'request-id': id },
  });
  const lines = logs.lines.filter((line) => {
    const entry = JSON.parse(line) as LogEntry;
    return entry.reqId === id || entry.correlationId === id;
  });
  const entries = lines
    .map((line) => JSON.parse(line) as LogEntry)
    .filter((entry) => !ROUTINE.has(entry.msg));
  return { response, entries, lines };
}
