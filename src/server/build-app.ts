import { randomUUID } from 'node:crypto';
import { maxHeaderSize } from 'node:http';
import Fastify, {
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import { env } from '@/config';
import server from '@/server';
import { frameworkErrors } from '@/server/framework-errors';
import { startRealtimeListener } from '@/server/realtime/listener';
import { appLoggerOptions } from '@/shared/db/sql-debug';

/**
 * Builds a fully configured Fastify instance without listening.
 *
 * Shared by the `api` entrypoint and by tests so that both exercise the same
 * plugin graph. A test that builds its own Fastify would silently diverge from
 * production as plugins are added.
 *
 * `listen` opens the app's `LISTEN` on `watchdog_events` (story 4.4). Off by
 * default: only the api turns it on, so the worker never listens and a test
 * app opens no listen connection unless it asks for one.
 *
 * `realAiProvider` gives the app the configured AI provider, whose calls are
 * paid (story 7.1). Off by default: only the api and the worker turn it on, so
 * any other app, such as a test's, holds the unavailable one.
 */
export async function buildApp(
  overrides: FastifyServerOptions = {},
  {
    listen = false,
    realAiProvider = false,
  }: { listen?: boolean; realAiProvider?: boolean } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    genReqId: (req) => {
      // header best practice: don't use "x-" https://www.rfc-editor.org/info/rfc6648 and keep it lowercase
      return (req.headers['request-id'] as string) ?? randomUUID();
    },
    routerOptions: {
      ignoreDuplicateSlashes: true,
      // The router's own 404 for a param over this length echoes the path,
      // and it answered every public slug longer than the default 100 before
      // the handler could (Epic 3 retrospective, R-8). No request line can
      // exceed Node's header limit, so at this length the router never answers
      // a single-segment /status path first; the handler does. The limit
      // exists to bound regex params, and no route declares one.
      maxParamLength: maxHeaderSize,
    },
    frameworkErrors,
    ajv: {
      customOptions: {
        keywords: ['example'],
      },
    },
    ...overrides,
    // An instance passed as `loggerInstance` cannot be redacted here; no
    // caller passes one. Otherwise the logger is the redacting options.
    ...(overrides.loggerInstance
      ? {}
      : { logger: appLoggerOptions(overrides.logger, env.log.level) }),
  });

  await server(app, { realAiProvider });

  if (listen) {
    try {
      await startRealtimeListener(app);
    } catch (error) {
      // The listener has already ended its own client. Closing the app gives
      // back what the plugins hold, so nothing keeps the process alive.
      await app.close().catch(() => undefined);
      throw error;
    }
  }

  return app;
}
