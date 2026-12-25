import { type Static, Type } from 'typebox';

export const aiSettingsResponseDtoSchema = Type.Object({
  available: Type.Boolean({
    description:
      'Whether this server has an AI provider. The switches work without one.',
  }),
  enabled: Type.Boolean(),
  enabledAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  enabledByUserId: Type.Union([Type.String(), Type.Null()], {
    description:
      "Who switched AI on. Null while it is off, and after that person's account is deleted.",
  }),
  weeklyDigestEnabled: Type.Boolean(),
  weeklyDigestEnabledAt: Type.Union([
    Type.String({ format: 'date-time' }),
    Type.Null(),
  ]),
});

export type AiSettingsResponseDto = Static<typeof aiSettingsResponseDtoSchema>;
