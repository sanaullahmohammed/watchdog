import { NL_QUERY_SOURCE_TYPES } from '@/modules/ai/domain/nl-query-answer';
import { NL_QUERY_KINDS } from '@/modules/ai/domain/nl-query-intent';
import {
  NL_QUERY_INTENT_WORDS as INTENT,
  NL_QUERY_SOURCE_WORDS as SOURCE,
  NL_QUERY_ANSWER_WORDS as WORDS,
} from './nl-query-answer.response.dto';

const nlQueryAnswerSchema = `
  enum NlQueryKind { ${NL_QUERY_KINDS.join(' ')} }
  enum NlQuerySourceType { ${NL_QUERY_SOURCE_TYPES.join(' ')} }

  type NlQueryIntent {
    "${INTENT.kind}"
    kind: NlQueryKind!
    "${INTENT.services}"
    services: [String!]!
    "${INTENT.from}"
    from: String
    "${INTENT.to}"
    to: String
    "${INTENT.incidentStatuses}"
    incidentStatuses: [IncidentStatus!]!
    "${INTENT.impacts}"
    impacts: [IncidentImpact!]!
    "${INTENT.maintenanceStatuses}"
    maintenanceStatuses: [MaintenanceStatus!]!
    "${INTENT.asksWhenStatusChanged}"
    asksWhenStatusChanged: Boolean!
  }

  type NlQuerySource {
    "${SOURCE.entityType}"
    entityType: NlQuerySourceType!
    "${SOURCE.entityId}"
    entityId: ID!
    "${SOURCE.label}"
    label: String!
    "${SOURCE.from}"
    from: String!
    "${SOURCE.to}"
    to: String
    "${SOURCE.status}"
    status: String
    "${SOURCE.impact}"
    impact: IncidentImpact
    "${SOURCE.totalChecks}"
    totalChecks: Int
    "${SOURCE.failedChecks}"
    failedChecks: Int
    "${SOURCE.uptimeRatio}"
    uptimeRatio: Float
  }

  type NlQueryAnswer {
    "${WORDS.question}"
    question: String!
    "${WORDS.intent}"
    intent: NlQueryIntent!
    "${WORDS.answer}"
    answer: String!
    "${WORDS.sources}"
    sources: [NlQuerySource!]!
    "${WORDS.caveats}"
    caveats: [String!]!
  }
`;

export default nlQueryAnswerSchema;
