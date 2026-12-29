import { SAVED_POSTMORTEM_WORDS as WORDS } from '@/modules/incident/domain/postmortem';
import { GET_POSTMORTEM_WORDS } from './postmortem.response.dto';

const postmortemSchema = `
  type Postmortem {
    "${GET_POSTMORTEM_WORDS.id}"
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
    "${GET_POSTMORTEM_WORDS.aiDraftId}"
    aiDraftId: ID
    "${GET_POSTMORTEM_WORDS.createdByUserId}"
    createdByUserId: ID
    "${GET_POSTMORTEM_WORDS.createdAt}"
    createdAt: String!
  }
`;

export default postmortemSchema;
