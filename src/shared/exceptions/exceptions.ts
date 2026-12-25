import { ExceptionBase } from './exception-base';

enum ExceptionError {
  BAD_REQUEST = 'Bad Request',
  UNAUTHORIZED = 'Unauthorized',
  CONFLICT = 'Conflict',
  NOT_FOUND = 'Not Found',
  METHOD_NOT_ALLOWED = 'Method Not Allowed',
  TOO_MANY_REQUESTS = 'Too Many Requests',
  INTERNAL_SERVER_ERROR = 'Internal Server Error',
  SERVICE_UNAVAILABLE = 'Service Unavailable',
  DATABASE_ERROR = 'Database Error',
}

/**
 * Used to indicate that an incorrect argument was provided to a method/function/class constructor
 *
 * @class ArgumentInvalidException
 * @extends {ExceptionBase}
 */
export class ArgumentInvalidException extends ExceptionBase {
  readonly statusCode = 400;
  readonly error = ExceptionError.BAD_REQUEST;
}

/**
 * Used to indicate conflicting entities (usually in the database)
 *
 * @class ConflictException
 * @extends {ExceptionBase}
 */
/**
 * Used when a request carries no usable session or no organization context.
 * Every tenant-scoped route needs this: an unauthenticated caller must be
 * refused before any repository sets `app.current_org_id`.
 *
 * @class UnauthorizedException
 * @extends {ExceptionBase}
 */
export class UnauthorizedException extends ExceptionBase {
  static readonly message = 'Authentication required';
  readonly error = ExceptionError.UNAUTHORIZED;
  readonly statusCode = 401;

  constructor(message: string = UnauthorizedException.message) {
    super(message);
  }
}

export class ConflictException extends ExceptionBase {
  readonly error = ExceptionError.CONFLICT;
  readonly statusCode = 409;
}

/**
 * Used to indicate that entity is not found
 *
 * @class NotFoundException
 * @extends {ExceptionBase}
 */
export class NotFoundException extends ExceptionBase {
  static readonly message = ExceptionError.NOT_FOUND;
  readonly error = ExceptionError.NOT_FOUND;
  readonly statusCode = 404;

  constructor(message: string = NotFoundException.message) {
    super(message);
  }
}

/**
 * Used to refuse an HTTP method a route does not take. The thrower names the
 * methods it does take in the `Allow` header.
 *
 * @class MethodNotAllowedException
 * @extends {ExceptionBase}
 */
export class MethodNotAllowedException extends ExceptionBase {
  static readonly message = ExceptionError.METHOD_NOT_ALLOWED;
  readonly error = ExceptionError.METHOD_NOT_ALLOWED;
  readonly statusCode = 405;

  constructor(message: string = MethodNotAllowedException.message) {
    super(message);
  }
}

/**
 * Used to refuse a caller who has asked too often, on a surface that rations
 * requests. An `ExceptionBase`, so both surfaces pass its message through and
 * log it as the caller's mistake rather than masking it as a server fault:
 * `@fastify/rate-limit` throws whatever its `errorResponseBuilder` returns, and
 * anything else would reach the client as a 500 (Epic 3 retrospective, R-5).
 *
 * @class TooManyRequestsException
 * @extends {ExceptionBase}
 */
export class TooManyRequestsException extends ExceptionBase {
  static readonly message = ExceptionError.TOO_MANY_REQUESTS;
  readonly error = ExceptionError.TOO_MANY_REQUESTS;
  readonly statusCode = 429;

  constructor(message: string = TooManyRequestsException.message) {
    super(message);
  }
}

/**
 * Used to indicate an internal server error that does not fall under all other errors
 *
 * @class InternalServerErrorException
 * @extends {ExceptionBase}
 */
export class InternalServerErrorException extends ExceptionBase {
  static readonly message = ExceptionError.INTERNAL_SERVER_ERROR;
  readonly error = ExceptionError.INTERNAL_SERVER_ERROR;
  constructor(message: string = InternalServerErrorException.message) {
    super(message);
  }

  readonly statusCode = 500;
}

/**
 * Used when something the request needs is not there to use, such as AI
 * assistance on a server without a provider.
 *
 * @class ServiceUnavailableException
 * @extends {ExceptionBase}
 */
export class ServiceUnavailableException extends ExceptionBase {
  static readonly message = ExceptionError.SERVICE_UNAVAILABLE;
  readonly error = ExceptionError.SERVICE_UNAVAILABLE;
  readonly statusCode = 503;

  constructor(message: string = ServiceUnavailableException.message) {
    super(message);
  }
}

export class DatabaseErrorException extends ExceptionBase {
  static readonly message = 'Database error';
  readonly error = ExceptionError.INTERNAL_SERVER_ERROR;
  constructor(
    message: string = InternalServerErrorException.message,
    cause?: Error,
  ) {
    super(message, cause);
  }

  readonly statusCode = 500;
}

export class ProviderErrorException extends ExceptionBase {
  static readonly message = 'Provider error';
  readonly error = ExceptionError.INTERNAL_SERVER_ERROR;
  constructor(
    message: string = InternalServerErrorException.message,
    cause?: Error,
  ) {
    super(message, cause);
  }

  readonly statusCode = 500;
}
