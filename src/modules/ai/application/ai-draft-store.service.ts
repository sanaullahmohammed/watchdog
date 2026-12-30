import { env } from '@/config';
import type { DraftedContent } from '@/modules/ai/domain/ai-draft.types';
import type { LlmStructuredResponse } from '@/modules/ai/domain/llm-provider.port';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { NotFoundException } from '@/shared/exceptions';

const FOREIGN_KEY_VIOLATION = '23503';

/** Stores the draft that a handler made of the AI's answer. */
export default function aiDraftStoreService({
  aiDraftRepository,
}: Dependencies) {
  return {
    /** The new draft's id. */
    async store(
      orgId: string,
      draft: DraftedContent,
      {
        usage,
        providerRequestId,
      }: Omit<LlmStructuredResponse<unknown>, 'value'>,
    ): Promise<string> {
      try {
        return await withTenantTransaction(orgId, (tx) =>
          aiDraftRepository.insert(tx, {
            ...draft,
            provider: 'azure-ai-foundry',
            // Set wherever there is a real provider to call.
            deployment: env.ai.foundry?.deploymentName ?? 'unknown',
            providerRequestId: providerRequestId ?? null,
            inputTokens: usage?.inputTokens ?? null,
            outputTokens: usage?.outputTokens ?? null,
          }),
        );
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
