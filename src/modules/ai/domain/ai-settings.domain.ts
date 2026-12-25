import { WeeklyDigestNeedsAiError } from './ai.errors';
import type {
  AiSettingsEntity,
  AiSettingsUpdate,
  UpdateAiSettingsProps,
} from './ai-settings.types';

export default function aiSettingsDomain() {
  return {
    /**
     * The settings after the change, judged by the result: the digest may be on
     * only if AI is, and a switch that is already on keeps its time and person.
     */
    applyUpdate: (
      current: AiSettingsEntity,
      patch: UpdateAiSettingsProps,
      userId: string,
    ): AiSettingsUpdate => {
      const wasOn = current.enabledAt !== null;
      const digestWasOn = current.weeklyDigestEnabledAt !== null;
      const on = patch.enabled ?? wasOn;
      const digestOn = patch.weeklyDigestEnabled ?? (on && digestWasOn);
      if (digestOn && !on) throw new WeeklyDigestNeedsAiError();
      if (on === wasOn && digestOn === digestWasOn) {
        return { settings: current, changed: false };
      }

      const now = new Date();
      const person = wasOn ? current.enabledByUserId : userId;
      return {
        settings: {
          orgId: current.orgId,
          enabledAt: on ? (current.enabledAt ?? now) : null,
          enabledByUserId: on ? person : null,
          weeklyDigestEnabledAt: digestOn
            ? (current.weeklyDigestEnabledAt ?? now)
            : null,
          updatedAt: now,
        },
        changed: true,
      };
    },
  };
}
