import type { NewAiDraft } from '@/modules/ai/domain/ai-draft.types';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

export default function aiDraftRepository() {
  return {
    /** The new draft's id. */
    async insert(tx: TenantTransaction, draft: NewAiDraft): Promise<string> {
      const [row] = await tx.sql<{ id: string }[]>`
        insert into ai_drafts (
          org_id, kind, incident_id, content, sources, requested_by_user_id,
          provider, deployment, provider_request_id, input_tokens,
          output_tokens
        ) values (
          ${tx.orgId}, ${draft.kind}, ${draft.incidentId},
          ${tx.sql.json({ ...draft.content })},
          ${tx.sql.json(draft.sources.map((source) => ({ ...source })))},
          ${draft.requestedByUserId}, ${draft.provider}, ${draft.deployment},
          ${draft.providerRequestId}, ${draft.inputTokens},
          ${draft.outputTokens}
        )
        returning id
      `;
      return row.id;
    },
  };
}
