import { aiActionCreator } from '@/modules/ai';

/** How many counts went. */
export type PruneAiUsageCommandResult = Promise<number>;

/**
 * The old daily counts of calls (story 7.14). No route or resolver, and no
 * tenant transaction: `ai_usage` is not tenant-scoped.
 */
export const pruneAiUsageCommand = aiActionCreator<{ retentionDays: number }>(
  'usage.prune',
);

export default function makePruneAiUsage({
  aiUsageRepository,
  commandBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<typeof pruneAiUsageCommand>): PruneAiUsageCommandResult {
      return aiUsageRepository.prune(payload.retentionDays);
    },
    init() {
      commandBus.register(pruneAiUsageCommand.type, this.handler);
    },
  };
}
