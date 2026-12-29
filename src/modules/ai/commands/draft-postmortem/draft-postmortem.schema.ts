import { type Static, Type } from 'typebox';

/** The words of the operation and its field, for Swagger and the SDL. */
export const DRAFT_POSTMORTEM_WORDS = {
  operation:
    'Drafts a postmortem of a resolved incident, for members and not for customers, from what WatchDog recorded, internal notes included. The draft is stored and nothing else changes: a person checks it and changes it where needed. The AI writes it while the request waits, which can take up to a minute. The AI settings say which texts are sent to it.',
  incidentId:
    'The incident the postmortem is about. It must be resolved. A draft incident that was dismissed gets no postmortem.',
};

export const draftPostmortemRequestDtoSchema = Type.Object({
  incidentId: Type.String({
    format: 'uuid',
    description: DRAFT_POSTMORTEM_WORDS.incidentId,
  }),
});

export type DraftPostmortemRequestDto = Static<
  typeof draftPostmortemRequestDtoSchema
>;
