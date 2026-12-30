import type { WeeklyDigest } from '@/modules/ai/domain/ai-draft.types';
import type { WeeklyDigestDraftResponseDto } from '@/modules/ai/dtos/weekly-digest-draft.response.dto';

/** One presenter for both surfaces. */
export function toWeeklyDigestDraftResponse({
  id,
  draft: {
    weekStart,
    weekEnd,
    summary,
    highlights,
    recommendedFollowUps,
    incidents,
    maintenance,
    uptime,
    caveats,
  },
}: {
  id: string;
  draft: WeeklyDigest;
}): WeeklyDigestDraftResponseDto {
  return {
    id,
    weekStart,
    weekEnd,
    summary,
    highlights,
    recommendedFollowUps,
    incidents,
    maintenance,
    uptime,
    caveats,
  };
}
