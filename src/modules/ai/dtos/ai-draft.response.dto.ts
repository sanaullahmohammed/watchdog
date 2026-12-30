import { type Static, type TSchema, Type } from 'typebox';
import {
  AI_DRAFT_ID_WORDS,
  AI_DRAFT_KINDS,
  type AiDraftKind,
} from '@/modules/ai/domain/ai-draft.types';
import { incidentUpdateDraftResponseDtoSchema } from './incident-update-draft.response.dto';
import { postmortemDraftResponseDtoSchema } from './postmortem-draft.response.dto';
import { weeklyDigestDraftResponseDtoSchema } from './weekly-digest-draft.response.dto';

/** The words of the answers' fields, for Swagger and the SDL. */
export const AI_DRAFT_WORDS = {
  kind: 'What the draft is for.',
  incidentId:
    'The incident that the draft was written for. Null for a weekly digest, which covers a whole week.',
  weekStart:
    'The Monday on which the week of a weekly digest begins, in UTC. Null for the other kinds.',
  requestedByUserId:
    'Who asked for the draft. Null for a weekly digest that WatchDog wrote by itself, and once their account is deleted.',
  createdAt: 'When the draft was written.',
  acceptedAs:
    'What became of the draft. Null if nobody has accepted it, and always null for a weekly digest, which is only read. The person who approved it may have changed the text.',
  acceptedId:
    'The id of the timeline entry, or of the version of the postmortem, that the draft became. The postmortem may have a newer version by now.',
  approvedByUserId: 'Who approved it. Null once their account is deleted.',
  approvedAt: 'When it was approved.',
  incidentUpdate: 'The drafted update. Null if this is another kind of draft.',
  postmortem: 'The drafted postmortem. Null if this is another kind of draft.',
  weeklyDigest: 'The weekly digest. Null if this is another kind of draft.',
};

export const aiDraftResponseDtoSchema = Type.Object({
  id: Type.String({ format: 'uuid', description: AI_DRAFT_ID_WORDS }),
  kind: Type.Unsafe<AiDraftKind>(
    Type.String({
      enum: [...AI_DRAFT_KINDS],
      description: AI_DRAFT_WORDS.kind,
    }),
  ),
  incidentId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
    description: AI_DRAFT_WORDS.incidentId,
  }),
  weekStart: Type.Union([Type.String({ format: 'date' }), Type.Null()], {
    description: AI_DRAFT_WORDS.weekStart,
  }),
  requestedByUserId: Type.Union([Type.String(), Type.Null()], {
    description: AI_DRAFT_WORDS.requestedByUserId,
  }),
  createdAt: Type.String({
    format: 'date-time',
    description: AI_DRAFT_WORDS.createdAt,
  }),
  acceptedAs: Type.Union(
    [
      Type.Object({
        id: Type.String({
          format: 'uuid',
          description: AI_DRAFT_WORDS.acceptedId,
        }),
        approvedByUserId: Type.Union([Type.String(), Type.Null()], {
          description: AI_DRAFT_WORDS.approvedByUserId,
        }),
        approvedAt: Type.String({
          format: 'date-time',
          description: AI_DRAFT_WORDS.approvedAt,
        }),
      }),
      Type.Null(),
    ],
    { description: AI_DRAFT_WORDS.acceptedAs },
  ),
});

/**
 * The content, or null. Not a union with `Type.Null()`: REST's serializer would
 * then check a stored content against today's limits and answer 500. A union
 * inside the content, such as `rootCause`, is still checked.
 */
const contentOrNull = <Content extends TSchema>(
  content: Content,
  description: string,
) =>
  Type.Unsafe<Static<Content> | null>({
    ...content,
    type: ['object', 'null'],
    description,
  });

/** One draft: what the list holds, and the content in the field of its kind. */
export const aiDraftDetailResponseDtoSchema = Type.Object({
  ...aiDraftResponseDtoSchema.properties,
  incidentUpdate: contentOrNull(
    incidentUpdateDraftResponseDtoSchema,
    AI_DRAFT_WORDS.incidentUpdate,
  ),
  postmortem: contentOrNull(
    postmortemDraftResponseDtoSchema,
    AI_DRAFT_WORDS.postmortem,
  ),
  weeklyDigest: contentOrNull(
    weeklyDigestDraftResponseDtoSchema,
    AI_DRAFT_WORDS.weeklyDigest,
  ),
});

export type AiDraftResponseDto = Static<typeof aiDraftResponseDtoSchema>;
export type AiDraftDetailResponseDto = Static<
  typeof aiDraftDetailResponseDtoSchema
>;
