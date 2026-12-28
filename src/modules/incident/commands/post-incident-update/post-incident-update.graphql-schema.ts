import { AI_DRAFT_ID_WORDS } from '@/modules/incident/domain/ai-draft';

const postIncidentUpdateSchema = `
  input PostIncidentUpdatePayload {
    message: String!
    "${AI_DRAFT_ID_WORDS}"
    aiDraftId: ID
  }

  type Mutation {
    postIncidentUpdate(id: ID!, input: PostIncidentUpdatePayload!): ID!
  }
`;

export default postIncidentUpdateSchema;
