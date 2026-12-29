import { incidentActionCreator } from '@/modules/incident';
import {
  assertDraftUsable,
  assertMayNameDraft,
} from '@/modules/incident/domain/ai-draft';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { incidentUpdatePostedEvent } from '@/shared/events/incident.events';
import { NotFoundException } from '@/shared/exceptions';
import {
  assertMatchesSchema,
  assertUuid,
} from '@/shared/validation/typebox-guard';
import { postIncidentUpdateRequestDtoSchema } from './post-incident-update.schema';

export type PostIncidentUpdateCommandResult = Promise<string>;

export const postIncidentUpdateCommand = incidentActionCreator<{
  orgId: string;
  incidentId: string;
  message: string;
  userId: string | null;
  aiDraftId?: string;
}>('update_posted');

export default function makePostIncidentUpdate({
  incidentRepository,
  commandBus,
  eventBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<
      typeof postIncidentUpdateCommand
    >): PostIncidentUpdateCommandResult {
      const { orgId, incidentId, message, userId, aiDraftId } = payload;
      assertUuid(incidentId, 'id');
      assertMatchesSchema(postIncidentUpdateRequestDtoSchema, {
        message,
        aiDraftId,
      });
      if (aiDraftId !== undefined) assertMayNameDraft(message, userId);

      const updateId = await withTenantTransaction(orgId, async (tx) => {
        // `share` waits for any in-flight transition to commit, so the status
        // recorded below is the committed one, never the one a transition is
        // replacing. Epic 2 retrospective, R-3.
        const incident = await incidentRepository.findById(tx, incidentId, {
          lock: 'share',
        });
        if (!incident) {
          throw new NotFoundException(`Incident ${incidentId} not found`);
        }
        if (aiDraftId !== undefined) {
          const draft = await incidentRepository.findAiDraft(tx, aiDraftId);
          assertDraftUsable(draft, aiDraftId, incident.id, 'incident_update');
        }

        // The status is taken from the incident inside this transaction, not
        // from the caller, so the timeline reads correctly after the incident
        // moves on and cannot be made to claim a status it never held.
        return incidentRepository.appendUpdate(tx, {
          orgId,
          incidentId,
          status: incident.status,
          message,
          createdByUserId: userId,
          aiDraftId,
        });
      });

      eventBus.emit(
        incidentUpdatePostedEvent({ id: incidentId, orgId, updateId }),
      );

      return updateId;
    },
    init() {
      commandBus.register(postIncidentUpdateCommand.type, this.handler);
    },
  };
}
