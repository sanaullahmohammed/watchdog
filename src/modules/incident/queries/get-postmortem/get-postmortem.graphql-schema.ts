import { POSTMORTEM_INCIDENT_ID_WORDS } from '@/modules/incident/domain/postmortem';
import { GET_POSTMORTEM_WORDS } from '@/modules/incident/dtos/postmortem.response.dto';

const getPostmortemSchema = `
  type Query {
    """${GET_POSTMORTEM_WORDS.operation}"""
    postmortem(
      "${POSTMORTEM_INCIDENT_ID_WORDS}"
      id: ID!
    ): Postmortem!
  }
`;

export default getPostmortemSchema;
