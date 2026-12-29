import type { PostmortemContent } from '@/shared/domain/postmortem-content';
import type {
  IncidentImpact,
  IncidentStatus,
} from '@/shared/domain/status-inputs';

/** How sure the AI is of a suggested service (AI.md 3.1). */
export const SUGGESTION_CONFIDENCES = ['low', 'medium', 'high'] as const;

export type SuggestionConfidence = (typeof SUGGESTION_CONFIDENCES)[number];

/** AI.md 3.1: what an incident update draft holds. */
export interface IncidentUpdateDraft {
  /** Written for customers, at most 4,000 characters. */
  message: string;
  /** The status the text is for. */
  status: IncidentStatus;
  suggestedImpact: { value: IncidentImpact; rationale: string } | null;
  suggestedServices: {
    serviceId: string;
    confidence: SuggestionConfidence;
    rationale: string;
  }[];
  caveats: string[];
}

/** AI.md 3.1: what a postmortem draft holds. */
export interface PostmortemDraft extends PostmortemContent {
  caveats: string[];
}

/** A stored row that a prompt was written from. */
export interface AiDraftSource {
  type: 'incident' | 'incident_update' | 'service' | 'monitor' | 'check_result';
  id: string;
}

/** A draft before it is stored (DOMAIN, AiDraft). */
export interface NewAiDraft {
  kind: 'incident_update' | 'postmortem';
  incidentId: string;
  content: IncidentUpdateDraft | PostmortemDraft;
  sources: AiDraftSource[];
  requestedByUserId: string;
  provider: 'azure-ai-foundry';
  deployment: string;
  providerRequestId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}
