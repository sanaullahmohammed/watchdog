import { type Static, Type } from 'typebox';
import { AI_DRAFT_ID_WORDS } from '@/modules/incident/domain/ai-draft';

/**
 * The message, and the AI draft it began as. The status recorded on a timeline
 * entry is the incident's status at the moment of writing, read inside the same
 * transaction, so a caller cannot post an entry claiming a status the incident
 * never held.
 */
export const postIncidentUpdateRequestDtoSchema = Type.Object({
  message: Type.String({
    minLength: 1,
    maxLength: 4000,
    // minLength alone accepts "   ", which reaches the public timeline saying
    // nothing while looking like it says something.
    pattern: '\\S',
  }),
  aiDraftId: Type.Optional(
    Type.String({ format: 'uuid', description: AI_DRAFT_ID_WORDS }),
  ),
});

export type PostIncidentUpdateRequestDto = Static<
  typeof postIncidentUpdateRequestDtoSchema
>;
