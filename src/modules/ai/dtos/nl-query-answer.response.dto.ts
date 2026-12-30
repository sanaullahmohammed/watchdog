import { type Static, Type } from 'typebox';
import { NL_QUERY_SOURCE_TYPES } from '@/modules/ai/domain/nl-query-answer';
import { NL_QUERY_KINDS } from '@/modules/ai/domain/nl-query-intent';

/** The words of the answer's fields, for Swagger and the SDL. */
export const NL_QUERY_ANSWER_WORDS = {
  question: 'The question as it was sent.',
  intent: 'The search that the AI picked from the question.',
  answer: 'The answer, written by WatchDog and not by the AI.',
  sources:
    'The services that the answer is about, the lowest uptime first, at most 50.',
  caveats: 'What to keep in mind with this answer.',
};

export const NL_QUERY_INTENT_WORDS = {
  kind: 'What was searched. unsupported means that no search fits the question.',
  services:
    'The names of services that were taken from the question, in its own spelling. Empty if there were none.',
  from: 'The first day that the question asks about. Null if it gives none.',
  to: 'The last day that the question asks about. Null if it gives none.',
  asksWhenStatusChanged:
    'Whether the question asks when the status of a service changed, which WatchDog does not record.',
};

export const NL_QUERY_SOURCE_WORDS = {
  entityType: 'What kind of record this source is.',
  entityId: 'The id of the service.',
  label: 'The name of the service.',
  from: 'The first day with checks in the period, in UTC. Without data, the first day of the period.',
  to: 'The last day with checks in the period, in UTC. Without data, the last day of the period.',
  totalChecks: 'How many checks there were. 0 without data.',
  failedChecks: 'How many of them failed.',
  uptimeRatio:
    'The share of checks that succeeded, from 0 to 1, not rounded. Null without data.',
};

const textOrNull = (description: string) =>
  Type.Union([Type.String(), Type.Null()], { description });

const countOrNull = (description: string) =>
  Type.Union([Type.Integer(), Type.Null()], { description });

const intentDto = Type.Object(
  {
    kind: Type.String({
      enum: [...NL_QUERY_KINDS],
      description: NL_QUERY_INTENT_WORDS.kind,
    }),
    services: Type.Array(Type.String(), {
      description: NL_QUERY_INTENT_WORDS.services,
    }),
    from: textOrNull(NL_QUERY_INTENT_WORDS.from),
    to: textOrNull(NL_QUERY_INTENT_WORDS.to),
    asksWhenStatusChanged: Type.Boolean({
      description: NL_QUERY_INTENT_WORDS.asksWhenStatusChanged,
    }),
  },
  { description: NL_QUERY_ANSWER_WORDS.intent },
);

const sourceDto = Type.Object({
  entityType: Type.String({
    enum: [...NL_QUERY_SOURCE_TYPES],
    description: NL_QUERY_SOURCE_WORDS.entityType,
  }),
  entityId: Type.String({
    format: 'uuid',
    description: NL_QUERY_SOURCE_WORDS.entityId,
  }),
  label: Type.String({ description: NL_QUERY_SOURCE_WORDS.label }),
  from: Type.String({ description: NL_QUERY_SOURCE_WORDS.from }),
  to: textOrNull(NL_QUERY_SOURCE_WORDS.to),
  totalChecks: countOrNull(NL_QUERY_SOURCE_WORDS.totalChecks),
  failedChecks: countOrNull(NL_QUERY_SOURCE_WORDS.failedChecks),
  uptimeRatio: Type.Union([Type.Number(), Type.Null()], {
    description: NL_QUERY_SOURCE_WORDS.uptimeRatio,
  }),
});

export const nlQueryAnswerResponseDtoSchema = Type.Object({
  question: Type.String({ description: NL_QUERY_ANSWER_WORDS.question }),
  intent: intentDto,
  answer: Type.String({ description: NL_QUERY_ANSWER_WORDS.answer }),
  sources: Type.Array(sourceDto, {
    description: NL_QUERY_ANSWER_WORDS.sources,
  }),
  caveats: Type.Array(Type.String(), {
    description: NL_QUERY_ANSWER_WORDS.caveats,
  }),
});

export type NlQueryAnswerResponseDto = Static<
  typeof nlQueryAnswerResponseDtoSchema
>;
