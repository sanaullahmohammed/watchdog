import { type Static, Type } from 'typebox';
import { savedPostmortemFields } from '@/modules/incident/domain/postmortem';

/** The words of the operation and its own field, for Swagger and the SDL. */
export const SAVE_POSTMORTEM_WORDS = {
  operation:
    'Saves the postmortem of a resolved incident, for members and not for customers. Each save is a new version, and reads return the newest one. The answer is the id of the new version. Nothing public changes and no email is sent.',
  aiDraftId:
    'The id of the AI draft that the postmortem is based on, even if you changed it. A draft can be used once, and only for its own incident. Leave it out when you save a corrected version.',
};

export const savePostmortemRequestDtoSchema = Type.Object(
  {
    ...savedPostmortemFields,
    aiDraftId: Type.Optional(
      Type.String({
        format: 'uuid',
        description: SAVE_POSTMORTEM_WORDS.aiDraftId,
      }),
    ),
  },
  { additionalProperties: false },
);

export type SavePostmortemRequestDto = Static<
  typeof savePostmortemRequestDtoSchema
>;
