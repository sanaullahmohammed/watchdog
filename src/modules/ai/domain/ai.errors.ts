import {
  ConflictException,
  ServiceUnavailableException,
  TooManyRequestsException,
} from '@/shared/exceptions';

export class WeeklyDigestNeedsAiError extends ConflictException {
  constructor() {
    super('The weekly digest needs AI assistance.');
  }
}

/**
 * What a caller of the AI call gate is told (ARCHITECTURE 5.7). The first
 * three are the application speaking, so both surfaces pass their message on.
 */

/** The server has no AI endpoint and key, or the provider failed, took too long or was stopped. */
export class AiUnavailableError extends ServiceUnavailableException {
  // A server without AI is set up as intended, so its answer is no fault.
  override readonly expected = true;

  constructor() {
    super('AI assistance is not available');
  }
}

export class AiNotSwitchedOnError extends ConflictException {
  constructor() {
    super('AI assistance is not switched on for this organization.');
  }
}

export class IncidentNotResolvedError extends ConflictException {
  constructor() {
    super(
      'This incident is not resolved yet. A postmortem can be drafted once it is.',
    );
  }
}

export class DraftIncidentDismissedError extends ConflictException {
  constructor() {
    super(
      'This draft incident was dismissed, so there is nothing to write a postmortem about.',
    );
  }
}

/** Whose limit, as a caller reads it. */
const LIMIT_OF = {
  person: 'Your',
  organization: "This organization's",
  server: "This server's",
};

/** A daily limit is reached. `retryAfterSeconds` counts to midnight UTC. */
export class AiLimitReachedError extends TooManyRequestsException {
  constructor(
    scope: keyof typeof LIMIT_OF,
    limit: number,
    readonly retryAfterSeconds: number,
  ) {
    super(
      `${LIMIT_OF[scope]} daily limit of AI calls (${limit}) is reached. It ends at midnight UTC.`,
    );
  }
}

/**
 * A request that only a mistake of ours could make, such as one from inside
 * a tenant transaction. A plain error, so a caller sees a 500 and the text
 * logged is this message alone: it names sizes, never a text that was sent.
 */
export class AiCallMistakeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiCallMistakeError';
  }
}
