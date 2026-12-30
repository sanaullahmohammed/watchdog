import {
  AI_DRAFT_ID_WORDS,
  AI_DRAFT_KINDS,
} from '@/modules/ai/domain/ai-draft.types';
import { AI_DRAFT_WORDS as WORDS } from './ai-draft.response.dto';

/** What a draft in the list and a draft alone both have. */
const FIELDS = `"${AI_DRAFT_ID_WORDS}"
    id: ID!
    "${WORDS.kind}"
    kind: AiDraftKind!
    "${WORDS.incidentId}"
    incidentId: ID
    "${WORDS.weekStart}"
    weekStart: String
    "${WORDS.requestedByUserId}"
    requestedByUserId: ID
    "${WORDS.createdAt}"
    createdAt: String!
    "${WORDS.acceptedAs}"
    acceptedAs: AiDraftAcceptance`;

const aiDraftSchema = `
  enum AiDraftKind { ${AI_DRAFT_KINDS.join(' ')} }

  type AiDraftAcceptance {
    "${WORDS.acceptedId}"
    id: ID!
    "${WORDS.approvedByUserId}"
    approvedByUserId: ID
    "${WORDS.approvedAt}"
    approvedAt: String!
  }

  type AiDraft {
    ${FIELDS}
  }

  type AiDraftDetail {
    ${FIELDS}
    "${WORDS.incidentUpdate}"
    incidentUpdate: IncidentUpdateDraft
    "${WORDS.postmortem}"
    postmortem: PostmortemDraft
    "${WORDS.weeklyDigest}"
    weeklyDigest: WeeklyDigestDraft
  }
`;

export default aiDraftSchema;
