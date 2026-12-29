import { type Static, Type } from 'typebox';
import { postmortemContentShape } from '@/shared/domain/postmortem-content';

/** The words of the field that only a draft has, for Swagger and the SDL. */
export const POSTMORTEM_DRAFT_WORDS = {
  caveats:
    "What to check in the draft: from the AI, and from WatchDog's own checks.",
};

export const postmortemDraftResponseDtoSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  ...postmortemContentShape.properties,
  caveats: Type.Array(Type.String(), {
    description: POSTMORTEM_DRAFT_WORDS.caveats,
  }),
});

export type PostmortemDraftResponseDto = Static<
  typeof postmortemDraftResponseDtoSchema
>;
