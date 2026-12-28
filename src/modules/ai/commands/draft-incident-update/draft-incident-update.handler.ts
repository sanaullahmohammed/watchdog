import { env } from '@/config';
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

const FOREIGN_KEY_VIOLATION = '23503';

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

const notFound = (incidentId: string) =>
  new NotFoundException(`Incident ${incidentId} not found`);

export default function makeDraftIncidentUpdate({
  incidentContextRepository,
  aiDraftRepository,
  aiCallGateService,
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
      if (!context) throw notFound(incidentId);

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

      let id: string;
      try {
        id = await withTenantTransaction(orgId, (tx) =>
          aiDraftRepository.insert(tx, {
            kind: 'incident_update',
            incidentId,
            content: draft,
            sources: prompt.sources,
            requestedByUserId: userId,
            provider: 'azure-ai-foundry',
            // Set wherever there is a real provider to call.
            deployment: env.ai.foundry?.deploymentName ?? 'unknown',
            providerRequestId: answer.providerRequestId ?? null,
            inputTokens: answer.usage?.inputTokens ?? null,
            outputTokens: answer.usage?.outputTokens ?? null,
          }),
        );
      } catch (error) {
        // The organization, and the incident with it, can be deleted while
        // the AI writes.
        if ((error as { code?: string }).code === FOREIGN_KEY_VIOLATION) {
          throw notFound(incidentId);
        }
        throw error;
      }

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
