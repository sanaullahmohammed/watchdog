import { type Static, Type } from 'typebox';
import { caveatFor, storable } from '@/modules/ai/domain/draft-parts';
import type { StructuredOutputSchema } from '@/modules/ai/domain/llm-provider.port';
import {
  FOLLOW_UP_PRIORITIES,
  MAX_POSTMORTEM_FOLLOW_UPS,
  MAX_POSTMORTEM_TIMELINE_LINES,
  type PostmortemContent,
  postmortemTextShape,
} from '@/shared/domain/postmortem-content';
import {
  assertMatchesSchema,
  validatorFor,
} from '@/shared/validation/typebox-guard';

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

/** The text as a postmortem holds it, or null where it holds none like it. */
function usableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = storable(value);
  return validatorFor(postmortemTextShape)(text) ? text : null;
}

function requiredText(value: string): string {
  const text = usableText(value);
  if (!text) throw new Error('A drafted text is blank or too long');
  return text;
}

const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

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

/** The fields of one line or follow-up, whatever the AI wrote in its place. */
const fieldsOf = (value: unknown) => (value ?? {}) as Record<string, unknown>;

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

/** The first follow-ups of the answer with a text and a known priority. */
export function keptFollowUps(followUps: readonly unknown[]): {
  followUps: PostmortemContent['followUps'];
  caveats: string[];
} {
  const usable = followUps.map(fieldsOf).flatMap((one) => {
    const title = usableText(one.title);
    const priority = FOLLOW_UP_PRIORITIES.find(
      (known) => known === one.priority,
    );
    return title && priority ? [{ title, priority }] : [];
  });
  const kept = usable.slice(0, MAX_POSTMORTEM_FOLLOW_UPS);
  const unusable = followUps.length - usable.length;
  const tooMany = usable.length - kept.length;
  return {
    followUps: kept,
    caveats: [
      ...caveatFor(
        unusable,
        '1 drafted follow-up was left out, because it had no usable text or no known priority.',
        `${unusable} drafted follow-ups were left out, because they had no usable text or no known priority.`,
      ),
      ...caveatFor(
        tooMany,
        `The last drafted follow-up was left out, because a postmortem holds at most ${MAX_POSTMORTEM_FOLLOW_UPS}.`,
        `The last ${tooMany} drafted follow-ups were left out, because a postmortem holds at most ${MAX_POSTMORTEM_FOLLOW_UPS}.`,
      ),
    ],
  };
}
