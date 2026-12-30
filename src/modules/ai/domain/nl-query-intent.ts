import { Type } from 'typebox';
import { cleanPromptText } from '@/modules/ai/domain/clean-prompt-text';
import { storable } from '@/modules/ai/domain/draft-parts';
import type { StructuredOutputSchema } from '@/modules/ai/domain/llm-provider.port';
import {
  ACTIVE_INCIDENT_STATUSES,
  INCIDENT_IMPACTS,
  type IncidentImpact,
  MAINTENANCE_STATUSES,
  type MaintenanceStatus,
} from '@/shared/domain/status-inputs';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';

/** The search that the AI picks from a question, and the names in it. */

export const NL_QUERY_KINDS = [
  'uptime',
  'incidents',
  'maintenance',
  'unsupported',
] as const;

/** A draft is told to nobody, so it cannot be asked for. */
export const NL_INCIDENT_STATUSES = [
  ...ACTIVE_INCIDENT_STATUSES,
  'resolved',
] as const;

export interface NlQueryIntent {
  kind: (typeof NL_QUERY_KINDS)[number];
  services: string[];
  from: string | null;
  to: string | null;
  /** An empty list means any. */
  incidentStatuses: (typeof NL_INCIDENT_STATUSES)[number][];
  impacts: IncidentImpact[];
  maintenanceStatuses: MaintenanceStatus[];
  asksWhenStatusChanged: boolean;
}

// From the year 1000 on: Postgres has no year 0, and 90 days before
// 0001-01-01 lie there.
const day = Type.Union([
  Type.String({ format: 'date', pattern: '^[1-9]' }),
  Type.Null(),
]);

const listOf = (values: readonly string[]) =>
  Type.Array(Type.String({ enum: [...values] }));

const answerShape = Type.Object({
  kind: Type.String({ enum: [...NL_QUERY_KINDS] }),
  services: Type.Array(Type.String(), { maxItems: 10 }),
  from: day,
  to: day,
  incidentStatuses: listOf(NL_INCIDENT_STATUSES),
  impacts: listOf(INCIDENT_IMPACTS),
  maintenanceStatuses: listOf(MAINTENANCE_STATUSES),
  asksWhenStatusChanged: Type.Boolean(),
});

const nameShape = Type.String({ minLength: 1, maxLength: 120 });

/** What makes an answer usable. Anything else the AI says is ignored. */
export const nlQueryIntent: StructuredOutputSchema<NlQueryIntent> = {
  name: 'nl_query_intent',
  schema: answerShape,
  parse(value) {
    assertMatchesSchema(answerShape, value);
    const answer = value as NlQueryIntent;
    const { kind, from, to, asksWhenStatusChanged } = answer;
    const names = answer.services.map(storable);
    for (const name of names) assertMatchesSchema(nameShape, name);
    if (from && to && from > to) {
      throw new Error('The period ends before it starts');
    }
    // A list that does not fit the kind is emptied. Each value counts once,
    // in the order of `all`.
    const fitting = <T>(
      of: NlQueryIntent['kind'],
      all: readonly T[],
      given: T[],
    ) => (kind === of ? all.filter((one) => given.includes(one)) : []);
    const searched = kind !== 'unsupported';
    return {
      kind,
      services: searched ? names : [],
      from: searched ? from : null,
      to: searched ? to : null,
      incidentStatuses: fitting(
        'incidents',
        NL_INCIDENT_STATUSES,
        answer.incidentStatuses,
      ),
      impacts: fitting('incidents', INCIDENT_IMPACTS, answer.impacts),
      maintenanceStatuses: fitting(
        'maintenance',
        MAINTENANCE_STATUSES,
        answer.maintenanceStatuses,
      ),
      asksWhenStatusChanged,
    };
  },
};

/**
 * A run of white space. One text for JavaScript and for Postgres, whose `\s`
 * leaves out the no-break space and four others.
 */
export const WHITE_SPACE = String.raw`[\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+`;

export const singleSpaced = (text: string) =>
  text.replace(new RegExp(WHITE_SPACE, 'g'), ' ');

/** The form in which names are compared, but for their case. */
const oneForm = (text: string) => singleSpaced(text).normalize('NFC');

/** A name as it is, then without a word before it, then also one behind it. */
export function nameTries(name: string): string[] {
  const bare = name.replace(/^(?:the|our|my)\s+/i, '');
  return [...new Set([name, bare, bare.replace(/\s+services?$/i, '')])];
}

/** The piece of `text` that is one of the tries, by the first that has one. */
function pieceOf(text: string, tries: readonly string[]) {
  return (
    tries
      // By an expression: in lower case `İ` gets longer, and positions move.
      .map((one) => {
        const literal = one.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
        return new RegExp(literal, 'iu').exec(text)?.[0];
      })
      .find((piece) => piece !== undefined)
  );
}

/**
 * Of each name from the AI, the piece of the question that is the same but for
 * its case, its white space and the way an accent is stored. A name without one
 * is left out, so that no text of the AI is searched or told. `hidden` says
 * that such a name stands in what the gate sent to the AI.
 */
export function namesInQuestion(question: string, names: readonly string[]) {
  const asked = oneForm(question);
  const sent = oneForm(cleanPromptText(question));
  const pieces: string[] = [];
  let leftOut = false;
  let hidden = false;
  for (const name of names) {
    const tries = nameTries(oneForm(name));
    const piece = pieceOf(asked, tries);
    if (piece !== undefined) pieces.push(piece);
    else if (pieceOf(sent, tries) !== undefined) hidden = true;
    else leftOut = true;
  }
  return { names: [...new Set(pieces)], leftOut, hidden };
}

export interface FoundService {
  id: string;
  name: string;
  archived: boolean;
}

/**
 * The services that the names found, each name by the first of its tries that
 * found any, and the names that found none. The services stay in the order of
 * `matches`, each once.
 */
export function foundByNames(
  names: readonly string[],
  matches: readonly (FoundService & { asked: string })[],
): { services: FoundService[]; unmatched: string[] } {
  const found = names.map((name) => {
    const tried = nameTries(name).find((one) =>
      matches.some(({ asked }) => asked === one),
    );
    return matches.filter(({ asked }) => asked === tried).map(({ id }) => id);
  });
  const ids = new Set(found.flat());
  const services = matches.filter(({ id }) => ids.has(id));
  return {
    services: [...new Map(services.map((one) => [one.id, one])).values()],
    unmatched: names.filter((_, index) => found[index].length === 0),
  };
}
