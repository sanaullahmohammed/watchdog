import { aiActionCreator } from '@/modules/ai';
import type { AiSettingsEntity } from '@/modules/ai/domain/ai-settings.types';
import { isAiAvailable } from '@/modules/ai/infrastructure/unavailable-provider';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';

export type GetAiSettingsQueryResult = Promise<{
  settings: AiSettingsEntity | null;
  available: boolean;
}>;

export const getAiSettingsQuery = aiActionCreator<{
  orgId: string;
}>('settings.get');

export default function makeGetAiSettings({
  aiSettingsRepository,
  llmProvider,
  queryBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<typeof getAiSettingsQuery>): GetAiSettingsQueryResult {
      const settings = await withTenantTransaction(payload.orgId, (tx) =>
        aiSettingsRepository.find(tx),
      );
      return {
        settings: settings ?? null,
        available: isAiAvailable(llmProvider),
      };
    },
    init() {
      queryBus.register(getAiSettingsQuery.type, this.handler);
    },
  };
}
