import { env } from '@/config';
import { aiActionCreator } from '@/modules/ai';
import {
  NothingHappenedError,
  WeekNotCompleteError,
  WeekUptimeDeletedError,
} from '@/modules/ai/domain/ai.errors';
import { MAX_OUTPUT_TOKENS } from '@/modules/ai/domain/ai-call-size';
import type { WeeklyDigest } from '@/modules/ai/domain/ai-draft.types';
import { judgedWeek, weekUptime } from '@/modules/ai/domain/digest-week';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { aiWeeklyDigestDraftedEvent } from '@/shared/events/ai.events';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';
import {
  finishedDigest,
  weeklyDigestAnswer,
} from './draft-weekly-digest.answer';
import { buildWeeklyDigestPrompt } from './draft-weekly-digest.prompt';
import { draftWeeklyDigestRequestDtoSchema } from './draft-weekly-digest.schema';

export type DraftWeeklyDigestCommandResult = Promise<{
  id: string;
  draft: WeeklyDigest;
}>;

export const draftWeeklyDigestCommand = aiActionCreator<{
  orgId: string;
  userId: string;
  weekStart?: string;
}>('weekly_digest.draft');

export default function makeDraftWeeklyDigest({
  weekHistoryRepository,
  aiCallGateService,
  aiDraftStoreService,
  clock,
  commandBus,
  eventBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<
      typeof draftWeeklyDigestCommand
    >): DraftWeeklyDigestCommandResult {
      const { orgId, userId, ...input } = payload;
      assertMatchesSchema(draftWeeklyDigestRequestDtoSchema, input);
      // One reading of the clock judges both the date and the uptime.
      const now = clock();
      const week = judgedWeek(input.weekStart, now.toISOString().slice(0, 10));

      // One snapshot, and ended before the AI is asked.
      const history = await withTenantTransaction(
        orgId,
        async (tx) => {
          const uptime = weekUptime(week, {
            now,
            refreshedThrough: await weekHistoryRepository.refreshedThrough(tx),
            retentionDays: env.monitor.rollupRetentionDays,
          });
          if (uptime === 'deleted') throw new WeekUptimeDeletedError(week);
          if (uptime === 'pending') throw new WeekNotCompleteError(week);
          const found = await weekHistoryRepository.find(tx, week);
          const { incidents, maintenance, services } = found;
          if (!incidents.count && !maintenance.count && !services.count) {
            throw new NothingHappenedError(week);
          }
          return found;
        },
        { isolation: 'repeatable read', readOnly: true },
      );

      const prompt = buildWeeklyDigestPrompt(week, history);
      const answer = await aiCallGateService.call({
        orgId,
        userId,
        purpose: 'weekly-digest',
        messages: prompt.messages,
        output: weeklyDigestAnswer,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      });
      const draft = finishedDigest(week, history, prompt.caveats, answer.value);

      const id = await aiDraftStoreService.store(
        orgId,
        {
          kind: 'weekly_digest',
          weekStart: week.from,
          content: draft,
          sources: prompt.sources,
          requestedByUserId: userId,
        },
        answer,
      );

      eventBus.emit(aiWeeklyDigestDraftedEvent({ draftId: id, orgId }));

      return { id, draft };
    },
    init() {
      commandBus.register(draftWeeklyDigestCommand.type, this.handler);
    },
  };
}
