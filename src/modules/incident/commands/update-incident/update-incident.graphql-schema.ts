import { AFFECTED_SERVICES_WORDS } from './update-incident.schema';

const updateIncidentSchema = `
  input UpdateIncidentPayload {
    title: String
    impact: IncidentImpact
    "${AFFECTED_SERVICES_WORDS}"
    affectedServices: [AffectedServiceInput!]
  }

  type Mutation {
    updateIncident(id: ID!, input: UpdateIncidentPayload!): ID!
  }
`;

export default updateIncidentSchema;
