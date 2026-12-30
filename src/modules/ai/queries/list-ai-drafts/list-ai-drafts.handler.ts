import { aiActionCreator } from '@/modules/ai';
import type {
  AiDraftKind,
  StoredAiDraft,
} from '@/modules/ai/domain/ai-draft.types';
import { withTenantTransaction } from '@/shared/db/tenant-transaction';
import { assertMatchesSchema } from '@/shared/validation/typebox-guard';
import { listAiDraftsRequestDtoSchema } from './list-ai-drafts.schema';

export type ListAiDraftsQueryResult = Promise<StoredAiDraft[]>;

export const listAiDraftsQuery = aiActionCreator<{
  orgId: string;
  kind?: AiDraftKind | null;
  incidentId?: string | null;
  limit?: number | null;
}>('drafts.list');

export default function makeListAiDrafts({
  aiDraftRepository,
  queryBus,
}: Dependencies) {
  return {
    async handler({
      payload,
    }: ReturnType<typeof listAiDraftsQuery>): ListAiDraftsQueryResult {
      // Null in GraphQL's filter means "not set".
      const filter = {
        kind: payload.kind ?? undefined,
        incidentId: payload.incidentId ?? undefined,
        limit: payload.limit ?? 50,
      };
      assertMatchesSchema(listAiDraftsRequestDtoSchema, filter);

      // No lookup of the incident: one that is unknown, or in another
      // organization, simply has no drafts visible under RLS.
      return withTenantTransaction(payload.orgId, (tx) =>
        aiDraftRepository.list(tx, filter),
      );
    },
    init() {
      queryBus.register(listAiDraftsQuery.type, this.handler);
    },
  };
}
