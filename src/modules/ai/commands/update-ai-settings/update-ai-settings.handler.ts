import { aiActionCreator } from '@/modules/ai';
import type {
  AiSettingsEntity,
  UpdateAiSettingsProps,
} from '@/modules/ai/domain/ai-settings.types';
import { isAiAvailable } from '@/modules/ai/infrastructure/unavailable-provider';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';
import { updateAiSettingsRequestDtoSchema } from './update-ai-settings.schema';

export type UpdateAiSettingsCommandResult = Promise<{
  settings: AiSettingsEntity;
  available: boolean;
}>;

export type UpdateAiSettingsCommandPayload = UpdateAiSettingsProps & {
  orgId: string;
  userId: string;
};

export const updateAiSettingsCommand =
  aiActionCreator<UpdateAiSettingsCommandPayload>('settings.update');

export default function makeUpdateAiSettings({
  aiSettingsRepository,
  aiSettingsDomain,
  commandBus,
  llmProvider,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<
      typeof updateAiSettingsCommand
    >): UpdateAiSettingsCommandResult {
      const { orgId, userId, ...patch } = payload;
      assertMatchesSchema(updateAiSettingsRequestDtoSchema, patch);

      const settings = await withTenantTransaction(orgId, async (tx) => {
        const current = await aiSettingsRepository.lockForUpdate(tx);
        const result = aiSettingsDomain.applyUpdate(current, patch, userId);
        if (result.changed) {
          await aiSettingsRepository.update(tx, result.settings);
        }
        return result.settings;
      });

      return { settings, available: isAiAvailable(llmProvider) };
    },
    init() {
      commandBus.register(updateAiSettingsCommand.type, this.handler);
    },
  };
}
