const aiSettingsSchema = `
  type AiSettings {
    "Whether this server has an AI provider. The switches work without one."
    available: Boolean!
    enabled: Boolean!
    enabledAt: String
    "Who switched AI on. Null while it is off, and after that person's account is deleted."
    enabledByUserId: ID
    weeklyDigestEnabled: Boolean!
    weeklyDigestEnabledAt: String
  }
`;

export default aiSettingsSchema;
