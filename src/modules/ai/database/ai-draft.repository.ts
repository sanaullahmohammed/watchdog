import {
  AI_DRAFT_KINDS,
  type AiDraftKind,
  type NewAiDraft,
  type StoredAiDraft,
  type StoredAiDraftDetail,
} from '@/modules/ai/domain/ai-draft.types';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

type DraftRow = Omit<StoredAiDraft, 'acceptedAs'> & {
  /** Null, as the two below, for a draft that nobody has accepted. */
  acceptedId: string | null;
  approvedByUserId: string | null;
  approvedAt: Date | null;
};

/**
 * The drafts of the known kinds, each with what it became. Each key of a join
 * is unique, so a draft stays one row. Plain columns, not `json_build_object`,
 * inside which a time would not come back as a `Date`.
 */
const selectDrafts = (tx: TenantTransaction, content = tx.sql``) => tx.sql`
  select d.id, d.kind, d.incident_id as "incidentId",
         d.week_start::text as "weekStart",
         d.requested_by_user_id as "requestedByUserId",
         d.created_at as "createdAt",
         coalesce(u.id, p.id) as "acceptedId",
         coalesce(u.created_by_user_id, p.created_by_user_id)
           as "approvedByUserId",
         coalesce(u.created_at, p.created_at) as "approvedAt"
         ${content}
  from ai_drafts d
  left join incident_updates u on u.ai_draft_id = d.id
  left join postmortems p on p.ai_draft_id = d.id
  where d.kind in ${tx.sql([...AI_DRAFT_KINDS])}
`;

function toStoredDraft<Row extends DraftRow>({
  acceptedId: id,
  approvedByUserId,
  approvedAt,
  ...draft
}: Row) {
  return {
    ...draft,
    acceptedAs: id && approvedAt ? { id, approvedByUserId, approvedAt } : null,
  };
}

export default function aiDraftRepository() {
  return {
    /** The newest first, without their contents. */
    async list(
      tx: TenantTransaction,
      filter: { kind?: AiDraftKind; incidentId?: string; limit: number },
    ): Promise<StoredAiDraft[]> {
      const rows = await tx.sql<DraftRow[]>`
        ${selectDrafts(tx)}
          ${filter.kind ? tx.sql`and d.kind = ${filter.kind}` : tx.sql``}
          ${
            filter.incidentId
              ? tx.sql`and d.incident_id = ${filter.incidentId}`
              : tx.sql``
          }
        order by d.created_at desc, d.id
        limit ${filter.limit}
      `;
      return rows.map(toStoredDraft);
    },

    async findById(tx: TenantTransaction, id: string) {
      const [row] = await tx.sql<(DraftRow & { content: unknown })[]>`
        ${selectDrafts(tx, tx.sql`, d.content`)} and d.id = ${id}
      `;
      // The content is what was stored for its kind.
      return row && (toStoredDraft(row) as StoredAiDraftDetail);
    },

    /** The new draft's id. */
    async insert(tx: TenantTransaction, draft: NewAiDraft): Promise<string> {
      const [incidentId, weekStart] =
        draft.kind === 'weekly_digest'
          ? [null, draft.weekStart]
          : [draft.incidentId, null];
      const [row] = await tx.sql<{ id: string }[]>`
        insert into ai_drafts (
          org_id, kind, incident_id, week_start, content, sources, requested_by_user_id,
          provider, deployment, provider_request_id, input_tokens,
          output_tokens
        ) values (
          ${tx.orgId}, ${draft.kind}, ${incidentId}, ${weekStart},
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

    /**
     * Deletes the oldest 1,000 drafts written more than `days` times 24 hours
     * ago that no entry and no postmortem version names, and says how many.
     */
    async deleteUnused(tx: TenantTransaction, days: number): Promise<number> {
      // `any(array(...))`, because Postgres can turn `in` into a join that
      // compares every row with every row. Hours, because it counts days by
      // the session's time zone, whose clocks may have changed.
      const { count } = await tx.sql`
        delete from ai_drafts where id = any(array(
          select d.id from ai_drafts d
          where d.created_at < now() - ${days} * interval '24 hours'
            and not exists (
              select 1 from incident_updates u where u.ai_draft_id = d.id
            )
            and not exists (
              select 1 from postmortems p where p.ai_draft_id = d.id
            )
          order by d.created_at
          limit 1000
        ))
      `;
      return count;
    },
  };
}
