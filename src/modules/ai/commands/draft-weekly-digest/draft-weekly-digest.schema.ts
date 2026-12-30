import { type Static, Type } from 'typebox';

/** The words of the operation and its field, for Swagger and the SDL. */
export const DRAFT_WEEKLY_DIGEST_WORDS = {
  operation:
    "Writes a digest of one week, for the organization's members to read: what happened, what stood out, and what the team could do next. Without a date, it covers the latest week that ended. The AI writes the sentences, and WatchDog adds the lists and numbers from its own records. The digest is stored as a draft, sent to nobody and published nowhere. The AI writes it while the request waits, which can take up to a minute. The AI settings say which texts are sent to it.",
  weekStart:
    'The Monday on which the week begins, in UTC. The week must have ended, and have begun at most 400 days ago. Without it, the latest week that ended.',
};

export const draftWeeklyDigestRequestDtoSchema = Type.Object(
  {
    weekStart: Type.Optional(
      Type.String({
        format: 'date',
        description: DRAFT_WEEKLY_DIGEST_WORDS.weekStart,
      }),
    ),
  },
  // A misspelled `weekStart` would pay for a digest of another week.
  { additionalProperties: false },
);

export type DraftWeeklyDigestRequestDto = Static<
  typeof draftWeeklyDigestRequestDtoSchema
>;
