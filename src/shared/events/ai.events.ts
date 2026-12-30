import { actionCreatorFactory } from '@/shared/cqrs/action-creator';

/** AI events from DOMAIN.md's canonical catalog. Admin-only, not bridged. */
const aiEventCreator = actionCreatorFactory('ai');

/** Ids only: the drafted text never travels in an event. */
export const aiIncidentUpdateDraftedEvent = aiEventCreator<{
  draftId: string;
  orgId: string;
  incidentId: string;
}>('incident_update_drafted');

/** Ids only: the drafted text never travels in an event. */
export const aiPostmortemDraftedEvent = aiEventCreator<{
  draftId: string;
  orgId: string;
  incidentId: string;
}>('postmortem_drafted');

/** Ids only: the drafted text never travels in an event. */
export const aiWeeklyDigestDraftedEvent = aiEventCreator<{
  draftId: string;
  orgId: string;
}>('weekly_digest_drafted');

/** Who asked, and nothing of the question or the answer. */
export const aiNlQueryAnsweredEvent = aiEventCreator<{
  orgId: string;
  userId: string;
}>('nl_query_answered');
