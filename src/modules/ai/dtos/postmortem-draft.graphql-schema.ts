import { POSTMORTEM_WORDS } from '@/shared/domain/postmortem-content';
import { POSTMORTEM_DRAFT_WORDS } from './postmortem-draft.response.dto';

const WORDS = { ...POSTMORTEM_WORDS, ...POSTMORTEM_DRAFT_WORDS };

const postmortemDraftSchema = `
  type PostmortemDraft {
    id: ID!
    "${WORDS.summary}"
    summary: String!
    "${WORDS.impact}"
    impact: String!
    "${WORDS.timeline}"
    timeline: [PostmortemTimelineLine!]!
    "${WORDS.rootCause}"
    rootCause: String
    "${WORDS.resolution}"
    resolution: String!
    "${WORDS.followUps}"
    followUps: [PostmortemFollowUp!]!
    "${WORDS.caveats}"
    caveats: [String!]!
  }
`;

export default postmortemDraftSchema;
