import type {
  FollowUpPriority,
  PostmortemContent,
} from '@/shared/domain/postmortem-content';
import type {
  ActiveIncidentStatus,
  IncidentImpact,
  IncidentStatus,
  MaintenanceStatus,
} from '@/shared/domain/status-inputs';

/** How sure the AI is of a suggested service (AI.md 3.1). */
export const SUGGESTION_CONFIDENCES = ['low', 'medium', 'high'] as const;

export type SuggestionConfidence = (typeof SUGGESTION_CONFIDENCES)[number];

/** The kinds that the reads know (stories 7.9 and 7.12). */
export const AI_DRAFT_KINDS = [
  'incident_update',
  'postmortem',
  'weekly_digest',
] as const;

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

/** AI.md 3.3: what a weekly digest holds. */
export interface WeeklyDigest {
  /** The Monday and the Sunday of the week, in UTC. */
  weekStart: string;
  weekEnd: string;
  summary: string;
  highlights: string[];
  recommendedFollowUps: {
    title: string;
    rationale: string;
    priority: FollowUpPriority;
  }[];
  incidents: {
    incidentId: string;
    title: string;
    status: ActiveIncidentStatus | 'resolved';
    impact: IncidentImpact;
    startedAt: string;
    resolvedAt: string | null;
  }[];
  maintenance: {
    maintenanceId: string;
    title: string;
    status: MaintenanceStatus;
    scheduledStartAt: string;
    scheduledEndAt: string;
  }[];
  uptime: {
    serviceId: string;
    serviceName: string;
    totalChecks: number;
    failedChecks: number;
    uptimeRatio: number;
  }[];
  caveats: string[];
}

/** A stored row that a prompt was written from. */
export interface AiDraftSource {
  type:
    | 'incident'
    | 'incident_update'
    | 'service'
    | 'monitor'
    | 'check_result'
    | 'maintenance';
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
  /** The Monday of a digest's week; null for the other kinds. */
  weekStart: string | null;
  requestedByUserId: string | null;
  createdAt: Date;
  acceptedAs: AiDraftAcceptance | null;
}

export type StoredAiDraftDetail = StoredAiDraft &
  (
    | { kind: 'incident_update'; content: IncidentUpdateDraft }
    | { kind: 'postmortem'; content: PostmortemDraft }
    | { kind: 'weekly_digest'; content: WeeklyDigest }
  );

/** What a handler made of an answer: a draft of an incident, or of a week. */
export type DraftedContent = (
  | { kind: 'incident_update' | 'postmortem'; incidentId: string }
  | { kind: 'weekly_digest'; weekStart: string }
) & {
  content: IncidentUpdateDraft | PostmortemDraft | WeeklyDigest;
  sources: AiDraftSource[];
  /** Null for a digest that the worker wrote by itself. */
  requestedByUserId: string | null;
};

/** A draft before it is stored (DOMAIN, AiDraft). */
export type NewAiDraft = DraftedContent & {
  provider: 'azure-ai-foundry';
  deployment: string;
  providerRequestId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
};
