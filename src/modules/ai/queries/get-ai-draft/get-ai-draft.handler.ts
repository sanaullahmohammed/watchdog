import { aiActionCreator } from '@/modules/ai';
import type { StoredAiDraftDetail } from '@/modules/ai/domain/ai-draft.types';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { NotFoundException } from '@/shared/exceptions';
import { assertUuid } from '@/shared/validation/typebox-guard';

export type GetAiDraftQueryResult = Promise<StoredAiDraftDetail>;

export const getAiDraftQuery = aiActionCreator<{
  orgId: string;
  id: string;
}>('drafts.get');

export default function makeGetAiDraft({
  aiDraftRepository,
  queryBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<typeof getAiDraftQuery>): GetAiDraftQueryResult {
      const { orgId, id } = payload;
      assertUuid(id, 'id');

      const draft = await withTenantTransaction(orgId, (tx) =>
        aiDraftRepository.findById(tx, id),
      );
      if (!draft) throw new NotFoundException(`AI draft ${id} not found`);
      return draft;
    },
    init() {
      queryBus.register(getAiDraftQuery.type, this.handler);
    },
  };
}
