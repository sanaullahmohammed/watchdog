import { AI_DATA_NOTICE } from '@/modules/ai/domain/ai-data-notice';

const updateAiSettingsSchema = `
  input UpdateAiSettingsPayload {
    enabled: Boolean
    weeklyDigestEnabled: Boolean
  }

  type Mutation {
    """${AI_DATA_NOTICE}"""
    updateAiSettings(input: UpdateAiSettingsPayload!): AiSettings!
  }
`;

export default updateAiSettingsSchema;
