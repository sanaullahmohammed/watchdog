import { type Static, Type } from 'typebox';
import { AI_DRAFT_ID_ON_MOVE_WORDS } from '@/modules/incident/domain/ai-draft';
import {
  INCIDENT_STATUSES,
  type IncidentStatus,
} from '@/modules/incident/domain/incident.types';

export const transitionIncidentRequestDtoSchema = Type.Object({
  status: Type.Unsafe<IncidentStatus>(
    Type.String({
      enum: [...INCIDENT_STATUSES],
      description:
        'Target status; the transition must be legal from the current one',
    }),
  ),
  message: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 4000,
      description:
        'The timeline entry this transition appends; a default is written when absent. Required when aiDraftId is given.',
    }),
  ),
  aiDraftId: Type.Optional(
    Type.String({ format: 'uuid', description: AI_DRAFT_ID_ON_MOVE_WORDS }),
  ),
});

export type TransitionIncidentRequestDto = Static<
  typeof transitionIncidentRequestDtoSchema
>;
