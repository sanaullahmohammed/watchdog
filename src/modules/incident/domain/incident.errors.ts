import type { AcceptedDraftKind } from '@/modules/incident/domain/incident.types';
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

const USED_DRAFT: Record<AcceptedDraftKind, string> = {
  incident_update:
    "This AI draft was already used. Check the incident's timeline before you send it again.",
  postmortem:
    'This AI draft was already used for a saved postmortem. To save a corrected version, leave out aiDraftId.',
};

export class AiDraftUsedError extends ConflictException {
  constructor(kind: AcceptedDraftKind) {
    super(USED_DRAFT[kind]);
  }
}
