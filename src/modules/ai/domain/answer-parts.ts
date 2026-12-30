import { caveatFor, storable } from '@/modules/ai/domain/draft-parts';
import {
  FOLLOW_UP_PRIORITIES,
  type FollowUpPriority,
  postmortemTextShape,
} from '@/shared/domain/postmortem-content';
import { validatorFor } from '@/shared/validation/typebox-guard';

/** What the answers to a draft's request share. */

/** The text as a postmortem holds it, or null where it holds none like it. */
export function usableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = storable(value);
  return validatorFor(postmortemTextShape)(text) ? text : null;
}

export function requiredText(value: string): string {
  const text = usableText(value);
  if (!text) throw new Error('A drafted text is blank or too long');
  return text;
}

export const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** The fields of one line or follow-up, whatever the AI wrote in its place. */
export const fieldsOf = (value: unknown) =>
  (value ?? {}) as Record<string, unknown>;

/**
 * The first `limit` follow-ups of the answer that have each of `texts` and a
 * known priority. `holder` names what holds no more of them.
 */
export function keptFollowUps<Text extends string>(
  followUps: readonly unknown[],
  texts: readonly Text[],
  limit: number,
  holder: 'a postmortem' | 'a digest',
) {
  type Kept = Record<Text, string> & { priority: FollowUpPriority };
  const usable = followUps.map(fieldsOf).flatMap((one) => {
    const usableTexts = texts.map(
      (name) => [name, usableText(one[name])] as const,
    );
    const priority = FOLLOW_UP_PRIORITIES.find(
      (known) => known === one.priority,
    );
    return priority && usableTexts.every(([, text]) => text)
      ? [{ ...Object.fromEntries(usableTexts), priority } as Kept]
      : [];
  });
  const kept = usable.slice(0, limit);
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
        `The last drafted follow-up was left out, because ${holder} holds at most ${limit}.`,
        `The last ${tooMany} drafted follow-ups were left out, because ${holder} holds at most ${limit}.`,
      ),
    ],
  };
}
