import type {
  ActiveIncidentStatus,
  IncidentImpact,
  MaintenanceStatus,
} from '@/shared/domain/status-inputs';

/** What is read of one week (story 7.12), with every name and time as it stands now. */

/** How many of each list are read, listed and sent. */
export const MOST_ROWS = 50;
/** How many services of an incident or a window are named. */
export const MOST_NAMES = 10;

/** The first of a week's rows, and how many there were. */
export interface Listed<Row> {
  count: number;
  list: Row[];
}

/** The services of an incident or a window. */
export type AffectedNames = Listed<{ id: string; name: string }>;

export interface WeekIncident {
  id: string;
  title: string;
  status: ActiveIncidentStatus | 'resolved';
  impact: IncidentImpact;
  startedAt: Date;
  resolvedAt: Date | null;
  affectedServices: AffectedNames;
  /** All entries of its timeline. */
  updates: number;
}

export interface WeekWindow {
  id: string;
  title: string;
  status: MaintenanceStatus;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  affectedServices: AffectedNames;
}

/** A service with a failed check, and the sums of its days of the week. */
export interface WeekService {
  id: string;
  name: string;
  totalChecks: number;
  failedChecks: number;
}

/** The share of the checks that succeeded, not rounded. */
export const uptimeRatio = ({ totalChecks, failedChecks }: WeekService) =>
  (totalChecks - failedChecks) / totalChecks;

export interface WeekHistory {
  incidents: Listed<WeekIncident>;
  maintenance: Listed<WeekWindow>;
  services: Listed<WeekService>;
  /** Those that were checked in the week and had no failed check. */
  servicesWithoutFailedChecks: number;
}

/** No incident was open, no maintenance planned and no failed check counted. */
export const nothingHappened = ({
  incidents,
  maintenance,
  services,
}: WeekHistory) => !incidents.count && !maintenance.count && !services.count;
