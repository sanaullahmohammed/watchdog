import { SUGGESTION_CONFIDENCES } from '@/modules/ai/domain/ai-draft.types';
import { INCIDENT_UPDATE_DRAFT_WORDS as WORDS } from './incident-update-draft.response.dto';

const incidentUpdateDraftSchema = `
  type SuggestedImpact {
    "${WORDS.suggestedImpactValue}"
    value: IncidentImpact!
    "${WORDS.suggestedRationale}"
    rationale: String!
  }

  enum SuggestionConfidence { ${SUGGESTION_CONFIDENCES.join(' ')} }

  type SuggestedService {
    "${WORDS.suggestedServiceId}"
    serviceId: ID!
    "${WORDS.suggestedServiceConfidence}"
    confidence: SuggestionConfidence!
    "${WORDS.suggestedRationale}"
    rationale: String!
  }

  type IncidentUpdateDraft {
    id: ID!
    "${WORDS.message}"
    message: String!
    "${WORDS.status}"
    status: IncidentStatus!
    "${WORDS.suggestedImpact}"
    suggestedImpact: SuggestedImpact
    "${WORDS.suggestedServices}"
    suggestedServices: [SuggestedService!]!
    "${WORDS.caveats}"
    caveats: [String!]!
  }
`;

export default incidentUpdateDraftSchema;
