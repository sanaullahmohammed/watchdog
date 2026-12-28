import { AI_DRAFT_ID_ON_MOVE_WORDS } from '@/modules/incident/domain/ai-draft';

const transitionIncidentSchema = `
  input TransitionIncidentPayload {
    status: IncidentStatus!
    message: String
    "${AI_DRAFT_ID_ON_MOVE_WORDS}"
    aiDraftId: ID
  }

  type Mutation {
    transitionIncident(id: ID!, input: TransitionIncidentPayload!): ID!
  }
`;

export default transitionIncidentSchema;
