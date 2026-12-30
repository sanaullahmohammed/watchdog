import type {
  StoredAiDraft,
  StoredAiDraftDetail,
} from '@/modules/ai/domain/ai-draft.types';
import type {
  AiDraftDetailResponseDto,
  AiDraftResponseDto,
} from '@/modules/ai/dtos/ai-draft.response.dto';
import { toIncidentUpdateDraftResponse } from '@/modules/ai/dtos/incident-update-draft.present';
import { toPostmortemDraftResponse } from '@/modules/ai/dtos/postmortem-draft.present';

/** One presenter for both surfaces. */
export function toAiDraftResponse({
  id,
  kind,
  incidentId,
  requestedByUserId,
  createdAt,
  acceptedAs,
}: StoredAiDraft): AiDraftResponseDto {
  return {
    id,
    kind,
    incidentId,
    requestedByUserId,
    createdAt: createdAt.toISOString(),
    acceptedAs: acceptedAs && {
      ...acceptedAs,
      approvedAt: acceptedAs.approvedAt.toISOString(),
    },
  };
}

export function toAiDraftDetailResponse(
  draft: StoredAiDraftDetail,
): AiDraftDetailResponseDto {
  const { id } = draft;
  return {
    ...toAiDraftResponse(draft),
    incidentUpdate:
      draft.kind === 'incident_update'
        ? toIncidentUpdateDraftResponse({ id, draft: draft.content })
        : null,
    postmortem:
      draft.kind === 'postmortem'
        ? toPostmortemDraftResponse({ id, draft: draft.content })
        : null,
  };
}
