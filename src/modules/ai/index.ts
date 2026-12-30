import type aiCallGateService from '@/modules/ai/application/ai-call-gate.service';
import type aiDraftStoreService from '@/modules/ai/application/ai-draft-store.service';
import type aiDigestProgressRepository from '@/modules/ai/database/ai-digest-progress.repository';
import type aiDraftRepository from '@/modules/ai/database/ai-draft.repository';
import type aiSettingsRepository from '@/modules/ai/database/ai-settings.repository';
import type aiUsageRepository from '@/modules/ai/database/ai-usage.repository';
import type incidentContextRepository from '@/modules/ai/database/incident-context.repository';
import type incidentSearchRepository from '@/modules/ai/database/incident-search.repository';
import type maintenanceSearchRepository from '@/modules/ai/database/maintenance-search.repository';
import type uptimeSearchRepository from '@/modules/ai/database/uptime-search.repository';
import type weekHistoryRepository from '@/modules/ai/database/week-history.repository';
import type aiSettingsDomain from '@/modules/ai/domain/ai-settings.domain';
import type { LlmProviderPort } from '@/modules/ai/domain/llm-provider.port';
import { actionCreatorFactory } from '@/shared/cqrs/action-creator';

declare global {
  export interface Dependencies {
    /**
     * The model provider (story 7.1): the Azure adapter, or the unavailable
     * one. Registered in `src/server/di/index.ts`, because its files match none
     * of the container's `loadModules` globs.
     */
    llmProvider: LlmProviderPort;
    aiSettingsDomain: ReturnType<typeof aiSettingsDomain>;
    aiSettingsRepository: ReturnType<typeof aiSettingsRepository>;
    aiUsageRepository: ReturnType<typeof aiUsageRepository>;
    aiDraftRepository: ReturnType<typeof aiDraftRepository>;
    incidentContextRepository: ReturnType<typeof incidentContextRepository>;
    uptimeSearchRepository: ReturnType<typeof uptimeSearchRepository>;
    incidentSearchRepository: ReturnType<typeof incidentSearchRepository>;
    maintenanceSearchRepository: ReturnType<typeof maintenanceSearchRepository>;
    weekHistoryRepository: ReturnType<typeof weekHistoryRepository>;
    aiDigestProgressRepository: ReturnType<typeof aiDigestProgressRepository>;
    /** The only caller of `llmProvider` (story 7.3). */
    aiCallGateService: ReturnType<typeof aiCallGateService>;
    aiDraftStoreService: ReturnType<typeof aiDraftStoreService>;
  }
}

export const aiActionCreator = actionCreatorFactory('ai');
