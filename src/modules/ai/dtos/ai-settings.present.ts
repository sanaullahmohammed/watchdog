import type { AiSettingsEntity } from '@/modules/ai/domain/ai-settings.types';
import type { AiSettingsResponseDto } from '@/modules/ai/dtos/ai-settings.response.dto';

export interface AiSettingsResult {
  settings: AiSettingsEntity | null;
  available: boolean;
}

/** One presenter for both surfaces and both operations. */
export function toAiSettingsResponse({
  settings,
  available,
}: AiSettingsResult): AiSettingsResponseDto {
  return {
    available,
    enabled: settings?.enabledAt != null,
    enabledAt: settings?.enabledAt?.toISOString() ?? null,
    enabledByUserId: settings?.enabledByUserId ?? null,
    weeklyDigestEnabled: settings?.weeklyDigestEnabledAt != null,
    weeklyDigestEnabledAt:
      settings?.weeklyDigestEnabledAt?.toISOString() ?? null,
  };
}
