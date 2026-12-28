import { type Static, Type } from 'typebox';
import {
  INCIDENT_STATUSES,
  type IncidentStatus,
} from '@/shared/domain/status-inputs';

/** The words of the answer's fields, for Swagger and the SDL. */
export const INCIDENT_UPDATE_DRAFT_WORDS = {
  message: 'The drafted text, written for customers.',
  status: 'The status the text is for.',
  caveats:
    "What to check before posting: from the AI, and from WatchDog's own checks.",
};

export const incidentUpdateDraftResponseDtoSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  message: Type.String({ description: INCIDENT_UPDATE_DRAFT_WORDS.message }),
  status: Type.Unsafe<IncidentStatus>(
    Type.String({
      enum: [...INCIDENT_STATUSES],
      description: INCIDENT_UPDATE_DRAFT_WORDS.status,
    }),
  ),
  caveats: Type.Array(Type.String(), {
    description: INCIDENT_UPDATE_DRAFT_WORDS.caveats,
  }),
});

export type IncidentUpdateDraftResponseDto = Static<
  typeof incidentUpdateDraftResponseDtoSchema
>;
