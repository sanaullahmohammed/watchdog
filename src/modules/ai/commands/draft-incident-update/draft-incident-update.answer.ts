import { type Static, type TSchema, Type } from 'typebox';
import {
  type IncidentUpdateDraft,
  SUGGESTION_CONFIDENCES,
  type SuggestionConfidence,
} from '@/modules/ai/domain/ai-draft.types';
import { storable } from '@/modules/ai/domain/draft-parts';
import type { IncidentContext } from '@/modules/ai/domain/incident-context.types';
import type { StructuredOutputSchema } from '@/modules/ai/domain/llm-provider.port';
import {
  INCIDENT_IMPACTS,
  type IncidentImpact,
} from '@/shared/domain/status-inputs';
import {
  assertMatchesSchema,
  validatorFor,
} from '@/shared/validation/typebox-guard';

/** As many as an incident update may hold. */
const MAX_MESSAGE_CHARS = 4_000;

const suggestedImpactShape = Type.Object({
  value: Type.Unsafe<IncidentImpact>(
    Type.String({ enum: [...INCIDENT_IMPACTS] }),
  ),
  rationale: Type.String(),
});

const suggestedServiceShape = Type.Object({
  /** What the request calls the service. */
  ref: Type.String(),
  confidence: Type.Unsafe<SuggestionConfidence>(
    Type.String({ enum: [...SUGGESTION_CONFIDENCES] }),
  ),
  rationale: Type.String(),
});

/** What makes an answer usable. */
const textShape = Type.Object({
  message: Type.String(),
  caveats: Type.Array(Type.String()),
});

/** What the AI is asked to answer. Anything else it says is ignored. */
const answerShape = Type.Object({
  ...textShape.properties,
  suggestedImpact: Type.Union([suggestedImpactShape, Type.Null()]),
  suggestedServices: Type.Array(suggestedServiceShape),
});

export type IncidentUpdateAnswer = Static<typeof answerShape>;

/**
 * The suggestions of this shape that give a reason. The others are dropped,
 * because the draft is paid for and good without them.
 */
function usable<T extends { rationale: string }>(
  shape: TSchema,
  suggestions: unknown,
): T[] {
  if (!Array.isArray(suggestions)) return [];
  return suggestions
    .filter((one): one is T => validatorFor(shape)(one) === true)
    .map((one) => ({ ...one, rationale: storable(one.rationale) }))
    .filter(({ rationale }) => rationale);
}

export const incidentUpdateAnswer: StructuredOutputSchema<IncidentUpdateAnswer> =
  {
    name: 'incident_update_draft',
    schema: answerShape,
    parse(value) {
      assertMatchesSchema(textShape, value);
      const answer = value as Static<typeof textShape> & {
        suggestedImpact?: unknown;
        suggestedServices?: unknown;
      };
      const message = storable(answer.message);
      // Counted in code points, as the limit of a posted update is.
      if (!message || [...message].length > MAX_MESSAGE_CHARS) {
        throw new Error('The drafted message is blank or too long');
      }
      const [impact = null] = usable<Static<typeof suggestedImpactShape>>(
        suggestedImpactShape,
        [answer.suggestedImpact],
      );
      return {
        message,
        caveats: answer.caveats.map(storable).filter(Boolean),
        suggestedImpact: impact,
        suggestedServices: usable<Static<typeof suggestedServiceShape>>(
          suggestedServiceShape,
          answer.suggestedServices,
        ),
      };
    },
  };

/**
 * What the draft keeps of the suggestions: an impact that the incident does
 * not have already, and each service that was in the request once.
 */
export function keptSuggestions(
  { suggestedImpact: impact, suggestedServices }: IncidentUpdateAnswer,
  incidentImpact: IncidentImpact,
  serviceIds: ReadonlyMap<string, string>,
): Pick<IncidentUpdateDraft, 'suggestedImpact' | 'suggestedServices'> {
  const services = new Map<
    string,
    IncidentUpdateDraft['suggestedServices'][number]
  >();
  for (const { ref, confidence, rationale } of suggestedServices) {
    const serviceId = serviceIds.get(ref);
    if (serviceId && !services.has(serviceId)) {
      services.set(serviceId, { serviceId, confidence, rationale });
    }
  }
  return {
    suggestedImpact:
      impact && impact.value !== incidentImpact
        ? { value: impact.value, rationale: impact.rationale }
        : null,
    suggestedServices: [...services.values()],
  };
}

const LETTER = '[\\p{L}\\p{M}\\p{N}]';
/**
 * Scripts in which each letter counts as a word: those that put no space
 * between words, and Korean, which ties its particles to the word before them.
 */
const LETTER_BY_LETTER =
  '[\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Hang}\\p{scx=Thai}\\p{scx=Laoo}\\p{scx=Khmr}\\p{scx=Mymr}]';
const WORD = new RegExp(
  `(?=${LETTER})${LETTER_BY_LETTER}|(?:(?!${LETTER_BY_LETTER})${LETTER})+`,
  'gu',
);

/** What nobody sees, such as the end of many emoji, and a keycap's frame. */
const UNSEEN = /[\p{DI}\p{Me}]/gu;

/** Five Hebrew letters look different at a word's end. The usual one follows. */
const HEBREW_FINAL = /[\u05DA\u05DD\u05DF\u05E3\u05E5]/g;

/** "For the" in Arabic, which leaves out the alif of "the". */
const ARABIC_FOR_THE = /^([\u0641\u0648]?)\u0644\u0644/;

/** A text's words, lower-cased. None for a text without a letter or a digit. */
const wordsOf = (text: string): string[] =>
  (
    text
      .normalize('NFKC')
      .replace(UNSEEN, '')
      .toLowerCase()
      .replace(HEBREW_FINAL, (letter) =>
        String.fromCharCode(letter.charCodeAt(0) + 1),
      )
      .match(WORD) ?? []
  ).map((word) => word.replace(ARABIC_FOR_THE, '$1\u0644\u0627\u0644'));

/**
 * What Hebrew and Arabic join to the front of a word, as "the", "in" or "and":
 * bet, he, vav, kaf, lamed, mem and shin; alif, ba, fa, kaf, lam and waw.
 */
const IN_FRONT =
  /^(?:[\u05D1\u05D4\u05D5\u05DB\u05DC\u05DE\u05E9]{1,4}|[\u0627\u0628\u0641\u0643\u0644\u0648]{1,4})/;

/**
 * The last letter of a word, where an ending takes its place: "Directory",
 * "directories". In Latin letters only that of a longer word, or "Promo" would
 * be found in "prompt".
 */
const REPLACED = /(?<=.{5})[aoy]$|[аеёиоуыэюяьйіїєαεηιουωάέήίόύώ]$/u;

/** The endings with which English makes another word: "reported", "reporting". */
const ANOTHER_WORD = /^(?:e?d|ings?|ions?|ments?|(?:iv)?it(?:y|ies))$/;

/** Letters only, because "Gateway2" is another gateway. Or nothing at all. */
const isEnding = (text: string): boolean =>
  /^[\p{L}\p{M}]*$/u.test(text) && !ANOTHER_WORD.test(text);

/** Whether a word of a text is a certain word of a name. */
type IsForm = (said: string) => boolean;

/** Such as "A", or "Cluster1", because "Cluster1b" is another cluster. */
const hasOneForm = (word: string): boolean =>
  word.length === 1 || /\p{N}$/u.test(word);

/**
 * A word of a name, also with an ending: "Gateways", "Billingissä". One of two
 * or three letters takes only an "s", because many other words begin with it.
 */
function anyFormOf(word: string): IsForm {
  if (hasOneForm(word)) return (said) => said === word;
  const stem = word.replace(REPLACED, '');
  const isForm: IsForm =
    word.length < 4
      ? (said) => said === word || said === `${word}s`
      : (said) =>
          said.startsWith(word)
            ? isEnding(said.slice(word.length))
            : said.startsWith(stem) &&
              said !== stem &&
              isEnding(said.slice(stem.length));
  if (word.length < 3) return isForm;
  return (said) => {
    const front = said.match(IN_FRONT)?.[0].length ?? 0;
    for (let cut = 0; cut <= front; cut += 1)
      if (isForm(said.slice(cut))) return true;
    return false;
  };
}

/**
 * A word as it stands, or in the English plural. A name that the page shows
 * keeps a warning away, so few forms count: "Postgres API" is no "Post API".
 */
function inPlural(word: string): IsForm {
  if (hasOneForm(word)) return (said) => said === word;
  const forms = [word, `${word}s`, `${word}es`, word.replace(/y$/, 'ies')];
  return (said) => forms.includes(said);
}

/** At which words of a text a name begins. A name without a word is nowhere. */
function placesOf(name: IsForm[], text: string[]): number[] {
  const places: number[] = [];
  if (name.length === 0) return places;
  for (let at = 0; at + name.length <= text.length; at += 1)
    if (name.every((isForm, i) => isForm(text[at + i] ?? ''))) places.push(at);
  return places;
}

/**
 * One caveat for each service of the organization that the message names
 * although the public page does not show it. A name does not count where it
 * stands for a service that the page shows, or inside the name of one, such as
 * "API" in "Public API".
 */
export function hiddenServiceCaveats(
  message: string,
  {
    affectedServices,
    otherServices,
    archivedNotAffectedNames,
  }: IncidentContext,
): string[] {
  const services = [...affectedServices, ...otherServices];
  const said = wordsOf(message);
  const shown = services
    .filter((service) => service.shownOnPublicPage)
    .map((service) => wordsOf(service.name))
    .map((words) => ({
      words,
      places: new Set(placesOf(words.map(inPlural), said)),
    }))
    .filter((service) => service.places.size > 0);
  const hidden = services
    .filter((service) => !service.shownOnPublicPage)
    .map((service) => service.name);
  const isNamed = (name: string): boolean => {
    const forms = wordsOf(name).map(anyFormOf);
    const places = placesOf(forms, said);
    if (places.length === 0) return false;
    const around = shown.map((service) => ({
      places: service.places,
      offsets: placesOf(forms, service.words),
    }));
    const isInShownName = (at: number) =>
      around.some((service) =>
        service.offsets.some((offset) => service.places.has(at - offset)),
      );
    return !places.every(isInShownName);
  };
  return [...new Set([...hidden, ...archivedNotAffectedNames])]
    .filter(isNamed)
    .sort()
    .map(
      (name) =>
        `The message names "${name}", which the public page does not show.`,
    );
}
