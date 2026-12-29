import { aiActionCreator } from '@/modules/ai';
import { MAX_OUTPUT_TOKENS } from '@/modules/ai/domain/ai-call-size';
import type { IncidentUpdateDraft } from '@/modules/ai/domain/ai-draft.types';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import type { IncidentStatus } from '@/shared/domain/status-inputs';
import { aiIncidentUpdateDraftedEvent } from '@/shared/events/ai.events';
import { NotFoundException } from '@/shared/exceptions';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';
import {
  hiddenServiceCaveats,
  incidentUpdateAnswer,
  keptSuggestions,
} from './draft-incident-update.answer';
import { buildIncidentUpdatePrompt } from './draft-incident-update.prompt';
import { draftIncidentUpdateRequestDtoSchema } from './draft-incident-update.schema';

export type DraftIncidentUpdateCommandResult = Promise<{
  id: string;
  draft: IncidentUpdateDraft;
}>;

export const draftIncidentUpdateCommand = aiActionCreator<{
  orgId: string;
  userId: string;
  incidentId: string;
  status?: IncidentStatus;
  note?: string;
}>('incident_update.draft');

export default function makeDraftIncidentUpdate({
  incidentContextRepository,
  aiCallGateService,
  aiDraftStoreService,
  commandBus,
  eventBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<
      typeof draftIncidentUpdateCommand
    >): DraftIncidentUpdateCommandResult {
      const { orgId, userId, ...input } = payload;
      assertMatchesSchema(draftIncidentUpdateRequestDtoSchema, input);
      const { incidentId, note } = input;

      // One snapshot, and ended before the AI is asked.
      const context = await withTenantTransaction(
        orgId,
        (tx) => incidentContextRepository.find(tx, incidentId),
        { isolation: 'repeatable read', readOnly: true },
      );
      if (!context) {
        throw new NotFoundException(`Incident ${incidentId} not found`);
      }

      const status = input.status ?? context.incident.status;
      const prompt = buildIncidentUpdatePrompt(context, {
        status,
        note: note?.trim() ? note : undefined,
      });
      const answer = await aiCallGateService.call({
        orgId,
        userId,
        purpose: 'incident-copilot',
        messages: prompt.messages,
        output: incidentUpdateAnswer,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      });
      const { message, caveats } = answer.value;
      const draft: IncidentUpdateDraft = {
        message,
        status,
        ...keptSuggestions(
          answer.value,
          context.incident.impact,
          prompt.serviceIds,
        ),
        caveats: [
          ...hiddenServiceCaveats(message, context),
          ...prompt.caveats,
          ...caveats,
        ],
      };

      const id = await aiDraftStoreService.store(
        orgId,
        {
          kind: 'incident_update',
          incidentId,
          content: draft,
          sources: prompt.sources,
          requestedByUserId: userId,
        },
        answer,
      );

      eventBus.emit(
        aiIncidentUpdateDraftedEvent({ draftId: id, orgId, incidentId }),
      );

      return { id, draft };
    },
    init() {
      commandBus.register(draftIncidentUpdateCommand.type, this.handler);
    },
  };
}
