import { addDays } from '@/shared/domain/utc-day';
import { ArgumentInvalidException } from '@/shared/exceptions';

/**
 * The week of a digest (story 7.12): Monday to Sunday in UTC. Days are
 * `YYYY-MM-DD` texts, so no time zone moves one.
 */
export interface Week {
  from: string;
  to: string;
}

/** The longest ago that a week may have begun for a member to ask for it. */
const MAX_AGE_DAYS = 400;

const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

const weekFrom = (monday: string): Week => ({
  from: monday,
  to: addDays(monday, 6),
});

const latestEndedMonday = (today: string) =>
  addDays(today, -((weekdayOf(today) + 6) % 7) - 7);

/** The latest week that ended before `today`. */
export const latestEndedWeek = (today: string) =>
  weekFrom(latestEndedMonday(today));

/** The week that was asked for, or the latest one, if a digest may be written of it. */
export function judgedWeek(weekStart: string | undefined, today: string): Week {
  if (weekStart === undefined) return latestEndedWeek(today);
  if (weekdayOf(weekStart) !== 1) {
    throw new ArgumentInvalidException('weekStart must be a Monday.');
  }
  // Compared, not added to: a week after 9999-12-27 is no day of four digits.
  if (weekStart > latestEndedMonday(today)) {
    throw new ArgumentInvalidException(
      'That week has not ended yet. A digest can be written once it has.',
    );
  }
  if (weekStart < addDays(today, -MAX_AGE_DAYS)) {
    throw new ArgumentInvalidException(
      `A digest can only cover a week that began at most ${MAX_AGE_DAYS} days ago.`,
    );
  }
  return weekFrom(weekStart);
}

/**
 * Whether the daily uptime of an ended week can be summed (ARCHITECTURE 5.7):
 * `deleted` when the worker prunes some of its days, `pending` until the
 * worker has counted its Sunday and it is 01:00 UTC after it.
 */
export function weekUptime(
  { from, to }: Week,
  {
    now,
    refreshedThrough,
    retentionDays,
  }: {
    now: Date;
    refreshedThrough: string | null;
    retentionDays: number;
  },
): 'complete' | 'pending' | 'deleted' {
  const today = now.toISOString().slice(0, 10);
  if (from < addDays(today, -retentionDays)) return 'deleted';
  const isCounted = refreshedThrough !== null && refreshedThrough >= to;
  // A check that began on Sunday can be stored after midnight.
  const isLate = now >= new Date(`${addDays(to, 1)}T01:00:00Z`);
  return isCounted && isLate ? 'complete' : 'pending';
}
