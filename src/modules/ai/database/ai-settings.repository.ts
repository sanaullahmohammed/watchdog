import type { AiSettingsEntity } from '@/modules/ai/domain/ai-settings.types';
import type { TenantTransaction } from '@/shared/db/tenant-transaction';

interface AiSettingsRow {
  org_id: string;
  enabled_at: Date | null;
  enabled_by_user_id: string | null;
  weekly_digest_enabled_at: Date | null;
  updated_at: Date;
}

function toDomain(row: AiSettingsRow): AiSettingsEntity {
  return {
    orgId: row.org_id,
    enabledAt: row.enabled_at,
    enabledByUserId: row.enabled_by_user_id,
    weeklyDigestEnabledAt: row.weekly_digest_enabled_at,
    updatedAt: row.updated_at,
  };
}

export default function aiSettingsRepository() {
  return {
    async find(tx: TenantTransaction): Promise<AiSettingsEntity | undefined> {
      const rows = await tx.sql<AiSettingsRow[]>`
        select * from ai_settings where org_id = ${tx.orgId}
      `;
      return rows[0] ? toDomain(rows[0]) : undefined;
    },

    /**
     * The organization's settings, locked until the transaction ends. A missing
     * row is created first, because a lock on no row holds nobody back: a second
     * first request then waits for the first one's insert.
     */
    async lockForUpdate(tx: TenantTransaction): Promise<AiSettingsEntity> {
      await tx.sql`
        insert into ai_settings (org_id)
        values (${tx.orgId})
        on conflict (org_id) do nothing
      `;
      const rows = await tx.sql<AiSettingsRow[]>`
        select * from ai_settings
        where org_id = ${tx.orgId}
        for no key update
      `;
      if (!rows[0]) throw new Error('the AI settings row was not created');
      return toDomain(rows[0]);
    },

    async update(
      tx: TenantTransaction,
      settings: AiSettingsEntity,
    ): Promise<void> {
      await tx.sql`
        update ai_settings set
          enabled_at = ${settings.enabledAt},
          enabled_by_user_id = ${settings.enabledByUserId},
          weekly_digest_enabled_at = ${settings.weeklyDigestEnabledAt},
          updated_at = ${settings.updatedAt}
        where org_id = ${tx.orgId}
      `;
    },
  };
}
