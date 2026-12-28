import {
  ArgumentInvalidException,
  ConflictException,
  NotFoundException,
} from '@/shared/exceptions';

export class UnknownAffectedServiceError extends ArgumentInvalidException {
  constructor(cause?: Error) {
    super(
      'One or more affected services do not exist in this organization.',
      cause,
    );
  }
}

export class AiDraftNotFoundError extends NotFoundException {
  constructor(id?: string) {
    super(`AI draft ${id} not found`);
  }
}

export class AiDraftUsedError extends ConflictException {
  constructor() {
    super(
      "This AI draft was already used. Check the incident's timeline before you send it again.",
    );
  }
}
