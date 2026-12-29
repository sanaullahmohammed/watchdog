import { type Static, Type } from 'typebox';

/**
 * What a postmortem holds (AI.md 3.1). It stands here once, because the `ai`
 * module drafts one and the `incident` module saves one (story 7.8).
 */

export const FOLLOW_UP_PRIORITIES = ['low', 'medium', 'high'] as const;

export type FollowUpPriority = (typeof FOLLOW_UP_PRIORITIES)[number];

export const MAX_POSTMORTEM_TIMELINE_LINES = 50;
export const MAX_POSTMORTEM_FOLLOW_UPS = 20;

/** The words of its fields, for Swagger and the SDL. */
export const POSTMORTEM_WORDS = {
  summary: 'What happened, in short.',
  impact: 'Which services were affected, and what that meant for customers.',
  timeline:
    "The most important moments, in the order of the incident's entries.",
  incidentUpdateId:
    'The entry of the incident that the line is about. Null only in a line that a person added.',
  at: 'When it happened. A drafted line has the time of its entry.',
  description: 'What happened then.',
  rootCause:
    'The cause, if an entry of the incident states it. Otherwise null.',
  resolution: 'What ended the incident.',
  followUps: 'What the team could do next, the most important first.',
  title: 'What to do.',
  priority: 'How important it is.',
};

/** Not blank, and at most 4,000 characters, which ajv counts in code points. */
const TEXT = { pattern: '\\S', maxLength: 4_000 };

export const postmortemTextShape = Type.String(TEXT);

export const postmortemContentShape = Type.Object(
  {
    summary: Type.String({ ...TEXT, description: POSTMORTEM_WORDS.summary }),
    impact: Type.String({ ...TEXT, description: POSTMORTEM_WORDS.impact }),
    timeline: Type.Array(
      Type.Object(
        {
          incidentUpdateId: Type.Union(
            [Type.String({ format: 'uuid' }), Type.Null()],
            { description: POSTMORTEM_WORDS.incidentUpdateId },
          ),
          at: Type.String({
            format: 'date-time',
            description: POSTMORTEM_WORDS.at,
          }),
          description: Type.String({
            ...TEXT,
            description: POSTMORTEM_WORDS.description,
          }),
        },
        { additionalProperties: false },
      ),
      {
        maxItems: MAX_POSTMORTEM_TIMELINE_LINES,
        description: POSTMORTEM_WORDS.timeline,
      },
    ),
    rootCause: Type.Union([postmortemTextShape, Type.Null()], {
      description: POSTMORTEM_WORDS.rootCause,
    }),
    resolution: Type.String({
      ...TEXT,
      description: POSTMORTEM_WORDS.resolution,
    }),
    followUps: Type.Array(
      Type.Object(
        {
          title: Type.String({ ...TEXT, description: POSTMORTEM_WORDS.title }),
          priority: Type.Unsafe<FollowUpPriority>(
            Type.String({
              enum: [...FOLLOW_UP_PRIORITIES],
              description: POSTMORTEM_WORDS.priority,
            }),
          ),
        },
        { additionalProperties: false },
      ),
      {
        maxItems: MAX_POSTMORTEM_FOLLOW_UPS,
        description: POSTMORTEM_WORDS.followUps,
      },
    ),
  },
  { additionalProperties: false },
);

export type PostmortemContent = Static<typeof postmortemContentShape>;
