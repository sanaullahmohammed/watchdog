import { AI_DRAFT_ID_WORDS } from '@/modules/ai/domain/ai-draft.types';
import { GET_AI_DRAFT_WORDS } from './get-ai-draft.schema';

const getAiDraftSchema = `
  type Query {
    """${GET_AI_DRAFT_WORDS.operation}"""
    aiDraft(
      "${AI_DRAFT_ID_WORDS}"
      id: ID!
    ): AiDraftDetail!
  }
`;

export default getAiDraftSchema;
