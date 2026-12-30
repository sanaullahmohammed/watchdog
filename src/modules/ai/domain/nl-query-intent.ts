import { Type } from 'typebox';
import { storable } from '@/modules/ai/domain/draft-parts';
import type { StructuredOutputSchema } from '@/modules/ai/domain/llm-provider.port';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';

/** The search that the AI picks from a question, and the names in it. */

export const NL_QUERY_KINDS = ['uptime', 'unsupported'] as const;

export interface NlQueryIntent {
  kind: (typeof NL_QUERY_KINDS)[number];
  services: string[];
  from: string | null;
  to: string | null;
  asksWhenStatusChanged: boolean;
}

// From the year 1000 on: Postgres has no year 0, and 90 days before
// 0001-01-01 lie there.
const day = Type.Union([
  Type.String({ format: 'date', pattern: '^[1-9]' }),
  Type.Null(),
]);

const answerShape = Type.Object({
  kind: Type.String({ enum: [...NL_QUERY_KINDS] }),
  services: Type.Array(Type.String(), { maxItems: 10 }),
  from: day,
  to: day,
  asksWhenStatusChanged: Type.Boolean(),
});

const nameShape = Type.String({ minLength: 1, maxLength: 120 });

/** What makes an answer usable. Anything else the AI says is ignored. */
export const nlQueryIntent: StructuredOutputSchema<NlQueryIntent> = {
  name: 'nl_query_intent',
  schema: answerShape,
  parse(value) {
    assertMatchesSchema(answerShape, value);
    const { kind, services, from, to, asksWhenStatusChanged } =
      value as NlQueryIntent;
    const names = services.map(storable);
    for (const name of names) assertMatchesSchema(nameShape, name);
    if (from && to && from > to) {
      throw new Error('The period ends before it starts');
    }
    return kind === 'unsupported'
      ? {
          kind,
          services: [],
          from: null,
          to: null,
          asksWhenStatusChanged,
        }
      : { kind, services: names, from, to, asksWhenStatusChanged };
  },
};

/** A name as it is, then without a word before it, then also one behind it. */
export function nameTries(name: string): string[] {
  const bare = name.replace(/^(?:the|our|my)\s+/i, '');
  return [...new Set([name, bare, bare.replace(/\s+services?$/i, '')])];
}

/**
 * Of each name from the AI, the piece of the question that is the same but for
 * its case, by the first try that has one. A name without one is left out, so
 * that no text of the AI is searched or told.
 */
export function namesInQuestion(question: string, names: readonly string[]) {
  const pieces = names.map((name) =>
    nameTries(name)
      // By an expression: in lower case `İ` gets longer, and positions move.
      .map((one) => {
        const literal = one.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
        return new RegExp(literal, 'iu').exec(question)?.[0];
      })
      .find((piece) => piece !== undefined),
  );
  return {
    names: [...new Set(pieces.filter((piece) => piece !== undefined))],
    leftOut: pieces.includes(undefined),
  };
}

/**
 * The services that the names found, each name by the first of its tries that
 * found any, and the names that found none.
 */
export function foundByNames(
  names: readonly string[],
  matches: readonly { asked: string; id: string }[],
): { ids: string[]; unmatched: string[] } {
  const found = names.map((name) => {
    const tried = nameTries(name).find((one) =>
      matches.some(({ asked }) => asked === one),
    );
    return matches.filter(({ asked }) => asked === tried).map(({ id }) => id);
  });
  return {
    ids: [...new Set(found.flat())],
    unmatched: names.filter((_, index) => found[index].length === 0),
  };
}
