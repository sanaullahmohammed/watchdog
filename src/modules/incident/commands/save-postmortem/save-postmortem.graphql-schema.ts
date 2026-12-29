import {
  POSTMORTEM_INCIDENT_ID_WORDS,
  SAVED_POSTMORTEM_WORDS as WORDS,
} from '@/modules/incident/domain/postmortem';
import { SAVE_POSTMORTEM_WORDS } from './save-postmortem.schema';

const savePostmortemSchema = `
  input PostmortemTimelineLineInput {
    "${WORDS.incidentUpdateId}"
    incidentUpdateId: ID
    "${WORDS.at}"
    at: String!
    "${WORDS.description}"
    description: String!
  }

  input PostmortemFollowUpInput {
    "${WORDS.title}"
    title: String!
    "${WORDS.priority}"
    priority: FollowUpPriority!
  }

  input SavePostmortemPayload {
    "${WORDS.summary}"
    summary: String!
    "${WORDS.impact}"
    impact: String!
    "${WORDS.timeline}"
    timeline: [PostmortemTimelineLineInput!]!
    "${WORDS.rootCause}"
    rootCause: String
    "${WORDS.resolution}"
    resolution: String!
    "${WORDS.followUps}"
    followUps: [PostmortemFollowUpInput!]!
    "${SAVE_POSTMORTEM_WORDS.aiDraftId}"
    aiDraftId: ID
  }

  type Mutation {
    """${SAVE_POSTMORTEM_WORDS.operation}"""
    savePostmortem(
      "${POSTMORTEM_INCIDENT_ID_WORDS}"
      id: ID!
      input: SavePostmortemPayload!
    ): ID!
  }
`;

export default savePostmortemSchema;
