import { type Static, Type } from 'typebox';
import { savedPostmortemFields } from '@/modules/incident/domain/postmortem';

/** The words of the read and of what only a version has, for Swagger and the SDL. */
export const GET_POSTMORTEM_WORDS = {
  operation:
    "Reads the newest version of an incident's postmortem. Every member of the organization can read it.",
  id: 'The id of this version.',
  aiDraftId:
    'The AI draft that this version is based on. Null if there was none.',
  createdByUserId:
    'Who saved this version. Null once their account is deleted.',
  createdAt: 'When this version was saved.',
};

export const postmortemResponseDtoSchema = Type.Object({
  id: Type.String({ format: 'uuid', description: GET_POSTMORTEM_WORDS.id }),
  ...savedPostmortemFields,
  aiDraftId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: GET_POSTMORTEM_WORDS.aiDraftId,
  }),
  createdByUserId: Type.Union([Type.String(), Type.Null()], {
    description: GET_POSTMORTEM_WORDS.createdByUserId,
  }),
  createdAt: Type.String({
    format: 'date-time',
    description: GET_POSTMORTEM_WORDS.createdAt,
  }),
});

export type PostmortemResponseDto = Static<typeof postmortemResponseDtoSchema>;
