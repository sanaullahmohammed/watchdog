import { Type } from 'typebox';
import type { AffectedServiceContext } from '@/modules/ai/domain/incident-context.types';
import type { StructuredOutputSchema } from '@/modules/ai/domain/llm-provider.port';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';

/** As many as an incident update may hold. */
const MAX_MESSAGE_CHARS = 4_000;

/** What the AI is asked to answer. Anything else it says is ignored. */
export interface IncidentUpdateAnswer {
  message: string;
  caveats: string[];
}

const answerShape = Type.Object({
  message: Type.String(),
  caveats: Type.Array(Type.String()),
});

/**
 * `jsonb` takes no NUL and no half of a surrogate pair, so either would turn a
 * paid answer into a 500.
 */
const storable = (text: string) =>
  text.replaceAll('\u0000', '').toWellFormed().trim();

export const incidentUpdateAnswer: StructuredOutputSchema<IncidentUpdateAnswer> =
  {
    name: 'incident_update_draft',
    schema: answerShape,
    parse(value) {
      assertMatchesSchema(answerShape, value);
      const answer = value as IncidentUpdateAnswer;
      const message = storable(answer.message);
      // Counted in code points, as the limit of a posted update is.
      if (!message || [...message].length > MAX_MESSAGE_CHARS) {
        throw new Error('The drafted message is blank or too long');
      }
      return { message, caveats: answer.caveats.map(storable).filter(Boolean) };
    },
  };

const LETTER = '[\\p{L}\\p{M}\\p{N}]';
/** Scripts that put no space between words, so each letter counts as one. */
const UNSPACED =
  '[\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Thai}\\p{scx=Laoo}\\p{scx=Khmr}\\p{scx=Mymr}]';
const WORD = new RegExp(
  `(?=${LETTER})${UNSPACED}|(?:(?!${UNSPACED})${LETTER})+`,
  'gu',
);

/** What nobody sees, such as the end of many emoji, and a keycap's frame. */
const UNSEEN = /[\p{DI}\p{Me}]/gu;

/**
 * A text's words, lower-cased, with a space around each, so that a name is
 * only found as whole words. Empty for a text without a letter or a digit.
 */
function words(text: string): string {
  const found = text
    .normalize('NFKC')
    .replace(UNSEEN, '')
    .toLowerCase()
    .match(WORD);
  return found ? ` ${found.join(' ')} ` : '';
}

/**
 * One caveat for each affected service that the message names although the
 * public page does not show it. A name the page shows on another affected
 * service is no secret.
 */
export function hiddenServiceCaveats(
  message: string,
  services: readonly AffectedServiceContext[],
): string[] {
  const said = words(message);
  const shown = new Set(
    services
      .filter((service) => service.shownOnPublicPage)
      .map((service) => words(service.name)),
  );
  const named = services.filter((service) => {
    const name = words(service.name);
    return name !== '' && !shown.has(name) && said.includes(name);
  });
  return [...new Set(named.map((service) => service.name))]
    .sort()
    .map(
      (name) =>
        `The message names "${name}", which the public page does not show.`,
    );
}
