/** Days of the calendar in UTC, as `YYYY-MM-DD` texts, which order like them. */

const DAY_MS = 24 * 60 * 60 * 1000;

export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS)
    .toISOString()
    .slice(0, 10);
