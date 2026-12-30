import { LIST_AI_DRAFTS_WORDS as WORDS } from './list-ai-drafts.schema';

const listAiDraftsSchema = `
  input AiDraftFilter {
    "${WORDS.kind}"
    kind: AiDraftKind
    "${WORDS.incidentId}"
    incidentId: ID
    "${WORDS.limit}"
    limit: Int
  }

  type Query {
    """${WORDS.operation}"""
    aiDrafts(filter: AiDraftFilter): [AiDraft!]!
  }
`;

export default listAiDraftsSchema;
