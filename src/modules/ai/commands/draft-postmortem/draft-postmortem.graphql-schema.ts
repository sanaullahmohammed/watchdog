import { DRAFT_POSTMORTEM_WORDS as WORDS } from './draft-postmortem.schema';

const draftPostmortemSchema = `
  input DraftPostmortemPayload {
    "${WORDS.incidentId}"
    incidentId: ID!
  }

  type Mutation {
    """${WORDS.operation}"""
    draftPostmortem(input: DraftPostmortemPayload!): PostmortemDraft!
  }
`;

export default draftPostmortemSchema;
