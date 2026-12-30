import { env } from '@/config';
import { aiActionCreator } from '@/modules/ai';
import {
  AiContentFilteredError,
  AiLimitReachedError,
  AiNotSwitchedOnError,
  AiUnavailableError,
} from '@/modules/ai/domain/ai.errors';
import { MAX_OUTPUT_TOKENS } from '@/modules/ai/domain/ai-call-size';
import {
  dueDigest,
  lostWeek,
  MOST_TRIES,
  nextAttemptAt,
} from '@/modules/ai/domain/digest-due';
import { nothingHappened } from '@/modules/ai/domain/week-history';
import {
  finishedDigest,
  weeklyDigestAnswer,
} from '@/modules/ai/domain/weekly-digest-answer';
import { buildWeeklyDigestPrompt } from '@/modules/ai/domain/weekly-digest-prompt';
import { isAiAvailable } from '@/modules/ai/infrastructure/unavailable-provider';
import {
  type TenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';
import { aiWeeklyDigestDraftedEvent } from '@/shared/events/ai.events';
import { NotFoundException } from '@/shared/exceptions';

/** Whether a call was sent, which ends the worker's pass. */
export type WriteDueWeeklyDigestCommandResult = Promise<{ sent: boolean }>;

export const writeDueWeeklyDigestCommand = aiActionCreator<{ orgId: string }>(
  'weekly_digest.write_due',
);

const GIVEN_UP = 'weekly digest given up after its third try';

/** Another pass recorded this try first, so this one sends nothing. */
class TriedByAnotherPass extends Error {}

/**
 * One visit of the worker's AI pass to one organization (story 7.13): writes
 * the digest of the latest week that ended, if it is due.
 */
export default function makeWriteDueWeeklyDigest({
  llmProvider,
  aiSettingsRepository,
  aiDigestProgressRepository,
  weekHistoryRepository,
  aiCallGateService,
  aiDraftStoreService,
  clock,
  logger,
  commandBus,
  eventBus,
}: Dependencies) {
  /** Finishes the week without a digest and says so, if this visit finished it. */
  async function giveUp(
    orgId: string,
    weekStart: string,
    tries: number,
    message: string,
  ) {
    const finished = await withTenantTransaction(orgId, (tx) =>
      aiDigestProgressRepository.finish(tx, weekStart, tries),
    );
    if (finished) logger.error({ orgId, weekStart }, message);
  }

  return {
    async handler({
      payload: { orgId },
    }: ReturnType<
      typeof writeDueWeeklyDigestCommand
    >): WriteDueWeeklyDigestCommandResult {
      const nothingSent = { sent: false };
      if (!isAiAvailable(llmProvider)) return nothingSent;
      // One reading of the clock judges every date of the visit.
      const now = clock();

      const due = await withTenantTransaction(
        orgId,
        async (tx) =>
          dueDigest(
            (await aiSettingsRepository.find(tx))?.weeklyDigestEnabledAt,
            await aiDigestProgressRepository.find(tx),
            {
              now,
              refreshedThrough:
                await weekHistoryRepository.refreshedThrough(tx),
              retentionDays: env.monitor.rollupRetentionDays,
            },
          ),
        { readOnly: true },
      );
      if (!due) return nothingSent;
      const { week, enabledAt } = due;
      const weekStart = week.from;

      if (due.tries === undefined) {
        const taken = await withTenantTransaction(orgId, (tx) =>
          aiDigestProgressRepository.takeUp(tx, weekStart, now),
        );
        if (!taken) return nothingSent;
        const lost = lostWeek(week, taken.old, enabledAt);
        if (lost) {
          logger.warn(
            { orgId, weekStart: lost },
            'a week ended without its weekly digest',
          );
        }
      }
      const seen = due.tries ?? 0;
      // A worker died during the last call.
      if (seen >= MOST_TRIES) {
        await giveUp(orgId, weekStart, seen, GIVEN_UP);
        return nothingSent;
      }

      const countTry = (tx: TenantTransaction) =>
        aiDigestProgressRepository.recordTry(
          tx,
          weekStart,
          seen,
          nextAttemptAt(now, seen + 1),
        );
      let recorded = false;
      let answered = false;
      try {
        // One snapshot, and ended before the AI is asked.
        const history = await withTenantTransaction(
          orgId,
          (tx) => weekHistoryRepository.find(tx, week),
          { isolation: 'repeatable read', readOnly: true },
        );
        if (nothingHappened(history)) {
          await withTenantTransaction(orgId, (tx) =>
            aiDigestProgressRepository.finish(tx, weekStart, seen),
          );
          return nothingSent;
        }

        const prompt = buildWeeklyDigestPrompt(week, history);
        const answer = await aiCallGateService.call({
          orgId,
          userId: null,
          async recordTry(tx) {
            if (!(await countTry(tx))) throw new TriedByAnotherPass();
            recorded = true;
          },
          purpose: 'weekly-digest',
          messages: prompt.messages,
          output: weeklyDigestAnswer,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        });
        answered = true;

        const draftId = await aiDraftStoreService.store(
          orgId,
          {
            kind: 'weekly_digest',
            weekStart,
            content: finishedDigest(
              week,
              history,
              prompt.caveats,
              answer.value,
            ),
            sources: prompt.sources,
            requestedByUserId: null,
          },
          answer,
          // Throws, so that neither is stored, if the week has moved on.
          async (tx) => {
            if (
              !(await aiDigestProgressRepository.finish(
                tx,
                weekStart,
                seen + 1,
              ))
            ) {
              throw new Error('another worker has moved the week on');
            }
          },
        );
        eventBus.emit(aiWeeklyDigestDraftedEvent({ draftId, orgId }));
        return { sent: true };
      } catch (error) {
        if (
          error instanceof AiLimitReachedError ||
          error instanceof AiNotSwitchedOnError ||
          error instanceof TriedByAnotherPass
        ) {
          return nothingSent;
        }
        // A missing organization is what the store finds after a deletion.
        if (answered && !(error instanceof NotFoundException)) {
          logger.error(
            { orgId, weekStart, err: error },
            'weekly digest could not be stored',
          );
        }
        try {
          // Changes nothing if the gate has recorded this try, or another pass
          // its own. The week is then that pass's to finish.
          const counted = await withTenantTransaction(orgId, countTry);
          if (error instanceof AiContentFilteredError) {
            await giveUp(
              orgId,
              weekStart,
              seen + 1,
              'weekly digest given up: the content filter refused it',
            );
          } else if (seen + 1 === MOST_TRIES && (recorded || counted)) {
            await giveUp(orgId, weekStart, MOST_TRIES, GIVEN_UP);
          }
        } catch {
          // The first error is the one that is logged.
        }
        // The gate's own line names a call that failed.
        if (answered || error instanceof AiUnavailableError) {
          return { sent: true };
        }
        throw error;
      }
    },
    init() {
      commandBus.register(writeDueWeeklyDigestCommand.type, this.handler);
    },
  };
}
