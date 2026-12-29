import type { SavedPostmortem } from '@/modules/incident/database/postmortem.repository';
import type { PostmortemResponseDto } from '@/modules/incident/dtos/postmortem.response.dto';

/** One presenter for both surfaces. */
export function toPostmortemResponse({
  id,
  content,
  aiDraftId,
  createdByUserId,
  createdAt,
}: SavedPostmortem): PostmortemResponseDto {
  return {
    id,
    ...content,
    aiDraftId,
    createdByUserId,
    createdAt: createdAt.toISOString(),
  };
}
