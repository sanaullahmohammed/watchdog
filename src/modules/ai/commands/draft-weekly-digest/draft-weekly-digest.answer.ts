import { type Static, Type } from 'typebox';
import type { WeeklyDigest } from '@/modules/ai/domain/ai-draft.types';
import {
  keptFollowUps,
  listOf,
  requiredText,
  usableText,
} from '@/modules/ai/domain/answer-parts';
import type { Week } from '@/modules/ai/domain/digest-week';
import { caveatFor, storable } from '@/modules/ai/domain/draft-parts';
import type { StructuredOutputSchema } from '@/modules/ai/domain/llm-provider.port';
import {
  uptimeRatio,
  type WeekHistory,
} from '@/modules/ai/domain/week-history';
import { FOLLOW_UP_PRIORITIES } from '@/shared/domain/postmortem-content';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';

/** How many highlights, and how many follow-ups, a digest holds. */
const MOST_KEPT = 10;

/** What makes an answer usable. */
const textsShape = Type.Object({
  summary: Type.String(),
  caveats: Type.Array(Type.String()),
});

/** What the AI is asked to answer. Anything else it says is ignored. */
const answerShape = Type.Object({
  ...textsShape.properties,
  highlights: Type.Array(Type.String()),
  recommendedFollowUps: Type.Array(
    Type.Object({
      title: Type.String(),
      rationale: Type.String(),
      priority: Type.String({ enum: [...FOLLOW_UP_PRIORITIES] }),
    }),
  ),
});

export interface WeeklyDigestAnswer {
  summary: string;
  caveats: string[];
  /** Judged one by one, by `finishedDigest`. */
  highlights: unknown[];
  recommendedFollowUps: unknown[];
}

export const weeklyDigestAnswer: StructuredOutputSchema<WeeklyDigestAnswer> = {
  name: 'weekly_digest_draft',
  schema: answerShape,
  parse(value) {
    assertMatchesSchema(textsShape, value);
    const answer = value as Static<typeof textsShape> & {
      highlights?: unknown;
      recommendedFollowUps?: unknown;
    };
    return {
      summary: requiredText(answer.summary),
      caveats: answer.caveats.map(storable).filter(Boolean),
      highlights: listOf(answer.highlights),
      recommendedFollowUps: listOf(answer.recommendedFollowUps),
    };
  },
};

/**
 * The digest of a week: its sentences from the answer, and its lists and
 * numbers from the rows, whatever the AI says about them.
 */
export function finishedDigest(
  week: Week,
  { incidents, maintenance, services }: WeekHistory,
  aboutPrompt: readonly string[],
  answer: WeeklyDigestAnswer,
): WeeklyDigest {
  const usable = answer.highlights.flatMap((one) => usableText(one) ?? []);
  const highlights = usable.slice(0, MOST_KEPT);
  const unusable = answer.highlights.length - usable.length;
  const tooMany = usable.length - highlights.length;
  const followUps = keptFollowUps(
    answer.recommendedFollowUps,
    ['title', 'rationale'],
    MOST_KEPT,
    'a digest',
  );
  return {
    weekStart: week.from,
    weekEnd: week.to,
    summary: answer.summary,
    highlights,
    recommendedFollowUps: followUps.followUps,
    incidents: incidents.list.map(
      ({ id, title, status, impact, startedAt, resolvedAt }) => ({
        incidentId: id,
        title,
        status,
        impact,
        startedAt: startedAt.toISOString(),
        resolvedAt: resolvedAt?.toISOString() ?? null,
      }),
    ),
    maintenance: maintenance.list.map(
      ({ id, title, status, scheduledStartAt, scheduledEndAt }) => ({
        maintenanceId: id,
        title,
        status,
        scheduledStartAt: scheduledStartAt.toISOString(),
        scheduledEndAt: scheduledEndAt.toISOString(),
      }),
    ),
    uptime: services.list.map((service) => ({
      serviceId: service.id,
      serviceName: service.name,
      totalChecks: service.totalChecks,
      failedChecks: service.failedChecks,
      uptimeRatio: uptimeRatio(service),
    })),
    caveats: [
      ...aboutPrompt,
      ...caveatFor(
        unusable,
        '1 drafted highlight was left out, because it had no usable text.',
        `${unusable} drafted highlights were left out, because they had no usable text.`,
      ),
      ...caveatFor(
        tooMany,
        `The last drafted highlight was left out, because a digest holds at most ${MOST_KEPT}.`,
        `The last ${tooMany} drafted highlights were left out, because a digest holds at most ${MOST_KEPT}.`,
      ),
      ...followUps.caveats,
      ...answer.caveats,
    ],
  };
}
