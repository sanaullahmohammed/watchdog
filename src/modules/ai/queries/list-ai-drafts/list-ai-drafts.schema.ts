import { type Static, Type } from 'typebox';
import {
  AI_DRAFT_KINDS,
  type AiDraftKind,
} from '@/modules/ai/domain/ai-draft.types';

/** The words of the operation and its filters, for Swagger and the SDL. */
export const LIST_AI_DRAFTS_WORDS = {
  operation:
    "Lists the organization's AI drafts, the newest first: at most 50, or up to 100 with limit. The list does not hold their texts: read one draft to see what the AI wrote.",
  kind: 'Only drafts of this kind.',
  incidentId: 'Only drafts that were written for this incident.',
  limit: 'How many drafts at most, from 1 to 100. Without it, 50.',
};

export const listAiDraftsRequestDtoSchema = Type.Object({
  kind: Type.Optional(
    Type.Unsafe<AiDraftKind>(
      Type.String({
        enum: [...AI_DRAFT_KINDS],
        description: LIST_AI_DRAFTS_WORDS.kind,
      }),
    ),
  ),
  incidentId: Type.Optional(
    Type.String({
      format: 'uuid',
      description: LIST_AI_DRAFTS_WORDS.incidentId,
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 100,
      description: LIST_AI_DRAFTS_WORDS.limit,
    }),
  ),
});

export type ListAiDraftsRequestDto = Static<
  typeof listAiDraftsRequestDtoSchema
>;
