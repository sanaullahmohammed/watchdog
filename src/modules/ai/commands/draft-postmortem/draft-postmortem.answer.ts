import { type Static, Type } from 'typebox';
import {
  fieldsOf,
  listOf,
  requiredText,
  usableText,
} from '@/modules/ai/domain/answer-parts';
import { caveatFor, storable } from '@/modules/ai/domain/draft-parts';
import type { StructuredOutputSchema } from '@/modules/ai/domain/llm-provider.port';
import {
  FOLLOW_UP_PRIORITIES,
  MAX_POSTMORTEM_TIMELINE_LINES,
  type PostmortemContent,
} from '@/shared/domain/postmortem-content';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';

/** What makes an answer usable. */
const textsShape = Type.Object({
  summary: Type.String(),
  impact: Type.String(),
  rootCause: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  resolution: Type.String(),
  caveats: Type.Array(Type.String()),
});

/** What the AI is asked to answer. Anything else it says is ignored. */
const answerShape = Type.Object({
  ...textsShape.properties,
  timeline: Type.Array(
    Type.Object({ ref: Type.String(), description: Type.String() }),
  ),
  followUps: Type.Array(
    Type.Object({
      title: Type.String(),
      priority: Type.String({ enum: [...FOLLOW_UP_PRIORITIES] }),
    }),
  ),
});

export interface PostmortemAnswer
  extends Pick<
    PostmortemContent,
    'summary' | 'impact' | 'rootCause' | 'resolution'
  > {
  caveats: string[];
  /** Judged one by one, by `keptTimeline` and `keptFollowUps`. */
  timeline: unknown[];
  followUps: unknown[];
}

export const postmortemAnswer: StructuredOutputSchema<PostmortemAnswer> = {
  name: 'postmortem_draft',
  schema: answerShape,
  parse(value) {
    assertMatchesSchema(textsShape, value);
    const answer = value as Static<typeof textsShape> & {
      timeline?: unknown;
      followUps?: unknown;
    };
    const rootCause = storable(answer.rootCause ?? '');
    return {
      summary: requiredText(answer.summary),
      impact: requiredText(answer.impact),
      rootCause: rootCause ? requiredText(rootCause) : null,
      resolution: requiredText(answer.resolution),
      caveats: answer.caveats.map(storable).filter(Boolean),
      timeline: listOf(answer.timeline),
      followUps: listOf(answer.followUps),
    };
  },
};

/**
 * The first lines of the answer that name an entry of the request and have a
 * text, in the order of the entries. Only the text is the AI's.
 */
export function keptTimeline(
  entries: readonly { ref: string; id: string; at: Date }[],
  lines: readonly unknown[],
): { timeline: PostmortemContent['timeline']; caveats: string[] } {
  const refs = new Set<unknown>(entries.map(({ ref }) => ref));
  const usable = lines.map(fieldsOf).flatMap(({ ref, description }) => {
    const text = usableText(description);
    return refs.has(ref) && text ? [{ ref, text }] : [];
  });
  const kept = usable.slice(0, MAX_POSTMORTEM_TIMELINE_LINES);
  const unusable = lines.length - usable.length;
  const tooMany = usable.length - kept.length;
  return {
    timeline: entries.flatMap(({ ref, id, at }) =>
      kept
        .filter((line) => line.ref === ref)
        .map(({ text }) => ({
          incidentUpdateId: id,
          at: at.toISOString(),
          description: text,
        })),
    ),
    caveats: [
      ...caveatFor(
        unusable,
        '1 line of the drafted timeline was left out, because it named no entry of this incident or had no usable text.',
        `${unusable} lines of the drafted timeline were left out, because they named no entry of this incident or had no usable text.`,
      ),
      ...caveatFor(
        tooMany,
        `The last line of the drafted timeline was left out, because a postmortem holds at most ${MAX_POSTMORTEM_TIMELINE_LINES}.`,
        `The last ${tooMany} lines of the drafted timeline were left out, because a postmortem holds at most ${MAX_POSTMORTEM_TIMELINE_LINES}.`,
      ),
    ],
  };
}
