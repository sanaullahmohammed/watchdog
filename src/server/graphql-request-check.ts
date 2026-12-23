import type { FastifyRequest } from 'fastify';
import {
  ArgumentInvalidException,
  type ExceptionBase,
  MethodNotAllowedException,
} from '@/shared/exceptions';

/**
 * What the check reads. `ws` is set by `@fastify/websocket`, which is not a
 * direct dependency, so its types are not ours to import.
 */
type CheckedRequest = Pick<
  FastifyRequest,
  'routeOptions' | 'method' | 'body' | 'validationError'
> & { ws?: boolean };

/**
 * Why a request to the GraphQL route is refused before mercurius sees it, or
 * null if mercurius may have it. The route is matched rather than the raw URL,
 * so `//graphql` is covered too.
 *
 * Over HTTP the route takes `POST` only (ARCHITECTURE 7.1). The one `GET` it
 * accepts is the WebSocket upgrade. A `HEAD` carrying upgrade headers is not
 * one: `@fastify/websocket` leaves the `HEAD` route on mercurius's query
 * handler, which would run a mutation.
 *
 * A missing query is what mercurius answers "Unknown query", a server fault.
 *
 * A query that is JSON mercurius takes for a serialized document: one that is
 * not a document crashes validation, and one that is slips past the token
 * limit, since it never passes the parser. A GraphQL document is never valid
 * JSON, so a query `JSON.parse` accepts is never one. The route schema has
 * already turned `{"query":123}` into `"123"`.
 *
 * A body the route schema refused is left to mercurius, which answers 400 with
 * the schema's message.
 *
 * Not a Fastify plugin, so it lives outside `src/server/plugins`, which
 * autoload evaluates at boot.
 */
export function graphqlRequestRefusal(
  request: CheckedRequest,
): ExceptionBase | null {
  if (request.routeOptions?.url !== '/graphql') return null;
  if (request.method === 'GET' && request.ws) return null;
  if (request.method === 'GET' || request.method === 'HEAD') {
    return new MethodNotAllowedException('GraphQL over HTTP takes POST only');
  }
  if (request.validationError) return null;

  const { query } = (request.body ?? {}) as { query?: unknown };
  if (typeof query !== 'string' || query === '') {
    return new ArgumentInvalidException('query is required');
  }
  if (isJson(query)) {
    return new ArgumentInvalidException(
      'query must be a GraphQL document, not JSON',
    );
  }
  return null;
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}
