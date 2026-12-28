import { DRAFT_INCIDENT_UPDATE_WORDS as WORDS } from './draft-incident-update.schema';

const draftIncidentUpdateSchema = `
  input DraftIncidentUpdatePayload {
    "${WORDS.incidentId}"
    incidentId: ID!
    "${WORDS.status}"
    status: IncidentStatus
    "${WORDS.note}"
    note: String
  }

  type Mutation {
    """${WORDS.operation}"""
    draftIncidentUpdate(input: DraftIncidentUpdatePayload!): IncidentUpdateDraft!
  }
`;

export default draftIncidentUpdateSchema;
