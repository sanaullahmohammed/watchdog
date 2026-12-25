import { Type } from 'typebox';

export const updateAiSettingsRequestDtoSchema = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  weeklyDigestEnabled: Type.Optional(Type.Boolean()),
});
