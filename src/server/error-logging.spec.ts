import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import type { FastifyBaseLogger } from 'fastify';
import postgres from 'postgres';
import { AiUnavailableError } from '@/modules/ai/domain/ai.errors';
import {
  isRequestRefusal,
  logFailure,
  logSocketErrors,
} from '@/server/error-logging';
import { InternalServerErrorException } from '@/shared/exceptions';

/**
 * Story 6.1: the message `logFailure` hands its logger. Checked on the call
 * itself, not through pino, whose scrubbing hook would hide a regression here.
 */

const ADDRESS = 'subscriber-in-log-failure@example.test';

function recordingLog() {
  const calls: { level: string; args: unknown[] }[] = [];
  const record =
    (level: string) =>
    (...args: unknown[]) => {
      calls.push({ level, args });
    };
  const log = {
    error: record('error'),
    warn: record('warn'),
    info: record('info'),
  } as unknown as FastifyBaseLogger;
  return { log, calls };
}

describe('logFailure (story 6.1)', () => {
  it('names a 5xx database error by its code, never by its message', () => {
    const { log, calls } = recordingLog();
    const error = new postgres.PostgresError({
      message: `invalid input syntax for type integer: "${ADDRESS}"`,
      severity: 'ERROR',
      code: '22P02',
    } as never);

    logFailure(log, error, 500, 'c-1');

    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.level, 'error');
    assert.equal(calls[0]?.args[1], 'Database error 22P02');
    assert.deepEqual(calls[0]?.args[0], { err: error, correlationId: 'c-1' });
  });

  it('still names any other 5xx by its message', () => {
    const { log, calls } = recordingLog();
    logFailure(log, new Error('the database went away'), 500, 'c-2');
    assert.equal(calls[0]?.args[1], 'the database went away');
  });

  it("logs Fastify's own refusal of a request by its code", () => {
    const { log, calls } = recordingLog();
    const error = Object.assign(new Error(`quotes "${ADDRESS}"`), {
      code: 'FST_ERR_CTP_INVALID_JSON_BODY',
      statusCode: 400,
    });

    logFailure(log, error, 400, 'c-3');

    assert.deepEqual(calls, [
      {
        level: 'info',
        args: [
          { statusCode: 400, correlationId: 'c-3' },
          'FST_ERR_CTP_INVALID_JSON_BODY',
        ],
      },
    ]);
  });

  it('keeps the message of any other 4xx', () => {
    const { log, calls } = recordingLog();
    logFailure(log, new Error('Authentication required'), 401, 'c-4');
    assert.equal(calls[0]?.level, 'warn');
    assert.equal(calls[0]?.args[1], 'Authentication required');
  });

  it('logs a 5xx an exception declares expected at info, by its message, with no stack (story 7.3)', () => {
    const { log, calls } = recordingLog();
    const error = new AiUnavailableError();

    logFailure(log, error, error.statusCode, 'c-5');

    assert.deepEqual(calls, [
      {
        level: 'info',
        args: [
          { statusCode: 503, correlationId: 'c-5' },
          'AI assistance is not available',
        ],
      },
    ]);
  });

  it('logs any other 5xx exception at error, with its stack', () => {
    const { log, calls } = recordingLog();
    const error = new InternalServerErrorException('a fault of ours');

    logFailure(log, error, error.statusCode, 'c-6');

    assert.equal(calls[0]?.level, 'error');
    assert.deepEqual(calls[0]?.args[0], { err: error, correlationId: 'c-6' });
  });
});

describe('logSocketErrors', () => {
  /** A socket that raises `error`, and what is logged about it. */
  function raise(error: Error) {
    const { log, calls } = recordingLog();
    const socket = new EventEmitter();
    let library = 0;
    socket.on('error', () => {
      library += 1;
    });
    logSocketErrors(socket, log);
    socket.emit('error', error);
    assert.equal(library, 0, "the library's own listener is gone");
    return calls;
  }

  it('logs a message that cannot be read at info, by its code alone', () => {
    const error = Object.assign(new RangeError(`quotes ${ADDRESS}`), {
      code: 'WS_ERR_INVALID_OPCODE',
    });
    assert.deepEqual(raise(error), [
      {
        level: 'info',
        args: [
          { code: 'WS_ERR_INVALID_OPCODE' },
          'WebSocket closed on a message it could not read',
        ],
      },
    ]);
  });

  it('logs any other error at error, whole', () => {
    for (const error of [
      new Error('no code'),
      Object.assign(new Error('another code'), { code: 'EPIPE' }),
      Object.assign(new Error('a code that is a number'), { code: 1006 }),
    ]) {
      assert.deepEqual(raise(error), [{ level: 'error', args: [error] }]);
    }
  });
});

const make = (code?: string, statusCode?: number) =>
  Object.assign(new Error('boom'), {
    ...(code === undefined ? {} : { code }),
    ...(statusCode === undefined ? {} : { statusCode }),
  });

describe('isRequestRefusal', () => {
  for (const [name, code, statusCode, expected] of [
    ['an FST_ERR_ code with a 400', 'FST_ERR_CTP_INVALID_JSON_BODY', 400, true],
    [
      'an FST_ERR_ code with a 415',
      'FST_ERR_CTP_INVALID_MEDIA_TYPE',
      415,
      true,
    ],
    ['a hang-up: ECONNRESET with a 400', 'ECONNRESET', 400, true],
    ['an FST_ERR_ code with a 500', 'FST_ERR_REP_ALREADY_SENT', 500, false],
    ['a 4xx with no code', undefined, 400, false],
    ['a 4xx with another code', 'UNAUTHORIZED', 401, false],
    ['a 400 with another code', 'MER_ERR_GQL_VALIDATION', 400, false],
    ['ECONNRESET with no status', 'ECONNRESET', undefined, false],
    ['ECONNRESET with another 4xx', 'ECONNRESET', 404, false],
  ] as const) {
    it(`${expected ? 'accepts' : 'refuses'} ${name}`, () => {
      assert.equal(isRequestRefusal(make(code, statusCode)), expected);
    });
  }
});
