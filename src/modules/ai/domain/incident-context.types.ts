import type {
  IncidentImpact,
  IncidentStatus,
  MonitorDerivedState,
  ServiceStatus,
} from '@/shared/domain/status-inputs';

/**
 * What is read about an incident to draft its update (AI.md 3.1). It holds no
 * name of a person or organization, no target and no error text, so none can
 * be sent (AI.md 4.4).
 */
export interface IncidentContext {
  incident: {
    id: string;
    title: string;
    status: IncidentStatus;
    impact: IncidentImpact;
    startedAt: Date;
    resolvedAt: Date | null;
  };
  /** The latest entries the public page may show, oldest first. */
  entries: {
    id: string;
    status: IncidentStatus;
    message: string;
    at: Date;
  }[];
  affectedServices: AffectedServiceContext[];
}

export interface AffectedServiceContext {
  id: string;
  name: string;
  status: ServiceStatus;
  /** How hard this incident hits it. It orders the services and is not sent. */
  impact: IncidentImpact;
  shownOnPublicPage: boolean;
  monitors: MonitorContext[];
}

export interface MonitorContext {
  id: string;
  type: string;
  /** Null where nothing checks it, or nothing has yet. */
  state: MonitorDerivedState | null;
  consecutiveFailures: number;
  /** The latest failed check, while failures are consecutive. */
  lastError: { checkResultId: string; code: string } | null;
}
