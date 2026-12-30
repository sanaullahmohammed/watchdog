import { type Static, Type } from 'typebox';
import {
  FOLLOW_UP_PRIORITIES,
  type FollowUpPriority,
} from '@/shared/domain/postmortem-content';
import {
  ACTIVE_INCIDENT_STATUSES,
  type ActiveIncidentStatus,
  INCIDENT_IMPACTS,
  type IncidentImpact,
  MAINTENANCE_STATUSES,
  type MaintenanceStatus,
} from '@/shared/domain/status-inputs';

/** The words of the answer's fields, for Swagger and the SDL. */
export const WEEKLY_DIGEST_WORDS = {
  digest: {
    weekStart: 'The Monday on which the week begins, in UTC.',
    weekEnd: 'The Sunday on which it ends, in UTC.',
    summary: 'How the week went, in short. Written by the AI.',
    highlights: 'What stood out, the most important first. Written by the AI.',
    recommendedFollowUps:
      'What the team could do next, the most important first. Suggested by the AI.',
    incidents:
      "The incidents that were open in the week, the most severe first, at most 50. From WatchDog's records, as they were when the digest was written.",
    maintenance:
      "The maintenance that was planned for the week, the earliest first, at most 50. From WatchDog's records, as they were when the digest was written.",
    uptime:
      "The services with failed checks in the week, the lowest uptime first, at most 50. From WatchDog's records.",
    caveats:
      "What is missing or unclear in the digest: from WatchDog's own checks, and from the AI.",
  },
  followUp: {
    title: 'What to do.',
    rationale: 'Why the AI suggests it.',
    priority: 'How important it is.',
  },
  incident: {
    incidentId: 'The id of the incident.',
    title: 'Its title.',
    status:
      'Its status when the digest was written, which can differ from the one it had in the week.',
    impact: 'Its impact.',
    startedAt: 'When it began, which can be before the week.',
    resolvedAt:
      'When it was resolved. Null if it was still open when the digest was written.',
  },
  maintenance: {
    maintenanceId: 'The id of the maintenance window.',
    title: 'Its title.',
    status:
      'Its status when the digest was written, which can differ from the one it had in the week.',
    scheduledStartAt: 'When it was planned to begin.',
    scheduledEndAt: 'When it was planned to end.',
  },
  uptime: {
    serviceId: 'The id of the service.',
    serviceName: 'The name it had when the digest was written.',
    totalChecks: 'How many checks it had in the week.',
    failedChecks: 'How many of them failed.',
    uptimeRatio:
      'The share of checks that succeeded, from 0 to 1, not rounded.',
  },
};

const { digest, followUp, incident, maintenance, uptime } = WEEKLY_DIGEST_WORDS;

const id = (description: string) =>
  Type.String({ format: 'uuid', description });
const time = (description: string) =>
  Type.String({ format: 'date-time', description });
const day = (description: string) =>
  Type.String({ format: 'date', description });
const text = (description: string) => Type.String({ description });
const ladder = <Value extends string>(
  values: readonly Value[],
  description: string,
) => Type.Unsafe<Value>(Type.String({ enum: [...values], description }));

export const weeklyDigestDraftResponseDtoSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  weekStart: day(digest.weekStart),
  weekEnd: day(digest.weekEnd),
  summary: text(digest.summary),
  highlights: Type.Array(Type.String(), { description: digest.highlights }),
  recommendedFollowUps: Type.Array(
    Type.Object({
      title: text(followUp.title),
      rationale: text(followUp.rationale),
      priority: ladder<FollowUpPriority>(
        FOLLOW_UP_PRIORITIES,
        followUp.priority,
      ),
    }),
    { description: digest.recommendedFollowUps },
  ),
  incidents: Type.Array(
    Type.Object({
      incidentId: id(incident.incidentId),
      title: text(incident.title),
      status: ladder<ActiveIncidentStatus | 'resolved'>(
        [...ACTIVE_INCIDENT_STATUSES, 'resolved'],
        incident.status,
      ),
      impact: ladder<IncidentImpact>(INCIDENT_IMPACTS, incident.impact),
      startedAt: time(incident.startedAt),
      resolvedAt: Type.Union([time(incident.resolvedAt), Type.Null()], {
        description: incident.resolvedAt,
      }),
    }),
    { description: digest.incidents },
  ),
  maintenance: Type.Array(
    Type.Object({
      maintenanceId: id(maintenance.maintenanceId),
      title: text(maintenance.title),
      status: ladder<MaintenanceStatus>(
        MAINTENANCE_STATUSES,
        maintenance.status,
      ),
      scheduledStartAt: time(maintenance.scheduledStartAt),
      scheduledEndAt: time(maintenance.scheduledEndAt),
    }),
    { description: digest.maintenance },
  ),
  uptime: Type.Array(
    Type.Object({
      serviceId: id(uptime.serviceId),
      serviceName: text(uptime.serviceName),
      totalChecks: Type.Integer({ description: uptime.totalChecks }),
      failedChecks: Type.Integer({ description: uptime.failedChecks }),
      uptimeRatio: Type.Number({ description: uptime.uptimeRatio }),
    }),
    { description: digest.uptime },
  ),
  caveats: Type.Array(Type.String(), { description: digest.caveats }),
});

export type WeeklyDigestDraftResponseDto = Static<
  typeof weeklyDigestDraftResponseDtoSchema
>;
