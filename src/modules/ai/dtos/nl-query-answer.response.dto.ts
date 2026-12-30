import { type Static, Type } from 'typebox';
import { NL_QUERY_SOURCE_TYPES } from '@/modules/ai/domain/nl-query-answer';
import {
  NL_INCIDENT_STATUSES,
  NL_QUERY_KINDS,
} from '@/modules/ai/domain/nl-query-intent';
import {
  INCIDENT_IMPACTS,
  MAINTENANCE_STATUSES,
} from '@/shared/domain/status-inputs';

/** The words of the answer's fields, for Swagger and the SDL. */
export const NL_QUERY_ANSWER_WORDS = {
  question: 'The question as it was sent.',
  intent: 'The search that the AI picked from the question.',
  answer: 'The answer, written by WatchDog and not by the AI.',
  sources:
    'The records that the answer is about, at most 50: services with the lowest uptime first, incidents with the newest first, and maintenance with the nearest to today first.',
  caveats: 'What to keep in mind with this answer.',
};

export const NL_QUERY_INTENT_WORDS = {
  kind: 'What was searched. unsupported means that no search fits the question.',
  services:
    'The names of services that were taken from the question, in its own spelling and with single spaces. Empty if there were none.',
  from: 'The first day that the question asks about. Null if it gives none.',
  to: 'The last day that the question asks about. Null if it gives none.',
  incidentStatuses:
    'The statuses of incidents that the question asks for. Empty means any.',
  impacts:
    'The impacts of incidents that the question asks for. Empty means any.',
  maintenanceStatuses:
    'The statuses of maintenance that the question asks for. Empty means any.',
  asksWhenStatusChanged:
    'Whether the question asks when the status of a service changed, which WatchDog does not record.',
};

export const NL_QUERY_SOURCE_WORDS = {
  entityType: 'What kind of record this source is.',
  entityId: 'The id of the service, the incident or the maintenance.',
  label:
    'The name of the service, or the title of the incident or the maintenance.',
  from: 'For a service, the first day with checks in the period, or without data the first day of the period. For an incident, when it began. For maintenance, its planned start. In UTC.',
  to: 'For a service, the last day with checks in the period, or without data the last day of the period. For an incident, when it was resolved, null while it is open. For maintenance, its planned end. In UTC.',
  status:
    'The status that the incident or the maintenance has now. Null for a service.',
  impact: 'The impact of the incident. Null for a service and for maintenance.',
  totalChecks:
    'How many checks the service had. 0 without data, and null for an incident or maintenance.',
  failedChecks: 'How many of them failed. Null for an incident or maintenance.',
  uptimeRatio:
    'The share of checks that succeeded, from 0 to 1, not rounded. Null without data, and for an incident or maintenance.',
};

const textOrNull = (description: string) =>
  Type.Union([Type.String(), Type.Null()], { description });

const countOrNull = (description: string) =>
  Type.Union([Type.Integer(), Type.Null()], { description });

const listOf = (values: readonly string[], description: string) =>
  Type.Array(Type.String({ enum: [...values] }), { description });

const intentDto = Type.Object(
  {
    kind: Type.String({
      enum: [...NL_QUERY_KINDS],
      description: NL_QUERY_INTENT_WORDS.kind,
    }),
    services: Type.Array(Type.String(), {
      description: NL_QUERY_INTENT_WORDS.services,
    }),
    from: textOrNull(NL_QUERY_INTENT_WORDS.from),
    to: textOrNull(NL_QUERY_INTENT_WORDS.to),
    incidentStatuses: listOf(
      NL_INCIDENT_STATUSES,
      NL_QUERY_INTENT_WORDS.incidentStatuses,
    ),
    impacts: listOf(INCIDENT_IMPACTS, NL_QUERY_INTENT_WORDS.impacts),
    maintenanceStatuses: listOf(
      MAINTENANCE_STATUSES,
      NL_QUERY_INTENT_WORDS.maintenanceStatuses,
    ),
    asksWhenStatusChanged: Type.Boolean({
      description: NL_QUERY_INTENT_WORDS.asksWhenStatusChanged,
    }),
  },
  { description: NL_QUERY_ANSWER_WORDS.intent },
);

const sourceDto = Type.Object({
  entityType: Type.String({
    enum: [...NL_QUERY_SOURCE_TYPES],
    description: NL_QUERY_SOURCE_WORDS.entityType,
  }),
  entityId: Type.String({
    format: 'uuid',
    description: NL_QUERY_SOURCE_WORDS.entityId,
  }),
  label: Type.String({ description: NL_QUERY_SOURCE_WORDS.label }),
  from: Type.String({ description: NL_QUERY_SOURCE_WORDS.from }),
  to: textOrNull(NL_QUERY_SOURCE_WORDS.to),
  status: textOrNull(NL_QUERY_SOURCE_WORDS.status),
  impact: Type.Union(
    [Type.String({ enum: [...INCIDENT_IMPACTS] }), Type.Null()],
    { description: NL_QUERY_SOURCE_WORDS.impact },
  ),
  totalChecks: countOrNull(NL_QUERY_SOURCE_WORDS.totalChecks),
  failedChecks: countOrNull(NL_QUERY_SOURCE_WORDS.failedChecks),
  uptimeRatio: Type.Union([Type.Number(), Type.Null()], {
    description: NL_QUERY_SOURCE_WORDS.uptimeRatio,
  }),
});

export const nlQueryAnswerResponseDtoSchema = Type.Object({
  question: Type.String({ description: NL_QUERY_ANSWER_WORDS.question }),
  intent: intentDto,
  answer: Type.String({ description: NL_QUERY_ANSWER_WORDS.answer }),
  sources: Type.Array(sourceDto, {
    description: NL_QUERY_ANSWER_WORDS.sources,
  }),
  caveats: Type.Array(Type.String(), {
    description: NL_QUERY_ANSWER_WORDS.caveats,
  }),
});

export type NlQueryAnswerResponseDto = Static<
  typeof nlQueryAnswerResponseDtoSchema
>;
