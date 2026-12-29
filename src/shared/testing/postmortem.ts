import type { PostmortemContent } from '@/shared/domain/postmortem-content';

/** A postmortem as a member sends it, with `change`'s fields instead. */
export const postmortemContent = (
  change: Partial<PostmortemContent> = {},
): PostmortemContent => ({
  summary: 'Payments failed for an hour.',
  impact: 'Checkout was down for customers.',
  timeline: [
    {
      incidentUpdateId: null,
      at: '2026-12-28T10:00:00Z',
      description: 'A release broke checkout.',
    },
  ],
  rootCause: null,
  resolution: 'We rolled the release back.',
  followUps: [{ title: 'Add a check of checkout.', priority: 'high' }],
  ...change,
});
