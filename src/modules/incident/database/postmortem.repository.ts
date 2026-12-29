import {
  AiDraftNotFoundError,
  AiDraftUsedError,
} from '@/modules/incident/domain/incident.errors';
import { confirmedIncident } from '@/shared/db/public-page-sql';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';
import type { PostmortemContent } from '@/shared/domain/postmortem-content';

export interface SavedPostmortem {
  id: string;
  content: PostmortemContent;
  aiDraftId: string | null;
  createdByUserId: string | null;
  createdAt: Date;
}

export default function postmortemRepository() {
  return {
    async isConfirmed(tx: TenantTransaction, incidentId: string) {
      const rows = await tx.sql`
        select 1 from incidents i
        where i.id = ${incidentId} and ${confirmedIncident(tx, 'i')}
      `;
      return rows.length === 1;
    },

    /** Whether every id is that of a timeline entry of this incident. */
    async hasEntries(tx: TenantTransaction, incidentId: string, ids: string[]) {
      // Compared as text: an id Postgres cannot read as a uuid is then a
      // foreign entry and not a 500, and capitals still match.
      const [{ foreign }] = await tx.sql<{ foreign: boolean }[]>`
        select exists (
          select 1 from unnest(${ids}::text[]) as cited (id)
          where not exists (
            select 1 from incident_updates u
            where u.incident_id = ${incidentId} and u.id::text = lower(cited.id)
          )
        ) as foreign
      `;
      return !foreign;
    },

    async insert(
      tx: TenantTransaction,
      version: {
        orgId: string;
        incidentId: string;
        content: PostmortemContent;
        aiDraftId?: string;
        createdByUserId: string | null;
      },
    ) {
      try {
        const rows = await tx.sql<{ id: string }[]>`
          insert into postmortems (
            org_id, incident_id, content, ai_draft_id, created_by_user_id
          ) values (
            ${version.orgId}, ${version.incidentId},
            ${tx.sql.json(version.content)}, ${version.aiDraftId ?? null},
            ${version.createdByUserId}
          )
          returning id
        `;
        return rows[0].id;
      } catch (error) {
        // By the key's name, as for a timeline entry: a draft deleted since it
        // was read, and the save that read it at the same moment.
        const key = (error as { constraint_name?: string }).constraint_name;
        if (key === 'postmortems_ai_draft_fkey') {
          throw new AiDraftNotFoundError(version.aiDraftId);
        }
        if (key === 'postmortems_ai_draft_uk') {
          throw new AiDraftUsedError('postmortem');
        }
        throw error;
      }
    },

    async newest(tx: TenantTransaction, incidentId: string) {
      // sequence, not created_at: the clock can step back.
      const [version] = await tx.sql<SavedPostmortem[]>`
        select id, content, ai_draft_id as "aiDraftId",
               created_by_user_id as "createdByUserId",
               created_at as "createdAt"
        from postmortems
        where incident_id = ${incidentId}
        order by sequence desc
        limit 1
      `;
      return version;
    },
  };
}
