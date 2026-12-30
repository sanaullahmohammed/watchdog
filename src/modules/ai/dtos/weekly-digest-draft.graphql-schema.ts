import { WEEKLY_DIGEST_WORDS as WORDS } from './weekly-digest-draft.response.dto';

const { digest, followUp, incident, maintenance, uptime } = WORDS;

const weeklyDigestDraftSchema = `
  type WeeklyDigestFollowUp {
    "${followUp.title}"
    title: String!
    "${followUp.rationale}"
    rationale: String!
    "${followUp.priority}"
    priority: FollowUpPriority!
  }

  type WeeklyDigestIncident {
    "${incident.incidentId}"
    incidentId: ID!
    "${incident.title}"
    title: String!
    "${incident.status}"
    status: IncidentStatus!
    "${incident.impact}"
    impact: IncidentImpact!
    "${incident.startedAt}"
    startedAt: String!
    "${incident.resolvedAt}"
    resolvedAt: String
  }

  type WeeklyDigestMaintenance {
    "${maintenance.maintenanceId}"
    maintenanceId: ID!
    "${maintenance.title}"
    title: String!
    "${maintenance.status}"
    status: MaintenanceStatus!
    "${maintenance.scheduledStartAt}"
    scheduledStartAt: String!
    "${maintenance.scheduledEndAt}"
    scheduledEndAt: String!
  }

  type WeeklyDigestUptime {
    "${uptime.serviceId}"
    serviceId: ID!
    "${uptime.serviceName}"
    serviceName: String!
    "${uptime.totalChecks}"
    totalChecks: Int!
    "${uptime.failedChecks}"
    failedChecks: Int!
    "${uptime.uptimeRatio}"
    uptimeRatio: Float!
  }

  type WeeklyDigestDraft {
    id: ID!
    "${digest.weekStart}"
    weekStart: String!
    "${digest.weekEnd}"
    weekEnd: String!
    "${digest.summary}"
    summary: String!
    "${digest.highlights}"
    highlights: [String!]!
    "${digest.recommendedFollowUps}"
    recommendedFollowUps: [WeeklyDigestFollowUp!]!
    "${digest.incidents}"
    incidents: [WeeklyDigestIncident!]!
    "${digest.maintenance}"
    maintenance: [WeeklyDigestMaintenance!]!
    "${digest.uptime}"
    uptime: [WeeklyDigestUptime!]!
    "${digest.caveats}"
    caveats: [String!]!
  }
`;

export default weeklyDigestDraftSchema;
