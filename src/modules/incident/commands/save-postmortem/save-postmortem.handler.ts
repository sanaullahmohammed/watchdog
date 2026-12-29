import { incidentActionCreator } from '@/modules/incident';
import {
  assertDraftUsable,
  assertPersonNamesDraft,
} from '@/modules/incident/domain/ai-draft';
import { assertTakesPostmortem } from '@/modules/incident/domain/postmortem';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import {
  ArgumentInvalidException,
  NotFoundException,
} from '@/shared/exceptions';
import { parseDate } from '@/shared/validation/input';
import {
  assertMatchesSchema,
  assertUuid,
} from '@/shared/validation/typebox-guard';
import {
  type SavePostmortemRequestDto,
  savePostmortemRequestDtoSchema,
} from './save-postmortem.schema';

export type SavePostmortemCommandResult = Promise<string>;

export const savePostmortemCommand = incidentActionCreator<{
  orgId: string;
  incidentId: string;
  userId: string | null;
  /** The request's body or input as it came; the handler checks it. */
  postmortem: unknown;
}>('save_postmortem');

export default function makeSavePostmortem({
  incidentRepository,
  postmortemRepository,
  commandBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<typeof savePostmortemCommand>): SavePostmortemCommandResult {
      const { orgId, incidentId, userId, postmortem } = payload;
      assertUuid(incidentId, 'id');
      assertMatchesSchema(savePostmortemRequestDtoSchema, postmortem);
      const { aiDraftId, ...content } = postmortem as SavePostmortemRequestDto;
      // Refuses a time that `Date` cannot read; the text is stored as sent.
      for (const [n, { at }] of content.timeline.entries()) {
        parseDate(at, `timeline/${n}/at`);
      }
      if (aiDraftId !== undefined) assertPersonNamesDraft(userId);

      // No event: no status moves, and nothing public changes.
      return withTenantTransaction(orgId, async (tx) => {
        // `share` waits for a move to `resolved` that is under way, and lets
        // two saves run side by side.
        const incident = await incidentRepository.findById(tx, incidentId, {
          lock: 'share',
        });
        if (!incident) {
          throw new NotFoundException(`Incident ${incidentId} not found`);
        }
        assertTakesPostmortem(
          incident.status,
          await postmortemRepository.isConfirmed(tx, incident.id),
        );
        if (aiDraftId !== undefined) {
          const draft = await incidentRepository.findAiDraft(tx, aiDraftId);
          assertDraftUsable(draft, aiDraftId, incident.id, 'postmortem');
        }
        const cited = content.timeline.flatMap(
          (line) => line.incidentUpdateId ?? [],
        );
        if (!(await postmortemRepository.hasEntries(tx, incident.id, cited))) {
          throw new ArgumentInvalidException(
            'A line of the timeline names an entry that this incident does not have.',
          );
        }

        return postmortemRepository.insert(tx, {
          orgId,
          incidentId: incident.id,
          content,
          aiDraftId,
          createdByUserId: userId,
        });
      });
    },
    init() {
      commandBus.register(savePostmortemCommand.type, this.handler);
    },
  };
}
