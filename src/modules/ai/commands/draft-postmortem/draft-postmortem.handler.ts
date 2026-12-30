import { aiActionCreator } from '@/modules/ai';
import {
  DraftIncidentDismissedError,
  IncidentNotResolvedError,
} from '@/modules/ai/domain/ai.errors';
import { MAX_OUTPUT_TOKENS } from '@/modules/ai/domain/ai-call-size';
import type { PostmortemDraft } from '@/modules/ai/domain/ai-draft.types';
import { keptFollowUps } from '@/modules/ai/domain/answer-parts';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { MAX_POSTMORTEM_FOLLOW_UPS } from '@/shared/domain/postmortem-content';
import { aiPostmortemDraftedEvent } from '@/shared/events/ai.events';
import { NotFoundException } from '@/shared/exceptions';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';
import { keptTimeline, postmortemAnswer } from './draft-postmortem.answer';
import { buildPostmortemPrompt } from './draft-postmortem.prompt';
import { draftPostmortemRequestDtoSchema } from './draft-postmortem.schema';

export type DraftPostmortemCommandResult = Promise<{
  id: string;
  draft: PostmortemDraft;
}>;

export const draftPostmortemCommand = aiActionCreator<{
  orgId: string;
  userId: string;
  incidentId: string;
}>('postmortem.draft');

export default function makeDraftPostmortem({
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
      typeof draftPostmortemCommand
    >): DraftPostmortemCommandResult {
      const { orgId, userId, ...input } = payload;
      assertMatchesSchema(draftPostmortemRequestDtoSchema, input);
      const { incidentId } = input;

      // One snapshot, and ended before the AI is asked.
      const context = await withTenantTransaction(
        orgId,
        async (tx) => {
          const incident =
            await incidentContextRepository.findPostmortemIncident(
              tx,
              incidentId,
            );
          if (!incident) {
            throw new NotFoundException(`Incident ${incidentId} not found`);
          }
          const { resolvedAt } = incident;
          if (!resolvedAt) throw new IncidentNotResolvedError();
          if (!incident.confirmed) throw new DraftIncidentDismissedError();
          return incidentContextRepository.findPostmortem(tx, {
            ...incident,
            resolvedAt,
          });
        },
        { isolation: 'repeatable read', readOnly: true },
      );

      const prompt = buildPostmortemPrompt(context);
      const answer = await aiCallGateService.call({
        orgId,
        userId,
        purpose: 'postmortem-draft',
        messages: prompt.messages,
        output: postmortemAnswer,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
      });
      const { summary, impact, rootCause, resolution } = answer.value;
      const { timeline, caveats: aboutTimeline } = keptTimeline(
        prompt.entries,
        answer.value.timeline,
      );
      const { followUps, caveats: aboutFollowUps } = keptFollowUps(
        answer.value.followUps,
        ['title'],
        MAX_POSTMORTEM_FOLLOW_UPS,
        'a postmortem',
      );
      const draft: PostmortemDraft = {
        summary,
        impact,
        timeline,
        rootCause,
        resolution,
        followUps,
        caveats: [
          ...prompt.caveats,
          ...aboutTimeline,
          ...aboutFollowUps,
          ...answer.value.caveats,
        ],
      };

      const id = await aiDraftStoreService.store(
        orgId,
        {
          kind: 'postmortem',
          incidentId,
          content: draft,
          sources: prompt.sources,
          requestedByUserId: userId,
        },
        answer,
      );

      eventBus.emit(
        aiPostmortemDraftedEvent({ draftId: id, orgId, incidentId }),
      );

      return { id, draft };
    },
    init() {
      commandBus.register(draftPostmortemCommand.type, this.handler);
    },
  };
}
