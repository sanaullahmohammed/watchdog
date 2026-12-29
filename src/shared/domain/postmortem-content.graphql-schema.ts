import {
  FOLLOW_UP_PRIORITIES,
  POSTMORTEM_WORDS as WORDS,
} from '@/shared/domain/postmortem-content';

/**
 * The parts of a postmortem in the SDL, declared once: a draft (story 7.7) and
 * a saved postmortem (story 7.8) both answer with them.
 */
const postmortemContentSchema = `
  enum FollowUpPriority { ${FOLLOW_UP_PRIORITIES.join(' ')} }

  type PostmortemTimelineLine {
    "${WORDS.incidentUpdateId}"
    incidentUpdateId: ID
    "${WORDS.at}"
    at: String!
    "${WORDS.description}"
    description: String!
  }

  type PostmortemFollowUp {
    "${WORDS.title}"
    title: String!
    "${WORDS.priority}"
    priority: FollowUpPriority!
  }
`;

export default postmortemContentSchema;
