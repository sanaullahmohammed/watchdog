import { type Static, Type } from 'typebox';
import {
  SUGGESTION_CONFIDENCES,
  type SuggestionConfidence,
} from '@/modules/ai/domain/ai-draft.types';
import {
  INCIDENT_IMPACTS,
  INCIDENT_STATUSES,
  type IncidentImpact,
  type IncidentStatus,
} from '@/shared/domain/status-inputs';

/** The words of the answer's fields, for Swagger and the SDL. */
export const INCIDENT_UPDATE_DRAFT_WORDS = {
  message: 'The drafted text, written for customers.',
  status: 'The status the text is for.',
  suggestedImpact:
    "An impact that may fit better than the incident's own. Null when there is none to suggest.",
  suggestedImpactValue: 'The suggested impact.',
  suggestedServices:
    'Services that the incident may affect too and that are not set yet, the most likely first.',
  suggestedServiceId: 'The id of the suggested service.',
  suggestedServiceConfidence: 'How sure the AI is.',
  suggestedRationale:
    'Why the AI suggests it. Written for members, not for customers.',
  caveats:
    "What to check before posting: from the AI, and from WatchDog's own checks.",
};

const impactSchema = Type.Unsafe<IncidentImpact>(
  Type.String({
    enum: [...INCIDENT_IMPACTS],
    description: INCIDENT_UPDATE_DRAFT_WORDS.suggestedImpactValue,
  }),
);

const confidenceSchema = Type.Unsafe<SuggestionConfidence>(
  Type.String({
    enum: [...SUGGESTION_CONFIDENCES],
    description: INCIDENT_UPDATE_DRAFT_WORDS.suggestedServiceConfidence,
  }),
);

export const incidentUpdateDraftResponseDtoSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  message: Type.String({ description: INCIDENT_UPDATE_DRAFT_WORDS.message }),
  status: Type.Unsafe<IncidentStatus>(
    Type.String({
      enum: [...INCIDENT_STATUSES],
      description: INCIDENT_UPDATE_DRAFT_WORDS.status,
    }),
  ),
  suggestedImpact: Type.Union(
    [
      Type.Object({
        value: impactSchema,
        rationale: Type.String({
          description: INCIDENT_UPDATE_DRAFT_WORDS.suggestedRationale,
        }),
      }),
      Type.Null(),
    ],
    { description: INCIDENT_UPDATE_DRAFT_WORDS.suggestedImpact },
  ),
  suggestedServices: Type.Array(
    Type.Object({
      serviceId: Type.String({
        format: 'uuid',
        description: INCIDENT_UPDATE_DRAFT_WORDS.suggestedServiceId,
      }),
      confidence: confidenceSchema,
      rationale: Type.String({
        description: INCIDENT_UPDATE_DRAFT_WORDS.suggestedRationale,
      }),
    }),
    { description: INCIDENT_UPDATE_DRAFT_WORDS.suggestedServices },
  ),
  caveats: Type.Array(Type.String(), {
    description: INCIDENT_UPDATE_DRAFT_WORDS.caveats,
  }),
});

export type IncidentUpdateDraftResponseDto = Static<
  typeof incidentUpdateDraftResponseDtoSchema
>;
