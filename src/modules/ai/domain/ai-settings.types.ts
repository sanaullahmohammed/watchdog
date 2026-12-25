export interface AiSettingsEntity {
  orgId: string;
  enabledAt: Date | null;
  enabledByUserId: string | null;
  weeklyDigestEnabledAt: Date | null;
  updatedAt: Date;
}

/** A switch change; an absent key is left alone unless AI is switched off. */
export interface UpdateAiSettingsProps {
  enabled?: boolean;
  weeklyDigestEnabled?: boolean;
}

export interface AiSettingsUpdate {
  settings: AiSettingsEntity;
  changed: boolean;
}
