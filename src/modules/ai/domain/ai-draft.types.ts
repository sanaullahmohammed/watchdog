import type { PostmortemContent } from '@/shared/domain/postmortem-content';
import type {
  IncidentImpact,
  IncidentStatus,
} from '@/shared/domain/status-inputs';

/** How sure the AI is of a suggested service (AI.md 3.1). */
export const SUGGESTION_CONFIDENCES = ['low', 'medium', 'high'] as const;

export type SuggestionConfidence = (typeof SUGGESTION_CONFIDENCES)[number];

/**
 * The kinds that the reads know (story 7.9). The table takes a weekly digest
 * too, which nothing writes before story 7.12.
 */
export const AI_DRAFT_KINDS = ['incident_update', 'postmortem'] as const;

export type AiDraftKind = (typeof AI_DRAFT_KINDS)[number];

/** The words of a draft's id, sent and read. */
export const AI_DRAFT_ID_WORDS = 'The id of the AI draft.';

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

/** The timeline entry or version of the postmortem that names a draft. */
export interface AiDraftAcceptance {
  id: string;
  approvedByUserId: string | null;
  approvedAt: Date;
}

/** A stored draft as the list reads it, without its content. */
export interface StoredAiDraft {
  id: string;
  kind: AiDraftKind;
  incidentId: string | null;
  requestedByUserId: string | null;
  createdAt: Date;
  acceptedAs: AiDraftAcceptance | null;
}

export type StoredAiDraftDetail = StoredAiDraft &
  (
    | { kind: 'incident_update'; content: IncidentUpdateDraft }
    | { kind: 'postmortem'; content: PostmortemDraft }
  );

/** A draft before it is stored (DOMAIN, AiDraft). */
export interface NewAiDraft {
  kind: AiDraftKind;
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
