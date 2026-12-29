import { type ExecutionResult, GraphQLError, isValueNode } from 'graphql';
import mercurius, { ErrorWithProps, type MercuriusContext } from 'mercurius';
import { isRequestRefusal, logFailure } from '@/server/error-logging';
import { getRequestId } from '@/shared/app/app-request-context';
import {
  ExceptionBase,
  InternalServerErrorException,
} from '@/shared/exceptions';

/** A longer part of a message keeps half of this from each of its ends. */
const MAX_PART = 500;

/** The fixed text in the log, the one mercurius gives its own wrapper. */
const REFUSED = new Error('Graphql validation error');

/**
 * What a GraphQL caller is told when something fails, on the terms the REST
 * error handler already applies.
 *
 * An `ExceptionBase` is the application speaking, and its message passes
 * through. So does mercurius's `ErrorWithProps`, the type a resolver throws
 * to address the caller in GraphQL's own terms, as every authenticated
 * resolver's `UNAUTHENTICATED` refusal does. So does an error with no
 * `originalError`, which is GraphQL's own: a syntax, validation or
 * variable-coercion error describing the caller's query. So does mercurius's
 * validation wrapper, which is itself the `originalError`. It is recognised by
 * its code and by every member being a `GraphQLError` or Fastify's own
 * request-validation error, never by carrying a list: a native
 * `AggregateError` has one too, and names internal addresses. So does
 * Fastify's refusal of a request it could not read, such as a body that is not
 * JSON, by the rule REST uses (`isRequestRefusal`), and only on an error with
 * no `path`.
 * Anything else a resolver threw is an internal fault, such as a Postgres
 * message or a connection failure naming the database host, and the caller
 * sees only "Internal Server Error" and the correlation id. The original is
 * logged under that id, and every error is logged by who caused it, through
 * the policy REST uses (`src/server/error-logging.ts`). mercurius's own
 * formatter then builds the response, and a single masked error answers 500,
 * as REST does. Before this, resolver errors
 * reached callers verbatim (Epic 3 retrospective, R-6).
 *
 * GraphQL's own messages quote the caller, so a long one is cut in the middle
 * and the log gets a fixed text in their place (ARCHITECTURE 5.4.1).
 *
 * Not a Fastify plugin, so it lives outside `src/server/plugins`, which
 * autoload evaluates at boot.
 */
export function graphqlErrorFormatter(
  execution: ExecutionResult & Required<Pick<ExecutionResult, 'errors'>>,
  context: MercuriusContext,
) {
  const log = context.reply?.log ?? context.app.log;
  const correlationId = getRequestId();

  const errors = execution.errors.map((error) => {
    const original = error.originalError;
    if (!original || isRefusedArgument(error)) {
      logFailure(log, REFUSED, 400, correlationId);
      return shortened(error);
    }
    const validation = isValidation(original);
    if (validation) {
      // Each is replaced in the list mercurius answers from, so that the old
      // one can be freed.
      const { errors: members } = original as Error & { errors: unknown[] };
      for (const [n, member] of members.entries()) {
        if (member instanceof GraphQLError) members[n] = shortened(member);
      }
    }
    if (
      original instanceof ExceptionBase ||
      original instanceof ErrorWithProps ||
      validation ||
      // No `path` means no resolver threw it: what a resolver throws always
      // has one, whatever code or status it copies.
      (!error.path && isRequestRefusal(original))
    ) {
      logFailure(log, original, statusOf(original), correlationId);
      return error;
    }

    logFailure(log, original, 500, correlationId);
    return new GraphQLError(InternalServerErrorException.message, {
      nodes: error.nodes,
      source: error.source,
      positions: error.positions,
      path: error.path,
      originalError: new InternalServerErrorException(),
      extensions: { correlationId },
    });
  });

  // The default formatter builds the response, and would also log every
  // error at info with its stack. Each is logged above by who caused it, so
  // it is handed a silent logger.
  const quiet = {
    ...context,
    reply: { log: log.child({}, { level: 'silent' }) },
  } as unknown as MercuriusContext;
  return mercurius.defaultErrorFormatter({ ...execution, errors }, quiet);
}

/**
 * GraphQL refusing an argument while it runs, because a variable is null. Only
 * an event on the socket gets this far, because no `subscribe` is validated.
 * What it refuses is a value of the query; a failure of ours that GraphQL
 * words names a field, or nothing.
 */
function isRefusedArgument({ originalError }: GraphQLError): boolean {
  return (
    originalError instanceof GraphQLError &&
    originalError.nodes?.some(isValueNode) === true
  );
}

/**
 * `error`, or a new one in its place if its message is long. A message has up
 * to two parts, where the value is wrong and why, and each keeps its own two
 * ends. A new error, because the stack of the old one holds the whole text. It
 * takes the places over as they are: from the nodes, GraphQL would count the
 * lines again for each.
 */
function shortened(error: GraphQLError): GraphQLError {
  const reason = error.originalError?.message ?? '';
  const message =
    cut(error.message.slice(0, error.message.length - reason.length)) +
    cut(reason);
  if (message === error.message) return error;
  return Object.assign(new GraphQLError(message, { path: error.path }), {
    locations: error.locations,
  });
}

/**
 * The ends are copied, because a slice keeps the whole text it was cut from.
 * The copy also replaces half of a surrogate pair, which strict JSON readers
 * refuse.
 */
function cut(part: string): string {
  if (part.length <= MAX_PART) return part;
  const copy = (end: string) => Buffer.from(end).toString();
  return `${copy(part.slice(0, MAX_PART / 2))} [...] ${copy(part.slice(-MAX_PART / 2))}`;
}

/**
 * The status a passed-through error stands for, for logging. The resolvers'
 * `UNAUTHENTICATED` refusal stands for a 401, though GraphQL answers it with a
 * 200, and any other `ErrorWithProps` counts by the status it carries once
 * that status blames the caller.
 */
function statusOf(original: Error): number {
  if (original instanceof ExceptionBase) {
    return original.statusCode;
  }
  if (original instanceof ErrorWithProps) {
    const { code } = (original.extensions ?? {}) as { code?: unknown };
    if (code === 'UNAUTHENTICATED') {
      return 401;
    }
    // mercurius defaults its status to 200, which says nothing about blame.
    const status = original.statusCode ?? 200;
    return status >= 400 ? status : 400;
  }
  const { statusCode } = original as { statusCode?: unknown };
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500
    ? statusCode
    : 400;
}

/**
 * mercurius's own wrapper, by what it is. `MER_ERR_GQL_VALIDATION` carries the
 * query's errors, each a `GraphQLError`, or Fastify's own request validation
 * error (`FST_ERR_VALIDATION`); mercurius does not export the class, so its
 * code is its only identity, and the members check refuses any other error
 * that copies the code. Anything else with an `errors` list, such as an
 * `AggregateError`, is an internal fault. mercurius's `queryDepth`, which is
 * not configured here, would wrap `MER_ERR_GQL_QUERY_DEPTH` members, which
 * this check masks, so enabling it means revisiting the check.
 */
function isValidation(error: Error): boolean {
  const { code, errors } = error as { code?: unknown; errors?: unknown };
  return (
    code === 'MER_ERR_GQL_VALIDATION' &&
    Array.isArray(errors) &&
    errors.length > 0 &&
    errors.every(
      (member) => member instanceof GraphQLError || isRequestValidation(member),
    )
  );
}

/**
 * Fastify's own refusal of a malformed request, such as a POST with no body.
 * mercurius wraps it in `MER_ERR_GQL_VALIDATION`, and its message describes
 * the request's shape, so it is a 4xx the caller may read.
 */
function isRequestValidation(member: unknown): boolean {
  const { code, validation } = (member ?? {}) as {
    code?: unknown;
    validation?: unknown;
  };
  return code === 'FST_ERR_VALIDATION' && Array.isArray(validation);
}
