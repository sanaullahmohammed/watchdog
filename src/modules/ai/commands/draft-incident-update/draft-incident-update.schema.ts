import { type Static, Type } from 'typebox';
import {
  INCIDENT_STATUSES,
  type IncidentStatus,
} from '@/shared/domain/status-inputs';

/** The words of the operation and its fields, for Swagger and the SDL. */
export const DRAFT_INCIDENT_UPDATE_WORDS = {
  operation:
    'Drafts the next update of an incident, for customers, and suggests an impact and affected services that are not set yet. The draft is stored, nothing is posted and the incident does not change: a person checks the text, changes it where needed and posts it, and follows a suggestion by editing the incident. The AI writes it while the request waits, which can take up to a minute. The AI settings say which texts are sent to it.',
  incidentId: 'The incident the update is for, in any status.',
  status: "The status the update is for. Without one, the incident's own.",
  note: 'What the update should say or take into account, in up to 2,000 characters. It is sent to the AI.',
};

export const draftIncidentUpdateRequestDtoSchema = Type.Object({
  incidentId: Type.String({
    format: 'uuid',
    description: DRAFT_INCIDENT_UPDATE_WORDS.incidentId,
  }),
  status: Type.Optional(
    Type.Unsafe<IncidentStatus>(
      Type.String({
        enum: [...INCIDENT_STATUSES],
        description: DRAFT_INCIDENT_UPDATE_WORDS.status,
      }),
    ),
  ),
  note: Type.Optional(
    Type.String({
      maxLength: 2000,
      description: DRAFT_INCIDENT_UPDATE_WORDS.note,
    }),
  ),
});

export type DraftIncidentUpdateRequestDto = Static<
  typeof draftIncidentUpdateRequestDtoSchema
>;
