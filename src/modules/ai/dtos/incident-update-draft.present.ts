import type { IncidentUpdateDraft } from '@/modules/ai/domain/ai-draft.types';
import type { IncidentUpdateDraftResponseDto } from '@/modules/ai/dtos/incident-update-draft.response.dto';

/** One presenter for both surfaces. */
export function toIncidentUpdateDraftResponse({
  id,
  draft: { message, status, suggestedImpact, suggestedServices, caveats },
}: {
  id: string;
  draft: IncidentUpdateDraft;
}): IncidentUpdateDraftResponseDto {
  return {
    id,
    message,
    status,
    suggestedImpact,
    suggestedServices,
    caveats,
  };
}
