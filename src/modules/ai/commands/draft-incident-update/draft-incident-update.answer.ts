import { type Static, type TSchema, Type } from 'typebox';
import {
  type IncidentUpdateDraft,
  SUGGESTION_CONFIDENCES,
  type SuggestionConfidence,
} from '@/modules/ai/domain/ai-draft.types';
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
 * `jsonb` takes no NUL and no half of a surrogate pair, so either would turn a
 * paid answer into a 500.
 */
const storable = (text: string) =>
  text.replaceAll('\u0000', '').toWellFormed().trim();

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
 * A text's words, lower-cased, each with a space on both sides, so that a name
 * is only found as whole words. Empty for a text without a letter or a digit.
 */
const words = (text: string) =>
  (text.normalize('NFKC').replace(UNSEEN, '').toLowerCase().match(WORD) ?? [])
    .map((word) => ` ${word} `)
    .join('');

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
  const shown = services
    .filter((service) => service.shownOnPublicPage)
    .map((service) => words(service.name));
  const hidden = services
    .filter((service) => !service.shownOnPublicPage)
    .map((service) => service.name);
  const said = words(message);
  const named = [...hidden, ...archivedNotAffectedNames].filter((name) => {
    const secret = words(name);
    if (!secret || !said.includes(secret)) return false;
    return shown
      .filter((publicName) => publicName.includes(secret))
      .reduce((rest, publicName) => rest.replaceAll(publicName, '|'), said)
      .includes(secret);
  });
  return [...new Set(named)]
    .sort()
    .map(
      (name) =>
        `The message names "${name}", which the public page does not show.`,
    );
}
