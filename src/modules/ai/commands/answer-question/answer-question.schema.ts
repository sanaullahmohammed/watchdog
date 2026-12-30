import { type Static, Type } from 'typebox';

/** The words of the operation and its field, for Swagger and the SDL. */
export const ASK_QUESTION_WORDS = {
  operation:
    "Answers a question about uptime, incidents or maintenance. The AI only picks the search: the question and today's date are sent to it, and nothing that is stored. WatchDog looks up the records and writes the answer, which can take up to a minute. The question and the answer are not kept.",
  question:
    'The question in your own words, at most 500 characters. It can name up to 10 services.',
};

export const answerQuestionRequestDtoSchema = Type.Object({
  // Not blank, and counted in code points.
  question: Type.String({
    pattern: '\\S',
    maxLength: 500,
    description: ASK_QUESTION_WORDS.question,
  }),
});

export type AnswerQuestionRequestDto = Static<
  typeof answerQuestionRequestDtoSchema
>;
