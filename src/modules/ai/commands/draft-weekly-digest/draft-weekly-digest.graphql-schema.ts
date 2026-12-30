import { DRAFT_WEEKLY_DIGEST_WORDS as WORDS } from './draft-weekly-digest.schema';

const draftWeeklyDigestSchema = `
  input DraftWeeklyDigestPayload {
    "${WORDS.weekStart}"
    weekStart: String
  }

  type Mutation {
    """${WORDS.operation}"""
    draftWeeklyDigest(input: DraftWeeklyDigestPayload!): WeeklyDigestDraft!
  }
`;

export default draftWeeklyDigestSchema;
