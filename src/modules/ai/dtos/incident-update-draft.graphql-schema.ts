import { INCIDENT_UPDATE_DRAFT_WORDS as WORDS } from './incident-update-draft.response.dto';

const incidentUpdateDraftSchema = `
  type IncidentUpdateDraft {
    id: ID!
    "${WORDS.message}"
    message: String!
    "${WORDS.status}"
    status: IncidentStatus!
    "${WORDS.caveats}"
    caveats: [String!]!
  }
`;

export default incidentUpdateDraftSchema;
