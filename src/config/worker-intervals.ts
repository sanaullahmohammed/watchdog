/**
 * env-schema cannot express a cross-field rule. Time since the last completion
 * reaches about one interval plus the pass's duration, so a pass may take up to
 * the threshold minus the interval before the check fails it; at or below the
 * interval that allowance is nothing. Pure and apart from `env.ts`, so a unit
 * spec can call it without a `.env`.
 */
export function assertWorkerIntervals(values: {
  WORKER_PASS_OVERDUE_MS: number;
  WORKER_MAINTENANCE_INTERVAL_MS: number;
  WORKER_MONITOR_INTERVAL_MS: number;
  NOTIFICATION_PASS_INTERVAL_MS: number;
  AI_PASS_INTERVAL_MS: number;
}): void {
  for (const interval of [
    'WORKER_MAINTENANCE_INTERVAL_MS',
    'WORKER_MONITOR_INTERVAL_MS',
    'NOTIFICATION_PASS_INTERVAL_MS',
    'AI_PASS_INTERVAL_MS',
  ] as const) {
    if (values.WORKER_PASS_OVERDUE_MS <= values[interval]) {
      throw new Error(
        `WORKER_PASS_OVERDUE_MS (${values.WORKER_PASS_OVERDUE_MS}) must be greater than ${interval} (${values[interval]})`,
      );
    }
  }
}

/** What has to be left of the overdue window beside an AI pass and its call. */
const AI_PASS_SPARE_MS = 10_000;

/**
 * With AI set up, a pass can wait for a call, so its time counts too: a slow
 * answer must not make a healthy worker look stuck (ARCHITECTURE 5.7).
 */
export function assertAiPassRoom(values: {
  WORKER_PASS_OVERDUE_MS: number;
  AI_PASS_INTERVAL_MS: number;
  AI_CALL_TIMEOUT_MS: number;
}): void {
  const {
    WORKER_PASS_OVERDUE_MS: overdue,
    AI_PASS_INTERVAL_MS: interval,
    AI_CALL_TIMEOUT_MS: timeout,
  } = values;
  if (overdue - interval - timeout < AI_PASS_SPARE_MS) {
    throw new Error(
      `With an AI endpoint and key, WORKER_PASS_OVERDUE_MS (${overdue}) must be at least ${AI_PASS_SPARE_MS} more than AI_PASS_INTERVAL_MS (${interval}) and AI_CALL_TIMEOUT_MS (${timeout}) together`,
    );
  }
}
