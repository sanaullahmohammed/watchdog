import { env } from '@/config';
import type { DraftedContent } from '@/modules/ai/domain/ai-draft.types';
import type { LlmStructuredResponse } from '@/modules/ai/domain/llm-provider.port';
import {
  type TenantTransaction,
  withTenantTransaction,
} from '@/shared/db/tenant-transaction';
import { NotFoundException } from '@/shared/exceptions';

const FOREIGN_KEY_VIOLATION = '23503';

/** Stores the draft that a handler made of the AI's answer. */
export default function aiDraftStoreService({
  aiDraftRepository,
}: Dependencies) {
  return {
    /**
     * The new draft's id. `alsoRun` runs in the same transaction, after the
     * insert, so that the draft is stored only if it succeeds.
     */
    async store(
      orgId: string,
      draft: DraftedContent,
      {
        usage,
        providerRequestId,
      }: Omit<LlmStructuredResponse<unknown>, 'value'>,
      alsoRun?: (tx: TenantTransaction) => Promise<void>,
    ): Promise<string> {
      try {
        return await withTenantTransaction(orgId, async (tx) => {
          const id = await aiDraftRepository.insert(tx, {
            ...draft,
            provider: 'azure-ai-foundry',
            // Set wherever there is a real provider to call.
            deployment: env.ai.foundry?.deploymentName ?? 'unknown',
            providerRequestId: providerRequestId ?? null,
            inputTokens: usage?.inputTokens ?? null,
            outputTokens: usage?.outputTokens ?? null,
          });
          await alsoRun?.(tx);
          return id;
        });
      } catch (error) {
        // The organization, and the incident with it, can be deleted while
        // the AI writes. A digest has only the organization to lose.
        if ((error as { code?: string }).code === FOREIGN_KEY_VIOLATION) {
          throw new NotFoundException(
            draft.kind === 'weekly_digest'
              ? 'This organization no longer exists.'
              : `Incident ${draft.incidentId} not found`,
          );
        }
        throw error;
      }
    },
  };
}
