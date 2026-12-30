import {
  latestEndedWeek,
  type Week,
  weekUptime,
} from '@/modules/ai/domain/digest-week';
import { addDays } from '@/shared/domain/utc-day';

/**
 * When the worker writes a digest by itself (story 7.13, ARCHITECTURE 5.7).
 * `now` is the one reading of the clock of a visit.
 */

/** How often a week is tried. */
export const MOST_TRIES = 3;

const HOUR_MS = 60 * 60 * 1000;

/** How far the worker is with an organization (DOMAIN, AiDigestProgress). */
export interface DigestProgress {
  /** The Monday of the latest week that was taken up. */
  weekStart: string;
  attempts: number;
  /** Null once the week is finished, whatever came of it. */
  nextAttemptAt: Date | null;
}

const startOf = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * The week whose digest is due, if one is, when the digest was switched on at
 * `enabledAt`. `tries` is undefined where the week has still to be taken up.
 */
export function dueDigest(
  enabledAt: Date | null | undefined,
  progress: DigestProgress | undefined,
  uptime: Parameters<typeof weekUptime>[1],
): { week: Week; enabledAt: Date; tries?: number } | undefined {
  const { now } = uptime;
  const week = latestEndedWeek(now.toISOString().slice(0, 10));
  // Switched on before the week ended.
  if (!enabledAt || enabledAt >= startOf(addDays(week.to, 1))) return;
  if (weekUptime(week, uptime) !== 'complete') return;
  if (!progress || progress.weekStart < week.from) return { week, enabledAt };
  const { weekStart, attempts, nextAttemptAt } = progress;
  // A later week, a finished one, or one whose next try is still to come.
  if (weekStart > week.from || !nextAttemptAt || nextAttemptAt > now) return;
  return { week, enabledAt, tries: attempts };
}

/**
 * The Monday of the week before `week`, if it ended without a digest that was
 * wanted. `old` is the row as it was when `week` was taken up.
 */
export function lostWeek(
  week: Week,
  old: DigestProgress | undefined,
  enabledAt: Date,
): string | undefined {
  // Only a row can say that a week was lost.
  if (!old) return;
  const before = addDays(week.from, -7);
  if (old.weekStart === before && !old.nextAttemptAt) return;
  // The earlier week ended when this one began.
  return enabledAt < startOf(week.from) ? before : undefined;
}

/**
 * When the next try may start, after try number `tries` began at `now`. After
 * the last one it is when a visit ends a week whose worker died.
 */
export const nextAttemptAt = (now: Date, tries: number) =>
  new Date(now.getTime() + (tries === 2 ? 24 : 1) * HOUR_MS);
