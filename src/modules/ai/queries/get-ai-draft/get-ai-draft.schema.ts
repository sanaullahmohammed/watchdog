import { Type } from 'typebox';
import { AI_DRAFT_ID_WORDS } from '@/modules/ai/domain/ai-draft.types';

export const GET_AI_DRAFT_WORDS = {
  operation:
    'Reads an AI draft again: what the AI wrote, and what became of it. What the draft is about may have changed since it was written. Every member of the organization can read it.',
};

/** The request: one path parameter, the argument of `aiDraft` in the SDL. */
export const getAiDraftRequestParamsSchema = Type.Object({
  id: Type.String({ format: 'uuid', description: AI_DRAFT_ID_WORDS }),
});
