import {
  ArgumentInvalidException,
  ConflictException,
} from '@/shared/exceptions';
import { AiDraftNotFoundError, AiDraftUsedError } from './incident.errors';
import type { AcceptedDraftKind } from './incident.types';

/**
 * When a person may accept an AI draft: as an incident's update (story 7.6), or
 * as its postmortem (story 7.8).
 */

/** The words of `aiDraftId`, for Swagger and the SDL. */
export const AI_DRAFT_ID_WORDS =
  'The id of the AI draft that the message is based on, even if you changed the text. A draft can be used once, and only for its own incident.';
export const AI_DRAFT_ID_ON_MOVE_WORDS = `${AI_DRAFT_ID_WORDS} Needs a message.`;

/** What accepting needs to know of a stored draft. */
export interface DraftToAccept {
  kind: string;
  incidentId: string | null;
  /** Whether a timeline entry or a postmortem already names it. */
  used: boolean;
}

const OTHER_KIND: Record<AcceptedDraftKind, string> = {
  incident_update: 'This AI draft is not a draft of an incident update.',
  postmortem: 'This AI draft is not a draft of a postmortem.',
};

/** The draft a command names is accepted by a person, never by a job. */
export function assertPersonNamesDraft(userId: string | null): void {
  if (!userId) {
    throw new ArgumentInvalidException('Only a person can accept an AI draft.');
  }
}

/** What a command that posts a draft must bring, before anything is read. */
export function assertMayNameDraft(
  message: string | null | undefined,
  userId: string | null,
): void {
  // A move would otherwise write its default text and call it the draft's.
  if (!message?.trim()) {
    throw new ArgumentInvalidException(
      'A message is required when aiDraftId is given.',
    );
  }
  assertPersonNamesDraft(userId);
}

/**
 * Judges the draft a command names. `incidentId` is the locked incident's, as
 * the database spells it.
 */
export function assertDraftUsable(
  draft: DraftToAccept | undefined,
  aiDraftId: string,
  incidentId: string,
  kind: AcceptedDraftKind,
): void {
  if (!draft) throw new AiDraftNotFoundError(aiDraftId);
  // A digest has no incident, so its kind says more than "another incident".
  if (draft.kind !== kind) throw new ConflictException(OTHER_KIND[kind]);
  if (draft.incidentId !== incidentId) {
    throw new ConflictException(
      'This AI draft was written for another incident.',
    );
  }
  if (draft.used) throw new AiDraftUsedError(kind);
}
