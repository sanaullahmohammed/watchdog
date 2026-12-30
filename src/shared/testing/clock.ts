import { randomInt } from 'node:crypto';

/**
 * A clock a test puts in place of the app's, with
 * `app.diContainer.register({ clock: asValue(clock.now) })`. It starts at noon
 * of a random day between the years 2100 and 9998, so that a test's counts
 * meet nobody else's. `days` holds every day it has shown, whose rows the test
 * deletes.
 */
export function testClock() {
  let now = new Date(
    Date.UTC(2100 + randomInt(7899), randomInt(12), 1 + randomInt(28), 12),
  );
  const day = () => now.toISOString().slice(0, 10);
  const days = new Set([day()]);
  const set = (time: number) => {
    now = new Date(time);
    days.add(day());
  };
  return {
    now: () => now,
    day,
    days,
    /** Another time of the same day, as `23:59:30.000`. */
    at: (time: string) => set(Date.parse(`${day()}T${time}Z`)),
    /** Noon of a day that the test names. The test takes a random year for it. */
    on: (named: string) => set(Date.parse(`${named}T12:00:00Z`)),
    /** The same time on the next day. */
    nextDay: () => set(now.getTime() + 86_400_000),
  };
}
