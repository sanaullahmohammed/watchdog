import type { PostmortemDraft } from '@/modules/ai/domain/ai-draft.types';
import type { PostmortemDraftResponseDto } from '@/modules/ai/dtos/postmortem-draft.response.dto';

/** One presenter for both surfaces. */
export function toPostmortemDraftResponse({
  id,
  draft: {
    summary,
    impact,
    timeline,
    rootCause,
    resolution,
    followUps,
    caveats,
  },
}: {
  id: string;
  draft: PostmortemDraft;
}): PostmortemDraftResponseDto {
  return {
    id,
    summary,
    impact,
    timeline,
    rootCause,
    resolution,
    followUps,
    caveats,
  };
}
