import { env } from '@/config';
import { aiActionCreator } from '@/modules/ai';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';

/** How many drafts went. */
export type PruneAiDraftsCommandResult = Promise<number>;

/**
 * One organization's old drafts that nobody used (story 7.14). There is no
 * route or resolver, and no event: this is the worker's command.
 */
export const pruneAiDraftsCommand = aiActionCreator<{ orgId: string }>(
  'drafts.prune',
);

export default function makePruneAiDrafts({
  aiDraftRepository,
  commandBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<typeof pruneAiDraftsCommand>): PruneAiDraftsCommandResult {
      try {
        return await withTenantTransaction(payload.orgId, (tx) =>
          aiDraftRepository.deleteUnused(tx, env.ai.draftRetentionDays),
        );
      } catch (error) {
        // A draft was accepted at this moment, so its foreign key refuses the
        // whole deletion. A later pass deletes the others.
        const key = (error as { constraint_name?: string }).constraint_name;
        if (
          key === 'incident_updates_ai_draft_fkey' ||
          key === 'postmortems_ai_draft_fkey'
        ) {
          return 0;
        }
        throw error;
      }
    },
    init() {
      commandBus.register(pruneAiDraftsCommand.type, this.handler);
    },
  };
}
